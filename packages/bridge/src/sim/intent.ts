import type { VassalOrder } from "@throne/shared";

/**
 * What a king means by a sentence, read with plain rules (no LLM: it must be instant and never invent orders).
 * Spanish only. Text is lowercased and stripped of accents / punctuation first, so the speech-to-text output
 * ("¡Síganme!", "siganme.") and typed chat match the same patterns.
 */
export type Intent = { kind: "appoint" } | { kind: "relieve" } | { kind: "order"; order: VassalOrder };

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9ñ\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const CAPTAIN_WORD = /\b(capitan|capitana|lider|jefe|jefa)\b/;
// "te nombro capitan", "tu seras el lider", "eres el nuevo capitan", "quedas como capitan", "seras mi capitan"
const APPOINT = /\b(te\s+nombro|te\s+designo|te\s+hago|te\s+declaro|nombrote|tu\s+seras|seras|sera\s+el|eres\s+(el|mi|la)|quedas\s+como|queda\s+como|vas\s+a\s+ser|seras\s+mi)\b/;
// "ya no eres capitan", "te relevo del cargo", "dejas de ser el lider"
const RELIEVE = /\b(ya\s+no\s+eres|dejas\s+de\s+ser|dejaras\s+de\s+ser|te\s+releva|te\s+relevo|te\s+destituyo|te\s+quito\s+el)\b/;

const ORDERS: [VassalOrder, RegExp][] = [
  // Order matters: "quedense" must win over "vengan" in "vengan y quedense", and "sigan con lo suyo" is not "follow me".
  ["stay", /\b(quedense|quedate|quedese|quedaos|quedarse|alto|detengan(se)?|detente|no\s+se\s+muevan|no\s+te\s+muevas|esperen(\s+aqui|me)?|espera(\s+aqui|me)|aguarden|aguanten|quietos?|mantengan\s+(la\s+)?posicion|aqui\s+se\s+quedan|se\s+quedan\s+aqui)\b/],
  ["free", /\b(a\s+sus\s+labores|a\s+sus\s+casas|vuelvan\s+a\s+(sus|lo\s+suyo)|pueden\s+(irse|retirarse|descansar)|retirense|rompan\s+filas|descansen|libres|sigan\s+con\s+lo\s+suyo|a\s+trabajar)\b/],
  ["attack", /\b(ataquen|ataca|al\s+ataque|a\s+la\s+carga|carguen|defiendan(me)?|defiendeme|luchen|peleen|maten|acaben\s+con|a\s+pelear|a\s+luchar)\b/],
  ["follow", /\b(siganme|sigueme|sigame|sigan\s+me|sigan\s+mis\s+pasos|me\s+siguen|acompanenme|acompaname|acompanen(me)?|marchen\s+conmigo|(vengan|ven|vente)\s+conmigo|en\s+marcha)\b/],
  ["come_here", /\b(vengan|venid|ven|vente|acerquense|acercate|acerquen(se)?|todos\s+aqui|aqui\s+conmigo|a\s+mi\s+lado|reunanse|juntense)\b|^a\s+mi$/],
];

export function parseIntent(raw: string): Intent | null {
  const t = normalize(raw);
  if (!t) return null;
  if (RELIEVE.test(t) && CAPTAIN_WORD.test(t)) return { kind: "relieve" };
  if (CAPTAIN_WORD.test(t) && APPOINT.test(t)) return { kind: "appoint" };
  for (const [order, re] of ORDERS) if (re.test(t)) return { kind: "order", order };
  return null;
}
