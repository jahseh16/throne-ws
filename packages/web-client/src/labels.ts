import type { VassalEmotion, VassalRole, VassalState } from "@throne/shared";

export const ROLE_LABEL: Record<VassalRole, string> = {
  civilian: "Aldeano",
  builder: "Constructor",
  soldier: "Soldado",
  guard: "Guardia",
};

export const STATE_LABEL: Record<VassalState, string> = {
  idle: "En reposo",
  working: "Trabajando",
  patrolling: "Patrullando",
  marching: "Marchando",
  fighting: "Luchando",
  fleeing: "Huyendo",
  kneeling: "Arrodillado",
  whispering: "Susurrando",
  sabotaging: "Saboteando",
  rebelling: "Rebelde",
};

export const EMOTION_LABEL: Record<VassalEmotion, string> = {
  calm: "Calmado",
  afraid: "Asustado",
  exhausted: "Agotado",
  resentful: "Resentido",
  defiant: "Desafiante",
};

export const VILLAGE_STATUS_LABEL = {
  independent: "Independiente",
  conquered: "Conquistada",
  uprising: "En rebelión",
} as const;

/** Words for the loyalty meter (0..100). */
export function loyaltyLabel(loyalty: number): string {
  if (loyalty >= 80) return "Leal";
  if (loyalty >= 55) return "Obediente";
  if (loyalty >= 30) return "Dudoso";
  if (loyalty > 0) return "Hostil";
  return "Sin lealtad";
}

export function providerLabel(provider: string | undefined): string {
  switch (provider) {
    case "groq":
    case "openrouter":
    case "google":
      return "IA";
    case "templates":
      return "Plantilla";
    default:
      return "";
  }
}

export function aiBadge(ai: { ai: "ok" | "degraded" | "offline"; activeProvider?: string }): { text: string; level: "ok" | "warn" | "off" } {
  const p = ai.activeProvider;
  if (ai.ai === "offline") return { text: "IA sin conexión", level: "off" };
  if (p === "templates") return { text: "Modo plantillas", level: "warn" };
  if (ai.ai === "degraded") return { text: `IA de respaldo · ${p ?? "?"}`, level: "warn" };
  return { text: `IA · ${p ?? "?"}`, level: "ok" };
}

export function timeLabel(atMs: number): string {
  const d = new Date(atMs);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
