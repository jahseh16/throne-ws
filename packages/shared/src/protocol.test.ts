import { describe, expect, it } from "vitest";
import {
  PROTOCOL_VERSION,
  VillageL0,
  Vassal,
  parseAddonBatch,
  parseBridgeBatch,
  type AddonToBridgeBatch,
} from "./index.js";

const p1 = { slot: 1 as const, playerId: "p-1", name: "Alice" };
const p2 = { slot: 2 as const, playerId: "p-2", name: "Bob" };
const pos = { x: 10, y: 64, z: -20 };

const batch = (over: Partial<AddonToBridgeBatch> = {}): unknown => ({
  v: PROTOCOL_VERSION,
  serverId: "throne-main",
  seq: 1,
  ackBridgeSeq: 0,
  sentAtMs: 1_700_000_000_000,
  worldTick: 1200,
  isFirstBatch: true,
  players: [
    { ref: p1, pos, dimension: "overworld", viewDir: { x: 0, y: 0, z: 1 }, health: 20 },
    { ref: p2, pos, dimension: "overworld", viewDir: { x: 0, y: 0, z: 1 }, health: 18 },
  ],
  observations: [],
  villageProbes: [],
  events: [],
  commandResults: [],
  perf: { avgTickMs: 12, vassalEntities: 0, pendingCommands: 0 },
  ...over,
});

describe("AddonToBridgeBatch", () => {
  it("accepts a valid batch", () => {
    expect(parseAddonBatch(batch()).success).toBe(true);
  });

  it("accepts a golem_leader_killed event (surrender trigger)", () => {
    const r = parseAddonBatch(
      batch({
        events: [
          {
            id: "e-1",
            tick: 1300,
            type: "golem_leader_killed",
            villageId: "v-001",
            golemEntityId: "-4294967295",
            pos,
            dimension: "overworld",
            killers: [p1, p2],
            playersPresent: [p1, p2],
          },
        ],
      }),
    );
    expect(r.success).toBe(true);
  });

  it("rejects wrong protocol version", () => {
    expect(parseAddonBatch({ ...(batch() as object), v: 99 }).success).toBe(false);
  });

  it("rejects more than 2 players", () => {
    const three = Array.from({ length: 3 }, () => ({
      ref: p1,
      pos,
      dimension: "overworld",
      viewDir: { x: 0, y: 0, z: 1 },
      health: 20,
    }));
    expect(parseAddonBatch(batch({ players: three as never })).success).toBe(false);
  });

  it("rejects unknown event types", () => {
    const r = parseAddonBatch(batch({ events: [{ id: "x", tick: 1, type: "nope" }] as never }));
    expect(r.success).toBe(false);
  });
});

describe("BridgeToAddonBatch", () => {
  it("accepts a surrender command and applies defaults", () => {
    const r = parseBridgeBatch({
      v: PROTOCOL_VERSION,
      seq: 5,
      ackAddonSeq: 1,
      serverTimeMs: 1_700_000_000_500,
      pollAfterMs: 250,
      status: { ai: "ok", activeProvider: "groq" },
      commands: [
        {
          id: "c-1",
          type: "surrender_village",
          ttlMs: 30_000,
          issuedAtMs: 1_700_000_000_400,
          villageId: "v-001",
          owners: [p1, p2],
        },
      ],
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.resync).toBe(false);
  });

  it("rejects pollAfterMs outside limits", () => {
    const r = parseBridgeBatch({
      v: PROTOCOL_VERSION,
      seq: 1,
      ackAddonSeq: 0,
      serverTimeMs: 1,
      pollAfterMs: 1,
      status: { ai: "ok" },
      commands: [],
    });
    expect(r.success).toBe(false);
  });
});

describe("domain models", () => {
  it("parses a L0 village", () => {
    const r = VillageL0.safeParse({
      id: "v-001",
      name: "Rocamadera",
      center: pos,
      dimension: "overworld",
      radius: 80,
      status: "independent",
      rebellionStage: "obedient_fear",
      owners: [],
      population: 120,
      roleCounts: { civilian: 80, builder: 20, soldier: 0, guard: 20 },
      aggregates: { fearMean: 10, fatigueMean: 0, rancorMean: 0, unrest: 0 },
      leaderGolem: { alive: true },
      materialized: false,
      lastSimulatedAt: 1_700_000_000_000,
    });
    expect(r.success).toBe(true);
  });

  it("discriminates L1 vs L2 vassals", () => {
    const l1 = {
      lod: 1,
      id: "a-1",
      villageId: "v-001",
      role: "civilian",
      state: "idle",
      emotion: "calm",
      pos,
      stats: { fear: 5, fatigue: 0, rancor: 0 },
    };
    expect(Vassal.safeParse(l1).success).toBe(true);
    // L2 without personality must fail.
    expect(Vassal.safeParse({ ...l1, lod: 2 }).success).toBe(false);
    expect(
      Vassal.safeParse({
        ...l1,
        lod: 2,
        personality: {
          displayName: "Tomás",
          voiceId: "es-MX-JorgeNeural",
          pitchSt: -2,
          rate: 0.95,
          traits: ["cauteloso"],
          memory: "",
        },
      }).success,
    ).toBe(true);
  });
});

describe("Entregable 3 schemas", () => {
  it("accepts vassal_interacted", () => {
    const r = parseAddonBatch(
      batch({
        events: [{ id: "i-1", tick: 5, type: "vassal_interacted", vassalId: "v-001-0001", villageId: "v-001", player: p1, kind: "talk", pos }],
      }),
    );
    expect(r.success).toBe(true);
  });

  it("rejects an unknown interaction kind", () => {
    const r = parseAddonBatch(
      batch({ events: [{ id: "i-1", tick: 5, type: "vassal_interacted", vassalId: "a", villageId: "v", player: p1, kind: "poke", pos }] as never }),
    );
    expect(r.success).toBe(false);
  });
});
