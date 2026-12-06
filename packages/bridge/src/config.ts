import { z } from "zod";

const ConfigSchema = z.object({
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DB_PATH: z.string().default("./data/bridge.sqlite"),
  PUBLIC_ORIGIN: z.string().default("http://localhost:3001"),
  BRIDGE_ADDON_TOKEN: z.string().min(16, "BRIDGE_ADDON_TOKEN must be at least 16 chars"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** Seed a development village on an empty database (center "x,y,z"). */
  SEED_VILLAGE: z.enum(["true", "false"]).default("true"),
  SEED_VILLAGE_CENTER: z.string().default("0,64,0"),

  // ---- AI providers (tier order: groq -> openrouter -> google -> templates). Empty key = provider disabled.
  GROQ_API_KEY: z.string().default(""),
  GROQ_MODEL: z.string().min(1).default("qwen/qwen3.8-27b"),
  OPENROUTER_API_KEY: z.string().default(""),
  OPENROUTER_MODEL: z.string().min(1).default("deepseek/deepseek-chat"),
  GOOGLE_AI_API_KEY: z.string().default(""),
  GOOGLE_AI_MODEL: z.string().min(1).default("gemini-2.5-flash"),
  /** Whisper model on Groq, used to transcribe the web client's push-to-talk audio. */
  TTS_ENABLED: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  GROQ_STT_MODEL: z.string().min(1).default("whisper-large-v3-turbo"),
  /**
   * Who may open the web client: "gamertag:token,gamertag:token" (tokens >= 16 chars). The gamertag must match the
   * in-game name (case-insensitive) so messages are attributed to the right king. Empty = web API disabled.
   */
  WEB_TOKENS: z.string().default(""),
  /** Per-provider budget for one line; past it the next tier answers. */
  AI_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(4000),

  /**
   * DEV ONLY: let a single player conquer a village (normally both kings must be present).
   * Lets one person test the golem -> surrender loop alone.
   */
  DEV_ALLOW_SOLO_SURRENDER: z.enum(["true", "false"]).default("true"),
});

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${msg}`);
  }
  return parsed.data;
}
