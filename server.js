import path from "node:path";
import { fileURLToPath } from "node:url";
import { BotManager } from "./src/bot.js";
import { createApp } from "./src/server.js";
import { Store } from "./src/store.js";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || "127.0.0.1";
const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(rootDir, "data");

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("PORT must be a whole number from 1 to 65535.");
  process.exit(1);
}

let store;
try {
  store = new Store(path.join(dataDir, "store.json"));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const manager = new BotManager({ store });
const app = createApp({
  manager,
  publicDir: path.join(rootDir, "public"),
});

const server = app.listen(port, host, () => {
  const shownHost = host === "0.0.0.0" || host === "::" ? "localhost" : host;
  console.log(`Cookie Oven is running at http://${shownHost}:${port}`);
  console.log("Paste your Discord bot token in the dashboard to turn the bot on.");
});

async function shutdown(signal) {
  console.log(`\n${signal} received. Turning the bot off...`);
  server.close();
  try {
    await manager.stop();
  } catch {
    // Exiting anyway.
  }
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
