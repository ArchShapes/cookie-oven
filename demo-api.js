/**
 * Browser-only demo adapter used when window.__PREVIEW__ is injected by the
 * preview Worker. Nothing here talks to Discord or to a real runner.
 */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clone = (value) => structuredClone(value);
const DROP_WINDOW_MS = 10 * 60 * 1000;

export function createDemoApi() {
  const channels = [
    { id: "c1", name: "general", type: "text", canView: true, canSend: true, position: 1 },
    { id: "c2", name: "baking-chat", type: "text", canView: true, canSend: true, position: 2 },
    { id: "c3", name: "staff-lounge", type: "text", canView: true, canSend: false, position: 3 },
    { id: "c4", name: "cookie-drops", type: "text", canView: true, canSend: true, position: 4 },
    { id: "c5", name: "announcements", type: "announcement", canView: true, canSend: true, position: 5 },
  ];

  const roles = [
    { id: "r3", name: "level 3", color: "#d94a64", position: 6, assignable: true },
    { id: "r4", name: "level 5", color: "#7c5cff", position: 5, assignable: false },
    { id: "r2", name: "level 2", color: "#e2a04a", position: 4, assignable: true },
    { id: "r1", name: "level 1", color: "#f3b544", position: 3, assignable: true },
    { id: "r5", name: "Cookie Crew", color: "#2f7d65", position: 2, assignable: true },
  ];

  let config = {
    rewardRules: [
      { prefix: "1", level: 1, roleId: "r1" },
      { prefix: "2", level: 2, roleId: "r2" },
      { prefix: "3", level: 3, roleId: "r3" },
    ],
    replaceLowerRoles: true,
    drop: { channelId: "c1", minTalkers: 3 },
  };

  let status = "off";
  let startedAt = null;
  let readyAt = null;
  let nextDropAt = null;
  let currentTalkers = 0;
  let activityId = 3;

  const stats = {
    messages: 146,
    cookies: 176,
    levelUps: 15,
    dropsSent: 4,
    dropsClaimed: 3,
  };

  const activity = [
    {
      id: 3,
      type: "claim",
      text: "Priya claimed the cookie drop in #general and got 10 cookies.",
      at: Date.now() - 3 * 60 * 1000,
    },
    {
      id: 2,
      type: "levelup",
      text: "Maya reached level 3 in #general.",
      at: Date.now() - 12 * 60 * 1000,
    },
    {
      id: 1,
      type: "drop",
      text: "Cookie drop posted in #general. First click gets 10 cookies.",
      at: Date.now() - 40 * 60 * 1000,
    },
  ];

  function pushActivity(type, text) {
    activity.unshift({ id: ++activityId, type, text, at: Date.now() });
    activity.length = Math.min(activity.length, 20);
  }

  function ensureClock() {
    if (status === "online" && nextDropAt && Date.now() >= nextDropAt) {
      nextDropAt = Date.now() + DROP_WINDOW_MS;
      currentTalkers = 0;
    }
  }

  function requireOnline() {
    if (status !== "online") {
      throw new Error("Turn the bot on to edit server settings.");
    }
  }

  function getStatus() {
    ensureClock();
    const online = status === "online";
    return {
      previewMode: true,
      bot: {
        status,
        id: "100000000000000001",
        tag: "Cookie Oven#0001",
        username: "Cookie Oven",
        avatar: null,
        startedAt,
        readyAt,
        lastError: null,
        ping: online ? 42 : null,
        guildCount: online ? 1 : 0,
        inviteUrl:
          "https://discord.com/oauth2/authorize?client_id=100000000000000001&permissions=268504064&scope=bot",
      },
      guilds: online
        ? [
            {
              id: "g1",
              name: "The Cookie Club",
              icon: null,
              memberCount: 128,
              nextDropAt,
              currentTalkers,
            },
          ]
        : [],
      activity: clone(activity),
      stats: clone(stats),
      rate: {
        cookiesPerMessage: 1,
        cookiesPerLevel: 10,
        dropAmount: 10,
        dropIntervalMs: DROP_WINDOW_MS,
        defaultMinTalkers: 3,
        maxMinTalkers: 50,
      },
    };
  }

  function warningsFor(candidate) {
    const warnings = [];
    const roleById = new Map(roles.map((role) => [role.id, role]));
    if (
      candidate.rewardRules.some((rule) => {
        const role = roleById.get(rule.roleId);
        return role && !role.assignable;
      })
    ) {
      warnings.push("One or more reward roles sit above the bot's highest role. Drag the bot's role above them in Server Settings → Roles.");
    }
    return warnings;
  }

  function getConfig() {
    requireOnline();
    ensureClock();
    return {
      guild: { id: "g1", name: "The Cookie Club", icon: null },
      config: clone(config),
      roles: clone(roles),
      channels: clone(channels),
      permissions: { manageRoles: true },
      warnings: warningsFor(config),
      dropState: {
        currentTalkers,
        nextDropAt,
        windowStartedAt: nextDropAt ? nextDropAt - DROP_WINDOW_MS : null,
      },
    };
  }

  function validateConfig(payload) {
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.rewardRules)) {
      throw new Error("Send a configuration object.");
    }
    if (payload.rewardRules.length > 50) throw new Error("Keep it to 50 level roles or fewer.");

    const prefixes = new Set();
    const levels = new Set();
    const usedRoles = new Set();
    const roleIds = new Set(roles.map((role) => role.id));
    const rules = [];

    for (const rawRule of payload.rewardRules) {
      const prefix = String(rawRule?.prefix ?? "").trim();
      const level = Number(rawRule?.level);
      const roleId = String(rawRule?.roleId ?? "");
      if (!prefix) throw new Error("Give the level role a prefix, such as 1.");
      if ([...prefix].length > 12) throw new Error("Keep each prefix to 12 characters or fewer.");
      if (!Number.isInteger(level) || level < 1 || level > 1000) {
        throw new Error("Levels must be whole numbers from 1 to 1000.");
      }
      if (!roleIds.has(roleId)) throw new Error("Pick a role that exists in this server.");
      if (prefixes.has(prefix.toLowerCase())) throw new Error(`The prefix "${prefix}" is already in use.`);
      if (levels.has(level)) throw new Error(`Level ${level} already has a role.`);
      if (usedRoles.has(roleId)) throw new Error("That role is already assigned to another level.");
      prefixes.add(prefix.toLowerCase());
      levels.add(level);
      usedRoles.add(roleId);
      rules.push({ prefix, level, roleId });
    }
    rules.sort((a, b) => a.level - b.level);

    const rawDrop = payload.drop && typeof payload.drop === "object" ? payload.drop : {};
    const channelId = rawDrop.channelId ? String(rawDrop.channelId) : null;
    if (channelId) {
      const channel = channels.find((item) => item.id === channelId);
      if (!channel || !channel.canSend) {
        throw new Error("The bot cannot send messages in that channel. Pick another channel.");
      }
    }
    const minTalkers = Number(rawDrop.minTalkers ?? 3);
    if (!Number.isInteger(minTalkers) || minTalkers < 1 || minTalkers > 50) {
      throw new Error("Minimum talkers must be a whole number from 1 to 50.");
    }
    return {
      rewardRules: rules,
      replaceLowerRoles: payload.replaceLowerRoles !== false,
      drop: { channelId, minTalkers },
    };
  }

  function saveConfig(payload) {
    requireOnline();
    const clean = validateConfig(payload);
    const channelChanged = clean.drop.channelId !== config.drop.channelId;
    config = clean;
    if (channelChanged) {
      currentTalkers = 0;
      if (config.drop.channelId) nextDropAt = Date.now() + DROP_WINDOW_MS;
    }
    return getConfig();
  }

  return {
    async status() {
      return getStatus();
    },

    async startBot(token) {
      if (status !== "off") throw new Error("The bot is already on. Turn it off before starting it again.");
      if (!String(token ?? "").trim()) throw new Error("Paste a token first. Any text works in this preview.");
      status = "starting";
      await wait(700);
      status = "online";
      startedAt = Date.now();
      readyAt = Date.now();
      nextDropAt = Date.now() + DROP_WINDOW_MS;
      currentTalkers = 2;
      pushActivity("info", "Demo bot is on. Cookie counting has started.");
      return getStatus();
    },

    async stopBot() {
      status = "off";
      startedAt = null;
      readyAt = null;
      nextDropAt = null;
      currentTalkers = 0;
      pushActivity("info", "Bot turned off.");
      return getStatus();
    },

    async getConfig() {
      return getConfig();
    },

    async saveConfig(payload) {
      return saveConfig(payload);
    },
  };
}
