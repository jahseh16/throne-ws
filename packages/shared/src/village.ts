import { z } from "zod";
import {
  Dimension,
  EpochMs,
  PlayerRef,
  Stat,
  VassalEmotion,
  VassalId,
  VassalRole,
  VassalState,
  Vec3,
  VillageId,
} from "./primitives.js";

/**
 * L0 = abstract village model. Lives only in the bridge. Costs ~nothing, works even when the
 * village's chunks are unloaded. The uprising is a state machine over this model.
 */

export const VillageStatus = z.enum([
  "independent", // guarded by its leader golem
  "conquered", // surrendered; obeys the two kings
  "uprising", // in open rebellion against the players
]);
export type VillageStatus = z.infer<typeof VillageStatus>;

/** Terror progression (applies to conquered villages; driven by `unrest`). */
export const RebellionStage = z.enum([
  "obedient_fear", // obey, but afraid
  "whispering", // whisper, go silent when a king approaches
  "sabotage", // silent sabotage (torches, doors)
  "uprising", // coordinated hunt
]);
export type RebellionStage = z.infer<typeof RebellionStage>;

export const RoleCounts = z.object({
  civilian: z.number().int().nonnegative(),
  builder: z.number().int().nonnegative(),
  soldier: z.number().int().nonnegative(),
  guard: z.number().int().nonnegative(),
});
export type RoleCounts = z.infer<typeof RoleCounts>;

export const VillageAggregates = z.object({
  fearMean: Stat,
  fatigueMean: Stat,
  rancorMean: Stat,
  /** 0..100 composite that drives RebellionStage thresholds. */
  unrest: Stat,
});
export type VillageAggregates = z.infer<typeof VillageAggregates>;

export const LeaderGolem = z.object({
  alive: z.boolean(),
  /** Minecraft runtime entity id, only valid while the village is materialized. */
  entityId: z.string().optional(),
});
export type LeaderGolem = z.infer<typeof LeaderGolem>;

export const VillageL0 = z.object({
  id: VillageId,
  name: z.string().min(1).max(64),
  center: Vec3,
  dimension: Dimension,
  /** Radius (blocks) used to decide materialization and "in the village" checks. */
  radius: z.number().positive(),

  status: VillageStatus,
  rebellionStage: RebellionStage,
  owners: z.array(PlayerRef).max(2),

  population: z.number().int().nonnegative(),
  roleCounts: RoleCounts,
  aggregates: VillageAggregates,
  leaderGolem: LeaderGolem,
  /** The vassal the kings named Captain: orders given to it reach the whole village. */
  captainId: VassalId.optional(),

  /** True while its entities exist in the world (L1/L2). False = purely abstract (L0). */
  materialized: z.boolean(),
  /** Last time aggregates were advanced; used for lazy catch-up on materialization. */
  lastSimulatedAt: EpochMs,
  conqueredAt: EpochMs.optional(),
});
export type VillageL0 = z.infer<typeof VillageL0>;

/** Compact view the add-on sends so the bridge can decide materialize / dematerialize. */
export const VillageProbe = z.object({
  villageId: VillageId,
  /** Nearest player distance in blocks (any dimension mismatch => Infinity is sent as null). */
  nearestPlayerDistance: z.number().nonnegative().nullable(),
  chunksLoaded: z.boolean(),
  vassalsAlive: z.number().int().nonnegative(),
});
export type VillageProbe = z.infer<typeof VillageProbe>;

/** Spec for creating a vassal entity when a village is materialized. */
export const VassalSpawnSpec = z.object({
  vassalId: VassalId,
  /** Display name (entity name tag). */
  name: z.string().min(1).max(32),
  /** Approximate spot; the add-on snaps y to the ground. */
  pos: Vec3,
  role: VassalRole,
  state: VassalState,
  emotion: VassalEmotion,
  /** 0..100, shown by the `throne:loyalty` entity property. */
  loyalty: z.number().int().min(0).max(100),
  /** Shows the [Capitán] badge on the floating name tag. */
  captain: z.boolean().optional(),
});
export type VassalSpawnSpec = z.infer<typeof VassalSpawnSpec>;
