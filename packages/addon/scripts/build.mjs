// Bundles src/main.ts into dist/behavior_pack/scripts/main.js and copies the static pack files.
// @minecraft/* modules are provided by the game: they must stay external.
import { build } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, "dist");

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await cp(resolve(root, "pack"), dist, { recursive: true });

await build({
  entryPoints: [resolve(root, "src/main.ts")],
  outfile: resolve(dist, "behavior_pack/scripts/main.js"),
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  external: ["@minecraft/*"],
  sourcemap: false,
  legalComments: "none",
});

console.log("add-on built ->", dist);
