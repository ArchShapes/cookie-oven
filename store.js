import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  COOKIES_PER_LEVEL,
  DEFAULT_MIN_TALKERS,
  MAX_MIN_TALKERS,
} from "./constants.js";

const clone = (value) => structuredClone(value);

function emptyTotals() {
  return {
    messages: 0,
    cookies: 0,
    levelUps: 0,
    dropsSent: 0,
    dropsClaimed: 0,
  };
}

function emptyGuild() {
  return {
    rewardRules: [],
    replaceLowerRoles: true,
    drop: { channelId: null, minTalkers: DEFAULT_MIN_TALKERS },
    profiles: {},
    totals: emptyTotals(),
  };
}

function levelFor(cookies) {
  return Math.floor(cookies / COOKIES_PER_LEVEL);
}

/**
 * A small synchronous JSON store. Writes are atomic (temp file + rename) and
 * the file is owner-readable only. Bot tokens are never passed to this class.
 */
export class Store {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = { version: 1, guilds: {}, drops: {} };
    this._load();
  }

  _load() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });

    if (fs.existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
        this.data = {
          version: 1,
          guilds: parsed?.guilds && typeof parsed.guilds === "object" ? parsed.guilds : {},
          drops: parsed?.drops && typeof parsed.drops === "object" ? parsed.drops : {},
        };
      } catch (error) {
        throw new Error(
          `Could not read ${this.filePath}. Fix or move the file before starting the runner: ${error.message}`,
        );
      }
    }

    for (const [guildId, guild] of Object.entries(this.data.guilds)) {
      this.data.guilds[guildId] = this._repairGuild(guild);
    }
    this._write();
  }

  _repairGuild(raw) {
    const drop = raw?.drop && typeof raw.drop === "object" ? raw.drop : {};
    return {
      rewardRules: Array.isArray(raw?.rewardRules) ? raw.rewardRules : [],
      replaceLowerRoles: raw?.replaceLowerRoles !== false,
      drop: {
        channelId: typeof drop.channelId === "string" ? drop.channelId : null,
        minTalkers: Number.isInteger(drop.minTalkers)
          ? Math.min(MAX_MIN_TALKERS, Math.max(1, drop.minTalkers))
          : DEFAULT_MIN_TALKERS,
      },
      profiles: raw?.profiles && typeof raw.profiles === "object" ? raw.profiles : {},
      totals: { ...emptyTotals(), ...(raw?.totals ?? {}) },
    };
  }

  _write() {
    const tempPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(this.data, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tempPath, this.filePath);
    try {
      fs.chmodSync(this.filePath, 0o600);
    } catch {
      // Best effort on filesystems that do not support chmod.
    }
  }

  ensureGuild(guildId) {
    if (!this.data.guilds[guildId]) {
      this.data.guilds[guildId] = emptyGuild();
    }
    return this.data.guilds[guildId];
  }

  getConfig(guildId) {
    const guild = this.ensureGuild(guildId);
    return clone({
      rewardRules: guild.rewardRules,
      replaceLowerRoles: guild.replaceLowerRoles,
      drop: guild.drop,
    });
  }

  setConfig(guildId, config) {
    const guild = this.ensureGuild(guildId);
    guild.rewardRules = clone(config.rewardRules);
    guild.replaceLowerRoles = config.replaceLowerRoles;
    guild.drop = clone(config.drop);
    this._write();
    return this.getConfig(guildId);
  }

  getProfile(guildId, userId) {
    const guild = this.ensureGuild(guildId);
    const profile = guild.profiles[userId] ?? { cookies: 0, messages: 0 };
    return {
      cookies: profile.cookies,
      messages: profile.messages,
      level: levelFor(profile.cookies),
      progress: profile.cookies % COOKIES_PER_LEVEL,
    };
  }

  addMessage(guildId, userId) {
    return this._addCookies(guildId, userId, 1, "message");
  }

  addDropCookies(guildId, userId, amount) {
    return this._addCookies(guildId, userId, amount, "drop");
  }

  _addCookies(guildId, userId, amount, source) {
    const guild = this.ensureGuild(guildId);
    const profile = (guild.profiles[userId] ??= { cookies: 0, messages: 0 });
    const previousLevel = levelFor(profile.cookies);

    profile.cookies += amount;
    if (source === "message") {
      profile.messages += 1;
      guild.totals.messages += 1;
    }
    guild.totals.cookies += amount;

    const level = levelFor(profile.cookies);
    const levelsGained = Math.max(0, level - previousLevel);
    if (levelsGained > 0) {
      guild.totals.levelUps += levelsGained;
    }

    this._write();
    return {
      cookies: profile.cookies,
      messages: profile.messages,
      level,
      progress: profile.cookies % COOKIES_PER_LEVEL,
      previousLevel,
      levelsGained,
    };
  }

  createDrop({ guildId, channelId, amount }) {
    const drop = {
      id: randomUUID(),
      guildId,
      channelId,
      amount,
      messageId: null,
      createdAt: Date.now(),
      claimedBy: null,
      claimedByName: null,
      claimedAt: null,
    };
    this.data.drops[drop.id] = drop;
    this._write();
    return clone(drop);
  }

  attachDropMessage(dropId, messageId) {
    const drop = this.data.drops[dropId];
    if (!drop) return;
    drop.messageId = messageId;
    this._write();
  }

  markDropSent(guildId) {
    const guild = this.ensureGuild(guildId);
    guild.totals.dropsSent += 1;
    this._write();
  }

  deleteDrop(dropId) {
    if (!this.data.drops[dropId]) return;
    delete this.data.drops[dropId];
    this._write();
  }

  getDrop(dropId) {
    const drop = this.data.drops[dropId];
    return drop ? clone(drop) : null;
  }

  /**
   * Claims a drop synchronously. Because Node runs this on one thread, checking
   * and setting claimedBy without an await between them makes this a one-winner
   * operation even when many people click at once.
   */
  claimDrop(dropId, guildId, userId, userName) {
    const drop = this.data.drops[dropId];
    if (!drop || drop.guildId !== guildId) {
      return { ok: false, reason: "missing" };
    }
    if (drop.claimedBy) {
      return { ok: false, reason: "claimed", drop: clone(drop) };
    }

    drop.claimedBy = userId;
    drop.claimedByName = userName;
    drop.claimedAt = Date.now();
    this.ensureGuild(guildId).totals.dropsClaimed += 1;
    this._write();
    return { ok: true, drop: clone(drop) };
  }

  getTotals() {
    const totals = emptyTotals();
    for (const guild of Object.values(this.data.guilds)) {
      for (const key of Object.keys(totals)) {
        totals[key] += guild.totals[key] ?? 0;
      }
    }
    return totals;
  }
}
