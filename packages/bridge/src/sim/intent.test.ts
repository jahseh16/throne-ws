import { describe, expect, it } from "vitest";
import { hasSpainisms } from "../ai/latam.js";
import { FEMALE_VOICES, MALE_VOICES, latamVoiceId, voiceFor } from "../names.js";
import { parseIntent } from "./intent.js";

const order = (o: string) => ({ kind: "order", order: o });

describe("parseIntent", () => {
  it.each([
    ["Te nombro capitán", { kind: "appoint" }],
    ["tú serás el líder de la aldea", { kind: "appoint" }],
    ["Eres el nuevo capitán.", { kind: "appoint" }],
    ["ya no eres capitán", { kind: "relieve" }],
    ["¡Síganme!", order("follow")],
    ["siganme todos", order("follow")],
    ["vengan conmigo", order("follow")],
    ["Vengan todos", order("come_here")],
    ["ven aquí", order("come_here")],
    ["Quédense aquí", order("stay")],
    ["quédate quieto", order("stay")],
    ["Ataquen", order("attack")],
    ["pueden irse", order("free")],
    ["sigan con lo suyo", order("free")],
  ])("%s", (text, intent) => {
    expect(parseIntent(text)).toEqual(intent);
  });

  it("ignores ordinary conversation", () => {
    for (const t of ["¿Cómo te llamas?", "Hoy hace buen día", "a mi me gusta tu aldea", "es muy alta esa torre", ""]) {
      expect(parseIntent(t)).toBeNull();
    }
  });
});

describe("Latin-American Spanish", () => {
  it("rejects Spain's words and conjugations", () => {
    for (const t of ["Vosotros sois valientes", "Vale, mi rey", "Os lo juro", "Hostia, qué susto", "Dadme tiempo", "Joder, tío", "¿Qué queréis?"]) {
      expect(hasSpainisms(t), t).toBe(true);
    }
  });

  it("accepts natural Latin-American lines", () => {
    for (const t of ["Ahorita termino el muro, majestad.", "Ustedes mandan, nomás díganme qué hago.", "Vale la pena el esfuerzo, mi rey.", "Mi tío era guardia aquí."]) {
      expect(hasSpainisms(t), t).toBe(false);
    }
  });

  it("never assigns an es-ES voice and remaps old ones", () => {
    for (const v of [...MALE_VOICES, ...FEMALE_VOICES]) expect(v).toMatch(/^es-(MX|PE|CO)-/);
    for (let i = 0; i < 200; i++) {
      const p = voiceFor(`v-${i}`, i % 2 ? "Elvira" : "Hugo", "civilian");
      expect(p.voiceId).toMatch(/^es-(MX|PE|CO)-/);
    }
    expect(latamVoiceId("es-ES-AlvaroNeural", "male")).toMatch(/^es-(MX|PE|CO)-/);
    expect(latamVoiceId("es-CL-CatalinaNeural", "female")).toMatch(/^es-(MX|PE|CO)-/);
    expect(latamVoiceId("es-MX-DaliaNeural", "female")).toBe("es-MX-DaliaNeural");
  });
});
