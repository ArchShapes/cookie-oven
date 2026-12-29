import { EventEmitter } from "node:events";
import {
  ChannelType,
  Events,
  PermissionsBitField,
} from "discord.js";

export function toPlain(payload) {
  return JSON.parse(
    JSON.stringify(payload, (key, value) => {
      if (key === "toJSON" && typeof value === "function") return undefined;
      return typeof value?.toJSON === "function" ? value.toJSON() : value;
    }),
  );
}

export function waitFor(predicate, { timeout = 1500, interval = 10, message = "condition" } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      let value;
      try {
        value = predicate();
      } catch (error) {
        reject(error);
        return;
      }
      if (value) {
        resolve(value);
        return;
      }
      if (Date.now() - started > timeout) {
        reject(new Error(`Timed out waiting for ${message}.`));
        return;
      }
      setTimeout(check, interval);
    };
    check();
  });
}

export function makeFakeWorld({ canManageRoles = true, rolePositions = {} } = {}) {
  const world = {
    loginError: null,
    tokens: [],
    clients: [],
    sent: [],
    edits: [],
    messagesById: new Map(),
    channelById: new Map(),
    memberById: new Map(),
    flock: [],
  };

  const permissionSet = new Set([
    PermissionsBitField.Flags.ViewChannel,
    PermissionsBitField.Flags.SendMessages,
  ]);
  const permissions = {
    has(flags) {
      return Array.isArray(flags) ? flags.every((flag) => permissionSet.has(flag)) : permissionSet.has(flags);
    },
  };

  function makeRole(id, name, position, extra = {}) {
    return { id, name, color: 0xf3b544, position, managed: false, ...extra };
  }

  const rewardOne = makeRole("role1", "level 1", rolePositions.role1 ?? 10);
  const rewardTwo = makeRole("role2", "level 2", rolePositions.role2 ?? 20);
  const rewardThree = makeRole("role3", "level 3", rolePositions.role3 ?? 6);
  const aboveBot = makeRole("roleHigh", "level 99", rolePositions.roleHigh ?? 100);
  const managedRole = makeRole("roleManaged", "Bot Chef", 5, { managed: true });
  const everyone = makeRole("guild1", "@everyone", 0);

  const botRole = makeRole("roleBot", "Cookie Oven", 50);
  const me = {
    id: "bot1",
    permissions: {
      has(flag) {
        return flag === PermissionsBitField.Flags.ManageRoles ? canManageRoles : false;
      },
    },
    roles: { highest: botRole },
  };

  function makeMember(id, displayName, roleIds = []) {
    const member = {
      id,
      displayName,
      user: { id, username: displayName.toLowerCase().replace(/\s+/g, ""), globalName: displayName },
      _roles: new Set(roleIds),
      roleOps: [],
      roles: {
        async add(ids, reason) {
          if (!canManageRoles) throw new Error("Missing Permissions");
          const list = Array.isArray(ids) ? ids : [ids];
          member.roleOps.push({ op: "add", ids: list, reason });
          for (const roleId of list) member._roles.add(roleId);
        },
        async remove(ids, reason) {
          if (!canManageRoles) throw new Error("Missing Permissions");
          const list = Array.isArray(ids) ? ids : [ids];
          member.roleOps.push({ op: "remove", ids: list, reason });
          for (const roleId of list) member._roles.delete(roleId);
        },
      },
    };
    world.memberById.set(id, member);
    return member;
  }

  function makeChannel(id, name, { canSend = true, position = 1, type = ChannelType.GuildText } = {}) {
    const channelPermissions = {
      has(flags) {
        if (!canSend && flags === PermissionsBitField.Flags.SendMessages) return false;
        return Array.isArray(flags) ? flags.every((flag) => permissionSet.has(flag)) : permissionSet.has(flags);
      },
    };
    const channel = {
      id,
      name,
      type,
      rawPosition: position,
      guild: null,
      permissionsFor: () => channelPermissions,
      sent: [],
      async send(payload) {
        const id = `msg-${world.sent.length + 1}`;
        const record = {
          id,
          channelId: id,
          messageId: id,
          payload,
          plain: toPlain(payload),
        };
        world.sent.push(record);
        channel.sent.push(record);
        const message = {
          id,
          channelId: id,
          edits: [],
          async edit(editPayload) {
            const edit = { messageId: id, payload: editPayload, plain: toPlain(editPayload) };
            message.edits.push(edit);
            world.edits.push(edit);
          },
        };
        world.messagesById.set(id, message);
        return message;
      },
      messages: {
        async fetch(id) {
          const message = world.messagesById.get(id);
          if (!message) throw new Error("Unknown Message");
          return message;
        },
      },
    };
    world.channelById.set(id, channel);
    return channel;
  }

  const channelGeneral = makeChannel("chan1", "general", { position: 1 });
  const channelBaking = makeChannel("chanBaking", "baking-chat", { position: 2 });
  const channelDrops = makeChannel("chanDrops", "drops", { position: 3 });
  const channelNoSend = makeChannel("chanNoSend", "staff-lounge", { canSend: false, position: 4 });
  const channelVoice = makeChannel("chanVoice", "Voice", { type: ChannelType.GuildVoice, position: 5 });

  const guild = {
    id: "guild1",
    name: "Test Bakery",
    memberCount: 12,
    iconURL: () => null,
    roles: {
      cache: new Map([
        [everyone.id, everyone],
        [rewardOne.id, rewardOne],
        [rewardTwo.id, rewardTwo],
        [rewardThree.id, rewardThree],
        [aboveBot.id, aboveBot],
        [managedRole.id, managedRole],
        [botRole.id, botRole],
      ]),
    },
    channels: {
      cache: new Map([
        [channelGeneral.id, channelGeneral],
        [channelBaking.id, channelBaking],
        [channelDrops.id, channelDrops],
        [channelNoSend.id, channelNoSend],
        [channelVoice.id, channelVoice],
      ]),
      async fetch(id) {
        return world.channelById.get(id) ?? null;
      },
    },
    members: {
      me,
      cache: world.memberById,
      async fetch(id) {
        const member = world.memberById.get(id);
        if (!member) throw new Error("Unknown Member");
        return member;
      },
    },
  };
  channelGeneral.guild = guild;
  channelBaking.guild = guild;
  channelDrops.guild = guild;
  channelNoSend.guild = guild;
  channelVoice.guild = guild;

  world.guild = guild;
  world.channels = [channelGeneral, channelBaking, channelDrops, channelNoSend, channelVoice];
  world.channelGeneral = channelGeneral;
  world.channelBaking = channelBaking;
  world.channelDrops = channelDrops;
  world.channelNoSend = channelNoSend;

  class FakeClient extends EventEmitter {
    constructor() {
      super();
      this.user = {
        id: "bot1",
        username: "Cookie Oven",
        tag: "Cookie Oven#0001",
        displayAvatarURL: () => null,
      };
      this.ws = { ping: 37 };
      this.guilds = { cache: new Map([[guild.id, guild]]) };
      this.channels = {
        cache: new Map(world.channels.map((channel) => [channel.id, channel])),
        async fetch(id) {
          return world.channelById.get(id) ?? null;
        },
      };
      this.destroyed = false;
      this.ready = false;
    }

    isReady() {
      return this.ready && !this.destroyed;
    }

    login(token) {
      world.tokens.push(token);
      if (world.loginError) return Promise.reject(world.loginError);
      return new Promise((resolve) => {
        queueMicrotask(() => {
          if (this.destroyed) {
            resolve(token);
            return;
          }
          this.ready = true;
          this.emit(Events.ClientReady, this);
          resolve(token);
        });
      });
    }

    async destroy() {
      this.destroyed = true;
      this.ready = false;
    }
  }

  world.createClient = () => {
    const client = new FakeClient();
    world.clients.push(client);
    return client;
  };

  world.emitMessage = ({ channel = channelGeneral, userId = "u1", bot = false, name = null, system = false } = {}) => {
    let member = world.memberById.get(userId);
    if (!member) member = makeMember(userId, name ?? userId);
    const message = {
      id: `in-${++world.messageCounter}`,
      guild,
      channel,
      channelId: channel.id,
      author: {
        id: userId,
        username: name ?? userId,
        globalName: name ?? userId,
        bot,
      },
      member: bot ? null : member,
      system,
      webhookId: null,
    };
    const client = world.clients.at(-1);
    client.emit(Events.MessageCreate, message);
    return message;
  };

  world.emitButton = (dropId, { userId = "u2", name = null, guildId = guild.id } = {}) => {
    let member = world.memberById.get(userId);
    if (!member) member = makeMember(userId, name ?? userId);
    const interaction = {
      guildId,
      customId: `cookie_drop:${dropId}`,
      user: { id: userId, username: name ?? userId, globalName: name ?? userId },
      member,
      replied: false,
      deferred: false,
      replies: [],
      followUps: [],
      isButton: () => true,
      async reply(payload) {
        this.replies.push(payload);
        this.replied = true;
      },
      async followUp(payload) {
        this.followUps.push(payload);
      },
    };
    const client = world.clients.at(-1);
    client.emit(Events.InteractionCreate, interaction);
    return interaction;
  };

  world.messageCounter = 0;
  return world;
}
