import type {
  MaterializeVillageCommand,
  PlayerSnapshot,
  VassalSpawnSpec,
  VillageL0,
  Vassal,
} from "@throne/shared";
import { loyaltyOf, nameFor } from "../names.js";
import type { Store } from "../store.js";

/** Never spawn more entities than this per village (the command schema caps it too). */
const MAX_VASSALS = 300;
/** Start materializing when a player is within `radius + MARGIN` blocks of the village center. */
const APPROACH_MARGIN = 48;
/** Don't re-send a materialize command for the same village more often than this. */
const RETRY_AFTER_MS = 20_000;
const COMMAND_TTL_MS = 60_000;

export function specOf(v: Vassal, village: VillageL0): VassalSpawnSpec {
  return {
    vassalId: v.id,
    name: v.lod === 2 ? v.personality.displayName : nameFor(v.id),
    pos: v.pos,
    role: v.role,
    state: v.state,
    emotion: v.emotion,
    loyalty: loyaltyOf(village.status, v.stats.rancor),
    captain: village.captainId === v.id,
  };
}

/** Idempotent "make the world match the database" command for one village. */
export function buildMaterializeCommand(
  store: Store,
  village: VillageL0,
  nowMs: number,
  newId: () => string,
): MaterializeVillageCommand {
  const vassals = store.listVassals(village.id).slice(0, MAX_VASSALS).map((v) => specOf(v, village));
  return {
    id: newId(),
    type: "materialize_village",
    ttlMs: COMMAND_TTL_MS,
    issuedAtMs: nowMs,
    villageId: village.id,
    villageName: village.name,
    center: village.center,
    radius: village.radius,
    dimension: village.dimension,
    leader:
      village.status === "independent" && village.leaderGolem.alive
        ? { pos: village.center, name: `Guardián de ${village.name}` }
        : undefined,
    owners: village.owners,
    vassals,
  };
}

function distXZ(a: { x: number; z: number }, b: { x: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/**
 * L0 -> L1: when a player gets close to a village that only exists in the database, ask the add-on to
 * spawn its entities. `village.materialized` flips to true when the add-on confirms with `village_materialized`.
 */
export function planMaterializations(args: {
  store: Store;
  serverId: string;
  players: PlayerSnapshot[];
  nowMs: number;
  newId: () => string;
  /** villageId -> time of the last attempt (kept by the caller across polls). */
  attempts: Map<string, number>;
}): MaterializeVillageCommand[] {
  const { store, serverId, players, nowMs, newId, attempts } = args;
  if (players.length === 0) return [];
  const out: MaterializeVillageCommand[] = [];
  for (const village of store.listVillages()) {
    if (village.materialized || village.status === "uprising") continue;
    const near = players.some(
      (p) => p.dimension === village.dimension && distXZ(p.pos, village.center) <= village.radius + APPROACH_MARGIN,
    );
    if (!near) continue;
    if (store.hasOpenCommand(serverId, "materialize_village", village.id)) continue;
    if (nowMs - (attempts.get(village.id) ?? -Infinity) < RETRY_AFTER_MS) continue;
    attempts.set(village.id, nowMs);
    const cmd = buildMaterializeCommand(store, village, nowMs, newId);
    store.enqueueCommand(serverId, cmd, nowMs);
    out.push(cmd);
  }
  return out;
}
