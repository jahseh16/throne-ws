import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION, type AddonToBridgeBatch, type BridgeCommand } from "@throne/shared";
import { AiRouter } from "./ai/index.js";
import type { LlmProvider } from "./ai/types.js";
import { seedDevVillage } from "./seed.js";
import { buildServer } from "./server.js";
import { COME_HERE_MS } from "./sim/orders.js";
import { KNEEL_MS } from "./sim/surrender.js";
import { Store } from "./store.js";

const ADDON_TOKEN = "test-token-0123456789abcdef";
const KING = "kingtoken-0123456789abcdef";
const me = { slot: 1 as const, playerId: "p-1", name: "Jahseh7714" };
const center = { x: 0, y: 64, z: 0 };
const CAPTAIN = "v-001-0001";
const PEASANT = "v-001-0002";

let store: Store;
let app: ReturnType<typeof buildServer>["app"];
let t = 1_700_000_000_000;
let seq = 0;
let ackBridge = 0;
let scheduled: { ms: number; fn: () => void }[] = [];
const prompts: string[] = [];

const llm: LlmProvider = {
  name: "groq",
  model: "m",
  complete: async ({ user }) => {
    prompts.push(user);
    return "Ahorita mismo, majestad.";
  },
};

const inGame = [{ ref: me, pos: { x: 3, y: 64, z: 4 }, dimension: "overworld" as const, viewDir: { x: 0, y: 0, z: 1 }, health: 20 }];

async function poll(events: unknown[] = []): Promise<BridgeCommand[]> {
  const r = await app.inject({
    method: "POST",
    url: "/addon/poll",
    headers: { "x-throne-token": ADDON_TOKEN },
    payload: {
      v: PROTOCOL_VERSION,
      serverId: "throne-main",
      seq: seq++,
      ackBridgeSeq: ackBridge,
      sentAtMs: t,
      worldTick: 1,
      isFirstBatch: false,
      players: inGame,
      observations: [],
      villageProbes: [],
      events,
      commandResults: [],
      perf: { avgTickMs: 10, vassalEntities: 0, pendingCommands: 0 },
    } satisfies AddonToBridgeBatch,
  });
  const body = r.json();
  ackBridge = body.seq;
  return body.commands;
}

async function say(vassalId: string, text: string): Promise<number> {
  t += 2_000;
  const r = await app.inject({ method: "POST", url: "/api/say", headers: { authorization: `Bearer ${KING}` }, payload: { vassalId, text } });
  await new Promise((res) => setTimeout(res, 30));
  return r.statusCode;
}

const captainApi = (vassalId: string, captain: boolean) => {
  t += 2_000;
  return app.inject({ method: "POST", url: "/api/captain", headers: { authorization: `Bearer ${KING}` }, payload: { vassalId, captain } });
};

const conquer = async (): Promise<void> => {
  await poll([{ id: "g1", tick: 1, type: "golem_leader_killed", villageId: "v-001", golemEntityId: "g", pos: center, dimension: "overworld", killers: [me], playersPresent: [me] }]);
  // Vassals stand up a few seconds after surrendering; orders are ignored while they kneel.
  t += KNEEL_MS;
  scheduled.find((x) => x.ms === KNEEL_MS)!.fn();
};

beforeEach(() => {
  seq = 0;
  ackBridge = 0;
  scheduled = [];
  prompts.length = 0;
  store = new Store(":memory:");
  seedDevVillage(store, center, t);
  ({ app } = buildServer({
    config: { BRIDGE_ADDON_TOKEN: ADDON_TOKEN, LOG_LEVEL: "silent", WEB_TOKENS: `jahseh7714:${KING}`, DEV_ALLOW_SOLO_SURRENDER: "true", TTS_ENABLED: false },
    store,
    now: () => t,
    ai: new AiRouter([llm], { timeoutMs: 500, now: () => t, rand: () => 0 }),
    schedule: (ms, fn) => scheduled.push({ ms, fn }),
  }));
});
afterEach(async () => {
  await app.close();
  store.close();
});

const ofType = <T extends BridgeCommand["type"]>(cmds: BridgeCommand[], type: T) => cmds.filter((c) => c.type === type) as Extract<BridgeCommand, { type: T }>[];

describe("captain", () => {
  it("is refused while the village has not surrendered", async () => {
    await poll();
    expect((await captainApi(CAPTAIN, true)).statusCode).toBe(409);
    await say(CAPTAIN, "te nombro capitán");
    expect(store.getVillage("v-001")?.captainId).toBeUndefined();
    expect(prompts.at(-1)).toContain("aún no se ha rendido");
  });

  it("is named by the button or by voice, shows in the web state and replaces the previous one", async () => {
    await conquer();
    await poll();
    expect((await captainApi(CAPTAIN, true)).statusCode).toBe(200);
    expect(store.getVillage("v-001")?.captainId).toBe(CAPTAIN);
    let props = ofType(await poll(), "set_vassal_props").flatMap((c) => c.updates).filter((u) => u.captain !== undefined);
    expect(props).toEqual([{ vassalId: CAPTAIN, captain: true }]);

    await say(PEASANT, "Tú serás el líder de la aldea");
    expect(store.getVillage("v-001")?.captainId).toBe(PEASANT);
    props = ofType(await poll(), "set_vassal_props").flatMap((c) => c.updates).filter((u) => u.captain !== undefined);
    expect(props).toEqual([{ vassalId: PEASANT, captain: true }, { vassalId: CAPTAIN, captain: false }]);

    const state = (await app.inject({ method: "GET", url: "/api/state", headers: { authorization: `Bearer ${KING}` } })).json();
    expect(state.vassals.filter((v: { captain: boolean }) => v.captain).map((v: { id: string }) => v.id)).toEqual([PEASANT]);
    const lines = (await app.inject({ method: "GET", url: "/api/history", headers: { authorization: `Bearer ${KING}` } })).json().lines;
    expect(lines.some((l: { kind: string; text: string }) => l.kind === "system" && l.text.includes("Capitán"))).toBe(true);

    expect((await captainApi(PEASANT, false)).statusCode).toBe(200);
    expect(store.getVillage("v-001")?.captainId).toBeUndefined();
  });
});

describe("orders", () => {
  it("through the Captain reach every vassal of the village", async () => {
    await conquer();
    await captainApi(CAPTAIN, true);
    await poll();
    await say(CAPTAIN, "¡Síganme!");
    const orders = ofType(await poll(), "vassal_order");
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ order: "follow", playerId: "p-1" });
    expect(orders[0]!.vassalIds).toHaveLength(120);
    expect(store.getVassal(PEASANT)?.state).toBe("marching");
    expect(prompts.at(-1)).toContain("Eres el Capitán");
  });

  it("given to an ordinary vassal stay individual", async () => {
    await conquer();
    await captainApi(CAPTAIN, true);
    await poll();
    await say(PEASANT, "Quédate aquí");
    const orders = ofType(await poll(), "vassal_order");
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ order: "stay", vassalIds: [PEASANT], playerId: "p-1" });
    expect(store.getVassal(CAPTAIN)?.state).toBe("idle");
  });

  it("'come here' ends with everyone waiting where they stand, unless a newer order arrived", async () => {
    await conquer();
    await poll();
    await say(PEASANT, "Ven aquí");
    expect(ofType(await poll(), "vassal_order")[0]).toMatchObject({ order: "come_here" });
    const settle = scheduled.find((s) => s.ms === COME_HERE_MS)!;
    expect(settle).toBeDefined();
    t += COME_HERE_MS;
    settle.fn();
    expect(ofType(await poll(), "vassal_order")[0]).toMatchObject({ order: "stay", vassalIds: [PEASANT] });
    expect(store.getVassal(PEASANT)?.state).toBe("idle");

    // A newer order cancels the pending stop.
    await say(PEASANT, "Ven aquí");
    await poll();
    const settle2 = scheduled.filter((s) => s.ms === COME_HERE_MS).at(-1)!;
    await say(PEASANT, "Síganme");
    await poll();
    t += COME_HERE_MS;
    settle2.fn();
    expect(ofType(await poll(), "vassal_order")).toHaveLength(0);
    expect(store.getVassal(PEASANT)?.state).toBe("marching");
  });

  it("do nothing while the village is independent", async () => {
    await poll();
    await say(PEASANT, "Síganme");
    expect(ofType(await poll(), "vassal_order")).toHaveLength(0);
  });
});
