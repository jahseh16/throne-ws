import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type AddonToBridgeBatch, type WsServerMessage } from "@throne/shared";
import { AiRouter } from "./ai/index.js";
import type { LlmProvider } from "./ai/types.js";
import { seedDevVillage } from "./seed.js";
import { buildServer } from "./server.js";
import { Store } from "./store.js";
import { authenticate, parseWebTokens } from "./web/auth.js";

const ADDON_TOKEN = "test-token-0123456789abcdef";
const KING = "kingtoken-0123456789abcdef";
const OTHER = "othertoken-0123456789abcdef";
const me = { slot: 1 as const, playerId: "p-1", name: "Jahseh7714" };
const center = { x: 0, y: 64, z: 0 };

let store: Store;
let app: ReturnType<typeof buildServer>["app"];
let t = 1_700_000_000_000;
let seq = 0;
const sttCalls: { url: string; model: unknown }[] = [];

const fakeLlm: LlmProvider = { name: "groq", model: "m", complete: async () => "Como usted ordene, mi rey." };

async function boot(): Promise<void> {
  seq = 0;
  sttCalls.length = 0;
  store = new Store(":memory:");
  seedDevVillage(store, center, t);
  ({ app } = buildServer({
    config: {
      BRIDGE_ADDON_TOKEN: ADDON_TOKEN,
      LOG_LEVEL: "silent",
      WEB_TOKENS: `jahseh7714:${KING}, Friend With Space:${OTHER}`,
      GROQ_API_KEY: "gsk-test",
      GROQ_STT_MODEL: "whisper-test",
    },
    store,
    now: () => t,
    ai: new AiRouter([fakeLlm], { timeoutMs: 500, now: () => t, rand: () => 0 }),
    schedule: () => undefined,
    sttFetch: (async (url: string, init: RequestInit) => {
      sttCalls.push({ url, model: (init.body as FormData).get("model") });
      return new Response(JSON.stringify({ text: " hola vasallo " }), { status: 200 });
    }) as unknown as typeof fetch,
  }));
}

const poll = (players: AddonToBridgeBatch["players"], events: unknown[] = []) =>
  app.inject({
    method: "POST",
    url: "/addon/poll",
    headers: { "x-throne-token": ADDON_TOKEN },
    payload: {
      v: PROTOCOL_VERSION,
      serverId: "throne-main",
      seq: seq++,
      ackBridgeSeq: 0,
      sentAtMs: t,
      worldTick: 1,
      isFirstBatch: seq === 1,
      players,
      observations: [],
      villageProbes: [],
      events,
      commandResults: [],
      perf: { avgTickMs: 10, vassalEntities: 0, pendingCommands: 0 },
    },
  });

const inGame = [{ ref: me, pos: { x: 3, y: 64, z: 4 }, dimension: "overworld" as const, viewDir: { x: 0, y: 0, z: 1 }, health: 20 }];
const auth = (token = KING) => ({ authorization: `Bearer ${token}` });
const settle = () => new Promise((r) => setTimeout(r, 30));

beforeEach(boot);
afterEach(async () => {
  await app.close();
  store.close();
});

describe("web tokens", () => {
  it("parses gamertags with spaces and rejects weak tokens", () => {
    expect(parseWebTokens("a:aaaaaaaaaaaaaaaa, Two Words:bbbbbbbbbbbbbbbb")).toEqual([
      { name: "a", token: "aaaaaaaaaaaaaaaa" },
      { name: "Two Words", token: "bbbbbbbbbbbbbbbb" },
    ]);
    expect(() => parseWebTokens("a:short")).toThrow();
    expect(parseWebTokens("")).toEqual([]);
  });

  it("authenticates by exact token", () => {
    const tokens = parseWebTokens(`a:${KING}`);
    expect(authenticate(tokens, KING)).toEqual({ name: "a" });
    expect(authenticate(tokens, KING + "x")).toBeNull();
    expect(authenticate(tokens, undefined)).toBeNull();
  });
});

describe("/api", () => {
  it("is locked without a valid token", async () => {
    expect((await app.inject({ method: "GET", url: "/api/state" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/state", headers: auth("nope-nope-nope-nope-nope") })).statusCode).toBe(401);
  });

  it("serves the village and vassals without leaking hidden stats", async () => {
    const r = await app.inject({ method: "GET", url: "/api/state", headers: auth() });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.villages[0]).toMatchObject({ id: "v-001", name: "Aldea Semilla", status: "independent" });
    expect(body.vassals).toHaveLength(120);
    expect(body.vassals[0]).toMatchObject({ role: "civilian", emotion: "calm", loyalty: 0 });
    expect(body.vassals[0].voice.voiceId).toMatch(/^es-/);
    expect(r.body).not.toMatch(/fear|rancor|fatigue/);
    expect(body.ai).toEqual({ ai: "ok", activeProvider: "groq" });
    expect(body.gameOnline).toBe(false);
  });

  it("says who I am and whether I'm in the game", async () => {
    expect((await app.inject({ method: "GET", url: "/api/me", headers: auth() })).json()).toEqual({ name: "jahseh7714", slot: null });
    await poll(inGame);
    expect((await app.inject({ method: "GET", url: "/api/me", headers: auth() })).json()).toEqual({ name: "jahseh7714", slot: 1 });
  });

  it("refuses to talk to a vassal until the king is in the game", async () => {
    const r = await app.inject({ method: "POST", url: "/api/say", headers: auth(), payload: { vassalId: "v-001-0001", text: "hola" } });
    expect(r.statusCode).toBe(409);
  });

  it("delivers a king's message: chronicle, game chat and answer", async () => {
    await poll(inGame);
    const r = await app.inject({ method: "POST", url: "/api/say", headers: auth(), payload: { vassalId: "v-001-0001", text: "¿Cómo va la cosecha?" } });
    expect(r.json()).toEqual({ ok: true });
    await settle();

    const lines = (await app.inject({ method: "GET", url: "/api/history", headers: auth() })).json().lines;
    expect(lines.map((l: { kind: string }) => l.kind)).toEqual(["king", "vassal"]);
    expect(lines[0]).toMatchObject({ playerSlot: 1, playerName: "jahseh7714", text: "¿Cómo va la cosecha?" });
    expect(lines[1]).toMatchObject({ vassalId: "v-001-0001", text: "Como usted ordene, mi rey.", provider: "groq" });
    expect(lines[1].voice.voiceId).toMatch(/^es-/);

    const cmds = (await poll(inGame)).json().commands;
    expect(cmds.find((c: { type: string }) => c.type === "show_text")).toMatchObject({ vassalId: "v-001-0001", text: "Como usted ordene, mi rey." });
  });

  it("validates input and rate-limits", async () => {
    await poll(inGame);
    const bad = await app.inject({ method: "POST", url: "/api/say", headers: auth(), payload: { vassalId: "v-001-0001", text: "" } });
    expect(bad.statusCode).toBe(400);
    const unknown = await app.inject({ method: "POST", url: "/api/say", headers: auth(), payload: { vassalId: "nobody", text: "hola" } });
    expect(unknown.statusCode).toBe(404);
    t += 2000; // the failed attempts above also count towards the rate limit
    const a = await app.inject({ method: "POST", url: "/api/say", headers: auth(), payload: { vassalId: "v-001-0001", text: "uno" } });
    const b = await app.inject({ method: "POST", url: "/api/say", headers: auth(), payload: { vassalId: "v-001-0002", text: "dos" } });
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(429);
  });

  it("transcribes push-to-talk audio through Whisper", async () => {
    const audio = Buffer.alloc(2000, 1);
    const r = await app.inject({ method: "POST", url: "/api/stt", headers: { ...auth(), "content-type": "audio/webm;codecs=opus" }, payload: audio });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ text: "hola vasallo" });
    expect(sttCalls[0]).toMatchObject({ url: "https://api.groq.com/openai/v1/audio/transcriptions", model: "whisper-test" });

    t += 5000;
    const tiny = await app.inject({ method: "POST", url: "/api/stt", headers: { ...auth(), "content-type": "audio/webm" }, payload: Buffer.alloc(10) });
    expect(tiny.statusCode).toBe(400);
    const anon = await app.inject({ method: "POST", url: "/api/stt", headers: { "content-type": "audio/webm" }, payload: audio });
    expect(anon.statusCode).toBe(401);
  });
});

describe("/ws", () => {
  async function connect(): Promise<{ ws: WebSocket; msgs: WsServerMessage[]; closed: Promise<number> }> {
    if (!app.server.listening) await app.listen({ host: "127.0.0.1", port: 0 });
    const port = (app.server.address() as { port: number }).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const msgs: WsServerMessage[] = [];
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
    const closed = new Promise<number>((res) => ws.on("close", (code) => res(code)));
    await new Promise((res) => ws.on("open", res));
    return { ws, msgs, closed };
  }

  it("rejects a wrong token and closes", async () => {
    const { ws, msgs, closed } = await connect();
    ws.send(JSON.stringify({ type: "auth", token: "wrong-wrong-wrong-wrong" }));
    expect(await closed).toBe(4401);
    expect(msgs.map((m) => m.type)).toEqual(["error"]);
  });

  it("sends hello, state, history and presence, then streams new lines", async () => {
    await poll(inGame);
    const { ws, msgs } = await connect();
    ws.send(JSON.stringify({ type: "auth", token: KING }));
    await settle();
    expect(msgs.map((m) => m.type)).toEqual(["hello", "state", "history", "presence"]);
    expect(msgs[0]).toMatchObject({ type: "hello", me: { name: "jahseh7714", slot: 1 }, serverTtsEnabled: false });
    expect(msgs[3]).toMatchObject({ type: "presence", players: [{ slot: 1, name: "Jahseh7714", pos: { x: 3, y: 64, z: 4 } }] });

    await app.inject({ method: "POST", url: "/api/say", headers: auth(), payload: { vassalId: "v-001-0001", text: "hola" } });
    await settle();
    const lines = msgs.filter((m): m is Extract<WsServerMessage, { type: "line" }> => m.type === "line");
    expect(lines.map((m) => m.line.kind)).toEqual(["king", "vassal"]);
    ws.send(JSON.stringify({ type: "ping" }));
    await settle();
    expect(msgs.at(-1)).toEqual({ type: "pong" });
    ws.close();
  });

  it("moves only the right-clicking king's screen to the vassal", async () => {
    await poll(inGame);
    const a = await connect();
    a.ws.send(JSON.stringify({ type: "auth", token: KING }));
    const b = await connect();
    b.ws.send(JSON.stringify({ type: "auth", token: OTHER }));
    await settle();
    const talk = (id: string, kind: "talk" | "hit") => ({ id, tick: 1, type: "vassal_interacted", vassalId: "v-001-0007", villageId: "v-001", player: me, kind, pos: center });
    await poll(inGame, [talk("e1", "hit")]);
    await poll(inGame, [talk("e2", "talk")]);
    await settle();
    const focus = (m: WsServerMessage[]) => m.filter((x) => x.type === "focus");
    expect(focus(a.msgs)).toEqual([{ type: "focus", vassalId: "v-001-0007", player: "Jahseh7714" }]); // talk only, not hit
    expect(focus(b.msgs)).toEqual([]);
    a.ws.close();
    b.ws.close();
  });

  it("ignores anything that is not /ws", async () => {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const port = (app.server.address() as { port: number }).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/other`);
    await new Promise<void>((res) => ws.on("error", () => res()));
  });
});
