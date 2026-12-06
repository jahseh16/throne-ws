import { createHash } from "node:crypto";
import type { VoiceProfile } from "@throne/shared";

const NAMES = [
  "Alvar", "Bruno", "Cael", "Dorian", "Elian", "Fermín", "Gael", "Hugo", "Íñigo", "Jairo", "Lope", "Mateo",
  "Nuño", "Orestes", "Pelayo", "Quirce", "Rodrigo", "Servando", "Tadeo", "Ulises", "Valentín", "Wenceslao",
  "Ximeno", "Yago", "Zacarías", "Aldara", "Berta", "Catalina", "Dulce", "Elvira", "Fabiola", "Gala", "Herminia",
  "Inés", "Jimena", "Lucía", "Mencía", "Nerea", "Olalla", "Paloma", "Renata", "Sancha", "Teresa", "Urraca",
  "Violante", "Xiomara", "Yolanda", "Zoraida", "Abril",
] as const;

/** Stable display name for a vassal id (the id is the only input, so it never changes). */
export function nameFor(vassalId: string): string {
  const h = createHash("sha1").update(vassalId).digest();
  return NAMES[h.readUInt16BE(0) % NAMES.length]!;
}

/** Loyalty to the kings, 0..100. Independent villagers owe them nothing. */
export function loyaltyOf(status: "independent" | "conquered" | "uprising", rancor: number): number {
  if (status === "independent") return 0;
  if (status === "uprising") return Math.max(0, Math.round(20 - rancor / 5));
  return Math.max(0, Math.min(100, Math.round(100 - rancor)));
}

const FEMALE = new Set([
  "Aldara", "Berta", "Catalina", "Dulce", "Elvira", "Fabiola", "Gala", "Herminia", "Inés", "Jimena", "Lucía",
  "Mencía", "Nerea", "Olalla", "Paloma", "Renata", "Sancha", "Teresa", "Urraca", "Violante", "Xiomara",
  "Yolanda", "Zoraida", "Abril",
]);

/** Only Latin-American neural voices (Mexico, Peru, Colombia). Never es-ES. */
export const MALE_VOICES = ["es-MX-JorgeNeural", "es-CO-GonzaloNeural", "es-PE-AlexNeural"] as const;
export const FEMALE_VOICES = ["es-MX-DaliaNeural", "es-CO-SalomeNeural", "es-PE-CamilaNeural"] as const;

const LATAM_VOICE = /^es-(MX|PE|CO)-[A-Za-z]+Neural$/;

/**
 * Voice ids already stored in the chronicle (older versions used es-ES / es-AR / es-CL) are mapped to a Latin-American
 * voice of the same gender, so replays and new synthesis never use a Spain voice.
 */
export function latamVoiceId(voiceId: string, gender: "male" | "female"): string {
  if (LATAM_VOICE.test(voiceId)) return voiceId;
  const pool = gender === "female" ? FEMALE_VOICES : MALE_VOICES;
  let h = 0;
  for (const ch of voiceId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return pool[h % pool.length]!;
}

/**
 * Stable voice for a vassal: neural voice by gender, plus pitch / rate variation so two vassals that share
 * a base voice still sound different. Derived only from the id and name, so it never changes.
 */
export function voiceFor(vassalId: string, name: string, role: string): VoiceProfile {
  const h = createHash("sha1").update(`voice:${vassalId}`).digest();
  const gender = FEMALE.has(name) ? "female" : "male";
  const pool = gender === "female" ? FEMALE_VOICES : MALE_VOICES;
  const roleShift = role === "guard" || role === "soldier" ? -1.5 : 0;
  return {
    voiceId: pool[h[0]! % pool.length]!,
    gender,
    pitchSt: Math.round((((h[1]! / 255) * 6 - 3) + roleShift) * 10) / 10,
    rate: Math.round((0.9 + (h[2]! / 255) * 0.2) * 100) / 100,
  };
}
