import { describe, expect, it } from "vitest";
import type { ChatLine } from "@throne/shared";
import { AiRouter } from "../ai/index.js";
import { buildServer } from "../server.js";
import { Store } from "../store.js";
import { TtsService, type Synth } from "./tts.js";

const mp3 = Buffer.alloc(500, 1);
const line = (id: number, over: Partial<ChatLine> = {}): ChatLine => ({
  id,
  atMs: 1,
  kind: "vassal",
  vassalId: "v-001-0001",
  vassalName: "Fermín",
  villageId: "v-001",
  text: "Como usted ordene.",
  voice: { voiceId: "es-MX-JorgeNeural", gender: "male", pitchSt: -2, rate: 0.95 },
  ...over,
});

describe("TtsService", () => {
  it("synthesizes once per line and caches", async () => {
    let calls = 0;
    const tts = new TtsService(async () => (calls++, mp3));
    expect(await tts.forLine(line(1))).toBe(mp3);
    expect(await tts.forLine(line(1))).toBe(mp3);
    expect(calls).toBe(1);
  });

  it("ignores king lines and lines without a voice", async () => {
    const tts = new TtsService(async () => mp3);
    expect(await tts.forLine(line(2, { kind: "king" }))).toBeNull();
    expect(await tts.forLine(line(3, { voice: undefined }))).toBeNull();
  });

  it("returns null (never throws) on failure and pauses after 3 failures in a row", async () => {
    let t = 0;
    let calls = 0;
    let broken = true;
    const synth: Synth = async () => {
      calls++;
      if (broken) throw new Error("no network");
      return mp3;
    };
    const tts = new TtsService(synth, () => t);
    for (let i = 1; i <= 3; i++) expect(await tts.forLine(line(i))).toBeNull();
    expect(tts.available).toBe(false);
    expect(await tts.forLine(line(10))).toBeNull();
    expect(calls).toBe(3); // paused: no more attempts
    broken = false;
    t += 61_000;
    expect(tts.available).toBe(true);
    expect(await tts.forLine(line(11))).toBe(mp3);
  });

  it("treats tiny audio as a failure", async () => {
    const tts = new TtsService(async () => Buffer.alloc(10));
    expect(await tts.forLine(line(4))).toBeNull();
  });
});

describe("GET /api/tts/:id", () => {
  const KING = "kingtoken-0123456789abcdef";
  const boot = (tts: TtsService | undefined) => {
    const store = new Store(":memory:");
    const { app } = buildServer({
      config: { BRIDGE_ADDON_TOKEN: "test-token-0123456789abcdef", LOG_LEVEL: "silent", WEB_TOKENS: `jahseh7714:${KING}` },
      store,
      ai: new AiRouter([], { timeoutMs: 100 }),
      schedule: () => undefined,
      tts,
    });
    return { app, store };
  };
  const h = { authorization: `Bearer ${KING}` };

  it("serves mp3 for a vassal line, 204 for failures, 404 for unknown lines, 401 without a token", async () => {
    const ok = boot(new TtsService(async () => mp3));
    const saved = ok.store.appendChat({ ...line(0), id: undefined } as never);
    const r = await ok.app.inject({ method: "GET", url: `/api/tts/${saved.id}`, headers: h });
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("audio/mpeg");
    expect((await ok.app.inject({ method: "GET", url: "/api/tts/999", headers: h })).statusCode).toBe(404);
    expect((await ok.app.inject({ method: "GET", url: `/api/tts/${saved.id}` })).statusCode).toBe(401);
    await ok.app.close();

    const bad = boot(new TtsService(async () => Promise.reject(new Error("x"))));
    const s2 = bad.store.appendChat({ ...line(0), id: undefined } as never);
    expect((await bad.app.inject({ method: "GET", url: `/api/tts/${s2.id}`, headers: h })).statusCode).toBe(204);
    await bad.app.close();

    const off = boot(undefined);
    const s3 = off.store.appendChat({ ...line(0), id: undefined } as never);
    expect((await off.app.inject({ method: "GET", url: `/api/tts/${s3.id}`, headers: h })).statusCode).toBe(204);
    await off.app.close();
  });
});
