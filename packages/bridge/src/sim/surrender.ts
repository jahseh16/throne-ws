import type { GolemLeaderKilledEvent, SurrenderVillageCommand, VillageId } from "@throne/shared";
import type { Store } from "../store.js";
import { buildMaterializeCommand } from "./materialize.js";

export interface SimDeps {
  store: Store;
  serverId: string;
  nowMs: number;
  /** Wall clock for deferred work (`nowMs` is the time of the batch being processed). */
  clock: () => number;
  newId: () => string;
  /** Runs `fn` after `ms` (injected so tests can run it by hand). */
  schedule: (ms: number, fn: () => void) => void;
  /** true: one king is enough to conquer; false: both must be present. */
  allowSolo: boolean;
}

export type SurrenderOutcome =
  | { surrendered: true; command: SurrenderVillageCommand }
  | { surrendered: false; reason: "unknown_village" | "not_independent" | "both_players_required" };

/** How long vassals stay on their knees before the bridge tells them to stand. */
export const KNEEL_MS = 8_000;
/** If the conquest fails, the leader is put back after this long. */
export const LEADER_RESPAWN_MS = 10_000;
const FEAR_ON_SURRENDER = 20;
const PROPS_CHUNK = 150;

const clamp100 = (n: number): number => Math.max(0, Math.min(100, n));

/**
 * The village leader died. The village yields only if BOTH players were inside it at that moment
 * (with DEV_ALLOW_SOLO_SURRENDER=false both players must be present; by default one is enough).
 *
 * On success the bridge enqueues, in order:
 *   1. surrender_village   – kneel the vassals that already exist, record owners, show the title;
 *   2. materialize_village – idempotent repair: spawns any vassal missing from the world (kneeling).
 * and, `KNEEL_MS` later, a set_vassal_props that makes everybody stand up.
 */
export function handleGolemLeaderKilled(deps: SimDeps, ev: GolemLeaderKilledEvent): SurrenderOutcome {
  const { store, serverId, nowMs, newId } = deps;
  const village = store.getVillage(ev.villageId);
  if (!village) return { surrendered: false, reason: "unknown_village" };
  if (village.status !== "independent") return { surrendered: false, reason: "not_independent" };

  // Who becomes king: whoever was near the leader when it fell. If it died to a skeleton, a fall or lava,
  // the players who had hurt it count; with nobody around the leader simply comes back.
  const claimants = ev.playersPresent.length > 0 ? ev.playersPresent : ev.killers;
  const slots = new Set(claimants.map((p) => p.slot));
  const enough = deps.allowSolo ? slots.size >= 1 : slots.has(1) && slots.has(2);
  if (!enough) {
    store.enqueueCommand(
      serverId,
      {
        id: newId(),
        type: "show_text",
        ttlMs: 30_000,
        issuedAtMs: nowMs,
        text: claimants.length === 0
          ? "§eEl guardián cayó sin que ningún rey estuviera cerca. Un nuevo guardián ocupará su lugar."
          : "§cEl guardián cae, pero la aldea no se rinde: los dos reyes deben estar presentes.",
      },
      nowMs,
    );
    // The leader is gone for nothing: bring a new one back so the attempt can be repeated.
    deps.schedule(LEADER_RESPAWN_MS, () => respawnLeader(deps, ev.villageId));
    return { surrendered: false, reason: "both_players_required" };
  }

  const conquered = store.updateVillage(
    village.id,
    (v) => ({
      ...v,
      status: "conquered",
      rebellionStage: "obedient_fear",
      owners: claimants,
      leaderGolem: { alive: false },
      conqueredAt: nowMs,
      aggregates: { ...v.aggregates, fearMean: clamp100(v.aggregates.fearMean + FEAR_ON_SURRENDER) },
    }),
    nowMs,
  )!;

  for (const v of store.listVassals(village.id)) {
    store.putVassal(
      { ...v, state: "kneeling", emotion: "afraid", stats: { ...v.stats, fear: clamp100(v.stats.fear + FEAR_ON_SURRENDER) } },
      nowMs,
    );
  }

  const command: SurrenderVillageCommand = {
    id: newId(),
    type: "surrender_village",
    ttlMs: 60_000,
    issuedAtMs: nowMs,
    villageId: village.id,
    owners: claimants,
  };
  store.enqueueCommand(serverId, command, nowMs);
  store.enqueueCommand(serverId, buildMaterializeCommand(store, conquered, nowMs, newId), nowMs);

  deps.schedule(KNEEL_MS, () => standUp(deps, village.id));
  return { surrendered: true, command };
}

function respawnLeader(deps: SimDeps, villageId: VillageId): void {
  const now = deps.clock();
  deps.store.tx(() => {
    const village = deps.store.getVillage(villageId);
    if (!village || village.status !== "independent") return;
    deps.store.enqueueCommand(deps.serverId, buildMaterializeCommand(deps.store, village, now, deps.newId), now);
  });
}

/** Kneeling -> idle for the whole village, as one batched set_vassal_props. */
export function standUp(deps: SimDeps, villageId: VillageId): void {
  const now = deps.clock();
  deps.store.tx(() => {
    const updates: { vassalId: string; state: "idle" }[] = [];
    for (const v of deps.store.listVassals(villageId)) {
      if (v.state !== "kneeling") continue;
      deps.store.putVassal({ ...v, state: "idle" }, now);
      updates.push({ vassalId: v.id, state: "idle" });
    }
    for (let i = 0; i < updates.length; i += PROPS_CHUNK) {
      deps.store.enqueueCommand(
        deps.serverId,
        {
          id: deps.newId(),
          type: "set_vassal_props",
          ttlMs: 60_000,
          issuedAtMs: now,
          updates: updates.slice(i, i + PROPS_CHUNK),
        },
        now,
      );
    }
  });
}
