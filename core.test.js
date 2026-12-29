import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MessageFlags } from "discord.js";
import { COOKIES_PER_LEVEL, DROP_AMOUNT, DROP_BUTTON_PREFIX } from "../src/constants.js";
import { roleChangesForLevel } from "../src/engine.js";
import { buildDropPayload, buildLevelUpPayload } from "../src/messages.js";
import { Store } from "../src/store.js";
import { ValidationError, cleanGuildConfig } from "../src/validation.js";
import { toPlain } from "./helpers.js";

function tempStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cookie-oven-core-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "store.json");
  return { store: new Store(file), file, dir };
}

test("level-up messages are Components V2 containers, not embeds", () => {
  const plain = toPlain(buildLevelUpPayload("u1", 3));
  assert.equal(plain.flags, MessageFlags.IsComponentsV2);
  assert.equal(plain.content, undefined);
  assert.equal(plain.embed, undefined);
  assert.equal(plain.embeds, undefined);
  assert.equal(plain.components.length, 1);
  assert.equal(plain.components[0].type, 17);
  assert.equal(plain.components[0].accent_color, 0xf3b544);
  assert.deepEqual(plain.components[0].components, [
    { type: 10, content: "<@u1> just reached level 3!" },
  ]);
  assert.deepEqual(plain.allowedMentions, { parse: [], users: ["u1"] });
});

test("drop containers have a one-click Get button that becomes a disabled claimed button", () => {
  const open = { id: "drop-abc", claimedBy: null, claimedByName: null };
  const openPlain = toPlain(buildDropPayload(open));
  assert.equal(openPlain.flags, MessageFlags.IsComponentsV2);
  assert.equal(openPlain.content, undefined);
  assert.equal(openPlain.components[0].type, 17);

  const [text, row] = openPlain.components[0].components;
  assert.equal(text.type, 10);
  assert.equal(text.content, "Click the button below to get free cookies! 🍪");
  assert.equal(row.type, 1);
  const openButton = row.components[0];
  assert.equal(openButton.type, 2);
  assert.equal(openButton.custom_id, `${DROP_BUTTON_PREFIX}drop-abc`);
  assert.equal(openButton.label, "Get");
  assert.equal(openButton.style, 3);
  assert.equal(openButton.disabled, false);
  assert.equal(openButton.emoji, undefined, "the Get button is plain text, no emoji");

  const claimed = { id: "drop-abc", claimedBy: "u1", claimedByName: "Maya" };
  const claimedPlain = toPlain(buildDropPayload(claimed));
  assert.equal(claimedPlain.components[0].accent_color, 0xc8b39d);
  const claimedButton = claimedPlain.components[0].components[1].components[0];
  assert.equal(claimedButton.custom_id, `${DROP_BUTTON_PREFIX}drop-abc`);
  assert.equal(claimedButton.label, "Claimed by Maya!");
  assert.equal(claimedButton.style, 2);
  assert.equal(claimedButton.disabled, true);
  assert.equal(claimedButton.emoji, undefined);

  const longName = claimedPlain && toPlain(buildDropPayload({ id: "d", claimedBy: "u1", claimedByName: "A".repeat(120) }));
  const longLabel = longName.components[0].components[1].components[0].label;
  assert.ok(longLabel.length <= 80, `label was ${longLabel.length} characters`);
  assert.ok(longLabel.startsWith("Claimed by "));
  assert.ok(longLabel.endsWith("!"));
});

test("store gives one cookie per message and levels up every 10 cookies", (t) => {
  const { store } = tempStore(t);

  for (let index = 0; index < 9; index += 1) {
    const result = store.addMessage("g1", "u1");
    assert.equal(result.cookies, index + 1);
    assert.equal(result.levelsGained, 0);
    assert.equal(result.level, 0);
  }

  const tenth = store.addMessage("g1", "u1");
  assert.equal(tenth.cookies, COOKIES_PER_LEVEL);
  assert.equal(tenth.level, 1);
  assert.equal(tenth.levelsGained, 1);
  assert.equal(tenth.progress, 0);

  const eleventh = store.addMessage("g1", "u1");
  assert.equal(eleventh.level, 1);
  assert.equal(eleventh.levelsGained, 0);
  assert.equal(eleventh.progress, 1);

  const dropped = store.addDropCookies("g1", "u2", DROP_AMOUNT);
  assert.equal(dropped.cookies, 10);
  assert.equal(dropped.level, 1);
  assert.equal(dropped.levelsGained, 1);
  assert.equal(dropped.messages, 0);

  const totals = store.getTotals();
  assert.equal(totals.messages, 11);
  assert.equal(totals.cookies, 21);
  assert.equal(totals.levelUps, 2);
});

test("config changes keep member progress", (t) => {
  const { store, file } = tempStore(t);
  for (let index = 0; index < 12; index += 1) store.addMessage("g1", "u1");

  store.setConfig("g1", {
    rewardRules: [{ prefix: "1", level: 1, roleId: "role1" }],
    replaceLowerRoles: false,
    drop: { channelId: "chan1", minTalkers: 4 },
  });

  assert.deepEqual(store.getProfile("g1", "u1"), {
    cookies: 12,
    messages: 12,
    level: 1,
    progress: 2,
  });

  const reloaded = new Store(file);
  assert.equal(reloaded.getConfig("g1").drop.minTalkers, 4);
  assert.equal(reloaded.getConfig("g1").replaceLowerRoles, false);
  assert.equal(reloaded.getProfile("g1", "u1").cookies, 12);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("a drop can only be claimed once, even by rapid different clickers", (t) => {
  const { store, file } = tempStore(t);
  const drop = store.createDrop({ guildId: "g1", channelId: "c1", amount: 10 });
  assert.equal(drop.claimedBy, null);

  const first = store.claimDrop(drop.id, "g1", "u1", "Maya");
  assert.equal(first.ok, true);
  assert.equal(first.drop.claimedBy, "u1");

  const second = store.claimDrop(drop.id, "g1", "u2", "Leo");
  assert.equal(second.ok, false);
  assert.equal(second.reason, "claimed");
  assert.equal(second.drop.claimedBy, "u1");
  assert.equal(second.drop.claimedByName, "Maya");

  const wrongGuild = store.claimDrop(drop.id, "g2", "u3", "Other Server");
  assert.equal(wrongGuild.ok, false);
  assert.equal(wrongGuild.reason, "missing");

  const reloaded = new Store(file);
  assert.equal(reloaded.getDrop(drop.id).claimedBy, "u1");
  assert.equal(reloaded.getDrop(drop.id).claimedByName, "Maya");
  assert.equal(reloaded.getTotals().dropsClaimed, 1);
});

test("level role decisions add the new role and replace lower rewards only when asked", () => {
  const rules = [
    { prefix: "1", level: 1, roleId: "r1" },
    { prefix: "2", level: 2, roleId: "r2" },
    { prefix: "3", level: 3, roleId: "r3" },
  ];

  assert.deepEqual(roleChangesForLevel(rules, 2, true), { add: ["r2"], remove: ["r1"] });
  assert.deepEqual(roleChangesForLevel(rules, 2, false), { add: ["r2"], remove: [] });
  assert.deepEqual(roleChangesForLevel(rules, 4, true), { add: [], remove: [] });
  assert.deepEqual(roleChangesForLevel(rules, 1, true), { add: ["r1"], remove: [] });

  const shared = [...rules, { prefix: "two", level: 2, roleId: "r2" }];
  assert.deepEqual(roleChangesForLevel(shared, 2, true), { add: ["r2"], remove: ["r1"] });
});

test("config validation rejects duplicate or unassignable targets and sorts rules by level", () => {
  const context = {
    roleIds: new Set(["r1", "r2", "r3"]),
    sendableChannelIds: new Set(["c1"]),
  };

  const valid = cleanGuildConfig(
    {
      rewardRules: [
        { prefix: " 2 ", level: 2, roleId: "r2" },
        { prefix: "1", level: 1, roleId: "r1" },
      ],
      replaceLowerRoles: false,
      drop: { channelId: "c1", minTalkers: 4 },
    },
    context,
  );
  assert.deepEqual(valid, {
    rewardRules: [
      { prefix: "1", level: 1, roleId: "r1" },
      { prefix: "2", level: 2, roleId: "r2" },
    ],
    replaceLowerRoles: false,
    drop: { channelId: "c1", minTalkers: 4 },
  });

  const invalid = [
    { rewardRules: [{ prefix: "1", level: 1, roleId: "r1" }, { prefix: " 1 ", level: 2, roleId: "r2" }] },
    { rewardRules: [{ prefix: "1", level: 2, roleId: "r1" }, { prefix: "2", level: 2, roleId: "r2" }] },
    { rewardRules: [{ prefix: "1", level: 1, roleId: "r1" }, { prefix: "2", level: 2, roleId: "r1" }] },
    { rewardRules: [{ prefix: "1", level: 1.5, roleId: "r1" }] },
    { rewardRules: [{ prefix: "1", level: 1, roleId: "not-in-guild" }] },
    { rewardRules: [], drop: { channelId: "c-other", minTalkers: 3 } },
    { rewardRules: [], drop: { channelId: "c1", minTalkers: 0 } },
    { rewardRules: [], drop: { channelId: "c1", minTalkers: 51 } },
    { rewardRules: [], drop: { channelId: "c1", minTalkers: 2.5 } },
  ];

  for (const payload of invalid) {
    assert.throws(
      () => cleanGuildConfig({ rewardRules: [], replaceLowerRoles: true, drop: { channelId: null, minTalkers: 3 }, ...payload }, context),
      ValidationError,
    );
  }
});
