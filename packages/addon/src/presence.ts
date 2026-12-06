import type { World } from "@minecraft/server";
import type { EventInput } from "./bridge.js";
import { playerRef, slotOf } from "./players.js";

/** player_joined / player_left presence events. */
export function registerPresence(world: World, emit: (e: EventInput) => void): void {
  world.afterEvents.playerSpawn.subscribe((ev) => {
    if (!ev.initialSpawn) return;
    const ref = playerRef(ev.player);
    if (ref) emit({ type: "player_joined", player: ref });
  });
  world.beforeEvents.playerLeave.subscribe((ev) => {
    const slot = slotOf(ev.player.id);
    if (slot) emit({ type: "player_left", player: { slot, playerId: ev.player.id, name: ev.player.name } });
  });
}
