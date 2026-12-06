import type { Vassal, VassalRole, VillageL0 } from "@throne/shared";
import type { Store } from "./store.js";

/** Deterministic dev data: one independent village with 120 abstract (L1) vassals. */
export function seedDevVillage(store: Store, center: { x: number; y: number; z: number }, nowMs: number): void {
  if (store.countVillages() > 0) return;

  const roleCounts = { civilian: 80, builder: 20, soldier: 0, guard: 20 };
  const village: VillageL0 = {
    id: "v-001",
    name: "Aldea Semilla",
    center,
    dimension: "overworld",
    radius: 80,
    status: "independent",
    rebellionStage: "obedient_fear",
    owners: [],
    population: 120,
    roleCounts,
    aggregates: { fearMean: 5, fatigueMean: 0, rancorMean: 0, unrest: 0 },
    leaderGolem: { alive: true },
    materialized: false,
    lastSimulatedAt: nowMs,
  };

  store.tx(() => {
    store.putVillage(village, nowMs);
    let n = 0;
    const roles: [VassalRole, number][] = [
      ["civilian", roleCounts.civilian],
      ["builder", roleCounts.builder],
      ["guard", roleCounts.guard],
    ];
    for (const [role, count] of roles) {
      for (let i = 0; i < count; i++, n++) {
        const angle = (n / 120) * Math.PI * 2;
        const ring = 10 + (n % 7) * 6;
        const vassal: Vassal = {
          lod: 1,
          id: `v-001-${String(n + 1).padStart(4, "0")}`,
          villageId: village.id,
          role,
          state: "idle",
          emotion: "calm",
          pos: { x: center.x + Math.cos(angle) * ring, y: center.y, z: center.z + Math.sin(angle) * ring },
          stats: { fear: 5, fatigue: 0, rancor: 0 },
        };
        store.putVassal(vassal, nowMs);
      }
    }
  });
}

export function parseCenter(s: string): { x: number; y: number; z: number } {
  const [x, y, z] = s.split(",").map((p) => Number(p.trim()));
  if (x === undefined || y === undefined || z === undefined || [x, y, z].some((n) => !Number.isFinite(n))) {
    throw new Error(`SEED_VILLAGE_CENTER must be "x,y,z" (got "${s}")`);
  }
  return { x, y, z };
}
