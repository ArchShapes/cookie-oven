import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BotManager } from "../src/bot.js";
import { createApp } from "../src/server.js";
import { Store } from "../src/store.js";
import { makeFakeWorld } from "./helpers.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function startServer(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cookie-oven-server-"));
  const store = new Store(path.join(dir, "store.json"));
  const world = makeFakeWorld();
  const manager = new BotManager({
    store,
    createClient: world.createClient,
    readyTimeoutMs: 800,
    logger: { warn() {}, error() {} },
  });
  const app = createApp({
    manager,
    publicDir: path.join(rootDir, "public"),
    logger: { error() {} },
  });

  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      t.after(async () => {
        await new Promise((done) => server.close(done));
        await manager.stop();
        fs.rmSync(dir, { recursive: true, force: true });
      });
      resolve({ baseUrl, world, manager, store });
    });
  });
}

async function jsonRequest(baseUrl, route, { method = "GET", body, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { response, data };
}

test("the HTTP API starts and stops the bot without ever returning the token", async (t) => {
  const { baseUrl, manager, world } = await startServer(t);

  const initial = await jsonRequest(baseUrl, "/api/status");
  assert.equal(initial.response.status, 200);
  assert.equal(initial.data.previewMode, false);
  assert.equal(initial.data.bot.status, "off");
  assert.match(initial.response.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal(initial.response.headers.get("cache-control"), "no-store");

  const tooEarly = await jsonRequest(baseUrl, "/api/guilds/guild1/config");
  assert.equal(tooEarly.response.status, 409);
  assert.match(tooEarly.data.error, /Turn the bot on/);

  const empty = await jsonRequest(baseUrl, "/api/bot/start", { method: "POST", body: {} });
  assert.equal(empty.response.status, 400);
  assert.match(empty.data.error, /Paste your bot token first/);

  const token = "api-test-token-that-must-stay-private-123456";
  const crossOrigin = await jsonRequest(baseUrl, "/api/bot/start", {
    method: "POST",
    body: { token },
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(crossOrigin.response.status, 403);
  assert.equal(manager.getStatus().bot.status, "off");
  assert.equal(world.clients.length, 0);

  const started = await jsonRequest(baseUrl, "/api/bot/start", {
    method: "POST",
    body: { token },
    headers: { Origin: baseUrl },
  });
  assert.equal(started.response.status, 200);
  assert.equal(started.data.bot.status, "online");
  assert.equal(JSON.stringify(started.data).includes(token), false);

  const view = await jsonRequest(baseUrl, "/api/guilds/guild1/config");
  assert.equal(view.response.status, 200);
  assert.equal(view.data.guild.name, "Test Bakery");
  assert.deepEqual(view.data.config, {
    rewardRules: [],
    replaceLowerRoles: true,
    drop: { channelId: null, minTalkers: 3 },
  });
  assert.ok(view.data.roles.some((role) => role.id === "role1"));
  assert.ok(view.data.channels.some((channel) => channel.id === "chanDrops" && channel.canSend));

  const config = {
    rewardRules: [
      { prefix: "2", level: 2, roleId: "role2" },
      { prefix: "1", level: 1, roleId: "role1" },
    ],
    replaceLowerRoles: true,
    drop: { channelId: "chanDrops", minTalkers: 3 },
  };
  const saved = await jsonRequest(baseUrl, "/api/guilds/guild1/config", {
    method: "PUT",
    body: config,
    headers: { Origin: baseUrl },
  });
  assert.equal(saved.response.status, 200);
  assert.deepEqual(saved.data.config.rewardRules.map((rule) => rule.level), [1, 2]);
  assert.equal(saved.data.config.drop.channelId, "chanDrops");
  assert.equal(manager.getStatus().stats.messages, 0);

  const badChannel = await jsonRequest(baseUrl, "/api/guilds/guild1/config", {
    method: "PUT",
    body: { ...config, drop: { channelId: "chanNoSend", minTalkers: 3 } },
    headers: { Origin: baseUrl },
  });
  assert.equal(badChannel.response.status, 400);
  assert.match(badChannel.data.error, /cannot send messages in that channel/);

  const badJson = await fetch(`${baseUrl}/api/guilds/guild1/config`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: "{not-json",
  });
  assert.equal(badJson.status, 400);
  assert.match((await badJson.json()).error, /not valid JSON/);

  const crossOriginSave = await jsonRequest(baseUrl, "/api/guilds/guild1/config", {
    method: "PUT",
    body: config,
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(crossOriginSave.response.status, 403);

  const missing = await jsonRequest(baseUrl, "/api/not-a-route");
  assert.equal(missing.response.status, 404);
  assert.equal(missing.data.error, "API route not found.");

  const home = await fetch(`${baseUrl}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type"), /text\/html/);
  const html = await home.text();
  assert.match(html, /Cookie Oven/);
  assert.equal(html.includes("window.__PREVIEW__"), false, "the local runner never injects preview mode");

  const stopped = await jsonRequest(baseUrl, "/api/bot/stop", {
    method: "POST",
    headers: { Origin: baseUrl },
  });
  assert.equal(stopped.response.status, 200);
  assert.equal(stopped.data.bot.status, "off");
  assert.equal(world.clients[0].destroyed, true);
});

test("a bad token from the API returns a 401 with a helpful message", async (t) => {
  const { baseUrl, world, manager } = await startServer(t);
  world.loginError = new Error("An invalid token was provided.");

  const result = await jsonRequest(baseUrl, "/api/bot/start", {
    method: "POST",
    body: { token: "valid-looking-but-rejected-token-123456" },
  });
  assert.equal(result.response.status, 401);
  assert.match(result.data.error, /rejected that token/i);
  assert.equal(result.data.bot, undefined);
  assert.equal(manager.getStatus().bot.status, "off");
  assert.equal(world.clients[0].destroyed, true);
});
