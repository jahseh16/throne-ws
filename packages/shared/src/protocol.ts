import { z } from "zod";
import { VassalObservation } from "./entities.js";
import { AddonEvent, BridgeCommand, CommandResult } from "./events.js";
import { Dimension, EpochMs, PROTOCOL_VERSION, PlayerRef, Vec3 } from "./primitives.js";
import { VillageProbe } from "./village.js";

/** Hard caps, enforced by the schemas so a bug on either side can't flood the other. */
export const LIMITS = {
  maxPlayers: 2,
  maxObservations: 64,
  maxEvents: 128,
  maxCommands: 128,
  maxCommandResults: 128,
  maxVillageProbes: 16,
  minPollAfterMs: 50,
  maxPollAfterMs: 5_000,
} as const;

export const PlayerSnapshot = z.object({
  ref: PlayerRef,
  pos: Vec3,
  dimension: Dimension,
  /** Normalized view direction. */
  viewDir: Vec3,
  health: z.number().min(0).max(20),
});
export type PlayerSnapshot = z.infer<typeof PlayerSnapshot>;

export const AddonPerf = z.object({
  /** Average tick duration (ms) over the last window; > 50 means TPS < 20. */
  avgTickMs: z.number().nonnegative(),
  vassalEntities: z.number().int().nonnegative(),
  /** Commands received but not yet applied. */
  pendingCommands: z.number().int().nonnegative(),
});
export type AddonPerf = z.infer<typeof AddonPerf>;

/**
 * POST /addon/poll  (add-on -> bridge)
 *
 * One request per poll cycle carries *everything*: snapshot, events, command results.
 * The response (BridgeToAddonBatch) carries the commands. Never one HTTP call per event.
 */
export const AddonToBridgeBatch = z.object({
  v: z.literal(PROTOCOL_VERSION),
  serverId: z.string().min(1).max(64),
  /** Monotonic per add-on session; the bridge ignores duplicates / out-of-order seq. */
  seq: z.number().int().nonnegative(),
  /** Highest bridge `seq` the add-on has fully processed. */
  ackBridgeSeq: z.number().int().nonnegative(),
  sentAtMs: EpochMs,
  worldTick: z.number().int().nonnegative(),
  /** True on the first batch after a (re)start so the bridge can resync state. */
  isFirstBatch: z.boolean().default(false),

  players: z.array(PlayerSnapshot).max(LIMITS.maxPlayers),
  observations: z.array(VassalObservation).max(LIMITS.maxObservations),
  villageProbes: z.array(VillageProbe).max(LIMITS.maxVillageProbes),
  events: z.array(AddonEvent).max(LIMITS.maxEvents),
  commandResults: z.array(CommandResult).max(LIMITS.maxCommandResults),
  perf: AddonPerf,
});
export type AddonToBridgeBatch = z.infer<typeof AddonToBridgeBatch>;

export const BridgeStatus = z.object({
  /** ok = tier 1; degraded = fallback provider / templates; offline = no AI at all. */
  ai: z.enum(["ok", "degraded", "offline"]),
  activeProvider: z.enum(["groq", "openrouter", "google", "templates"]).optional(),
});
export type BridgeStatus = z.infer<typeof BridgeStatus>;

/** Response body of POST /addon/poll (bridge -> add-on). */
export const BridgeToAddonBatch = z.object({
  v: z.literal(PROTOCOL_VERSION),
  seq: z.number().int().nonnegative(),
  /** Highest add-on `seq` the bridge has durably processed. Un-acked events are re-sent. */
  ackAddonSeq: z.number().int().nonnegative(),
  serverTimeMs: EpochMs,
  commands: z.array(BridgeCommand).max(LIMITS.maxCommands),
  /** Backpressure hint: how long the add-on should wait before the next poll. */
  pollAfterMs: z.number().int().min(LIMITS.minPollAfterMs).max(LIMITS.maxPollAfterMs),
  /** Ask the add-on to resend a full snapshot (e.g. bridge restarted with empty state). */
  resync: z.boolean().default(false),
  status: BridgeStatus,
});
export type BridgeToAddonBatch = z.infer<typeof BridgeToAddonBatch>;

export const parseAddonBatch = (input: unknown) => AddonToBridgeBatch.safeParse(input);
export const parseBridgeBatch = (input: unknown) => BridgeToAddonBatch.safeParse(input);
