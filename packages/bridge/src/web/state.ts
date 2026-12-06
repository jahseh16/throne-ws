import type { WebPlayer, WebState } from "@throne/shared";
import type { AiRouter } from "../ai/index.js";
import { loyaltyOf } from "../names.js";
import type { LiveState } from "../poll.js";
import { displayName, voiceOf } from "../sim/dialogue.js";
import type { Store } from "../store.js";

/** Game is considered online while the add-on polled within this window. */
const ONLINE_WINDOW_MS = 5_000;

export function buildState(store: Store, live: LiveState, ai: AiRouter, nowMs: number): WebState {
  const villages = store.listVillages();
  const vassals = villages.flatMap((v) =>
    store.listVassals(v.id).map((s) => ({
      id: s.id,
      villageId: s.villageId,
      name: displayName(s),
      role: s.role,
      state: s.state,
      emotion: s.emotion,
      loyalty: loyaltyOf(v.status, s.stats.rancor),
      captain: v.captainId === s.id,
      pos: s.pos,
      voice: voiceOf(s),
    })),
  );
  const { status } = ai.describe();
  return {
    villages: villages.map((v) => ({
      id: v.id,
      name: v.name,
      status: v.status,
      population: v.population,
      center: v.center,
      owners: v.owners.map((o) => o.name),
    })),
    vassals,
    ai: { ai: status.ai, activeProvider: status.activeProvider },
    gameOnline: live.lastPollAtMs !== null && nowMs - live.lastPollAtMs <= ONLINE_WINDOW_MS,
  };
}

export function buildPresence(live: LiveState): WebPlayer[] {
  return live.players.map((p) => ({ slot: p.ref.slot, name: p.ref.name, pos: p.pos, viewDir: p.viewDir, dimension: p.dimension }));
}

/** The in-game slot of a web user, matched by gamertag (case-insensitive). */
/** The Minecraft player id of a web user who is in the game (the vassals follow that player). */
export function playerIdOfUser(live: LiveState, name: string): string | undefined {
  return live.players.find((q) => q.ref.name.toLowerCase() === name.toLowerCase())?.ref.playerId;
}

export function slotOfUser(live: LiveState, name: string): 1 | 2 | null {
  const p = live.players.find((q) => q.ref.name.toLowerCase() === name.toLowerCase());
  return p ? p.ref.slot : null;
}
