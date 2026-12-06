import type {
  Vassal,
  VassalEmotion,
  VassalInteractedEvent,
  VassalKilledEvent,
  VillageMaterializationEvent,
} from "@throne/shared";
import { loyaltyOf } from "../names.js";
import type { Store } from "../store.js";

const clamp100 = (n: number): number => Math.max(0, Math.min(100, n));

/** A vassal died: it leaves the village for good. */
export function handleVassalKilled(store: Store, ev: VassalKilledEvent, nowMs: number): void {
  const vassal = store.getVassal(ev.vassalId);
  if (!vassal) return;
  store.deleteVassal(vassal.id);
  store.updateVillage(
    vassal.villageId,
    (v) => ({
      ...v,
      population: Math.max(0, v.population - 1),
      roleCounts: { ...v.roleCounts, [vassal.role]: Math.max(0, v.roleCounts[vassal.role] - 1) },
      captainId: v.captainId === vassal.id ? undefined : v.captainId,
    }),
    nowMs,
  );
}

/** The add-on confirms its entities exist (or no longer do) for a village. */
export function handleMaterialization(store: Store, ev: VillageMaterializationEvent, nowMs: number): void {
  store.updateVillage(ev.villageId, (v) => ({ ...v, materialized: ev.type === "village_materialized" }), nowMs);
}

function emotionFor(v: Vassal, fear: number, rancor: number): VassalEmotion {
  if (rancor >= 70) return "defiant";
  if (fear >= 60) return "afraid";
  if (rancor >= 40) return "resentful";
  return v.emotion;
}

/**
 * Stats react to being hit; talking changes nothing (yet). Returns the updated vassal, if any.
 * Also queues a set_vassal_props if the visible emotion/loyalty changed.
 */
export function applyInteraction(
  store: Store,
  serverId: string,
  ev: VassalInteractedEvent,
  nowMs: number,
  newId: () => string,
): Vassal | undefined {
  const vassal = store.getVassal(ev.vassalId);
  if (!vassal) return undefined;
  if (ev.kind !== "hit") return vassal;

  const stats = { ...vassal.stats, fear: clamp100(vassal.stats.fear + 15), rancor: clamp100(vassal.stats.rancor + 10) };
  const emotion = emotionFor(vassal, stats.fear, stats.rancor);
  const next: Vassal = { ...vassal, stats, emotion };
  store.putVassal(next, nowMs);

  const village = store.getVillage(vassal.villageId);
  const loyalty = loyaltyOf(village?.status ?? "independent", stats.rancor);
  if (emotion !== vassal.emotion || loyalty !== loyaltyOf(village?.status ?? "independent", vassal.stats.rancor)) {
    store.enqueueCommand(
      serverId,
      {
        id: newId(),
        type: "set_vassal_props",
        ttlMs: 30_000,
        issuedAtMs: nowMs,
        updates: [{ vassalId: vassal.id, emotion, loyalty }],
      },
      nowMs,
    );
  }
  return next;
}
