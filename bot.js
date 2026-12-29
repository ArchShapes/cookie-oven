import {
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  PermissionsBitField,
} from "discord.js";
import {
  BOT_PERMISSIONS,
  COOKIES_PER_LEVEL,
  COOKIES_PER_MESSAGE,
  DEFAULT_MIN_TALKERS,
  DROP_AMOUNT,
  DROP_BUTTON_PREFIX,
  DROP_INTERVAL_MS,
  MAX_MIN_TALKERS,
} from "./constants.js";
import { describeDiscordError, roleChangesForLevel } from "./engine.js";
import { HttpError } from "./errors.js";
import {
  buildDropContainer,
  buildDropPayload,
  buildLevelUpPayload,
} from "./messages.js";
import { cleanGuildConfig } from "./validation.js";

const TEXT_CHANNEL_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildAnnouncement]);
const MAX_ACTIVITY_ITEMS = 40;

export function createDiscordClient() {
  return new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
  });
}

function memberName(member, user, fallback = "Member") {
  return (
    member?.displayName ||
    user?.globalName ||
    user?.username ||
    fallback
  );
}

function iconFor(guild) {
  try {
    return guild.iconURL?.({ size: 128, extension: "png" }) ?? null;
  } catch {
    return null;
  }
}

/**
 * Owns one Discord Gateway connection at a time. The bot token is passed to
 * discord.js and kept only by the client in memory. It is never logged, written
 * to disk, or included in status objects.
 */
export class BotManager {
  constructor({
    store,
    createClient = createDiscordClient,
    intervalMs = DROP_INTERVAL_MS,
    now = () => Date.now(),
    logger = console,
    readyTimeoutMs = 25_000,
  }) {
    this.store = store;
    this.createClient = createClient;
    this.intervalMs = intervalMs;
    this.now = now;
    this.logger = logger;
    this.readyTimeoutMs = readyTimeoutMs;

    this._client = null;
    this._status = "off";
    this._lastError = null;
    this._startedAt = null;
    this._readyAt = null;
    this._guildTimers = new Map();
    this._windows = new Map();
    this._activity = [];
    this._activityId = 0;
    this._attachedClients = new WeakSet();
    this._operation = Promise.resolve();
  }

  _enqueue(task) {
    const result = this._operation.then(task, task);
    this._operation = result.catch(() => {});
    return result;
  }

  start(token) {
    return this._enqueue(() => this._startNow(token));
  }

  stop() {
    return this._enqueue(() => this._stopNow());
  }

  isOnline() {
    return Boolean(this._client) && (this._status === "online" || this._status === "reconnecting");
  }

  get readyClient() {
    return this.isOnline() ? this._client : null;
  }

  async _startNow(token) {
    if (this._client || this._status !== "off") {
      throw new HttpError(409, "The bot is already on. Turn it off before starting it again.");
    }

    const cleaned = typeof token === "string" ? token.trim() : "";
    if (!cleaned) {
      throw new HttpError(400, "Paste your bot token first.");
    }
    if (cleaned.length < 20 || /\s/.test(cleaned)) {
      throw new HttpError(400, "That does not look like a Discord bot token. Copy the whole token from the Developer Portal.");
    }

    this._lastError = null;
    this._status = "starting";

    let client;
    try {
      client = this.createClient();
      const readyAt = await this._waitUntilReady(client, cleaned);
      this._client = client;
      this._startedAt = readyAt;
      this._readyAt = readyAt;
      this._status = "online";
      this._scheduleGuildTimers();
      this._pushActivity({
        type: "info",
        text: `${client.user?.username ?? "The bot"} is on. Cookie counting has started.`,
      });
      return this.getStatus();
    } catch (error) {
      if (client) {
        try {
          await client.destroy();
        } catch {
          // The connection never became usable.
        }
      }
      this._client = null;
      this._status = "off";
      this._startedAt = null;
      this._readyAt = null;
      const message = describeDiscordError(error, cleaned);
      this._lastError = message;
      this._pushActivity({ type: "error", text: message });
      throw new HttpError(/token/i.test(message) ? 401 : 502, message);
    }
  }

  async _stopNow() {
    const client = this._client;
    if (!client) {
      this._status = "off";
      return this.getStatus();
    }

    this._status = "stopping";
    this._client = null;
    this._clearGuildTimers();
    this._windows.clear();

    try {
      await client.destroy();
    } catch (error) {
      this.logger.warn?.("Discord client did not close cleanly:", describeDiscordError(error));
    }

    const wasOn = this._status !== "off";
    this._status = "off";
    this._startedAt = null;
    this._readyAt = null;
    this._lastError = null;
    if (wasOn) {
      this._pushActivity({ type: "info", text: "Bot turned off." });
    }
    return this.getStatus();
  }

  _attachHandlers(client) {
    if (this._attachedClients.has(client)) return;
    this._attachedClients.add(client);

    client.on(Events.MessageCreate, (message) => {
      if (this._client !== client) return;
      this._onMessage(client, message).catch((error) => this._onInternalError(client, error));
    });

    client.on(Events.InteractionCreate, (interaction) => {
      if (this._client !== client) return;
      this._onInteraction(client, interaction).catch((error) => this._onInternalError(client, error));
    });

    client.on(Events.Error, (error) => {
      if (this._client !== client) return;
      const message = describeDiscordError(error);
      this._lastError = message;
      this._pushActivity({ type: "error", text: message });
      this.logger.error?.("Discord client error:", message);
    });

    client.on(Events.ShardDisconnect, () => {
      if (this._client !== client) return;
      this._status = "reconnecting";
    });

    client.on(Events.ShardReconnect, () => {
      if (this._client !== client) return;
      this._status = "reconnecting";
    });

    for (const event of [Events.ShardResume, Events.ShardReady]) {
      client.on(event, () => {
        if (this._client !== client) return;
        if (this._status === "reconnecting") this._status = "online";
      });
    }

    client.on(Events.GuildCreate, (guild) => {
      if (this._client !== client) return;
      this._scheduleGuildTimer(guild.id);
    });

    client.on(Events.GuildDelete, (guild) => {
      if (this._client !== client) return;
      this._clearGuildTimer(guild.id);
      this._windows.delete(guild.id);
    });
  }

  _waitUntilReady(client, token) {
    this._attachHandlers(client);

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error = null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        client.off(Events.ClientReady, onReady);
        client.off(Events.Error, onError);
        if (error) reject(error);
        else resolve(this.now());
      };
      const onReady = () => finish();
      const onError = (error) => finish(error);
      const timer = setTimeout(
        () => finish(new Error("Discord took too long to connect. Check the connection and try again.")),
        this.readyTimeoutMs,
      );

      client.once(Events.ClientReady, onReady);
      client.once(Events.Error, onError);

      Promise.resolve()
        .then(() => client.login(token))
        .catch((error) => finish(error));
    });
  }

  _scheduleGuildTimers() {
    if (!this._client) return;
    for (const guildId of this._client.guilds.cache.keys()) {
      this._scheduleGuildTimer(guildId);
    }
  }

  _scheduleGuildTimer(guildId) {
    if (this._guildTimers.has(guildId)) return;
    const entry = { nextDropAt: this.now() + this.intervalMs, timer: null };
    entry.timer = setInterval(() => {
      entry.nextDropAt = this.now() + this.intervalMs;
      this.runDropCheck(guildId).catch((error) => this._onInternalError(this._client, error));
    }, this.intervalMs);
    entry.timer.unref?.();
    this._guildTimers.set(guildId, entry);
  }

  _clearGuildTimer(guildId) {
    const entry = this._guildTimers.get(guildId);
    if (!entry) return;
    clearInterval(entry.timer);
    this._guildTimers.delete(guildId);
  }

  _clearGuildTimers() {
    for (const guildId of [...this._guildTimers.keys()]) {
      this._clearGuildTimer(guildId);
    }
  }

  _onInternalError(client, error) {
    if (client && this._client !== client) return;
    const message = describeDiscordError(error);
    this.logger.error?.("Internal bot error:", message);
    this._pushActivity({ type: "error", text: message });
  }

  _pushActivity({ type, text, guildId = null, channelId = null }) {
    const at = this.now();
    const latest = this._activity[0];
    if (latest && latest.type === type && latest.text === text && at - latest.at < 60_000) {
      return;
    }
    this._activity.unshift({
      id: ++this._activityId,
      type,
      text,
      guildId,
      channelId,
      at,
    });
    if (this._activity.length > MAX_ACTIVITY_ITEMS) {
      this._activity.length = MAX_ACTIVITY_ITEMS;
    }
  }

  async _onMessage(client, message) {
    if (!message?.guild || !message.author || message.author.bot || message.system) return;

    const guildId = message.guild.id;
    const channelId = message.channelId ?? message.channel?.id;
    const userId = message.author.id;
    if (!guildId || !channelId || !userId) return;

    const config = this.store.getConfig(guildId);
    this._recordActivity(guildId, channelId, config, userId);

    const result = this.store.addMessage(guildId, userId);
    if (result.levelsGained === 0) return;

    await this._handleLevelUp({
      client,
      guildId,
      guild: message.guild,
      channel: message.channel,
      channelId,
      userId,
      displayName: memberName(message.member, message.author),
      level: result.level,
      member: message.member,
    });
  }

  _recordActivity(guildId, channelId, config, userId) {
    const dropChannelId = config.drop.channelId;
    if (!dropChannelId || channelId !== dropChannelId) return;

    const existing = this._windows.get(guildId);
    if (!existing || existing.channelId !== dropChannelId) {
      this._windows.set(guildId, {
        channelId: dropChannelId,
        users: new Set([userId]),
        startedAt: this.now(),
      });
      return;
    }
    existing.users.add(userId);
  }

  _currentTalkers(guildId, channelId) {
    if (!channelId) return 0;
    const window = this._windows.get(guildId);
    return window && window.channelId === channelId ? window.users.size : 0;
  }

  async _handleLevelUp({
    client,
    guildId,
    guild = null,
    channel = null,
    channelId = null,
    userId,
    displayName,
    level,
    member = null,
  }) {
    const liveGuild = guild ?? channel?.guild ?? client.guilds.cache.get(guildId);
    const channelName = channel?.name ? `#${channel.name}` : "the cookie drop channel";
    const config = this.store.getConfig(guildId);
    const changes = roleChangesForLevel(config.rewardRules, level, config.replaceLowerRoles);

    this._pushActivity({
      type: "levelup",
      text: `${displayName} reached level ${level} in ${channelName}.`,
      guildId,
      channelId: channel?.id ?? channelId,
    });

    const work = [];

    if (changes.add.length > 0 || changes.remove.length > 0) {
      work.push(
        this._applyRoleChanges({
          client,
          guild: liveGuild,
          userId,
          displayName,
          level,
          changes,
          member,
        }).catch((error) => {
          this.logger.error?.("Level role update failed:", describeDiscordError(error));
          this._pushActivity({
            type: "error",
            text: `Couldn't update ${displayName}'s level role. Give the bot Manage Roles and move its role above the reward roles.`,
            guildId,
            channelId: channel?.id ?? channelId,
          });
        }),
      );
    }

    work.push(this._announceLevelUp(channel, userId, level, channelName, guildId));
    await Promise.allSettled(work);
  }

  async _applyRoleChanges({ client, guild, userId, level, changes, member }) {
    if (!guild) throw new Error("Guild unavailable.");
    const target =
      member && typeof member.roles?.add === "function"
        ? member
        : await guild.members.fetch(userId);

    const reason = `Reached level ${level}`;
    if (changes.add.length > 0) {
      await target.roles.add(changes.add, reason);
    }
    if (changes.remove.length > 0) {
      await target.roles.remove(changes.remove, reason);
    }
  }

  async _announceLevelUp(channel, userId, level, channelName, guildId) {
    if (!channel || typeof channel.send !== "function") {
      this._pushActivity({
        type: "error",
        text: `Couldn't announce the level-up in ${channelName}. Check that the bot can send messages there.`,
        guildId,
      });
      return;
    }
    try {
      await channel.send(buildLevelUpPayload(userId, level));
    } catch (error) {
      this.logger.error?.("Level-up announcement failed:", describeDiscordError(error));
      this._pushActivity({
        type: "error",
        text: `Couldn't announce the level-up in ${channelName}. Check that the bot can send messages there.`,
        guildId,
      });
    }
  }

  /**
   * One 10-minute drop window. Called by the guild timer and exposed so tests
   * can trigger the same code path without waiting ten minutes.
   */
  async runDropCheck(guildId) {
    const client = this.readyClient;
    if (!client || this._status === "stopping") {
      return { sent: false, reason: "offline" };
    }

    const guild = client.guilds.cache.get(guildId);
    if (!guild) return { sent: false, reason: "guild-unavailable" };

    const config = this.store.getConfig(guildId);
    const channelId = config.drop.channelId;
    if (!channelId) {
      this._windows.delete(guildId);
      return { sent: false, reason: "no-channel" };
    }

    const previous = this._windows.get(guildId);
    const talkers = previous && previous.channelId === channelId ? previous.users.size : 0;
    this._windows.set(guildId, {
      channelId,
      users: new Set(),
      startedAt: this.now(),
    });

    if (talkers < config.drop.minTalkers) {
      return { sent: false, reason: "not-enough-talkers", talkers };
    }

    let channel;
    try {
      channel = await guild.channels.fetch(channelId);
    } catch (error) {
      channel = null;
    }
    const channelName = channel?.name ? `#${channel.name}` : "the drop channel";

    if (!channel || typeof channel.send !== "function") {
      this._pushActivity({
        type: "error",
        text: `Couldn't post a cookie drop in ${channelName}. Check that the channel still exists and the bot can send messages there.`,
        guildId,
        channelId,
      });
      return { sent: false, reason: "channel-unavailable", talkers };
    }

    const drop = this.store.createDrop({
      guildId,
      channelId,
      amount: DROP_AMOUNT,
    });

    try {
      const message = await channel.send(buildDropPayload(drop));
      this.store.attachDropMessage(drop.id, message.id);
      this.store.markDropSent(guildId);
      this._pushActivity({
        type: "drop",
        text: `Cookie drop posted in ${channelName}. First click gets ${DROP_AMOUNT} cookies.`,
        guildId,
        channelId,
      });
      return { sent: true, dropId: drop.id, messageId: message.id, talkers };
    } catch (error) {
      this.store.deleteDrop(drop.id);
      this.logger.error?.("Cookie drop send failed:", describeDiscordError(error));
      this._pushActivity({
        type: "error",
        text: `Couldn't post a cookie drop in ${channelName}. Check that the bot can send messages there.`,
        guildId,
        channelId,
      });
      return { sent: false, reason: "send-failed", talkers };
    }
  }

  async _onInteraction(client, interaction) {
    if (typeof interaction?.isButton !== "function" || !interaction.isButton()) return;
    const customId = String(interaction.customId ?? "");
    if (!customId.startsWith(DROP_BUTTON_PREFIX)) return;
    const dropId = customId.slice(DROP_BUTTON_PREFIX.length);
    if (!dropId) return;
    await this._handleDropClaim(client, interaction, dropId);
  }

  async _replyEphemeral(interaction, content) {
    try {
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
      } else {
        await interaction.reply({ content, flags: MessageFlags.Ephemeral });
      }
    } catch (error) {
      this.logger.warn?.("Could not reply to a drop click:", describeDiscordError(error));
    }
  }

  async _handleDropClaim(client, interaction, dropId) {
    const guildId = interaction.guildId;
    if (!guildId) {
      await this._replyEphemeral(interaction, "This cookie drop only works inside a server.");
      return;
    }

    const drop = this.store.getDrop(dropId);
    if (!drop || drop.guildId !== guildId) {
      await this._replyEphemeral(interaction, "This cookie drop is no longer available.");
      return;
    }

    const userId = interaction.user.id;
    const displayName = memberName(interaction.member, interaction.user);
    const claim = this.store.claimDrop(dropId, guildId, userId, displayName);

    if (!claim.ok) {
      const message =
        claim.reason === "claimed" && claim.drop?.claimedBy
          ? `This cookie drop was already claimed by <@${claim.drop.claimedBy}>!`
          : "This cookie drop is no longer available.";
      await this._replyEphemeral(interaction, message);
      return;
    }

    // The claim is locked in before any network call, so only one click can
    // ever reach this point for a given drop.
    const result = this.store.addDropCookies(guildId, userId, claim.drop.amount);
    await this._replyEphemeral(
      interaction,
      `You got ${claim.drop.amount} cookies! 🍪 You're now at level ${result.level} with ${result.cookies} cookies in total.`,
    );

    let channel = client.channels.cache?.get(drop.channelId) ?? null;
    if (!channel) {
      try {
        channel = await client.channels.fetch(drop.channelId);
      } catch {
        channel = null;
      }
    }
    const channelName = channel?.name ? `#${channel.name}` : "the drop channel";

    this._pushActivity({
      type: "claim",
      text: `${displayName} claimed the cookie drop in ${channelName} and got ${claim.drop.amount} cookies.`,
      guildId,
      channelId: drop.channelId,
    });

    const work = [this._disableClaimedDrop(channel, claim.drop, channelName, guildId)];
    if (result.levelsGained > 0) {
      work.push(
        this._handleLevelUp({
          client,
          guildId,
          guild: channel?.guild ?? client.guilds.cache.get(guildId) ?? null,
          channel,
          channelId: drop.channelId,
          userId,
          displayName,
          level: result.level,
          member: interaction.member,
        }),
      );
    }
    await Promise.allSettled(work);
  }

  async _disableClaimedDrop(channel, drop, channelName, guildId) {
    if (!channel || !drop.messageId) return;
    try {
      const message = await channel.messages.fetch(drop.messageId);
      await message.edit({
        components: [buildDropContainer(drop)],
        flags: MessageFlags.IsComponentsV2,
      });
    } catch (error) {
      this.logger.error?.("Claimed drop update failed:", describeDiscordError(error));
      this._pushActivity({
        type: "error",
        text: `Couldn't disable the claimed button in ${channelName}. Anyone who clicks again will still be told it is already claimed.`,
        guildId,
        channelId: drop.channelId,
      });
    }
  }

  _getLiveGuild(guildId) {
    const client = this.readyClient;
    if (!client) {
      throw new HttpError(409, "Turn the bot on to edit server settings.");
    }
    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      throw new HttpError(404, "The bot is not in that server anymore.");
    }
    return guild;
  }

  _guildContext(guild) {
    const me = guild.members?.me ?? null;
    const canManageRoles = Boolean(
      me?.permissions?.has?.(PermissionsBitField.Flags.ManageRoles),
    );
    const botHighestPosition = me?.roles?.highest?.position ?? -1;

    const roles = [];
    for (const role of guild.roles.cache.values()) {
      if (role.id === guild.id || role.managed) continue;
      roles.push({
        id: role.id,
        name: role.name,
        color: role.color ? `#${role.color.toString(16).padStart(6, "0")}` : null,
        position: role.position,
        assignable: canManageRoles && role.position < botHighestPosition,
      });
    }
    roles.sort((a, b) => b.position - a.position || a.name.localeCompare(b.name));

    const channels = [];
    for (const channel of guild.channels.cache.values()) {
      if (!TEXT_CHANNEL_TYPES.has(channel.type)) continue;
      const permissions = channel.permissionsFor?.(me) ?? null;
      const canView = Boolean(permissions?.has?.(PermissionsBitField.Flags.ViewChannel));
      const canSend = Boolean(
        canView && permissions?.has?.(PermissionsBitField.Flags.SendMessages),
      );
      channels.push({
        id: channel.id,
        name: channel.name,
        type: channel.type === ChannelType.GuildAnnouncement ? "announcement" : "text",
        canView,
        canSend,
        position: channel.rawPosition ?? channel.position ?? 0,
      });
    }
    channels.sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));

    return {
      roles,
      channels,
      canManageRoles,
      roleIds: new Set(roles.map((role) => role.id)),
      sendableChannelIds: new Set(
        channels.filter((channel) => channel.canSend).map((channel) => channel.id),
      ),
    };
  }

  getGuildConfigView(guildId) {
    const guild = this._getLiveGuild(guildId);
    const context = this._guildContext(guild);
    const config = this.store.getConfig(guildId);
    const timer = this._guildTimers.get(guildId);
    const window = this._windows.get(guildId);
    const warnings = [];

    if (!context.canManageRoles) {
      warnings.push("The bot needs the Manage Roles permission to hand out level roles.");
    }
    const roleById = new Map(context.roles.map((role) => [role.id, role]));
    if (
      config.rewardRules.some((rule) => {
        const role = roleById.get(rule.roleId);
        return role && !role.assignable;
      })
    ) {
      warnings.push("One or more reward roles sit above the bot's highest role. Drag the bot's role above them in Server Settings → Roles.");
    }

    return {
      guild: {
        id: guild.id,
        name: guild.name,
        icon: iconFor(guild),
      },
      config,
      roles: context.roles,
      channels: context.channels,
      permissions: {
        manageRoles: context.canManageRoles,
      },
      warnings,
      dropState: {
        currentTalkers: this._currentTalkers(guildId, config.drop.channelId),
        nextDropAt: timer?.nextDropAt ?? null,
        windowStartedAt:
          window && window.channelId === config.drop.channelId ? window.startedAt : null,
      },
    };
  }

  updateGuildConfig(guildId, payload) {
    const guild = this._getLiveGuild(guildId);
    const context = this._guildContext(guild);
    const clean = cleanGuildConfig(payload, {
      roleIds: context.roleIds,
      sendableChannelIds: context.sendableChannelIds,
    });
    this.store.setConfig(guildId, clean);

    // A channel change starts a fresh talker window. The timer itself keeps
    // its original ten-minute cadence.
    const window = this._windows.get(guildId);
    if (window && window.channelId !== clean.drop.channelId) {
      this._windows.delete(guildId);
    }

    return this.getGuildConfigView(guildId);
  }

  getStatus() {
    const client = this.readyClient;
    const guilds = [];
    if (client) {
      for (const guild of client.guilds.cache.values()) {
        const config = this.store.getConfig(guild.id);
        guilds.push({
          id: guild.id,
          name: guild.name,
          icon: iconFor(guild),
          memberCount: guild.memberCount ?? null,
          nextDropAt: this._guildTimers.get(guild.id)?.nextDropAt ?? null,
          currentTalkers: this._currentTalkers(guild.id, config.drop.channelId),
        });
      }
    }
    guilds.sort((a, b) => a.name.localeCompare(b.name));

    const user = client?.user ?? null;
    const inviteUrl = user?.id
      ? `https://discord.com/oauth2/authorize?client_id=${user.id}&permissions=${BOT_PERMISSIONS}&scope=bot`
      : null;

    return {
      previewMode: false,
      bot: {
        status: this._status,
        id: user?.id ?? null,
        tag: user?.tag ?? null,
        username: user?.username ?? null,
        avatar: user?.displayAvatarURL?.({ size: 128, extension: "png" }) ?? null,
        startedAt: this._startedAt,
        readyAt: this._readyAt,
        lastError: this._lastError,
        ping: Number.isFinite(client?.ws?.ping) ? Math.max(0, Math.round(client.ws.ping)) : null,
        guildCount: guilds.length,
        inviteUrl,
      },
      guilds,
      activity: this._activity.slice(0, 20),
      stats: this.store.getTotals(),
      rate: {
        cookiesPerMessage: COOKIES_PER_MESSAGE,
        cookiesPerLevel: COOKIES_PER_LEVEL,
        dropAmount: DROP_AMOUNT,
        dropIntervalMs: this.intervalMs,
        defaultMinTalkers: DEFAULT_MIN_TALKERS,
        maxMinTalkers: MAX_MIN_TALKERS,
      },
    };
  }
}
