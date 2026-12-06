import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { VASSAL_EMOTIONS, VASSAL_ROLES, VASSAL_STATES } from "./index.js";

const pack = resolve(dirname(fileURLToPath(import.meta.url)), "../../addon/pack");
const json = (p: string) => JSON.parse(readFileSync(resolve(pack, p), "utf8"));

describe("throne:vassal entity definition", () => {
  const props = json("behavior_pack/entities/throne_vassal.json")["minecraft:entity"].description.properties;

  it("mirrors the shared enums exactly", () => {
    expect(props["throne:role"].values).toEqual([...VASSAL_ROLES]);
    expect(props["throne:state"].values).toEqual([...VASSAL_STATES]);
    expect(props["throne:emotion"].values).toEqual([...VASSAL_EMOTIONS]);
  });

  it("has valid defaults and syncs every property to clients", () => {
    for (const p of Object.values<{ values?: string[]; default: unknown; client_sync: boolean }>(props)) {
      if (p.values) expect(p.values).toContain(p.default);
      expect(p.client_sync).toBe(true);
    }
  });

  it("client entity points at an existing texture per role", () => {
    const client = json("resource_pack/entity/throne_vassal.entity.json")["minecraft:client_entity"].description;
    for (const role of VASSAL_ROLES) {
      const tex = client.textures[role] as string;
      expect(() => readFileSync(resolve(pack, "resource_pack", `${tex}.png`))).not.toThrow();
    }
  });
});
