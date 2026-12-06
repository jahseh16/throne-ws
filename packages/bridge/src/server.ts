import { randomUUID, timingSafeEqual } from "node:crypto";
import Fastify, { LogController, type FastifyInstance } from "fastify";
import { PROTOCOL_VERSION, parseAddonBatch, type BridgeStatus } from "@throne/shared";
import type { Config } from "./config.js";
import { createAiRouter, type AiConfig, type AiRouter } from "./ai/index.js";
import { newLiveState, processBatch, type LiveState } from "./poll.js";
import { Hub } from "./ai/hub.js";
import { DialogueService } from "./sim/dialogue.js";
import { OrderService } from "./sim/orders.js";
import { parseWebTokens } from "./web/auth.js";
import { edgeSynth, TtsService } from "./web/tts.js";
import { registerApi, type WebDeps } from "./web/routes.js";
import { attachWebSocket } from "./web/ws.js";
import type { Store } from "./store.js";

export interface ServerDeps {
  config: Pick<Config, "BRIDGE_ADDON_TOKEN" | "LOG_LEVEL"> & Partial<Pick<Config, "DEV_ALLOW_SOLO_SURRENDER" | "WEB_TOKENS" | "TTS_ENABLED" | "GROQ_STT_MODEL">> & Partial<AiConfig>;
  store: Store;
  now?: () => number;
  /** Inject a ready-made router (tests). Default: built from the AI_* keys in `config`. */
  ai?: AiRouter;
  schedule?: (ms: number, fn: () => void) => void;
  /** Inject fetch for Groq Whisper (tests). */
  sttFetch?: typeof fetch;
  /** Inject a synthesizer (tests). Default: Edge neural voices when TTS_ENABLED is true. */
  tts?: TtsService;
}

function tokensEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function buildServer(deps: ServerDeps): { app: FastifyInstance & { ai: AiRouter }; live: LiveState } {
  const now = deps.now ?? Date.now;
  const live = newLiveState();
  const startedAt = now();

  const app = Fastify({
    logger: {
      level: deps.config.LOG_LEVEL,
      redact: ["req.headers.authorization", 'req.headers["x-throne-token"]'],
    },
    bodyLimit: 1024 * 1024,
    // /addon/poll runs ~4x/s: skip per-request logs for it (warnings/errors are still logged).
    logController: new LogController({
      disableRequestLogging: (req) => req.url.startsWith("/addon/poll") || req.url === "/healthz",
    }),
  });

  const c = deps.config;
  const ai =
    deps.ai ??
    createAiRouter(
      {
        GROQ_API_KEY: c.GROQ_API_KEY ?? "",
        GROQ_MODEL: c.GROQ_MODEL ?? "qwen/qwen3.8-27b",
        OPENROUTER_API_KEY: c.OPENROUTER_API_KEY ?? "",
        OPENROUTER_MODEL: c.OPENROUTER_MODEL ?? "deepseek/deepseek-chat",
        GOOGLE_AI_API_KEY: c.GOOGLE_AI_API_KEY ?? "",
        GOOGLE_AI_MODEL: c.GOOGLE_AI_MODEL ?? "gemini-2.5-flash",
        AI_TIMEOUT_MS: c.AI_TIMEOUT_MS ?? 4000,
        PUBLIC_ORIGIN: c.PUBLIC_ORIGIN ?? "http://localhost:3001",
      },
      { now, log: { warn: (o, m) => app.log.warn(o, m) } },
    );
  const hub = new Hub();
  const schedule = deps.schedule ?? ((ms: number, fn: () => void) => void setTimeout(fn, ms).unref());
  const orders = new OrderService({ store: deps.store, clock: now, newId: randomUUID, schedule });
  const dialogue = new DialogueService({
    store: deps.store,
    router: ai,
    hub,
    clock: now,
    newId: randomUUID,
    orders,
    log: { info: (o, m) => app.log.info(o, m), warn: (o, m) => app.log.warn(o, m) },
  });
  // Tier ladder: groq -> openrouter -> google -> templates. "degraded" simply means a lower tier is answering.
  const status = (): BridgeStatus => ai.status();

  // ---- health ----------------------------------------------------------
  app.get("/healthz", async () => ({
    ok: true,
    protocol: PROTOCOL_VERSION,
    uptimeMs: now() - startedAt,
    addon: {
      lastPollAgoMs: live.lastPollAtMs === null ? null : now() - live.lastPollAtMs,
      lastAddonSeq: live.lastAddonSeq,
      players: live.players.map((p) => p.ref.name),
      perf: live.perf,
    },
    ai: { ...ai.describe(), lastLine: dialogue.last },
    db: { villages: deps.store.countVillages(), vassals: deps.store.countVassals(), events: deps.store.countEvents() },
    outbox: deps.store.outboxCounts(),
  }));

  // ---- add-on polling (internal network only) ---------------------------
  app.post("/addon/poll", async (req, reply) => {
    const header = req.headers["x-throne-token"];
    const bearer = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : undefined;
    const presented = (Array.isArray(header) ? header[0] : header) ?? bearer;
    if (!presented || !tokensEqual(presented, deps.config.BRIDGE_ADDON_TOKEN)) {
      return reply.code(401).send({ error: "unauthorized" });
    }

    const parsed = parseAddonBatch(req.body);
    if (!parsed.success) {
      req.log.warn({ issues: parsed.error.issues.slice(0, 5) }, "invalid add-on batch");
      return reply.code(400).send({ error: "invalid_batch", issues: parsed.error.issues.slice(0, 10) });
    }

    const out = processBatch(
      {
        store: deps.store,
        now,
        status,
        live,
        dialogue,
        hub,
        schedule: deps.schedule,
        allowSoloSurrender: c.DEV_ALLOW_SOLO_SURRENDER === "true",
        log: { info: (o, m) => req.log.info(o, m), warn: (o, m) => req.log.warn(o, m) },
      },
      parsed.data,
    );
    return out;
  });

  // ---- browser client: REST (/api) + WebSocket (/ws), per-king bearer tokens --------------
  const webDeps: WebDeps = {
    store: deps.store,
    live,
    ai,
    dialogue,
    tokens: parseWebTokens(c.WEB_TOKENS ?? ""),
    tts: deps.tts ?? (c.TTS_ENABLED === true ? new TtsService(edgeSynth, now) : undefined),
    now,
    stt: { apiKey: (c.GROQ_API_KEY ?? "").trim(), model: c.GROQ_STT_MODEL ?? "whisper-large-v3-turbo", fetchFn: deps.sttFetch },
  };
  registerApi(app, webDeps);
  const ws = attachWebSocket(app.server, webDeps, hub);
  app.addHook("onClose", async () => ws.close());

  return { app: Object.assign(app, { ai }), live };
}
