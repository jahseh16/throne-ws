import { googleAi, openAiCompatible } from "./providers.js";
import { AiRouter } from "./router.js";
import type { LlmProvider } from "./types.js";

export interface AiConfig {
  GROQ_API_KEY: string;
  GROQ_MODEL: string;
  OPENROUTER_API_KEY: string;
  OPENROUTER_MODEL: string;
  GOOGLE_AI_API_KEY: string;
  GOOGLE_AI_MODEL: string;
  AI_TIMEOUT_MS: number;
  PUBLIC_ORIGIN: string;
}

/** Builds the provider chain from the environment. A provider with an empty key is left out entirely. */
export function createAiRouter(
  cfg: AiConfig,
  deps: { now: () => number; log?: { warn: (o: object, m?: string) => void }; fetchFn?: typeof fetch },
): AiRouter {
  const providers: LlmProvider[] = [];
  const key = (k: string): string => k.trim();
  if (key(cfg.GROQ_API_KEY)) {
    providers.push(
      openAiCompatible({
        name: "groq",
        baseUrl: "https://api.groq.com/openai/v1",
        apiKey: key(cfg.GROQ_API_KEY),
        model: cfg.GROQ_MODEL,
        fetchFn: deps.fetchFn,
      }),
    );
  }
  if (key(cfg.OPENROUTER_API_KEY)) {
    providers.push(
      openAiCompatible({
        name: "openrouter",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: key(cfg.OPENROUTER_API_KEY),
        model: cfg.OPENROUTER_MODEL,
        extraHeaders: { "HTTP-Referer": cfg.PUBLIC_ORIGIN, "X-Title": "Throne of Whispers" },
        fetchFn: deps.fetchFn,
      }),
    );
  }
  if (key(cfg.GOOGLE_AI_API_KEY)) {
    providers.push(googleAi({ apiKey: key(cfg.GOOGLE_AI_API_KEY), model: cfg.GOOGLE_AI_MODEL, fetchFn: deps.fetchFn }));
  }
  return new AiRouter(providers, { timeoutMs: cfg.AI_TIMEOUT_MS, now: deps.now, log: deps.log });
}

export { AiRouter } from "./router.js";
export type { AiDescription, SpeakRequest, SpeakResult } from "./types.js";
