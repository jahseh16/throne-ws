import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION, type AddonToBridgeBatch, type BridgeCommand } from "@throne/shared";
import { AiRouter, createAiRouter } from "./ai/index.js";
import { HttpError, type LlmProvider } from "./ai/types.js";
import { sanitize } from "./ai/router.js";
import { seedDevVillage } from "./seed.js";
import { buildServer } from "./server.js";
import { KNEEL_MS, LEADER_RESPAWN_MS } from "./sim/surrender.js";
import { Store } from "./store.js";

const TOKEN = "test-token-0123456789abcdef";
const p1 = { slot: 1 as const, playerId: "p-1", name: "Alice" };
const p2 = { slot: 2 as const, playerId: "p-2", name: "Bob" };
const center = { x: 0, y: 64, z: 0 };

let store: Store;
let app: ReturnType<typeof buildServer>["app"];
let t = 1_700_000_000_000;
let seq = 0;
let ackBridge = 0;
let scheduled: { ms: number; fn: () => void }[] = [];

const batch = (over: Partial<AddonToBridgeBatch> = {}): AddonToBridgeBatch => ({
  v: PROTOCOL_VERSION,
  serverId: "test",
  seq: seq++,
  ackBridgeSeq: ackBridge,
  sentAtMs: t,
  worldTick: 100,
  isFirstBatch: false,
  players: [{ ref: p1, pos: { x: 10, y: 64, z: 10 }, dimension: "overworld", viewDir: { x: 0, y: 0, z: 1 }, health: 20 }],
  observations: [],
  villageProbes: [],
  events: [],
  commandResults: [],
  perf: { avgTickMs: 10, vassalEntities: 0, pendingCommands: 0 },
  ...over,
});

/** Poll, remember the bridge seq (so commands count as acked next time) and return the commands. */
async function poll(over: Partial<AddonToBridgeBatch> = {}): Promise<BridgeCommand[]> {
  const r = await app.inject({ method: "POST", url: "/addon/poll", headers: { "x-throne-token": TOKEN }, payload: batch(over) });
  expect(r.statusCode).toBe(200);
  const body = r.json();
  ackBridge = body.seq;
  return body.commands;
}

const ev = (id: string, e: Record<string, unknown>) => ({ id, tick: 1, ...e }) as never;
const golemDead = (id: string, present: (typeof p1)[]) =>
  ev(id, { type: "golem_leader_killed", villageId: "v-001", golemEntityId: "g", pos: center, dimension: "overworld", killers: present, playersPresent: present });

async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20)); // let the fire-and-forget dialogue promise settle
}

function boot(ai?: AiRouter, solo = false): void {
  scheduled = [];
  seq = 0;
  ackBridge = 0;
  store = new Store(":memory:");
  seedDevVillage(store, center, t);
  ({ app } = buildServer({
    config: { BRIDGE_ADDON_TOKEN: TOKEN, LOG_LEVEL: "silent", DEV_ALLOW_SOLO_SURRENDER: solo ? "true" : "false" },
    store,
    now: () => t,
    ai,
    schedule: (ms, fn) => scheduled.push({ ms, fn }),
  }));
}

beforeEach(() => boot());
afterEach(async () => {
  await app.close();
  store.close();
});

describe("L0 -> L1 materialization", () => {
  it("asks the add-on to spawn the village, with the leader, when a player comes close", async () => {
    const cmds = await poll({ isFirstBatch: true });
    expect(cmds).toHaveLength(1);
    const c = cmds[0] as Extract<BridgeCommand, { type: "materialize_village" }>;
    expect(c.type).toBe("materialize_village");
    expect(c.vassals).toHaveLength(120);
    expect(c.leader).toMatchObject({ name: "Guardián de Aldea Semilla" });
    expect(c.radius).toBe(80);
    expect(c.vassals[0]).toMatchObject({ role: "civilian", state: "idle", loyalty: 0 });
    expect(c.vassals[0]!.name.length).toBeGreaterThan(1);
  });

  it("re-sends an unacked command without duplicating it, and retries only after the cooldown", async () => {
    await poll({ isFirstBatch: true }); // command sent, but the helper acks it on the next poll...
    ackBridge = 0; // ...unless the add-on never got the response
    t += 1000;
    const again = (await poll()) as { type: string }[];
    expect(again.filter((c) => c.type === "materialize_village")).toHaveLength(1);
    expect(store.outboxCounts().sent).toBe(1); // still one command in the outbox

    t += 1000;
    expect(await poll()).toHaveLength(0); // acked now, and inside the cooldown: no new command
    t += 25_000;
    expect(((await poll()) as { type: string }[]).filter((c) => c.type === "materialize_village")).toHaveLength(1);
  });

  it("stays quiet when nobody is near, and once the add-on confirms", async () => {
    const far = { ref: p1, pos: { x: 3000, y: 64, z: 0 }, dimension: "overworld" as const, viewDir: { x: 0, y: 0, z: 1 }, health: 20 };
    expect(await poll({ isFirstBatch: true, players: [far] })).toHaveLength(0);

    const [cmd] = await poll();
    await poll({ commandResults: [{ commandId: cmd!.id, ok: true }], events: [ev("m1", { type: "village_materialized", villageId: "v-001", vassalCount: 120 })] });
    expect(store.getVillage("v-001")?.materialized).toBe(true);
    t += 60_000;
    expect(((await poll()) as { type: string }[]).filter((c) => c.type === "materialize_village")).toHaveLength(0);
  });
});

describe("surrender", () => {
  it("kneels the village, then stands it up through set_vassal_props", async () => {
    await poll({ isFirstBatch: true });
    const cmds = await poll({ events: [golemDead("g1", [p1, p2])] });
    expect(cmds.map((c) => c.type)).toContain("surrender_village");
    expect(store.getVassal("v-001-0001")).toMatchObject({ state: "kneeling", emotion: "afraid", stats: { fear: 25 } });
    expect(store.getVillage("v-001")).toMatchObject({ status: "conquered", leaderGolem: { alive: false } });

    const stand = scheduled.find((s) => s.ms === KNEEL_MS);
    expect(stand).toBeDefined();
    t += KNEEL_MS;
    stand!.fn();
    expect(store.getVassal("v-001-0001")?.state).toBe("idle");
    const later = await poll();
    const props = later.filter((c) => c.type === "set_vassal_props") as Extract<BridgeCommand, { type: "set_vassal_props" }>[];
    expect(props.map((p) => p.updates.length)).toEqual([120]);
    expect(props[0]!.updates[0]).toMatchObject({ state: "idle" });
  });

  it("a lone king is not enough: warns and brings the leader back", async () => {
    await poll({ isFirstBatch: true });
    const cmds = await poll({ events: [golemDead("g1", [p1])] });
    expect(cmds.find((c) => c.type === "show_text")).toMatchObject({ text: expect.stringContaining("dos reyes") });
    expect(store.getVillage("v-001")?.status).toBe("independent");

    const respawn = scheduled.find((s) => s.ms === LEADER_RESPAWN_MS)!;
    t += LEADER_RESPAWN_MS;
    respawn.fn();
    const again = (await poll()).filter((c) => c.type === "materialize_village") as Extract<BridgeCommand, { type: "materialize_village" }>[];
    expect(again.at(-1)?.leader).toBeDefined();
  });

  it("a leader that dies with nobody around (skeleton, lava) comes back instead of staying dead", async () => {
    await poll({ isFirstBatch: true });
    const cmds = await poll({ events: [golemDead("g1", [])] });
    expect(cmds.find((c) => c.type === "show_text")).toMatchObject({ text: expect.stringContaining("ningún rey") });
    expect(store.getVillage("v-001")?.status).toBe("independent");
    expect(scheduled.some((x) => x.ms === LEADER_RESPAWN_MS)).toBe(true);
  });

  it("falls back to the players who hurt the leader when none is inside the radius", async () => {
    await app.close();
    store.close();
    boot(undefined, true);
    await poll({ isFirstBatch: true });
    await poll({ events: [ev("g2", { type: "golem_leader_killed", villageId: "v-001", golemEntityId: "g", pos: center, dimension: "overworld", killers: [p2], playersPresent: [] })] });
    expect(store.getVillage("v-001")).toMatchObject({ status: "conquered", owners: [p2] });
  });

  it("DEV_ALLOW_SOLO_SURRENDER lets one king conquer", async () => {
    await app.close();
    store.close();
    boot(undefined, true);
    await poll({ isFirstBatch: true });
    await poll({ events: [golemDead("g1", [p1])] });
    expect(store.getVillage("v-001")).toMatchObject({ status: "conquered", owners: [p1] });
  });
});

describe("vassal events", () => {
  it("removes a killed vassal from the village", async () => {
    await poll({ isFirstBatch: true });
    await poll({ events: [ev("k1", { type: "vassal_killed", vassalId: "v-001-0001", villageId: "v-001", cause: "player", pos: center, witnessIds: [], sentToDeath: false })] });
    expect(store.getVassal("v-001-0001")).toBeUndefined();
    expect(store.getVillage("v-001")).toMatchObject({ population: 119, roleCounts: { civilian: 79 } });
  });

  const talk = (id: string, kind: "talk" | "hit" = "talk") =>
    ev(id, { type: "vassal_interacted", vassalId: "v-001-0001", villageId: "v-001", player: p1, kind, pos: center });

  it("answers an interaction with a template line when no AI key is configured (degraded)", async () => {
    await poll({ isFirstBatch: true });
    await poll({ events: [talk("i1")] });
    await flush();
    const cmds = await poll();
    const say = cmds.find((c) => c.type === "show_text") as Extract<BridgeCommand, { type: "show_text" }>;
    expect(say.vassalId).toBe("v-001-0001");
    expect(say.text.length).toBeGreaterThan(5);

    const h = (await app.inject({ method: "GET", url: "/healthz" })).json();
    expect(h.ai.status).toEqual({ ai: "degraded", activeProvider: "templates" });
    expect(h.ai.providers).toEqual({ groq: "no_key", openrouter: "no_key", google: "no_key" });
    expect(h.ai.lastLine.provider).toBe("templates");
  });

  it("hitting a vassal raises fear/rancor and pushes the new emotion", async () => {
    await poll({ isFirstBatch: true });
    for (let i = 0; i < 4; i++) {
      t += 2000;
      await poll({ events: [talk(`h${i}`, "hit")] });
    }
    const v = store.getVassal("v-001-0001")!;
    expect(v.stats).toEqual({ fear: 65, fatigue: 0, rancor: 40 });
    expect(v.emotion).toBe("afraid");
  });

  it("throttles interaction spam", async () => {
    await poll({ isFirstBatch: true });
    await poll({ events: [talk("s1"), talk("s2"), talk("s3")] });
    await flush();
    const says = (await poll()).filter((c) => c.type === "show_text");
    expect(says).toHaveLength(1);
  });
});

describe("AiRouter", () => {
  const ok = (name: "groq" | "openrouter" | "google", text: string): LlmProvider => ({ name, model: "m", complete: async () => text });
  const bad = (name: "groq" | "openrouter" | "google", status = 500): LlmProvider => ({
    name,
    model: "m",
    complete: async () => {
      throw new HttpError(status, "boom");
    },
  });
  const req = { vassalName: "Bruno", villageName: "Aldea", role: "civilian", emotion: "afraid", fear: 70, rancor: 5, kind: "talk", speakerSlot: 1 } as const;
  const opts = (now: () => number) => ({ timeoutMs: 500, now, rand: () => 0 });

  it("uses the first healthy tier and reports ok", async () => {
    const r = new AiRouter([ok("groq", '"Mi rey."'), ok("openrouter", "x")], opts(() => t));
    expect(await r.speak(req)).toEqual({ text: "Mi rey.", provider: "groq" });
    expect(r.status()).toEqual({ ai: "ok", activeProvider: "groq" });
  });

  it("falls through tiers, opens the breaker, and finally uses templates", async () => {
    let now = 0;
    const r = new AiRouter([bad("groq", 429), bad("openrouter")], opts(() => now));
    const out = await r.speak(req);
    expect(out.provider).toBe("templates");
    expect(r.describe().providers).toEqual({ groq: "cooling_down", openrouter: "cooling_down", google: "no_key" });
    expect(r.status()).toEqual({ ai: "degraded", activeProvider: "templates" });
    now += 301_000; // cool-down over
    expect(r.describe().providers.groq).toBe("ready");
  });

  it("second tier answering means degraded", async () => {
    const r = new AiRouter([bad("groq"), ok("openrouter", "Le obedezco.")], opts(() => 0));
    expect((await r.speak(req)).provider).toBe("openrouter");
    expect(r.status()).toEqual({ ai: "degraded", activeProvider: "openrouter" });
  });

  it("times out a hanging provider", async () => {
    const slow: LlmProvider = { name: "groq", model: "m", complete: (_r, signal) => new Promise((_res, rej) => signal.addEventListener("abort", () => rej(new Error("aborted")))) };
    const r = new AiRouter([slow], { ...opts(() => 0), timeoutMs: 30 });
    expect((await r.speak(req)).provider).toBe("templates");
  });

  it("sanitizes model output", () => {
    expect(sanitize('<think>hmm</think>\n**"¡Mi rey!"**\nsegunda línea')).toBe("¡Mi rey! segunda línea");
    expect(sanitize("a".repeat(300)).length).toBeLessThanOrEqual(160);
    expect(sanitize("§cRojo")).toBe("Rojo");
  });

  it("leaves providers without a key out of the chain, and speaks to the real wire formats", async () => {
    const calls: { url: string; headers: Record<string, string>; body: unknown }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
      const g = url.includes("generativelanguage");
      return new Response(JSON.stringify(g ? { candidates: [{ content: { parts: [{ text: "Hola desde Google." }] } }] } : { choices: [{ message: { content: "Hola." } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const cfg = { GROQ_API_KEY: "", GROQ_MODEL: "g", OPENROUTER_API_KEY: "", OPENROUTER_MODEL: "o", GOOGLE_AI_API_KEY: "key-g", GOOGLE_AI_MODEL: "gem", AI_TIMEOUT_MS: 1000, PUBLIC_ORIGIN: "https://x" };
    const r = createAiRouter(cfg, { now: () => 0, fetchFn: fakeFetch });
    expect(r.describe().providers).toEqual({ groq: "no_key", openrouter: "no_key", google: "ready" });
    expect((await r.speak(req)).text).toBe("Hola desde Google.");
    expect(calls[0]!.url).toContain("/models/gem:generateContent");
    expect(calls[0]!.headers["x-goog-api-key"]).toBe("key-g");

    const r2 = createAiRouter({ ...cfg, GROQ_API_KEY: "key-q" }, { now: () => 0, fetchFn: fakeFetch });
    expect((await r2.speak(req)).provider).toBe("groq");
    expect(calls[1]!.url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(calls[1]!.headers.authorization).toBe("Bearer key-q");
    // the prompt never carries a real player name
    expect(JSON.stringify(calls[1]!.body)).not.toMatch(/Alice|Bob/);
  });
});
