import { world } from "@minecraft/server";
import type { Dimension, PlayerRef, Vec3 } from "@throne/shared";

/** What the add-on remembers about each village between restarts (the bridge stays authoritative). */
export interface VillageInfo {
  name: string;
  center: Vec3;
  radius: number;
  dimension: Dimension;
  owners: PlayerRef[];
}

const KEY = "throne:villages";

function load(): Record<string, VillageInfo> {
  try {
    return JSON.parse(String(world.getDynamicProperty(KEY) ?? "{}"));
  } catch {
    return {};
  }
}

export function getVillage(id: string): VillageInfo | undefined {
  return load()[id];
}

export function putVillage(id: string, patch: Partial<VillageInfo> & Pick<VillageInfo, "name">): VillageInfo {
  const all = load();
  const next = { center: { x: 0, y: 64, z: 0 }, radius: 80, dimension: "overworld", owners: [], ...all[id], ...patch } as VillageInfo;
  all[id] = next;
  world.setDynamicProperty(KEY, JSON.stringify(all));
  return next;
}
