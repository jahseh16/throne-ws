import type { BridgeStatus } from "@throne/shared";
import { templateLine } from "./templates.js";
import {
  HttpError,
  type AiDescription,
  type LlmProvider,
  type ProviderHealth,
  type ProviderName,
  type SpeakRequest,
  type SpeakResult,
} from "./types.js";

import { buildSystemPrompt, buildUserPrompt, hasSpainisms } from "./latam.js";

export interface RouterOptions {
  timeoutMs: number;
  now: () => number;
  /** Base cool-down after a failure; doubles per consecutive failure up to `maxCooldownMs`. */
  baseCooldownMs?: number;
  maxCooldownMs?: number;
  rand?: () => number;
  log?: { warn: (o: object, m?: string) => void };
}

interface Breaker {
  failures: number;
  openUntilMs: number;
}

/**
 * Tiered dialogue: Groq -> OpenRouter -> Google AI Studio -> templates (tier 4).
 *
 * Providers without an API key are simply not in `providers` (reported as "no_key"). A failing provider is
 * skipped by a circuit breaker with exponential cool-down, so one dead backend never adds latency to every line.
 * `speak` never throws: the worst case is a template line.
 */
export class AiRouter {
  private readonly breakers = new Map<ProviderName, Breaker>();
  private readonly baseCooldown: number;
  private readonly maxCooldown: number;
  private readonly rand: () => number;

  constructor(
    /** In priority order. */
    private readonly providers: LlmProvider[],
    private readonly opts: RouterOptions,
    private readonly allNames: ProviderName[] = ["groq", "openrouter", "google"],
  ) {
    this.baseCooldown = opts.baseCooldownMs ?? 15_000;
    this.maxCooldown = opts.maxCooldownMs ?? 300_000;
    this.rand = opts.rand ?? Math.random;
  }

  private isOpen(name: ProviderName): boolean {
    return (this.breakers.get(name)?.openUntilMs ?? 0) > this.opts.now();
  }

  private fail(name: ProviderName, err: unknown): void {
    const b = this.breakers.get(name) ?? { failures: 0, openUntilMs: 0 };
    b.failures += 1;
    // 429/5xx/timeouts all mean "stop hammering it for a while"; 401/403/404 (bad key/model) back off the longest.
    const hard = err instanceof HttpError && [401, 403, 404].includes(err.status);
    const cooldown = hard ? this.maxCooldown : Math.min(this.maxCooldown, this.baseCooldown * 2 ** (b.failures - 1));
    b.openUntilMs = this.opts.now() + cooldown;
    this.breakers.set(name, b);
    this.opts.log?.warn({ provider: name, failures: b.failures, cooldownMs: cooldown, err: String(err) }, "ai provider failed");
  }

  describe(): AiDescription {
    const health = {} as Record<ProviderName, ProviderHealth>;
    for (const n of this.allNames) health[n] = "no_key";
    for (const p of this.providers) health[p.name] = this.isOpen(p.name) ? "cooling_down" : "ready";
    const active = this.providers.find((p) => !this.isOpen(p.name));
    const status: BridgeStatus = active
      ? { ai: this.providers[0] === active ? "ok" : "degraded", activeProvider: active.name }
      : { ai: "degraded", activeProvider: "templates" };
    return { status, providers: health };
  }

  status(): BridgeStatus {
    return this.describe().status;
  }

  async speak(req: SpeakRequest): Promise<SpeakResult> {
    const system = buildSystemPrompt(req);
    const user = buildUserPrompt(req);

    for (const p of this.providers) {
      if (this.isOpen(p.name)) continue;
      // A completion in Spain-Spanish is not the provider's fault: retry once, then fall to the next tier.
      for (let attempt = 0; attempt < 2; attempt++) {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), this.opts.timeoutMs);
        try {
          const text = sanitize(await p.complete({ system, user, maxTokens: 100 }, ctl.signal));
          if (!text) throw new Error("empty completion");
          if (hasSpainisms(text)) {
            this.opts.log?.warn({ provider: p.name, text }, "rejected: Spain Spanish");
            continue;
          }
          const b = this.breakers.get(p.name);
          if (b) b.failures = 0;
          return { text, provider: p.name };
        } catch (err) {
          this.fail(p.name, err);
          break;
        } finally {
          clearTimeout(timer);
        }
      }
    }
    return { text: templateLine(req, this.rand), provider: "templates" };
  }
}

/** One line of plain text, no quotes/markdown, capped (it ends up in Minecraft chat). */
export function sanitize(raw: string): string {
  const oneLine = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[*_`#>]/g, "")
    .replace(/§./g, "")
    .replace(/["“”«»]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return oneLine.length > 160 ? `${oneLine.slice(0, 157).trimEnd()}...` : oneLine;
}
