import { loadConfig } from "./config.js";
import { parseCenter, seedDevVillage } from "./seed.js";
import { buildServer } from "./server.js";
import { Store } from "./store.js";

const config = loadConfig();
const store = new Store(config.DB_PATH);
if (config.SEED_VILLAGE === "true") seedDevVillage(store, parseCenter(config.SEED_VILLAGE_CENTER), Date.now());

const { app } = buildServer({ config, store });
const ai = app.ai.describe();
app.log.info({ ai: ai.status, providers: ai.providers, soloSurrender: config.DEV_ALLOW_SOLO_SURRENDER }, "bridge ready");

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, "shutting down");
  await app.close();
  store.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await app.listen({ host: config.HOST, port: config.PORT });
