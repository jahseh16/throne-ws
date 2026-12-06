import { z } from "zod";
import {
  Dimension,
  PlayerRef,
  UtteranceId,
  VassalEmotion,
  VassalId,
  VassalRole,
  VassalState,
  Vec3,
  VillageId,
} from "./primitives.js";
import { VassalSpawnSpec } from "./village.js";

// ===========================================================================
// Add-on -> Bridge: events (things that happened in the world)
// ===========================================================================

const EventBase = z.object({
  /** Unique per event; the bridge dedupes by this id so retries are safe. */
  id: z.string().min(1).max(64),
  /** Minecraft `system.currentTick` when it happened. */
  tick: z.number().int().nonnegative(),
});

/**
 * The village leader (Iron Golem) died. The bridge decides whether the village surrenders
 * (requires both players near) and answers with a `surrender_village` command.
 */
export const GolemLeaderKilledEvent = EventBase.extend({
  type: z.literal("golem_leader_killed"),
  villageId: VillageId,
  golemEntityId: z.string(),
  pos: Vec3,
  dimension: Dimension,
  /** Players credited with the kill (damage within a window). */
  killers: z.array(PlayerRef).max(2),
  /** Players within the village radius at the moment of death. */
  playersPresent: z.array(PlayerRef).max(2),
});
export type GolemLeaderKilledEvent = z.infer<typeof GolemLeaderKilledEvent>;

export const VassalKilledCause = z.enum([
  "player", // executed / hit by a king
  "raider", // killed by pillagers
  "golem",
  "environment",
  "other",
]);
export type VassalKilledCause = z.infer<typeof VassalKilledCause>;

export const VassalKilledEvent = EventBase.extend({
  type: z.literal("vassal_killed"),
  vassalId: VassalId,
  villageId: VillageId,
  cause: VassalKilledCause,
  killer: PlayerRef.optional(),
  pos: Vec3,
  /** Vassals that could see it happen; execution in front of others raises their trauma. */
  witnessIds: z.array(VassalId).max(64),
  /** True if the kill happened while the vassal was assigned to a dangerous task (e.g. sent at raiders). */
  sentToDeath: z.boolean(),
});
export type VassalKilledEvent = z.infer<typeof VassalKilledEvent>;

/** A player released push-to-talk; the add-on resolves who they are facing. */
export const PttTargetsEvent = EventBase.extend({
  type: z.literal("ptt_targets"),
  utteranceId: UtteranceId,
  speaker: PlayerRef,
  speakerPos: Vec3,
  viewDir: Vec3,
  /** Vassals in the view cone, nearest first (capped). */
  targetIds: z.array(VassalId).max(16),
});
export type PttTargetsEvent = z.infer<typeof PttTargetsEvent>;

export const PlayerJoinedEvent = EventBase.extend({
  type: z.literal("player_joined"),
  player: PlayerRef,
});
export const PlayerLeftEvent = EventBase.extend({
  type: z.literal("player_left"),
  player: PlayerRef,
});

export const VillageMaterializationEvent = EventBase.extend({
  type: z.enum(["village_materialized", "village_dematerialized"]),
  villageId: VillageId,
  vassalCount: z.number().int().nonnegative(),
});
export type VillageMaterializationEvent = z.infer<typeof VillageMaterializationEvent>;

export const RaidEndedEvent = EventBase.extend({
  type: z.literal("raid_ended"),
  raidId: z.string().min(1).max(64),
  villageId: VillageId,
  result: z.enum(["repelled", "village_hurt", "aborted"]),
  vassalsLost: z.number().int().nonnegative(),
});
export type RaidEndedEvent = z.infer<typeof RaidEndedEvent>;

/** A player talked to (right-click) or hit a materialized vassal. The bridge answers with `show_text`. */
export const VassalInteractedEvent = EventBase.extend({
  type: z.literal("vassal_interacted"),
  vassalId: VassalId,
  villageId: VillageId,
  player: PlayerRef,
  kind: z.enum(["talk", "hit"]),
  pos: Vec3,
});
export type VassalInteractedEvent = z.infer<typeof VassalInteractedEvent>;

export const AddonEvent = z.discriminatedUnion("type", [
  GolemLeaderKilledEvent,
  VassalKilledEvent,
  PttTargetsEvent,
  VassalInteractedEvent,
  PlayerJoinedEvent,
  PlayerLeftEvent,
  VillageMaterializationEvent,
  RaidEndedEvent,
]);
export type AddonEvent = z.infer<typeof AddonEvent>;

// ===========================================================================
// Bridge -> Add-on: commands (things the world must do)
//
// Commands are idempotent and carry an expiry; the add-on reports a CommandResult for each.
// ===========================================================================

const CommandBase = z.object({
  id: z.string().min(1).max(64),
  /** Drop the command if older than this when it arrives (stale orders are harmful). */
  ttlMs: z.number().int().positive().max(600_000),
  issuedAtMs: z.number().int().nonnegative(),
});

/** The village yields: all its vassals kneel and become owned by the two players. */
export const SurrenderVillageCommand = CommandBase.extend({
  type: z.literal("surrender_village"),
  villageId: VillageId,
  owners: z.array(PlayerRef).min(1).max(2),
});
export type SurrenderVillageCommand = z.infer<typeof SurrenderVillageCommand>;

/**
 * Idempotent: vassals that already exist are updated in place, missing ones are spawned.
 * Result `ok:true` means the batch was accepted; the add-on then emits `village_materialized`.
 */
export const MaterializeVillageCommand = CommandBase.extend({
  type: z.literal("materialize_village"),
  villageId: VillageId,
  villageName: z.string().min(1).max(64),
  center: Vec3,
  /** Blocks; "inside the village" for the surrender check. */
  radius: z.number().positive(),
  dimension: Dimension,
  /** Present while the village is independent: the Iron Golem leader to (re)spawn. */
  leader: z.object({ pos: Vec3, name: z.string().min(1).max(48) }).optional(),
  /** Players who own the village (empty while independent). */
  owners: z.array(PlayerRef).max(2),
  vassals: z.array(VassalSpawnSpec).max(300),
});
export type MaterializeVillageCommand = z.infer<typeof MaterializeVillageCommand>;

export const DematerializeVillageCommand = CommandBase.extend({
  type: z.literal("dematerialize_village"),
  villageId: VillageId,
});
export type DematerializeVillageCommand = z.infer<typeof DematerializeVillageCommand>;

/** Batched property updates (`property:role|state|emotion`). Partial: only provided fields change. */
export const SetVassalPropsCommand = CommandBase.extend({
  type: z.literal("set_vassal_props"),
  updates: z
    .array(
      z.object({
        vassalId: VassalId,
        role: VassalRole.optional(),
        state: VassalState.optional(),
        emotion: VassalEmotion.optional(),
        loyalty: z.number().int().min(0).max(100).optional(),
        captain: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(200),
});
export type SetVassalPropsCommand = z.infer<typeof SetVassalPropsCommand>;

export const OrderMoveCommand = CommandBase.extend({
  type: z.literal("order_move"),
  vassalIds: z.array(VassalId).min(1).max(100),
  target: Vec3,
  formation: z.enum(["none", "line", "column", "circle"]).default("none"),
});
export type OrderMoveCommand = z.infer<typeof OrderMoveCommand>;

/**
 * A king's order, carried out physically by the vassals (they walk / fight / hold position in the world).
 *  - follow: keep following the king until told otherwise;
 *  - come_here: walk to the king, then wait there;
 *  - stay: hold position;
 *  - attack: follow the king and fight nearby hostile mobs;
 *  - free: back to their normal life (wandering).
 */
export const VASSAL_ORDERS = ["follow", "come_here", "stay", "attack", "free"] as const;
export const VassalOrder = z.enum(VASSAL_ORDERS);
export type VassalOrder = z.infer<typeof VassalOrder>;

export const VassalOrderCommand = CommandBase.extend({
  type: z.literal("vassal_order"),
  order: VassalOrder,
  vassalIds: z.array(VassalId).min(1).max(300),
  /** Minecraft id of the king giving the order (the one they follow). */
  playerId: z.string().min(1).max(64),
});
export type VassalOrderCommand = z.infer<typeof VassalOrderCommand>;

/** Fallback / debug text (chat/actionbar). Real speech is delivered by the web client. */
export const ShowTextCommand = CommandBase.extend({
  type: z.literal("show_text"),
  vassalId: VassalId.optional(),
  text: z.string().min(1).max(200),
});
export type ShowTextCommand = z.infer<typeof ShowTextCommand>;

export const StartRaidCommand = CommandBase.extend({
  type: z.literal("start_raid"),
  raidId: z.string().min(1).max(64),
  villageId: VillageId,
  raiderCount: z.number().int().min(1).max(60),
});
export type StartRaidCommand = z.infer<typeof StartRaidCommand>;

/** Silent sabotage stage (e.g. extinguish torches at night, open doors to raiders). */
export const SabotageCommand = CommandBase.extend({
  type: z.literal("sabotage"),
  vassalId: VassalId,
  action: z.enum(["extinguish_torch", "open_door"]),
  /** Optional; if omitted the add-on picks the nearest valid block. */
  target: Vec3.optional(),
});
export type SabotageCommand = z.infer<typeof SabotageCommand>;

export const BridgeCommand = z.discriminatedUnion("type", [
  SurrenderVillageCommand,
  MaterializeVillageCommand,
  DematerializeVillageCommand,
  SetVassalPropsCommand,
  OrderMoveCommand,
  VassalOrderCommand,
  ShowTextCommand,
  StartRaidCommand,
  SabotageCommand,
]);
export type BridgeCommand = z.infer<typeof BridgeCommand>;

export const CommandResult = z.object({
  commandId: z.string().min(1).max(64),
  ok: z.boolean(),
  /** "expired" | "unknown_village" | "chunks_unloaded" | free text. */
  error: z.string().max(200).optional(),
});
export type CommandResult = z.infer<typeof CommandResult>;
