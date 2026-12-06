import { world, type Player } from "@minecraft/server";
import type { Dimension, PlayerRef, PlayerSnapshot } from "@throne/shared";

/** Player slots (1 / 2), stable across reconnects within a world. */
const SLOT_KEY = "throne:player_slots";

function loadSlots(): Record<string, 1 | 2> {
  try {
    return JSON.parse(String(world.getDynamicProperty(SLOT_KEY) ?? "{}"));
  } catch {
    return {};
  }
}

export function slotOf(playerId: string): 1 | 2 | null {
  return loadSlots()[playerId] ?? null;
}

export function slotFor(player: Player): 1 | 2 | null {
  const slots = loadSlots();
  const existing = slots[player.id];
  if (existing) return existing;
  const used = new Set(Object.values(slots));
  const free = ([1, 2] as const).find((s) => !used.has(s));
  if (!free) return null; // a third player is not part of the game
  slots[player.id] = free;
  world.setDynamicProperty(SLOT_KEY, JSON.stringify(slots));
  return free;
}

export function playerRef(player: Player): PlayerRef | null {
  const slot = slotFor(player);
  return slot === null ? null : { slot, playerId: player.id, name: player.name };
}

export function dimensionName(id: string): Dimension {
  const d = id.replace("minecraft:", "");
  return d === "nether" || d === "the_end" ? d : "overworld";
}

export function snapshot(player: Player): PlayerSnapshot | null {
  const ref = playerRef(player);
  if (!ref) return null;
  const health = player.getComponent("minecraft:health")?.currentValue ?? 20;
  const v = player.getViewDirection();
  const l = player.location;
  return {
    ref,
    pos: { x: l.x, y: l.y, z: l.z },
    dimension: dimensionName(player.dimension.id),
    viewDir: { x: v.x, y: v.y, z: v.z },
    health: Math.min(20, Math.max(0, health)),
  };
}
