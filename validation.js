import {
  DEFAULT_MIN_TALKERS,
  MAX_LEVEL,
  MAX_MIN_TALKERS,
  MAX_REWARD_RULES,
} from "./constants.js";

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
  }
}

function fail(message) {
  throw new ValidationError(message);
}

/**
 * Validates the full per-guild config sent by the dashboard.
 * `context.roleIds` contains every role in the guild that can be configured.
 * `context.sendableChannelIds` contains text channels the bot can post in.
 */
export function cleanGuildConfig(payload, context) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    fail("Send a configuration object.");
  }

  const rawRules = payload.rewardRules ?? [];
  if (!Array.isArray(rawRules)) fail("Level roles must be a list.");
  if (rawRules.length > MAX_REWARD_RULES) {
    fail(`Keep it to ${MAX_REWARD_RULES} level roles or fewer.`);
  }

  const prefixes = new Set();
  const levels = new Set();
  const roles = new Set();
  const rules = [];

  for (const rawRule of rawRules) {
    if (!rawRule || typeof rawRule !== "object") fail("Each level role needs a prefix, level, and role.");

    const prefix = String(rawRule.prefix ?? "").trim();
    const prefixLength = [...prefix].length;
    if (!prefix) fail("Give the level role a prefix, such as 1.");
    if (prefixLength > 12) fail("Keep each prefix to 12 characters or fewer.");
    if (/[\u0000-\u001f\u007f]/.test(prefix)) fail("Prefixes cannot contain line breaks or control characters.");

    const level = Number(rawRule.level);
    if (!Number.isInteger(level) || level < 1 || level > MAX_LEVEL) {
      fail(`Levels must be whole numbers from 1 to ${MAX_LEVEL}.`);
    }

    const roleId = String(rawRule.roleId ?? "");
    if (!context.roleIds.has(roleId)) {
      fail("Pick a role that exists in this server and is not managed by an integration.");
    }

    const prefixKey = prefix.toLowerCase();
    if (prefixes.has(prefixKey)) fail(`The prefix "${prefix}" is already in use.`);
    if (levels.has(level)) fail(`Level ${level} already has a role.`);
    if (roles.has(roleId)) fail("That role is already assigned to another level.");

    prefixes.add(prefixKey);
    levels.add(level);
    roles.add(roleId);
    rules.push({ prefix, level, roleId });
  }

  rules.sort((a, b) => a.level - b.level);

  const rawDrop = payload.drop && typeof payload.drop === "object" ? payload.drop : {};
  const channelId = rawDrop.channelId ? String(rawDrop.channelId) : null;
  if (channelId && !context.sendableChannelIds.has(channelId)) {
    fail("The bot cannot send messages in that channel. Pick another channel or check its permissions.");
  }

  const minTalkers = Number(rawDrop.minTalkers ?? DEFAULT_MIN_TALKERS);
  if (!Number.isInteger(minTalkers) || minTalkers < 1 || minTalkers > MAX_MIN_TALKERS) {
    fail(`Minimum talkers must be a whole number from 1 to ${MAX_MIN_TALKERS}.`);
  }

  return {
    rewardRules: rules,
    replaceLowerRoles: payload.replaceLowerRoles !== false,
    drop: { channelId, minTalkers },
  };
}
