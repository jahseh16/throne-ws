import { system, world } from "@minecraft/server";
import { LEADER_TAG, allVassals, villageOf } from "./vassals.js";

/**
 * Debug helpers, run with `/scriptevent throne:<name>` (needs operator).
 *   throne:kill_leader   kills every village leader (same path as defeating it in combat)
 *   throne:status        prints how many vassals / leaders are loaded
 */
export function registerDevCommands(): void {
  system.afterEvents.scriptEventReceive.subscribe((ev) => {
    if (!ev.id.startsWith("throne:")) return;
    const reply = (m: string): void => {
      if (ev.sourceEntity && "sendMessage" in ev.sourceEntity) (ev.sourceEntity as { sendMessage(m: string): void }).sendMessage(m);
      else world.sendMessage(m);
    };
    switch (ev.id) {
      case "throne:kill_leader": {
        let n = 0;
        for (const d of ["overworld", "nether", "the_end"] as const) {
          for (const g of world.getDimension(d).getEntities({ type: "minecraft:iron_golem", tags: [LEADER_TAG] })) {
            g.kill();
            n++;
          }
        }
        reply(`§e[throne]§r ${n} líder(es) eliminados`);
        break;
      }
      case "throne:status": {
        const v = allVassals();
        const villages = new Set(v.map(villageOf));
        reply(`§e[throne]§r ${v.length} vasallos cargados en ${villages.size} aldea(s)`);
        break;
      }
      default:
        reply(`§e[throne]§r comando desconocido: ${ev.id}`);
    }
  });
}
