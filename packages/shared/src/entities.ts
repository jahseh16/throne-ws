import { z } from "zod";
import {
  Stat,
  VassalEmotion,
  VassalId,
  VassalRole,
  VassalState,
  Vec3,
  VillageId,
} from "./primitives.js";

/**
 * L1 / L2 = materialized vassals (real `throne:vassal` entities in the world).
 *
 *  - L1: lightweight. Runs only native JSON behaviors. No LLM, no voice.
 *  - L2: the ~5-8 closest to each player (or squad leaders). Adds personality + voice so the
 *        bridge may spend LLM / TTS budget on them.
 *
 * Authority: the bridge (SQLite) owns stats and personality. The add-on only reports
 * observations (position, state) and applies property updates sent by the bridge.
 */

export const VassalStats = z.object({
  fear: Stat,
  fatigue: Stat,
  rancor: Stat,
});
export type VassalStats = z.infer<typeof VassalStats>;

export const VassalPersonality = z.object({
  displayName: z.string().min(1).max(32),
  /** edge-tts style voice id, e.g. "es-MX-JorgeNeural". Resolved by the TtsProvider. */
  voiceId: z.string().min(1).max(64),
  /** Per-vassal prosody variation applied on top of the voice. */
  pitchSt: z.number().min(-12).max(12), // semitones
  rate: z.number().min(0.6).max(1.6), // 1 = normal
  traits: z.array(z.string().min(1).max(32)).max(6),
  /** Compact rolling summary used as LLM memory (keep short). */
  memory: z.string().max(600),
});
export type VassalPersonality = z.infer<typeof VassalPersonality>;

export const VassalL1 = z.object({
  lod: z.literal(1),
  id: VassalId,
  villageId: VillageId,
  role: VassalRole,
  state: VassalState,
  emotion: VassalEmotion,
  pos: Vec3,
  stats: VassalStats,
});
export type VassalL1 = z.infer<typeof VassalL1>;

export const VassalL2 = VassalL1.omit({ lod: true }).extend({
  lod: z.literal(2),
  personality: VassalPersonality,
});
export type VassalL2 = z.infer<typeof VassalL2>;

export const Vassal = z.discriminatedUnion("lod", [VassalL1, VassalL2]);
export type Vassal = z.infer<typeof Vassal>;

/** What the add-on reports each batch for materialized vassals near players (no stats!). */
export const VassalObservation = z.object({
  id: VassalId,
  pos: Vec3,
  role: VassalRole,
  state: VassalState,
  /** Normalized 0..1. */
  health: z.number().min(0).max(1),
});
export type VassalObservation = z.infer<typeof VassalObservation>;
