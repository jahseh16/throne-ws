import { system, world, type Entity, type Player } from "@minecraft/server";
import type { PlayerRef, Vec3 } from "@throne/shared";
import { TAG, emit } from "./bridge.js";
import { dimensionName, playerRef } from "./players.js";
import { LEADER_TAG, villageOf } from "./vassals.js";
import { getVillage } from "./villages.js";

/** Players who hurt a leader recently count as its killers. */
const DAMAGE_WINDOW_TICKS = 20 * 60;
const hurtBy = new Map<string, Map<string, { ref: PlayerRef; tick: number }>>();
const lastKnown = new Map<string, { pos: Vec3; dimension: string }>();

function isLeader(e: Entity): boolean {
  try {
    return e.typeId === "minecraft:iron_golem" && e.hasTag(LEADER_TAG);
  } catch {
    return false;
  }
}

function playerCause(src: { damagingEntity?: Entity }): Player | undefined {
  return src.damagingEntity?.typeId === "minecraft:player" ? (src.damagingEntity as Player) : undefined;
}

/**
 * Mobs and the environment (skeletons, zombies, falls, lava...) must not be able to kill a village leader:
 * only the kings may. Whatever damage they deal is healed straight back.
 */
function shield(g: Entity, damage: number, cause: string): void {
  if (cause === "override" || cause === "void" || cause === "suicide") return; // /kill, throne:kill_leader
  try {
    const h = g.getComponent("minecraft:health");
    if (!h || h.currentValue <= 0) return;
    h.setCurrentValue(Math.min(h.effectiveMax, h.currentValue + damage));
  } catch {
    /* entity vanished */
  }
}

export function registerLeaderEvents(): void {
  world.afterEvents.entityHurt.subscribe((ev) => {
    const g = ev.hurtEntity;
    if (!isLeader(g)) return;
    const l = g.location;
    lastKnown.set(g.id, { pos: { x: l.x, y: l.y, z: l.z }, dimension: g.dimension.id });
    const p = playerCause(ev.damageSource);
    if (!p) {
      shield(g, ev.damage, ev.damageSource.cause);
      return;
    }
    const ref = playerRef(p);
    if (!ref) return;
    let m = hurtBy.get(g.id);
    if (!m) hurtBy.set(g.id, (m = new Map()));
    m.set(p.id, { ref, tick: system.currentTick });
  });

  world.afterEvents.entityDie.subscribe((ev) => {
    const g = ev.deadEntity;
    if (!isLeader(g)) return;
    try {
      const villageId = villageOf(g);
      if (!villageId) return;
      const info = getVillage(villageId);
      const fallback = lastKnown.get(g.id);
      let pos: Vec3;
      let dimId: string;
      try {
        const l = g.location;
        pos = { x: l.x, y: l.y, z: l.z };
        dimId = g.dimension.id;
      } catch {
        if (!fallback) throw new Error("leader position unknown");
        pos = fallback.pos;
        dimId = fallback.dimension;
      }

      const now = system.currentTick;
      const killers = new Map<string, PlayerRef>();
      for (const h of hurtBy.get(g.id)?.values() ?? []) if (now - h.tick <= DAMAGE_WINDOW_TICKS) killers.set(h.ref.playerId, h.ref);
      const finisher = playerCause(ev.damageSource);
      const finisherRef = finisher ? playerRef(finisher) : null;
      if (finisherRef) killers.set(finisherRef.playerId, finisherRef);

      const radius = info?.radius ?? 80;
      const present: PlayerRef[] = [];
      for (const p of world.getAllPlayers()) {
        if (p.dimension.id !== dimId) continue;
        const ref = playerRef(p);
        if (ref && Math.hypot(p.location.x - pos.x, p.location.z - pos.z) <= radius) present.push(ref);
      }

      // Died to a mob / fall / lava with nobody inside the radius: the kings who are merely close still claim it.
      if (present.length === 0) {
        const near = world
          .getAllPlayers()
          .filter((p) => p.dimension.id === dimId)
          .map((p) => ({ p, d: Math.hypot(p.location.x - pos.x, p.location.z - pos.z) }))
          .filter((x) => x.d <= radius + 64)
          .sort((a, b) => a.d - b.d);
        for (const { p } of near) {
          const ref = playerRef(p);
          if (ref) present.push(ref);
        }
      }

      emit({
        type: "golem_leader_killed",
        villageId,
        golemEntityId: g.id,
        pos,
        dimension: dimensionName(dimId),
        killers: [...killers.values()].slice(0, 2),
        playersPresent: present.slice(0, 2),
      });
      console.warn(`${TAG} leader of ${villageId} died; present=${present.map((p) => p.slot).join(",")}`);
    } catch (err) {
      console.warn(`${TAG} leader death not reported: ${String(err)}`);
    } finally {
      hurtBy.delete(g.id);
      lastKnown.delete(g.id);
    }
  });
}
