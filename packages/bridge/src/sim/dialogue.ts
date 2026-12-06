import type { ChatLine, PlayerRef, Vassal, Vec3, VillageL0, VoiceProfile } from "@throne/shared";
import type { Situation } from "../ai/types.js";
import { parseIntent } from "./intent.js";
import type { OrderService } from "./orders.js";
import type { AiRouter } from "../ai/index.js";
import type { Hub } from "../ai/hub.js";
import { nameFor, voiceFor } from "../names.js";
import type { Store } from "../store.js";

const MIN_GAP_MS = 1_500;
const MAX_INFLIGHT = 6;

export interface DialogueDeps {
  store: Store;
  router: AiRouter;
  hub: Hub;
  clock: () => number;
  newId: () => string;
  orders: OrderService;
  log: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void };
}

export function displayName(v: Vassal): string {
  return v.lod === 2 ? v.personality.displayName : nameFor(v.id);
}

export function voiceOf(v: Vassal): VoiceProfile {
  return voiceFor(v.id, displayName(v), v.role);
}

/**
 * Turns interactions into vassal lines. Two entry points:
 *  - `handle`: a `vassal_interacted` event from the game (right-click / hit);
 *  - `converse`: a king typed or spoke to a vassal from the web client.
 * Every line goes to the game chat (`show_text`), to the persistent chronicle and to the web clients (hub).
 * Runs after the poll response is built (LLM calls are slow). Never throws.
 */
export class DialogueService {
  private readonly lastAt = new Map<string, number>();
  private inflight = 0;
  last: { provider: string; atMs: number } | null = null;

  constructor(private readonly deps: DialogueDeps) {}

  handle(serverId: string, ev: { vassalId: string; player: PlayerRef; kind: "talk" | "hit"; pos: Vec3 }): void {
    if (!this.admit(`${ev.player.playerId}:${ev.vassalId}`)) return;
    const found = this.lookup(ev.vassalId);
    if (!found) return;
    void this.reply(serverId, found.vassal, found.village, { kind: ev.kind, speakerSlot: ev.player.slot }, ev.pos);
  }

  /** A king speaks to a vassal from the browser. Returns false if the vassal is unknown or the king is flooding. */
  converse(serverId: string, player: { slot: 1 | 2; name: string; playerId?: string }, vassalId: string, text: string): boolean {
    const found = this.lookup(vassalId);
    if (!found) return false;
    if (!this.admit(`web:${player.slot}:${vassalId}`)) return false;
    this.publishLine({
      atMs: this.deps.clock(),
      kind: "king",
      vassalId,
      vassalName: displayName(found.vassal),
      villageId: found.village.id,
      playerSlot: player.slot,
      playerName: player.name,
      text,
    });
    const situation = this.act(serverId, found, parseIntent(text), player);
    const fresh = this.lookup(vassalId) ?? found; // the Captain badge may have just changed
    void this.reply(serverId, fresh.vassal, fresh.village, { kind: "talk", speakerSlot: player.slot, playerText: text, situation }, fresh.vassal.pos);
    return true;
  }

  /** "Nombrar Capitán" button. Returns false if the vassal is unknown or its village has not surrendered. */
  setCaptain(serverId: string, player: { slot: 1 | 2 | null; name: string }, vassalId: string, on: boolean): boolean {
    const found = this.lookup(vassalId);
    if (!found) return false;
    const ok = on ? this.deps.orders.appoint(serverId, vassalId) : this.deps.orders.relieve(serverId, vassalId);
    if (!ok) return false;
    const name = displayName(found.vassal);
    this.publishLine({
      atMs: this.deps.clock(),
      kind: "system",
      vassalId,
      vassalName: name,
      villageId: found.village.id,
      text: on ? `${name} fue nombrado Capitán de ${found.village.name} por ${player.name}.` : `${name} ya no es Capitán de ${found.village.name}.`,
    });
    if (this.admit(`captain:${vassalId}`)) {
      const fresh = this.lookup(vassalId) ?? found;
      void this.reply(serverId, fresh.vassal, fresh.village, { kind: "talk", speakerSlot: player.slot ?? 1, situation: { type: on ? "appointed" : "relieved" } }, fresh.vassal.pos);
    }
    return true;
  }

  /** Carries out what the king meant (appoint a Captain, give a physical order). Returns how the vassal should answer. */
  private act(
    serverId: string,
    found: { vassal: Vassal; village: VillageL0 },
    intent: ReturnType<typeof parseIntent>,
    player: { slot: 1 | 2; name: string; playerId?: string },
  ): Situation | undefined {
    if (!intent) return undefined;
    const { vassal, village } = found;
    const name = displayName(vassal);
    if (village.status !== "conquered") return { type: "not_conquered" };

    if (intent.kind === "appoint") {
      if (!this.deps.orders.appoint(serverId, vassal.id)) return undefined;
      this.publishLine({
        atMs: this.deps.clock(),
        kind: "system",
        vassalId: vassal.id,
        vassalName: name,
        villageId: village.id,
        text: `${name} fue nombrado Capitán de ${village.name} por ${player.name}.`,
      });
      return { type: "appointed" };
    }
    if (intent.kind === "relieve") {
      if (!this.deps.orders.relieve(serverId, vassal.id)) return undefined;
      this.publishLine({ atMs: this.deps.clock(), kind: "system", vassalId: vassal.id, vassalName: name, villageId: village.id, text: `${name} ya no es Capitán de ${village.name}.` });
      return { type: "relieved" };
    }
    if (!player.playerId) return undefined; // not inside the game: nobody to follow
    const res = this.deps.orders.issue(serverId, vassal, village, intent.order, player.playerId);
    if (!res) return undefined;
    if (res.villageWide) {
      this.publishLine({
        atMs: this.deps.clock(),
        kind: "system",
        vassalId: vassal.id,
        vassalName: name,
        villageId: village.id,
        text: `El Capitán ${name} transmite la orden a ${res.affected} vasallos.`,
      });
    }
    return { type: "order", order: intent.order, villageWide: res.villageWide };
  }

  private lookup(vassalId: string): { vassal: Vassal; village: VillageL0 } | undefined {
    const vassal = this.deps.store.getVassal(vassalId);
    const village = vassal ? this.deps.store.getVillage(vassal.villageId) : undefined;
    return vassal && village ? { vassal, village } : undefined;
  }

  private admit(key: string): boolean {
    const now = this.deps.clock();
    if (now - (this.lastAt.get(key) ?? -Infinity) < MIN_GAP_MS) return false;
    if (this.inflight >= MAX_INFLIGHT) return false;
    this.lastAt.set(key, now);
    if (this.lastAt.size > 500) this.lastAt.clear();
    return true;
  }

  private publishLine(line: Omit<ChatLine, "id">): ChatLine {
    const saved = this.deps.store.appendChat(line);
    this.deps.hub.publish({ type: "line", line: saved });
    return saved;
  }

  private async reply(
    serverId: string,
    vassal: Vassal,
    village: VillageL0,
    req: { kind: "talk" | "hit"; speakerSlot: 1 | 2; playerText?: string; situation?: Situation },
    pos: Vec3,
  ): Promise<void> {
    this.inflight += 1;
    try {
      const name = displayName(vassal);
      const res = await this.deps.router.speak({
        vassalName: name,
        villageName: village.name,
        role: vassal.role,
        emotion: vassal.emotion,
        fear: vassal.stats.fear,
        rancor: vassal.stats.rancor,
        isCaptain: village.captainId === vassal.id,
        ...req,
      });
      const at = this.deps.clock();
      this.last = { provider: res.provider, atMs: at };
      this.deps.store.tx(() =>
        this.deps.store.enqueueCommand(
          serverId,
          { id: this.deps.newId(), type: "show_text", ttlMs: 15_000, issuedAtMs: at, vassalId: vassal.id, text: res.text },
          at,
        ),
      );
      this.publishLine({
        atMs: at,
        kind: "vassal",
        vassalId: vassal.id,
        vassalName: name,
        villageId: village.id,
        text: res.text,
        provider: res.provider,
        pos,
        voice: voiceOf(vassal),
      });
      this.deps.log.info({ vassalId: vassal.id, provider: res.provider, kind: req.kind }, "vassal spoke");
    } catch (err) {
      this.deps.log.warn({ err: String(err) }, "dialogue failed");
    } finally {
      this.inflight -= 1;
    }
  }
}
