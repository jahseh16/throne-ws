import type { VassalEmotion, VassalOrder, VassalRole } from "@throne/shared";
import type { SpeakRequest } from "./types.js";

/**
 * Tier 4: no AI. Latin-American Spanish (usted / ustedes, never vosotros), short and conversational.
 * Always available, so a dead LLM never leaves a vassal mute.
 */

const TALK: Record<VassalEmotion, string[]> = {
  calm: [
    "Todo tranquilo por acá, majestad. La cosecha va bien.",
    "Aquí seguimos trabajando, igual que ayer.",
    "Buen día, mi rey. Nadie se ha quejado hoy.",
    "Con permiso, tengo que terminar esto antes del anochecer.",
  ],
  afraid: [
    "S-sí, mi rey... lo que usted diga.",
    "Por favor, majestad, yo no hice nada.",
    "Le obedecemos, se lo juro. Todos le obedecemos.",
    "Me tiemblan las manos, perdone... debe ser el frío.",
  ],
  exhausted: [
    "Llevamos días sin descansar, majestad...",
    "Aunque sea un ratito de sombra, se lo pido.",
    "Los brazos ya no me responden, pero le sigo echando ganas.",
  ],
  resentful: [
    "Como usted mande, rey. Como siempre.",
    "Por acá hablamos poco últimamente. Es más seguro.",
    "Hay quien todavía se acuerda de cómo era esto antes de ustedes.",
  ],
  defiant: [
    "No me mire así. Ya no me asusta.",
    "Su trono se sostiene sobre nosotros, ¿lo sabe?",
    "Un día esto va a cambiar. Solo digo eso.",
  ],
};

const ROLE_FLAVOR: Record<VassalRole, string[]> = {
  civilian: ["Yo solo soy un aldeano, majestad.", "Mi familia le manda saludos... eso dicen, al menos."],
  builder: ["Los muros van a aguantar, se lo prometo.", "Deme piedra y un poco de tiempo, y le levanto lo que quiera."],
  soldier: ["Mi espada es suya, majestad.", "Estamos listos para cuando usted ordene."],
  guard: ["La aldea está vigilada, majestad.", "Sin que yo lo vea, no entra nadie."],
};

const HIT: Record<"fear" | "rancor" | "calm", string[]> = {
  fear: ["¡No, por favor! ¡Piedad, majestad!", "¡Perdón, perdón! ¡Haré lo que usted pida!", "¡Aaah! ¡No me mate!"],
  rancor: ["Se va a acordar de esto...", "Pegue nomás. Todo se paga algún día.", "Eso no se me va a olvidar, rey."],
  calm: ["¿Por qué, mi rey? ¿Qué hice?", "Ay... como usted ordene."],
};

/** What an obedient vassal answers to an order. The Captain speaks for the whole village. */
const ORDER_SOLO: Record<VassalOrder, string[]> = {
  follow: ["Enseguida, majestad. Voy detrás de usted.", "Usted va adelante, yo lo sigo."],
  come_here: ["Ya voy, mi rey.", "Voy para allá, deme un momento."],
  stay: ["Aquí me quedo, majestad.", "Entendido, no me muevo de aquí."],
  attack: ["¡A sus órdenes! ¡Voy con todo!", "Que se cuiden, majestad. Yo me encargo."],
  free: ["Gracias, majestad. Vuelvo a lo mío.", "Como usted diga, retomo mis labores."],
};

const ORDER_CAPTAIN: Record<VassalOrder, string[]> = {
  follow: ["¡Escuchen todos! Seguimos al rey, ¡en marcha!", "¡Ya oyeron! Todos detrás de su majestad."],
  come_here: ["¡Todos con el rey, ya! ¡Vamos!", "¡Escucharon al rey! ¡Júntense con él!"],
  stay: ["¡Alto, todos! Aquí nos quedamos hasta nueva orden.", "¡Ya oyeron, no se muevan de su sitio!"],
  attack: ["¡A las armas, muchachos! ¡Por el rey!", "¡Ya oyeron! ¡Con todo, no dejen a ninguno!"],
  free: ["Descansen, pueden volver a sus labores.", "Se terminó por ahora. ¡A lo suyo, todos!"],
};

const APPOINTED = [
  "Es un honor, majestad. No le voy a fallar.",
  "¿Capitán yo? Gracias por confiar en mí, mi rey.",
  "Acepto el cargo. Los demás me van a escuchar.",
];

const RELIEVED = ["Entendido, majestad. Vuelvo a las filas.", "Como usted decida. Gracias por la confianza."];

const NOT_CONQUERED = ["Yo no le debo obediencia a nadie... todavía.", "Primero tendrá que ganarse a esta aldea."];

function pick<T>(list: readonly T[], rand: () => number): T {
  return list[Math.min(list.length - 1, Math.floor(rand() * list.length))]!;
}

export function templateLine(req: SpeakRequest, rand: () => number = Math.random): string {
  const s = req.situation;
  if (s?.type === "appointed") return pick(APPOINTED, rand);
  if (s?.type === "relieved") return pick(RELIEVED, rand);
  if (s?.type === "not_conquered") return pick(NOT_CONQUERED, rand);
  if (s?.type === "order") return pick((s.villageWide ? ORDER_CAPTAIN : ORDER_SOLO)[s.order], rand);
  if (req.kind === "hit") {
    const bucket = req.fear >= 50 ? "fear" : req.rancor >= 40 ? "rancor" : "calm";
    return pick(HIT[bucket], rand);
  }
  // 1 in 3 talks use the role flavor so two vassals in the same mood don't sound identical.
  const pool = rand() < 0.33 ? ROLE_FLAVOR[req.role] : TALK[req.emotion];
  return pick(pool, rand);
}
