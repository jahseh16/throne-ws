// Bundles src/main.ts -> dist/app.js (+ cache-busting hash) and copies the static files.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, "dist");

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

await build({
  entryPoints: [resolve(root, "src/main.ts")],
  outfile: resolve(dist, "app.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2020",
  minify: true,
  sourcemap: false,
  legalComments: "none",
});

await cp(resolve(root, "static/styles.css"), resolve(dist, "styles.css"));
await cp(resolve(root, "static/favicon.svg"), resolve(dist, "favicon.svg"));

// Cloudflare caches .js/.css by URL: a content hash in the query string makes every deploy fresh.
const hash = (file) => createHash("sha1").update(file).digest("hex").slice(0, 10);
const js = await readFile(resolve(dist, "app.js"));
const css = await readFile(resolve(dist, "styles.css"));
const html = (await readFile(resolve(root, "static/index.html"), "utf8"))
  .replace("__JS_VERSION__", hash(js))
  .replace("__CSS_VERSION__", hash(css));
await writeFile(resolve(dist, "index.html"), html);

console.log(`web-client built -> ${dist} (app.js ${(js.length / 1024).toFixed(1)} KiB)`);
