import { system, world } from "@minecraft/server";
import { HttpHeader, HttpRequest, HttpRequestMethod, http } from "@minecraft/server-net";
import { secrets, variables } from "@minecraft/server-admin";
// Type-only imports: erased at build time, so Zod never ships inside the QuickJS bundle.
import type {
  AddonEvent,
  AddonToBridgeBatch,
  BridgeCommand,
  BridgeToAddonBatch,
  CommandResult,
  PlayerSnapshot,
} from "@throne/shared";
import { snapshot } from "./players.js";

/**
 * Transport to the bridge over @minecraft/server-net. One POST per cycle carries snapshot + events +
 * command results; the response carries commands. Delivery is at-least-once in both directions:
 * events/results stay queued until `ackAddonSeq` covers them, commands are deduped by id.
 */

const PROTOCOL_VERSION = 1;
const MAX_EVENTS = 128;
const MAX_RESULTS = 128;
const REQUEST_TIMEOUT_S = 5;
const MAX_BACKOFF_MS = 5_000;
export const TAG = "[throne]";

const bridgeUrl = String(variables.get("bridgeUrl") ?? "http://bridge:3001").replace(/\/+$/, "");
export const serverId = String(variables.get("serverId") ?? "throne-main");
const pollIntervalMs = Number(variables.get("pollIntervalMs") ?? 250);
// SecretString: can only be passed straight into a header.
const token =
  secrets.get("bridgeToken") ??
  (() => {
    throw new Error('secrets.json is missing "bridgeToken"');
  })();

const sessionNonce = Date.now().toString(36);
let seq = 0;
let ackBridgeSeq = 0;
let firstBatch = true;
let eventCounter = 0;
let inflight = false;
let failures = 0;
let lastOk: boolean | null = null;

const eventQueue: { sentInSeq: number | null; event: AddonEvent }[] = [];
const resultQueue: { sentInSeq: number | null; result: CommandResult }[] = [];

/** Result of handling a command: a CommandResult now, or null if the handler will call `pushResult` later. */
export type CommandHandler<T extends BridgeCommand["type"]> = (
  cmd: Extract<BridgeCommand, { type: T }>,
) => CommandResult | null;
type Handlers = { [T in BridgeCommand["type"]]?: CommandHandler<T> };
const handlers: Handlers = {};

export function onCommand<T extends BridgeCommand["type"]>(type: T, handler: CommandHandler<T>): void {
  (handlers as Record<string, unknown>)[type] = handler;
}

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;
export type EventInput = DistributiveOmit<AddonEvent, "id" | "tick">;

export function emit(event: EventInput): void {
  const full = { ...event, id: `${serverId}-${sessionNonce}-${++eventCounter}`, tick: system.currentTick } as AddonEvent;
  eventQueue.push({ sentInSeq: null, event: full });
}

export function pushResult(result: CommandResult): void {
  resultQueue.push({ sentInSeq: null, result });
}

// ---- tick duration estimate (wall clock between ticks) ----
let lastTickMs = Date.now();
const tickWindow: number[] = [];
system.runInterval(() => {
  const nowMs = Date.now();
  tickWindow.push(nowMs - lastTickMs);
  if (tickWindow.length > 100) tickWindow.shift();
  lastTickMs = nowMs;
}, 1);

function avgTickMs(): number {
  return tickWindow.length === 0 ? 50 : tickWindow.reduce((a, b) => a + b, 0) / tickWindow.length;
}

// ---- command dispatch (dedupe: at-least-once delivery) ----
const finished = new Map<string, CommandResult>();
const running = new Set<string>();
let deferred = 0;

export function deferredCommands(): number {
  return deferred;
}
export function markDeferredDone(): void {
  deferred = Math.max(0, deferred - 1);
}

function dispatch(cmd: BridgeCommand, receivedAtMs: number): CommandResult | null {
  const done = finished.get(cmd.id);
  if (done) return done;
  if (running.has(cmd.id)) return null; // still working; the result will be pushed when done
  if (receivedAtMs > cmd.issuedAtMs + cmd.ttlMs) return remember({ commandId: cmd.id, ok: false, error: "expired" });

  const handler = handlers[cmd.type] as ((c: BridgeCommand) => CommandResult | null) | undefined;
  if (!handler) return remember({ commandId: cmd.id, ok: false, error: "not_implemented" });
  try {
    const res = handler(cmd);
    if (res === null) {
      running.add(cmd.id);
      deferred += 1;
      return null;
    }
    return remember(res);
  } catch (err) {
    console.warn(`${TAG} command ${cmd.type} failed: ${String(err)}`);
    return remember({ commandId: cmd.id, ok: false, error: String(err).slice(0, 200) });
  }
}

function remember(res: CommandResult): CommandResult {
  finished.set(res.commandId, res);
  if (finished.size > 500) finished.delete(finished.keys().next().value as string);
  return res;
}

/** For deferred handlers: report the final result of a command. */
export function finishCommand(res: CommandResult): void {
  running.delete(res.commandId);
  markDeferredDone();
  pushResult(remember(res));
}

// ---- polling ----
let vassalCountProvider: () => number = () => 0;
export function setVassalCountProvider(fn: () => number): void {
  vassalCountProvider = fn;
}

function buildBatch(): AddonToBridgeBatch {
  const players = world
    .getAllPlayers()
    .map(snapshot)
    .filter((p): p is PlayerSnapshot => p !== null)
    .slice(0, 2);

  // A fresh seq per attempt: if a response was lost after the bridge ingested the batch, a retry must
  // not look like a duplicate (the bridge would skip its new events). Event ids make re-sends safe.
  const batchSeq = seq++;
  const events = eventQueue.slice(0, MAX_EVENTS);
  const results = resultQueue.slice(0, MAX_RESULTS);
  for (const e of events) e.sentInSeq = batchSeq;
  for (const r of results) r.sentInSeq = batchSeq;

  return {
    v: PROTOCOL_VERSION as 1,
    serverId,
    seq: batchSeq,
    ackBridgeSeq,
    sentAtMs: Date.now(),
    worldTick: system.currentTick,
    isFirstBatch: firstBatch,
    players,
    observations: [],
    villageProbes: [],
    events: events.map((e) => e.event),
    commandResults: results.map((r) => r.result),
    perf: { avgTickMs: avgTickMs(), vassalEntities: vassalCountProvider(), pendingCommands: deferred },
  };
}

async function pollOnce(): Promise<number> {
  const batch = buildBatch();
  const req = new HttpRequest(`${bridgeUrl}/addon/poll`);
  req.method = HttpRequestMethod.Post;
  req.timeout = REQUEST_TIMEOUT_S;
  req.body = JSON.stringify(batch);
  req.headers = [new HttpHeader("Content-Type", "application/json"), new HttpHeader("x-throne-token", token)];

  const res = await http.request(req);
  if (res.status !== 200) throw new Error(`bridge answered HTTP ${res.status}: ${res.body.slice(0, 200)}`);

  const body = JSON.parse(res.body) as BridgeToAddonBatch;
  if (body.v !== PROTOCOL_VERSION) throw new Error(`protocol mismatch (bridge v${body.v})`);

  for (let i = eventQueue.length - 1; i >= 0; i--) {
    const sent = eventQueue[i]!.sentInSeq;
    if (sent !== null && sent <= body.ackAddonSeq) eventQueue.splice(i, 1);
  }
  for (let i = resultQueue.length - 1; i >= 0; i--) {
    const sent = resultQueue[i]!.sentInSeq;
    if (sent !== null && sent <= body.ackAddonSeq) resultQueue.splice(i, 1);
  }

  const receivedAt = Date.now();
  for (const cmd of body.commands) {
    const res = dispatch(cmd, receivedAt);
    if (res) pushResult(res);
  }

  ackBridgeSeq = body.seq;
  firstBatch = false;
  return body.pollAfterMs;
}

function schedule(delayMs: number): void {
  system.runTimeout(() => {
    if (inflight) return schedule(1);
    inflight = true;
    pollOnce()
      .then((next) => {
        failures = 0;
        if (lastOk !== true) console.warn(`${TAG} bridge connected (${bridgeUrl})`);
        lastOk = true;
        schedule(Math.round(next / 50));
      })
      .catch((err: unknown) => {
        failures += 1;
        if (lastOk !== false) console.warn(`${TAG} bridge unreachable: ${String(err)}`);
        lastOk = false;
        // Unacked events/results stay queued and are re-sent in the next batch.
        schedule(Math.round(Math.min(MAX_BACKOFF_MS, 250 * 2 ** Math.min(failures, 5)) / 50));
      })
      .finally(() => {
        inflight = false;
      });
  }, Math.max(1, delayMs));
}

export function startPolling(): void {
  console.warn(`${TAG} add-on loaded; bridge=${bridgeUrl} serverId=${serverId} session=${sessionNonce}`);
  // `http` is only usable once the world is up (not in early execution).
  system.run(() => schedule(Math.max(1, Math.round(pollIntervalMs / 50))));
}
