import { z } from "zod";
import { Dimension, PlayerSlot, VassalEmotion, VassalId, VassalRole, VassalState, Vec3, VillageId } from "./primitives.js";
import { VillageStatus } from "./village.js";

/**
 * Wire format between the bridge and the browser client (REST under /api, WebSocket on /ws).
 * Deliberately excludes the hidden stats (fear / fatigue / rancor): the players only see what their
 * vassals show on the surface (emotion, loyalty).
 */

export const VoiceProfile = z.object({
  /** edge-tts style voice id, e.g. "es-MX-JorgeNeural". */
  voiceId: z.string(),
  gender: z.enum(["male", "female"]),
  /** Semitones relative to the base voice. */
  pitchSt: z.number(),
  /** 1 = normal speed. */
  rate: z.number(),
});
export type VoiceProfile = z.infer<typeof VoiceProfile>;

export const WebVassal = z.object({
  id: VassalId,
  villageId: VillageId,
  name: z.string(),
  role: VassalRole,
  state: VassalState,
  emotion: VassalEmotion,
  /** 0..100 */
  loyalty: z.number().int().min(0).max(100),
  /** True for the village Captain (orders given to it reach every vassal). */
  captain: z.boolean(),
  pos: Vec3,
  voice: VoiceProfile,
});
export type WebVassal = z.infer<typeof WebVassal>;

export const WebVillage = z.object({
  id: VillageId,
  name: z.string(),
  status: VillageStatus,
  population: z.number().int(),
  center: Vec3,
  /** Gamertags that own the village. */
  owners: z.array(z.string()),
});
export type WebVillage = z.infer<typeof WebVillage>;

export const WebPlayer = z.object({
  slot: PlayerSlot,
  name: z.string(),
  pos: Vec3,
  viewDir: Vec3,
  dimension: Dimension,
});
export type WebPlayer = z.infer<typeof WebPlayer>;

export const WebAi = z.object({
  ai: z.enum(["ok", "degraded", "offline"]),
  activeProvider: z.string().optional(),
});
export type WebAi = z.infer<typeof WebAi>;

export const WebState = z.object({
  villages: z.array(WebVillage),
  vassals: z.array(WebVassal),
  ai: WebAi,
  /** True while the Minecraft add-on is polling the bridge. */
  gameOnline: z.boolean(),
});
export type WebState = z.infer<typeof WebState>;

/** One entry of the village chronicle. */
export const ChatLine = z.object({
  id: z.number().int(),
  atMs: z.number().int(),
  kind: z.enum(["vassal", "king", "system"]),
  vassalId: VassalId.optional(),
  vassalName: z.string().optional(),
  villageId: VillageId.optional(),
  /** For `king` lines: who spoke. */
  playerSlot: PlayerSlot.optional(),
  playerName: z.string().optional(),
  text: z.string(),
  /** Which tier produced a vassal line ("groq" | "openrouter" | "google" | "templates"). */
  provider: z.string().optional(),
  /** Where the vassal stood when it spoke (for 3D audio). */
  pos: Vec3.optional(),
  voice: VoiceProfile.optional(),
});
export type ChatLine = z.infer<typeof ChatLine>;

// ---- WebSocket ----------------------------------------------------------------------------

export const WsClientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("auth"), token: z.string().min(1).max(200) }),
  z.object({ type: z.literal("ping") }),
]);
export type WsClientMessage = z.infer<typeof WsClientMessage>;

export type WsServerMessage =
  | { type: "hello"; protocol: number; me: { name: string; slot: 1 | 2 | null }; serverTtsEnabled: boolean; serverTimeMs: number }
  | { type: "state"; state: WebState }
  | { type: "history"; lines: ChatLine[] }
  | { type: "line"; line: ChatLine }
  /** Live listener data (where the players are) for 3D audio. */
  | { type: "presence"; players: WebPlayer[] }
  /** A king right-clicked this vassal in Minecraft: the web client of THAT player selects it. */
  | { type: "focus"; vassalId: string; player: string }
  | { type: "pong" }
  | { type: "error"; error: string };

// ---- REST bodies ---------------------------------------------------------------------------

export const SayBody = z.object({
  vassalId: VassalId,
  text: z.string().trim().min(1).max(300),
});
export type SayBody = z.infer<typeof SayBody>;

export const CaptainBody = z.object({
  vassalId: VassalId,
  /** true = name Captain, false = relieve. */
  captain: z.boolean(),
});
export type CaptainBody = z.infer<typeof CaptainBody>;

export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
