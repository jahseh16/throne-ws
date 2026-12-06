import { world } from "@minecraft/server";
import { emit, onCommand, setVassalCountProvider, startPolling } from "./bridge.js";
import { registerDevCommands } from "./dev.js";
import { registerLeaderEvents } from "./leader.js";
import { registerPresence } from "./presence.js";
import {
  materializeVillage,
  registerVassalEvents,
  setVassalProps,
  showText,
  surrenderVillage,
  vassalCount,
  vassalOrder,
} from "./vassals.js";

/**
 * Throne of Whispers add-on entry point.
 * Phase 1: bridge transport + player presence. Entregable 3: throne:vassal entity, village materialization,
 * surrender (kneel + ownership), vassal interactions -> bridge.
 */

onCommand("materialize_village", materializeVillage);
onCommand("surrender_village", surrenderVillage);
onCommand("set_vassal_props", setVassalProps);
onCommand("show_text", showText);
onCommand("vassal_order", vassalOrder);

registerVassalEvents();
registerLeaderEvents();
registerDevCommands();
setVassalCountProvider(vassalCount);
registerPresence(world, emit);

startPolling();
