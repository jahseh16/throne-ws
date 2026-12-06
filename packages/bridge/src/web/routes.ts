import type { FastifyInstance } from "fastify";
import { CaptainBody, MAX_AUDIO_BYTES, SayBody } from "@throne/shared";
import type { AiRouter } from "../ai/index.js";
import type { LiveState } from "../poll.js";
import type { DialogueService } from "../sim/dialogue.js";
import type { Store } from "../store.js";
import { authenticate, bearer, type WebToken } from "./auth.js";
import { buildState, playerIdOfUser, slotOfUser } from "./state.js";
import { transcribe } from "./stt.js";
import type { TtsService } from "./tts.js";

export interface WebDeps {
  store: Store;
  live: LiveState;
  ai: AiRouter;
  dialogue: DialogueService;
  tokens: WebToken[];
  now: () => number;
  /** Neural voices; absent = disabled (clients use the browser voice). */
  tts?: TtsService;
  stt: { apiKey: string; model: string; fetchFn?: typeof fetch };
}

/** Minimum gap between two calls of the same kind from the same king. */
const SAY_GAP_MS = 1_000;
const STT_GAP_MS = 2_000;

/** REST API for the browser client. Everything is behind a per-king bearer token. */
export function registerApi(app: FastifyInstance, deps: WebDeps): void {
  const lastCall = new Map<string, number>();
  const tooSoon = (user: string, kind: string, gapMs: number): boolean => {
    const key = `${user}:${kind}`;
    const now = deps.now();
    if (now - (lastCall.get(key) ?? -Infinity) < gapMs) return true;
    lastCall.set(key, now);
    return false;
  };

  void app.register(async (api) => {
    // Raw audio from MediaRecorder (audio/webm, audio/ogg, audio/mp4...).
    api.addContentTypeParser(/^audio\//, { parseAs: "buffer", bodyLimit: MAX_AUDIO_BYTES }, (_req, body, done) => done(null, body));

    api.decorateRequest("webUser", null);
    api.addHook("preHandler", async (req, reply) => {
      const user = authenticate(deps.tokens, bearer(req.headers.authorization));
      if (!user) return reply.code(401).send({ error: "unauthorized" });
      (req as unknown as { webUser: { name: string } }).webUser = user;
    });
    const who = (req: unknown): { name: string } => (req as { webUser: { name: string } }).webUser;

    api.get("/api/me", async (req) => {
      const u = who(req);
      return { name: u.name, slot: slotOfUser(deps.live, u.name) };
    });

    api.get("/api/state", async () => buildState(deps.store, deps.live, deps.ai, deps.now()));

    api.get("/api/history", async (req) => {
      const limit = Number((req.query as { limit?: string }).limit ?? 100);
      return { lines: deps.store.recentChat(Number.isFinite(limit) ? limit : 100) };
    });

    api.post("/api/say", async (req, reply) => {
      const user = who(req);
      const body = SayBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: "invalid_body" });
      const slot = slotOfUser(deps.live, user.name);
      if (slot === null) return reply.code(409).send({ error: "join_the_game_first" });
      if (tooSoon(user.name, "say", SAY_GAP_MS)) return reply.code(429).send({ error: "slow_down" });
      const ok = deps.dialogue.converse(deps.live.serverId ?? "throne-main", { slot, name: user.name, playerId: playerIdOfUser(deps.live, user.name) }, body.data.vassalId, body.data.text);
      if (!ok) return reply.code(404).send({ error: "unknown_vassal_or_busy" });
      return { ok: true };
    });

    // "Nombrar Capitán" / "Quitar capitán" button.
    api.post("/api/captain", async (req, reply) => {
      const user = who(req);
      const body = CaptainBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: "invalid_body" });
      if (tooSoon(user.name, "captain", SAY_GAP_MS)) return reply.code(429).send({ error: "slow_down" });
      const ok = deps.dialogue.setCaptain(deps.live.serverId ?? "throne-main", { slot: slotOfUser(deps.live, user.name), name: user.name }, body.data.vassalId, body.data.captain);
      if (!ok) return reply.code(409).send({ error: "cannot_change_captain" });
      return { ok: true };
    });

    // Neural voice for one chronicle line. 204 = "use the browser voice instead" (disabled, paused or failed).
    api.get("/api/tts/:id", async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      if (!deps.tts || !Number.isInteger(id)) return reply.code(204).send();
      const line = deps.store.chatLine(id);
      if (!line) return reply.code(404).send({ error: "unknown_line" });
      const audio = await deps.tts.forLine(line);
      if (!audio) return reply.code(204).send();
      return reply.header("content-type", "audio/mpeg").header("cache-control", "private, max-age=3600").send(audio);
    });

    api.post("/api/stt", { bodyLimit: MAX_AUDIO_BYTES }, async (req, reply) => {
      const user = who(req);
      if (!deps.stt.apiKey) return reply.code(503).send({ error: "stt_unavailable" });
      const audio = req.body;
      if (!Buffer.isBuffer(audio) || audio.length < 800) return reply.code(400).send({ error: "no_audio" });
      if (tooSoon(user.name, "stt", STT_GAP_MS)) return reply.code(429).send({ error: "slow_down" });
      try {
        const text = await transcribe(audio, String(req.headers["content-type"] ?? "audio/webm"), {
          apiKey: deps.stt.apiKey,
          model: deps.stt.model,
          fetchFn: deps.stt.fetchFn,
        });
        return { text };
      } catch (err) {
        req.log.warn({ err: String(err) }, "stt failed");
        return reply.code(502).send({ error: "stt_failed" });
      }
    });
  });
}
