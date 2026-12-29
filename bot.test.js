import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MessageFlags } from "discord.js";
import { BotManager } from "../src/bot.js";
import { DROP_BUTTON_PREFIX } from "../src/constants.js";
import { Store } from "../src/store.js";
import { makeFakeWorld, toPlain, waitFor } from "./helpers.js";

const DROP_CHANNEL = "chanDrops";
const clone = (value) => structuredClone(value);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function setup(t, { worldOptions = {}, intervalMs = 10 * 60 * 1000, readyTimeoutMs = 800 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cookie-oven-bot-"));
  const storePath = path.join(dir, "store.json");
  const store = new Store(storePath);
  const world = makeFakeWorld(worldOptions);
  const manager = new BotManager({
    store,
    createClient: world.createClient,
    intervalMs,
    readyTimeoutMs,
    logger: { warn() {}, error() {} },
  });
  t.after(async () => {
    try {
      await manager.stop();
    } catch {
      // Test may already have stopped it.
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { manager, store, storePath, world };
}

const LEVEL_RULES = [
  { prefix: "1", level: 1, roleId: "role1" },
  { prefix: "2", level: 2, roleId: "role2" },
];

test("starting the bot connects, exposes the server, and never persists or returns the token", async (t) => {
  const { manager, storePath, world } = setup(t);
  const token = "fake-token-value-that-must-stay-private-123456";

  const status = await manager.start(token);
  assert.equal(status.bot.status, "online");
  assert.equal(status.bot.username, "Cookie Oven");
  assert.equal(status.bot.guildCount, 1);
  assert.equal(status.bot.ping, 37);
  assert.deepEqual(status.guilds.map((guild) => guild.name), ["Test Bakery"]);
  assert.deepEqual(status.rate, {
    cookiesPerMessage: 1,
    cookiesPerLevel: 10,
    dropAmount: 10,
    dropIntervalMs: 600_000,
    defaultMinTalkers: 3,
    maxMinTalkers: 50,
  });

  assert.equal(JSON.stringify(status).includes(token), false);
  assert.equal(fs.readFileSync(storePath, "utf8").includes(token), false);
  assert.equal(world.tokens[0], token);
  assert.equal(world.clients[0].destroyed, false);

  const view = manager.getGuildConfigView("guild1");
  assert.equal(view.guild.name, "Test Bakery");
  assert.equal(view.permissions.manageRoles, true);
  assert.ok(view.roles.some((role) => role.id === "role1" && role.name === "level 1" && role.assignable));
  assert.ok(view.roles.some((role) => role.id === "roleHigh" && role.assignable === false));
  assert.equal(view.roles.some((role) => role.id === "guild1"), false, "@everyone is not configurable");
  assert.equal(view.roles.some((role) => role.id === "roleManaged"), false, "managed roles are not configurable");

  const general = view.channels.find((channel) => channel.id === "chan1");
  const noSend = view.channels.find((channel) => channel.id === "chanNoSend");
  assert.equal(general.canSend, true);
  assert.equal(noSend.canSend, false);
  assert.equal(view.channels.some((channel) => channel.id === "chanVoice"), false);
  assert.equal(view.config.rewardRules.length, 0);
  assert.equal(view.config.drop.minTalkers, 3);
  assert.equal(view.config.drop.channelId, null);
  assert.ok(typeof view.dropState.nextDropAt === "number");

  const stopped = await manager.stop();
  assert.equal(stopped.bot.status, "off");
  assert.equal(stopped.guilds.length, 0);
  assert.equal(world.clients[0].destroyed, true);
  assert.equal(JSON.stringify(stopped).includes(token), false);
  assert.ok(stopped.activity.some((item) => item.text === "Bot turned off."));
});

test("a rejected token produces a friendly error without leaking the token", async (t) => {
  const { manager, world, storePath } = setup(t);
  const badToken = "bad-token-value-that-must-stay-private-987654";
  world.loginError = new Error(`An invalid token was provided: ${badToken}`);

  await assert.rejects(
    manager.start(badToken),
    (error) => {
      assert.equal(error.status, 401);
      assert.match(error.message, /rejected that token/i);
      assert.equal(error.message.includes(badToken), false);
      return true;
    },
  );

  const status = manager.getStatus();
  assert.equal(status.bot.status, "off");
  assert.equal(status.bot.lastError.includes(badToken), false);
  assert.equal(JSON.stringify(status).includes(badToken), false);
  assert.equal(fs.readFileSync(storePath, "utf8").includes(badToken), false);
  assert.equal(world.clients[0].destroyed, true);
});

test("short or missing tokens are rejected before connecting", async (t) => {
  const { manager, world } = setup(t);
  await assert.rejects(manager.start("   "), (error) => error.status === 400 && /Paste your bot token first/.test(error.message));
  await assert.rejects(manager.start("too-short"), (error) => error.status === 400 && /does not look like/.test(error.message));
  await assert.rejects(manager.start("has whitespace inside-the-token-value"), (error) => error.status === 400);
  assert.equal(world.clients.length, 0);
  assert.equal(manager.getStatus().bot.status, "off");
});

test("messages earn cookies, level-ups post V2 containers, and roles replace in order", async (t) => {
  const { manager, world, store } = setup(t);
  await manager.start("fake-token-value-for-level-flow-123456");
  const view = manager.updateGuildConfig("guild1", {
    rewardRules: LEVEL_RULES,
    replaceLowerRoles: true,
    drop: { channelId: DROP_CHANNEL, minTalkers: 3 },
  });
  assert.equal(view.config.rewardRules.length, 2);
  assert.equal(view.config.drop.channelId, DROP_CHANNEL);

  for (let count = 0; count < 20; count += 1) {
    world.emitMessage({ channel: world.channelGeneral, userId: "u1", name: "Maya" });
  }

  await waitFor(
    () => world.channelGeneral.sent.length === 2 && world.memberById.get("u1")._roles.has("role2"),
    { message: "two level-up containers and the level 2 role" },
  );

  const texts = world.channelGeneral.sent
    .map((record) => record.plain.components[0].components[0].content)
    .sort();
  assert.deepEqual(texts, [
    "<@u1> just reached level 1!",
    "<@u1> just reached level 2!",
  ]);

  for (const record of world.channelGeneral.sent) {
    assert.equal(record.plain.flags, MessageFlags.IsComponentsV2);
    assert.equal(record.plain.content, undefined);
    assert.equal(record.plain.embed, undefined);
    assert.equal(record.plain.embed, undefined);
    assert.equal(record.plain.components[0].type, 17);
  }

  const maya = world.memberById.get("u1");
  assert.deepEqual(maya.roleOps, [
    { op: "add", ids: ["role1"], reason: "Reached level 1" },
    { op: "add", ids: ["role2"], reason: "Reached level 2" },
    { op: "remove", ids: ["role1"], reason: "Reached level 2" },
  ]);
  assert.deepEqual([...maya._roles], ["role2"]);

  // One more message is progress, not another level-up.
  world.emitMessage({ channel: world.channelGeneral, userId: "u1", name: "Maya" });
  // Bots and system messages never earn cookies.
  world.emitMessage({ channel: world.channelGeneral, userId: "botX", name: "Other Bot", bot: true });
  world.emitMessage({ channel: world.channelGeneral, userId: "u9", name: "System", system: true });
  await waitFor(() => store.getProfile("guild1", "u1").cookies === 21, { message: "21st cookie" });
  await sleep(25);

  assert.equal(world.channelGeneral.sent.length, 2);
  assert.equal(store.getProfile("guild1", "botX").cookies, 0);
  assert.equal(store.getProfile("guild1", "u9").cookies, 0);

  const totals = manager.getStatus().stats;
  assert.equal(totals.messages, 21);
  assert.equal(totals.cookies, 21);
  assert.equal(totals.levelUps, 2);
  assert.equal(manager.getStatus().guilds[0].currentTalkers, 0, "general is not the drop channel");
});

test("a quiet drop window sends nothing; the next window with 3 distinct talkers sends one container", async (t) => {
  const { manager, world, store } = setup(t);
  await manager.start("fake-token-value-for-drop-window-123456");
  manager.updateGuildConfig("guild1", {
    rewardRules: LEVEL_RULES,
    replaceLowerRoles: true,
    drop: { channelId: DROP_CHANNEL, minTalkers: 3 },
  });

  // Everything before a timer tick lives in the current window. Messages in
  // other channels and bot messages do not count toward the drop channel.
  world.emitMessage({ channel: world.channelGeneral, userId: "u7", name: "Not Counted" });
  world.emitMessage({ channel: world.channelDrops, userId: "u2", name: "Leo" });
  world.emitMessage({ channel: world.channelDrops, userId: "u3", name: "Priya" });
  world.emitMessage({ channel: world.channelDrops, userId: "u3", name: "Priya" });
  world.emitMessage({ channel: world.channelDrops, userId: "bot2", name: "Other Bot", bot: true });
  await waitFor(() => store.getProfile("guild1", "u3").cookies === 2, { message: "Priya's two messages" });

  let guildStatus = manager.getStatus().guilds[0];
  assert.equal(guildStatus.currentTalkers, 2);

  const quiet = await manager.runDropCheck("guild1");
  assert.deepEqual(quiet, { sent: false, reason: "not-enough-talkers", talkers: 2 });
  assert.equal(world.channelDrops.sent.length, 0);
  assert.equal(manager.getStatus().guilds[0].currentTalkers, 0, "the window resets after the check");

  // New window: exactly three different humans in the drop channel. Repeated
  // messages from Leo still count once; a message from someone in general does not count.
  world.emitMessage({ channel: world.channelGeneral, userId: "u8", name: "Elsewhere" });
  world.emitMessage({ channel: world.channelDrops, userId: "u2", name: "Leo" });
  world.emitMessage({ channel: world.channelDrops, userId: "u3", name: "Priya" });
  world.emitMessage({ channel: world.channelDrops, userId: "u4", name: "Sam" });
  world.emitMessage({ channel: world.channelDrops, userId: "u2", name: "Leo" });
  await waitFor(() => store.getProfile("guild1", "u2").cookies === 3, { message: "Leo's three messages across both windows" });
  assert.equal(manager.getStatus().guilds[0].currentTalkers, 3);

  const sent = await manager.runDropCheck("guild1");
  assert.equal(sent.sent, true);
  assert.equal(sent.talkers, 3);
  assert.equal(world.channelDrops.sent.length, 1);

  const record = world.channelDrops.sent[0];
  assert.equal(record.plain.flags, MessageFlags.IsComponentsV2);
  assert.equal(record.plain.content, undefined);
  assert.equal(record.plain.components[0].type, 17);
  assert.equal(record.plain.components[0].accent_color, 0xf3b544);
  const [text, row] = record.plain.components[0].components;
  assert.equal(text.content, "Click the button below to get free cookies! 🍪");
  const button = row.components[0];
  assert.equal(button.label, "Get");
  assert.equal(button.emoji, undefined);
  assert.equal(button.disabled, false);
  assert.equal(button.custom_id, `${DROP_BUTTON_PREFIX}${sent.dropId}`);

  const stored = store.getDrop(sent.dropId);
  assert.equal(stored.messageId, record.id);
  assert.equal(stored.claimedBy, null);
  assert.equal(store.getTotals().dropsSent, 1);
  assert.equal(manager.getStatus().guilds[0].currentTalkers, 0);
});

test("the first click claims 10 cookies and disables the button; later clicks are told who claimed it", async (t) => {
  const { manager, world, store } = setup(t);
  await manager.start("fake-token-value-for-claim-flow-123456");
  manager.updateGuildConfig("guild1", {
    rewardRules: LEVEL_RULES,
    replaceLowerRoles: true,
    drop: { channelId: DROP_CHANNEL, minTalkers: 1 },
  });

  // Maya reaches level 2 first, so the drop's 10 cookies should push her to level 3.
  for (let count = 0; count < 20; count += 1) {
    world.emitMessage({ channel: world.channelGeneral, userId: "u1", name: "Maya" });
  }
  await waitFor(() => world.channelGeneral.sent.length === 2 && world.memberById.get("u1")._roles.has("role2"), {
    message: "Maya at level 2",
  });

  world.emitMessage({ channel: world.channelDrops, userId: "u2", name: "Leo" });
  await waitFor(() => store.getProfile("guild1", "u2").cookies === 1, { message: "Leo's first message" });
  const sent = await manager.runDropCheck("guild1");
  assert.equal(sent.sent, true);
  const dropRecord = world.channelDrops.sent[0];

  const mayaClick = world.emitButton(sent.dropId, { userId: "u1", name: "Maya" });
  const leoClick = world.emitButton(sent.dropId, { userId: "u2", name: "Leo" });

  await waitFor(
    () =>
      mayaClick.replies.length === 1 &&
      leoClick.replies.length === 1 &&
      world.edits.length === 1 &&
      world.channelDrops.sent.length === 2,
    { message: "one claim, one rejection, one disabled button edit, and one level-up announcement" },
  );

  assert.equal(mayaClick.replies[0].flags, MessageFlags.Ephemeral);
  assert.match(mayaClick.replies[0].content, /You got 10 cookies! 🍪/);
  assert.match(mayaClick.replies[0].content, /level 3/);
  assert.match(mayaClick.replies[0].content, /30 cookies in total/);

  assert.equal(leoClick.replies[0].flags, MessageFlags.Ephemeral);
  assert.equal(leoClick.replies[0].content, "This cookie drop was already claimed by <@u1>!");

  const stored = store.getDrop(sent.dropId);
  assert.equal(stored.claimedBy, "u1");
  assert.equal(stored.claimedByName, "Maya");
  assert.equal(store.getProfile("guild1", "u1").cookies, 30);
  assert.equal(store.getProfile("guild1", "u1").level, 3);
  assert.equal(store.getProfile("guild1", "u2").cookies, 1, "the second clicker gets nothing");
  assert.equal(store.getTotals().dropsClaimed, 1);
  assert.equal(store.getTotals().dropsSent, 1);

  const edit = world.edits[0];
  assert.equal(edit.messageId, dropRecord.id);
  assert.equal(edit.plain.flags, MessageFlags.IsComponentsV2);
  assert.equal(edit.plain.components[0].accent_color, 0xc8b39d);
  const editedButton = edit.plain.components[0].components[1].components[0];
  assert.equal(editedButton.custom_id, `${DROP_BUTTON_PREFIX}${sent.dropId}`);
  assert.equal(editedButton.label, "Claimed by Maya!");
  assert.equal(editedButton.style, 2);
  assert.equal(editedButton.disabled, true);

  const levelUp = world.channelDrops.sent[1];
  assert.equal(levelUp.plain.flags, MessageFlags.IsComponentsV2);
  assert.equal(levelUp.plain.components[0].components[0].content, "<@u1> just reached level 3!");
  assert.equal(levelUp.plain.components[0].accent_color, 0xf3b544);

  // No reward is configured for level 3, so only the earlier rewards were touched.
  const maya = world.memberById.get("u1");
  assert.deepEqual([...maya._roles], ["role2"]);
  assert.equal(maya.roleOps.length, 3);

  const activity = manager.getStatus().activity;
  assert.ok(activity.some((item) => item.type === "claim" && /Maya claimed the cookie drop in #drops/.test(item.text)));
  assert.ok(activity.some((item) => item.type === "levelup" && /Maya reached level 3 in #drops/.test(item.text)));
});

test("a third clicker still cannot claim after the first claim", async (t) => {
  const { manager, world, store } = setup(t);
  await manager.start("fake-token-value-for-third-click-123456");
  manager.updateGuildConfig("guild1", {
    rewardRules: [],
    replaceLowerRoles: true,
    drop: { channelId: DROP_CHANNEL, minTalkers: 1 },
  });
  world.emitMessage({ channel: world.channelDrops, userId: "u2", name: "Leo" });
  await waitFor(() => store.getProfile("guild1", "u2").cookies === 1);
  const sent = await manager.runDropCheck("guild1");

  const first = world.emitButton(sent.dropId, { userId: "u3", name: "Priya" });
  const second = world.emitButton(sent.dropId, { userId: "u4", name: "Sam" });
  await waitFor(() => first.replies.length === 1 && second.replies.length === 1 && world.edits.length === 1);

  assert.equal(store.getDrop(sent.dropId).claimedBy, "u3");
  assert.equal(store.getProfile("guild1", "u3").cookies, 10);
  assert.equal(store.getProfile("guild1", "u4").cookies, 0);
  assert.equal(second.replies[0].content, "This cookie drop was already claimed by <@u3>!");
  assert.equal(second.replies[0].flags, MessageFlags.Ephemeral);
  assert.equal(world.channelDrops.sent.filter((record) => record.plain.components[0].components[0]?.content?.includes("Click the button")).length, 1);
  assert.equal(world.edits.length, 1, "a rejected click never edits the message again");
});

test("missing Manage Roles still announces the level-up and reports the role problem once", async (t) => {
  const { manager, world, store } = setup(t, { worldOptions: { canManageRoles: false } });
  await manager.start("fake-token-value-for-permission-test-123456");

  const view = manager.getGuildConfigView("guild1");
  assert.equal(view.permissions.manageRoles, false);
  assert.ok(view.warnings.some((warning) => /Manage Roles/.test(warning)));

  manager.updateGuildConfig("guild1", {
    rewardRules: LEVEL_RULES,
    replaceLowerRoles: true,
    drop: { channelId: null, minTalkers: 3 },
  });

  for (let count = 0; count < 10; count += 1) {
    world.emitMessage({ channel: world.channelGeneral, userId: "u1", name: "Maya" });
  }
  await waitFor(
    () =>
      world.channelGeneral.sent.length === 1 &&
      manager.getStatus().activity.some((item) => item.type === "error"),
    { message: "announcement and permission error activity" },
  );

  assert.equal(world.memberById.get("u1").roleOps.length, 0);
  assert.equal(store.getProfile("guild1", "u1").level, 1);
  assert.equal(world.channelGeneral.sent[0].plain.components[0].components[0].content, "<@u1> just reached level 1!");
  const errors = manager.getStatus().activity.filter((item) => item.type === "error");
  assert.equal(errors.length, 1);
  assert.match(errors[0].text, /Manage Roles/);
});

test("the ten-minute timer runs the same drop check automatically", async (t) => {
  const { manager, world, store } = setup(t, { intervalMs: 70 });
  await manager.start("fake-token-value-for-timer-flow-123456");
  manager.updateGuildConfig("guild1", {
    rewardRules: [],
    replaceLowerRoles: true,
    drop: { channelId: DROP_CHANNEL, minTalkers: 3 },
  });

  world.emitMessage({ channel: world.channelDrops, userId: "u2", name: "Leo" });
  world.emitMessage({ channel: world.channelDrops, userId: "u3", name: "Priya" });
  world.emitMessage({ channel: world.channelDrops, userId: "u4", name: "Sam" });

  await waitFor(() => world.channelDrops.sent.length === 1, {
    timeout: 1500,
    message: "the automatic drop tick",
  });
  const dropId = world.channelDrops.sent[0].plain.components[0].components[1].components[0].custom_id.slice(
    DROP_BUTTON_PREFIX.length,
  );
  assert.ok(store.getDrop(dropId));

  // The next tick has an empty window, so it must not send a second drop.
  await sleep(170);
  assert.equal(world.channelDrops.sent.filter((record) => record.plain.components[0].components[0]?.content?.includes("Click the button")).length, 1);
});

test("invalid role or channel settings are rejected and leave saved config untouched", async (t) => {
  const { manager } = setup(t);
  await manager.start("fake-token-value-for-config-errors-123456");
  const saved = manager.updateGuildConfig("guild1", {
    rewardRules: LEVEL_RULES,
    replaceLowerRoles: true,
    drop: { channelId: DROP_CHANNEL, minTalkers: 3 },
  });
  const savedDrop = { ...saved.config.drop };
  const savedRules = clone(saved.config.rewardRules);

  assert.throws(
    () =>
      manager.updateGuildConfig("guild1", {
        rewardRules: LEVEL_RULES,
        replaceLowerRoles: true,
        drop: { channelId: "chanNoSend", minTalkers: 3 },
      }),
    /cannot send messages in that channel/,
  );
  assert.throws(
    () =>
      manager.updateGuildConfig("guild1", {
        rewardRules: [{ prefix: "1", level: 1, roleId: "not-a-role" }],
        replaceLowerRoles: true,
        drop: { channelId: DROP_CHANNEL, minTalkers: 3 },
      }),
    /Pick a role that exists/,
  );

  const unchanged = manager.getGuildConfigView("guild1");
  assert.deepEqual(unchanged.config.drop, savedDrop);
  assert.deepEqual(unchanged.config.rewardRules, savedRules);

  // A real role that sits above the bot's highest role is allowed to be saved,
  // but the dashboard is warned that it cannot be assigned yet.
  const withHighRole = manager.updateGuildConfig("guild1", {
    rewardRules: [{ prefix: "9", level: 9, roleId: "roleHigh" }],
    replaceLowerRoles: true,
    drop: { channelId: DROP_CHANNEL, minTalkers: 3 },
  });
  assert.ok(withHighRole.warnings.some((warning) => /above the bot's highest role/.test(warning)));
});
