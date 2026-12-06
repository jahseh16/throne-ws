import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION, type AddonToBridgeBatch } from "@throne/shared";
import { seedDevVillage } from "./seed.js";
import { buildServer } from "./server.js";
import { Store } from "./store.js";

const TOKEN = "test-token-0123456789abcdef";
const p1 = { slot: 1 as const, playerId: "p-1", name: "Alice" };
const p2 = { slot: 2 as const, playerId: "p-2", name: "Bob" };
const pos = { x: 0, y: 64, z: 0 };
/** Far from the seed village, so the L0 -> L1 materialization planner stays quiet unless a test wants it. */
const faraway = { x: 5000, y: 64, z: 5000 };
const scheduled: { ms: number; fn: () => void }[] = [];

let store: Store;
let app: ReturnType<typeof buildServer>["app"];
let t = 1_700_000_000_000;

const batch = (over: Partial<AddonToBridgeBatch> = {}): AddonToBridgeBatch => ({
  v: PROTOCOL_VERSION,
  serverId: "test",
  seq: 0,
  ackBridgeSeq: 0,
  sentAtMs: t,
  worldTick: 100,
  isFirstBatch: false,
  players: [{ ref: p1, pos: faraway, dimension: "overworld", viewDir: { x: 0, y: 0, z: 1 }, health: 20 }],
  observations: [],
  villageProbes: [],
  events: [],
  commandResults: [],
  perf: { avgTickMs: 10, vassalEntities: 0, pendingCommands: 0 },
  ...over,
});

const poll = (b: unknown, token: string | null = TOKEN) =>
  app.inject({
    method: "POST",
    url: "/addon/poll",
    headers: token ? { "x-throne-token": token } : {},
    payload: b as object,
  });

const golemKilled = (id: string, present: (typeof p1)[]) => ({
  id,
  tick: 5,
  type: "golem_leader_killed" as const,
  villageId: "v-001",
  golemEntityId: "g1",
  pos,
  dimension: "overworld" as const,
  killers: present,
  playersPresent: present,
});

beforeEach(() => {
  store = new Store(":memory:");
  seedDevVillage(store, pos, t);
  scheduled.length = 0;
  ({ app } = buildServer({
    config: { BRIDGE_ADDON_TOKEN: TOKEN, LOG_LEVEL: "silent" },
    store,
    now: () => t,
    schedule: (ms, fn) => scheduled.push({ ms, fn }),
  }));
});
afterEach(async () => {
  await app.close();
  store.close();
});

describe("/healthz", () => {
  it("reports seeded state", async () => {
    const r = await app.inject({ method: "GET", url: "/healthz" });
    expect(r.statusCode).toBe(200);
    expect(r.json().db).toMatchObject({ villages: 1, vassals: 120 });
  });
});

describe("/addon/poll", () => {
  it("rejects missing or wrong token", async () => {
    expect((await poll(batch(), null)).statusCode).toBe(401);
    expect((await poll(batch(), "wrong-token-0123456789")).statusCode).toBe(401);
  });

  it("rejects an invalid batch with 400", async () => {
    const r = await poll({ ...batch(), v: 99 });
    expect(r.statusCode).toBe(400);
  });

  it("answers a valid first batch", async () => {
    const r = await poll(batch({ seq: 0, isFirstBatch: true }));
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body).toMatchObject({ v: 1, seq: 1, ackAddonSeq: 0, commands: [], resync: false });
    const h = (await app.inject({ method: "GET", url: "/healthz" })).json();
    expect(h.addon.players).toEqual(["Alice"]);
  });

  it("asks for resync when an unknown server sends a non-first batch", async () => {
    const r = await poll(batch({ seq: 7 }));
    expect(r.json().resync).toBe(true);
  });

  it("dedupes events by id across retries and by seq", async () => {
    const ev = golemKilled("e-1", [p1]); // one player only: no surrender
    await poll(batch({ seq: 0, isFirstBatch: true, events: [ev] }));
    await poll(batch({ seq: 0, events: [ev] })); // retry of the same seq
    await poll(batch({ seq: 1, events: [ev] })); // new seq, same event id
    expect(store.countEvents()).toBe(1);
  });
});

describe("golem leader killed -> surrender", () => {
  it("does not surrender unless both players are present", async () => {
    await poll(batch({ seq: 0, isFirstBatch: true, events: [golemKilled("e-1", [p1])] }));
    expect(store.getVillage("v-001")?.status).toBe("independent");
  });

  it("surrenders with both players and delivers the command until acked", async () => {
    const r1 = await poll(batch({ seq: 0, isFirstBatch: true, events: [golemKilled("e-1", [p1, p2])] }));
    expect(store.getVillage("v-001")).toMatchObject({ status: "conquered", owners: [p1, p2] });
    const b1 = r1.json();
    expect(b1.commands.map((c: { type: string }) => c.type)).toEqual(["surrender_village", "materialize_village"]);
    expect(b1.commands[0]).toMatchObject({ type: "surrender_village", villageId: "v-001" });
    expect(b1.commands[1]).toMatchObject({ villageId: "v-001", owners: [p1, p2] });
    expect(b1.commands[1].leader).toBeUndefined();
    expect(b1.commands[1].vassals).toHaveLength(120);
    expect(b1.commands[1].vassals[0]).toMatchObject({ state: "kneeling", emotion: "afraid" });
    expect(b1.pollAfterMs).toBe(100);

    // Add-on did not ack (ackBridgeSeq=0): command is re-sent.
    const r2 = await poll(batch({ seq: 1, ackBridgeSeq: 0 }));
    expect(r2.json().commands).toHaveLength(2);

    // Add-on acks bridge seq of r2 and reports a result: command is gone.
    const cmdId = b1.commands[0].id as string;
    const r3 = await poll(
      batch({ seq: 2, ackBridgeSeq: r2.json().seq, commandResults: [{ commandId: cmdId, ok: true }] }),
    );
    expect(r3.json().commands).toHaveLength(0);
  });

  it("does not surrender twice", async () => {
    await poll(batch({ seq: 0, isFirstBatch: true, events: [golemKilled("e-1", [p1, p2])] }));
    await poll(batch({ seq: 1, events: [golemKilled("e-2", [p1, p2])] }));
    const open = store.outboxCounts();
    expect((open.sent ?? 0) + (open.pending ?? 0)).toBe(2); // surrender + materialize, once
  });

  it("drops commands whose ttl expired", async () => {
    await poll(batch({ seq: 0, isFirstBatch: true, events: [golemKilled("e-1", [p1, p2])] }));
    t += 61_000;
    const r = await poll(batch({ seq: 1 }));
    expect(r.json().commands).toHaveLength(0);
  });

  it("re-queues unacked commands when the add-on restarts", async () => {
    await poll(batch({ seq: 0, isFirstBatch: true, events: [golemKilled("e-1", [p1, p2])] }));
    const r = await poll(batch({ seq: 0, isFirstBatch: true })); // add-on restarted, lost state
    expect(r.json().commands).toHaveLength(2);
  });
});
