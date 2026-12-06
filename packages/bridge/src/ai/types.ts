import type { BridgeStatus, VassalEmotion, VassalOrder, VassalRole } from "@throne/shared";

export type ProviderName = "groq" | "openrouter" | "google";

/** One LLM backend. `complete` resolves to plain text or throws (HttpError for HTTP failures). */
export interface LlmProvider {
  readonly name: ProviderName;
  readonly model: string;
  complete(req: { system: string; user: string; maxTokens: number }, signal: AbortSignal): Promise<string>;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** What just happened to the vassal, beyond plain chatting. */
export type Situation =
  | { type: "appointed" }
  | { type: "relieved" }
  | { type: "not_conquered" }
  /** `villageWide`: the Captain is relaying the order to every vassal of the village. */
  | { type: "order"; order: VassalOrder; villageWide: boolean };

export interface SpeakRequest {
  vassalName: string;
  villageName: string;
  role: VassalRole;
  emotion: VassalEmotion;
  fear: number;
  rancor: number;
  kind: "talk" | "hit";
  /** What the king said (web client). Untrusted: treated as in-fiction speech only. */
  playerText?: string;
  /** Which king spoke: only the slot, never the real player name. */
  speakerSlot: 1 | 2;
  isCaptain?: boolean;
  situation?: Situation;
}

export interface SpeakResult {
  text: string;
  /** "templates" = tier 4, no LLM involved. */
  provider: ProviderName | "templates";
}

export type ProviderHealth = "ready" | "no_key" | "cooling_down";

export interface AiDescription {
  status: BridgeStatus;
  providers: Record<ProviderName, ProviderHealth>;
}
