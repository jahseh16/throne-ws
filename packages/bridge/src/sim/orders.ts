import type { Vassal, VassalOrder, VassalState, VillageL0 } from "@throne/shared";
import type { Store } from "../store.js";

/** A "come here" order ends with the vassals waiting where they arrived after this long. */
export const COME_HERE_MS = 25_000;
const ORDER_TTL_MS = 60_000;
const CHUNK = 300;

const STATE_FOR: Record<VassalOrder, VassalState> = {
  follow: "marching",
  come_here: "marching",
  attack: "fighting",
  stay: "idle",
  free: "idle",
};

export interface OrderDeps {
  store: Store;
  clock: () => number;
  newId: () => string;
  schedule: (ms: number, fn: () => void) => void;
}

export interface OrderResult {
  /** How many vassals received the order. */
  affected: number;
  /** True when the Captain relayed it to the whole village. */
  villageWide: boolean;
}

/**
 * Captain + physical orders.
 *
 * The Captain is stored on the village (`captainId`). An order given to the Captain reaches every conquered vassal of
 * the village; an order given to anybody else only reaches that vassal. The bridge keeps the authoritative `state`;
 * the add-on makes them actually walk / hold / fight (command `vassal_order`).
 */
export class OrderService {
  private seq = 0;
  /** vassalId -> sequence number of the latest order it received (so a delayed "stop" never undoes a newer order). */
  private readonly latest = new Map<string, number>();

  constructor(private readonly deps: OrderDeps) {}

  /** Names `vassalId` Captain of its village (replacing the previous one). False if it is not a conquered village. */
  appoint(serverId: string, vassalId: string): boolean {
    const { store } = this.deps;
    const vassal = store.getVassal(vassalId);
    const village = vassal ? store.getVillage(vassal.villageId) : undefined;
    if (!vassal || !village || village.status !== "conquered") return false;
    const now = this.deps.clock();
    store.tx(() => {
      const previous = village.captainId;
      store.updateVillage(village.id, (v) => ({ ...v, captainId: vassal.id }), now);
      const updates: { vassalId: string; captain: boolean }[] = [{ vassalId: vassal.id, captain: true }];
      if (previous && previous !== vassal.id) updates.push({ vassalId: previous, captain: false });
      this.setProps(serverId, updates, now);
    });
    return true;
  }

  /** Takes the Captain badge away from `vassalId`, if it has it. */
  relieve(serverId: string, vassalId: string): boolean {
    const { store } = this.deps;
    const vassal = store.getVassal(vassalId);
    const village = vassal ? store.getVillage(vassal.villageId) : undefined;
    if (!vassal || !village || village.captainId !== vassal.id) return false;
    const now = this.deps.clock();
    store.tx(() => {
      store.updateVillage(village.id, (v) => ({ ...v, captainId: undefined }), now);
      this.setProps(serverId, [{ vassalId: vassal.id, captain: false }], now);
    });
    return true;
  }

  /** `vassal` was addressed by a king. Returns what actually moved (or null if the village does not obey). */
  issue(serverId: string, vassal: Vassal, village: VillageL0, order: VassalOrder, playerId: string): OrderResult | null {
    const { store } = this.deps;
    if (village.status !== "conquered") return null;
    const villageWide = village.captainId === vassal.id;
    const targets = (villageWide ? store.listVassals(village.id) : [vassal]).filter((v) => v.state !== "kneeling");
    if (targets.length === 0) return null;

    const now = this.deps.clock();
    const seq = ++this.seq;
    store.tx(() => {
      for (const v of targets) {
        this.latest.set(v.id, seq);
        store.putVassal({ ...v, state: STATE_FOR[order] }, now);
      }
      this.enqueue(serverId, order, targets, playerId, now);
    });
    if (this.latest.size > 2000) this.latest.clear();

    if (order === "come_here") {
      this.deps.schedule(COME_HERE_MS, () => this.settle(serverId, targets.map((t) => t.id), seq, playerId));
    }
    return { affected: targets.length, villageWide };
  }

  /** After "come here": whoever still follows that order stops and waits where it stands. */
  private settle(serverId: string, ids: string[], seq: number, playerId: string): void {
    const { store } = this.deps;
    const now = this.deps.clock();
    store.tx(() => {
      const still: Vassal[] = [];
      for (const id of ids) {
        const v = store.getVassal(id);
        if (v && this.latest.get(id) === seq && v.state === "marching") still.push(v);
      }
      if (still.length === 0) return;
      for (const v of still) store.putVassal({ ...v, state: "idle" }, now);
      this.enqueue(serverId, "stay", still, playerId, now);
    });
  }

  private enqueue(serverId: string, order: VassalOrder, targets: Vassal[], playerId: string, now: number): void {
    for (let i = 0; i < targets.length; i += CHUNK) {
      this.deps.store.enqueueCommand(
        serverId,
        {
          id: this.deps.newId(),
          type: "vassal_order",
          ttlMs: ORDER_TTL_MS,
          issuedAtMs: now,
          order,
          vassalIds: targets.slice(i, i + CHUNK).map((t) => t.id),
          playerId,
        },
        now,
      );
    }
  }

  private setProps(serverId: string, updates: { vassalId: string; captain: boolean }[], now: number): void {
    this.deps.store.enqueueCommand(
      serverId,
      { id: this.deps.newId(), type: "set_vassal_props", ttlMs: ORDER_TTL_MS, issuedAtMs: now, updates },
      now,
    );
  }
}
