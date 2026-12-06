import { randomUUID } from "node:crypto";
import {
  PROTOCOL_VERSION,
  LIMITS,
  type AddonToBridgeBatch,
  type BridgeStatus,
  type BridgeToAddonBatch,
  type PlayerSnapshot,
} from "@throne/shared";
import type { Hub } from "./ai/hub.js";
import type { DialogueService } from "./sim/dialogue.js";
import { planMaterializations } from "./sim/materialize.js";
import { handleGolemLeaderKilled, type SimDeps } from "./sim/surrender.js";
import { applyInteraction, handleMaterialization, handleVassalKilled } from "./sim/world.js";
import type { Store } from "./store.js";

export interface PollContext {
  store: Store;
  now: () => number;
  newId?: () => string;
  status: () => BridgeStatus;
  /** Latest in-memory view of the world, for live features (voice) and /healthz. */
  live: LiveState;
  /** Answers `vassal_interacted` asynchronously (LLM / templates). Optional: events are still stored without it. */
  dialogue?: DialogueService;
  /** Pushes live messages to the web clients (e.g. "focus this vassal"). */
  hub?: Hub;
  /** Run `fn` later (default: setTimeout). Injected by tests. */
  schedule?: (ms: number, fn: () => void) => void;
  /** DEV: a single player may conquer a village. */
  allowSoloSurrender?: boolean;
  log: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void };
}

export interface LiveState {
  lastPollAtMs: number | null;
  lastAddonSeq: number;
  lastWorldTick: number;
  /** serverId of the add-on that polled last (commands must be queued under it). */
  serverId: string | null;
  players: PlayerSnapshot[];
  perf: AddonToBridgeBatch["perf"] | null;
  /** villageId -> last time a materialize_village command was queued (retry throttle). */
  materializeAttempts: Map<string, number>;
}

export function newLiveState(): LiveState {
  return { lastPollAtMs: null, lastAddonSeq: -1, lastWorldTick: 0, serverId: null, players: [], perf: null, materializeAttempts: new Map() };
}

const DEFAULT_POLL_MS = 250;
const BUSY_POLL_MS = 100;

/**
 * Core of POST /addon/poll. Pure w.r.t. HTTP; all state goes through Store.
 *
 * Delivery guarantees (at-least-once both ways, made idempotent by ids):
 *  - Add-on -> bridge: events are re-sent until `ackAddonSeq` covers them; events dedupe by `event.id`,
 *    batches dedupe by `seq` (a seq <= last ingested is a retry: not re-ingested, but still answered).
 *  - Bridge -> add-on: commands are re-sent until the add-on acks the bridge seq that carried them
 *    (`ackBridgeSeq`); the add-on must dedupe by `command.id`. Expired commands (ttl) are dropped.
 */
export function processBatch(ctx: PollContext, batch: AddonToBridgeBatch): BridgeToAddonBatch {
  const { store } = ctx;
  const now = ctx.now();
  const newId = ctx.newId ?? randomUUID;
  const schedule =
    ctx.schedule ??
    ((ms: number, fn: () => void) => {
      setTimeout(fn, ms).unref();
    });
  const followUps: (() => void)[] = [];

  const response = store.tx(() => {
    let session = store.getSession(batch.serverId);
    const isNewSession = session === undefined;

    if (batch.isFirstBatch) {
      // Add-on (re)started: its seq counter and its memory of acked commands are gone.
      session = { serverId: batch.serverId, lastAddonSeq: -1, bridgeSeq: session?.bridgeSeq ?? 0, updatedAtMs: now };
      store.requeueUnacked(batch.serverId);
    } else if (!session) {
      session = { serverId: batch.serverId, lastAddonSeq: -1, bridgeSeq: 0, updatedAtMs: now };
    }

    const duplicate = batch.seq <= session.lastAddonSeq;

    if (!duplicate) {
      store.ackCommands(batch.serverId, batch.ackBridgeSeq);
      for (const r of batch.commandResults) store.recordCommandResult(r);

      const sim: SimDeps = {
        store,
        serverId: batch.serverId,
        nowMs: now,
        clock: ctx.now,
        newId,
        schedule,
        allowSolo: ctx.allowSoloSurrender ?? false,
      };
      for (const ev of batch.events) {
        if (!store.insertEventIfNew(ev, now)) continue; // already processed (retry)
        switch (ev.type) {
          case "golem_leader_killed": {
            const out = handleGolemLeaderKilled(sim, ev);
            ctx.log.info({ villageId: ev.villageId, outcome: out.surrendered ? "surrendered" : out.reason }, "golem leader killed");
            break;
          }
          case "vassal_killed":
            handleVassalKilled(store, ev, now);
            ctx.log.info({ vassalId: ev.vassalId, cause: ev.cause }, "vassal killed");
            break;
          case "village_materialized":
          case "village_dematerialized":
            handleMaterialization(store, ev, now);
            ctx.log.info({ villageId: ev.villageId, vassals: ev.vassalCount, type: ev.type }, "village materialization");
            break;
          case "vassal_interacted":
            applyInteraction(store, batch.serverId, ev, now, newId);
            if (ev.kind === "talk" && ctx.hub) ctx.hub.publish({ type: "focus", vassalId: ev.vassalId, player: ev.player.name });
            if (ctx.dialogue) {
              const dialogue = ctx.dialogue;
              followUps.push(() => dialogue.handle(batch.serverId, ev));
            }
            break;
          default:
            break;
        }
      }

      const planned = planMaterializations({
        store,
        serverId: batch.serverId,
        players: batch.players,
        nowMs: now,
        newId,
        attempts: ctx.live.materializeAttempts,
      });
      for (const c of planned) ctx.log.info({ villageId: c.villageId, vassals: c.vassals.length }, "materialize requested");

      session.lastAddonSeq = batch.seq;
      ctx.live.lastAddonSeq = batch.seq;
      ctx.live.lastWorldTick = batch.worldTick;
      ctx.live.players = batch.players;
      ctx.live.perf = batch.perf;
    }
    ctx.live.lastPollAtMs = now;
    ctx.live.serverId = batch.serverId;

    session.bridgeSeq += 1;
    session.updatedAtMs = now;
    store.putSession(session);

    store.expireCommands(batch.serverId, now);
    const commands = store.takeOpenCommands(batch.serverId, session.bridgeSeq, LIMITS.maxCommands);

    return {
      v: PROTOCOL_VERSION,
      seq: session.bridgeSeq,
      ackAddonSeq: session.lastAddonSeq,
      serverTimeMs: now,
      commands,
      pollAfterMs: commands.length > 0 ? BUSY_POLL_MS : DEFAULT_POLL_MS,
      // A non-first batch from a server we have never seen means we lost state: ask for a full resync.
      resync: isNewSession && !batch.isFirstBatch,
      status: ctx.status(),
    };
  });

  for (const f of followUps) f();
  return response;
}
