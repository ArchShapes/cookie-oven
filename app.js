import { createApi } from "./api.js";

const $ = (id) => document.getElementById(id);
const clone = (value) => structuredClone(value);
const numberFormat = new Intl.NumberFormat("en-US");
const MAX_TALKERS = 50;
const DROP_WINDOW_MS = 10 * 60 * 1000;

const state = {
  api: null,
  status: null,
  page: "runner",
  selectedGuildId: localStorage.getItem("cookieOven.guild") || "",
  configView: null,
  configGuildId: null,
  configLoading: false,
  configError: "",
  configRequestId: 0,
  busyStart: false,
  busyStop: false,
  tokenError: "",
  levelsBusy: false,
  dropsBusy: false,
  levelError: "",
  dropError: "",
  levelSaveState: { state: "idle", text: "" },
  dropSaveState: { state: "idle", text: "" },
  levelSaveTimer: null,
  dropSaveTimer: null,
  dropDraft: null,
  dropDraftDirty: false,
  dropSaveTimerId: null,
  dropSavePromise: Promise.resolve(true),
  pollTimer: null,
  clockTimer: null,
};

function el(tag, className = "", text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = text;
  return node;
}

function showToast(message, { error = false } = {}) {
  const root = $("toastRoot");
  while (root.children.length >= 3) root.firstElementChild.remove();
  const toast = el("div", `toast${error ? " is-error" : ""}`, message);
  root.append(toast);
  setTimeout(() => toast.remove(), 4200);
}

function botIsLive(status = state.status) {
  return Boolean(status) && ["online", "reconnecting"].includes(status.bot.status);
}

function selectedGuild() {
  if (!state.status) return null;
  return state.status.guilds.find((guild) => guild.id === state.selectedGuildId) ?? null;
}

function formatNumber(value) {
  return numberFormat.format(Number(value) || 0);
}

function formatAgo(timestamp) {
  const diff = Math.max(0, Date.now() - timestamp);
  if (diff < 45_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(timestamp));
}

function formatClock(timestamp) {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(timestamp));
}

function formatCountdown(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "any moment now";
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours}h ${minutes % 60}m`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function parseMinTalkers(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= MAX_TALKERS ? number : null;
}

function setPreviewBanner() {
  const preview = Boolean(state.status?.previewMode);
  $("previewBanner").hidden = !preview;
  if (preview) {
    $("tokenHelp").textContent = "Preview mode: any text works as a token. The live runner keeps your real token in memory only.";
    $("tokenInput").placeholder = "Type anything to try the preview";
  }
}

function renderConnection() {
  const bot = state.status.bot;
  const labels = {
    off: "Bot off",
    starting: "Warming up",
    online: "Bot online",
    reconnecting: "Reconnecting",
    stopping: "Turning off",
  };
  $("connectionPill").dataset.status = bot.status;
  $("connectionText").textContent = labels[bot.status] ?? "Bot off";
}

function renderGuildPicker() {
  const select = $("guildSelect");
  const live = botIsLive();
  const guilds = state.status.guilds;

  if (!live) {
    select.innerHTML = "";
    const option = el("option", "", state.status.bot.status === "starting" ? "Connecting to Discord…" : "Turn on the bot to pick a server");
    option.value = "";
    select.append(option);
    select.disabled = true;
    return;
  }

  if (guilds.length === 0) {
    select.innerHTML = "";
    const option = el("option", "", "No servers yet");
    option.value = "";
    select.append(option);
    select.disabled = true;
    return;
  }

  if (!guilds.some((guild) => guild.id === state.selectedGuildId)) {
    state.selectedGuildId = guilds[0].id;
    localStorage.setItem("cookieOven.guild", state.selectedGuildId);
  }

  select.innerHTML = "";
  for (const guild of guilds) {
    const option = el("option", "", guild.name);
    option.value = guild.id;
    select.append(option);
  }
  select.value = state.selectedGuildId;
  select.disabled = false;
}

function renderRunner() {
  const bot = state.status.bot;
  const effective = state.busyStart ? "starting" : bot.status;
  const live = ["online", "reconnecting"].includes(effective) || (effective === "stopping" && state.busyStop);
  const oven = $("ovenPanel");
  const visualStatus = live ? "online" : effective === "starting" || effective === "stopping" ? "starting" : "off";
  oven.dataset.status = visualStatus;

  $("runnerOff").hidden = !(effective === "off" && !state.busyStart);
  $("runnerStarting").hidden = !(effective === "starting" && !state.busyStop && (state.busyStart || ["starting"].includes(effective)));
  $("runnerOn").hidden = !live;

  const captions = {
    off: "Oven is off",
    starting: "Warming up…",
    online: "Oven is on",
    reconnecting: "Reconnecting…",
    stopping: "Cooling down…",
  };
  $("ovenCaption").textContent = state.busyStart ? "Warming up…" : state.busyStop ? "Cooling down…" : (captions[effective] ?? "Oven is off");

  $("startBtn").disabled = state.busyStart;
  $("startBtnLabel").textContent = state.busyStart ? "Turning on…" : "Turn on bot";
  $("tokenInput").disabled = state.busyStart;

  if (state.tokenError) {
    $("tokenError").textContent = state.tokenError;
    $("tokenError").hidden = false;
  } else {
    $("tokenError").hidden = true;
  }

  if (live) {
    const username = bot.username ?? "Cookie Oven";
    const avatar = $("botAvatar");
    if (bot.avatar) {
      avatar.style.backgroundImage = `url("${bot.avatar.replace(/"/g, "%22")}")`;
      avatar.textContent = "";
    } else {
      avatar.style.backgroundImage = "";
      avatar.textContent = username
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0].toUpperCase())
        .join("");
    }

    $("botName").textContent = username;
    $("botStatusLine").textContent =
      state.busyStop || effective === "stopping"
        ? "Turning off…"
        : effective === "reconnecting"
          ? "Reconnecting to Discord…"
          : "Bot is on";

    const count = bot.guildCount ?? 0;
    $("botMeta").textContent = `@${bot.tag ?? username} · ${count} server${count === 1 ? "" : "s"}`;
    $("statMessages").textContent = formatNumber(state.status.stats.messages);
    $("statCookies").textContent = formatNumber(state.status.stats.cookies);
    $("statLevelUps").textContent = formatNumber(state.status.stats.levelUps);
    $("statDrops").textContent = formatNumber(state.status.stats.dropsSent);

    $("botPing").textContent = Number.isFinite(bot.ping) ? `${bot.ping} ms to Discord` : "Measuring connection…";
    $("stopBtn").disabled = state.busyStop;
    $("stopBtn").textContent = state.busyStop ? "Turning off…" : "Turn off bot";

    if (bot.lastError) {
      $("botError").textContent = bot.lastError;
      $("botError").hidden = false;
    } else {
      $("botError").hidden = true;
    }
  }

  const showInvite = live && (bot.guildCount ?? 0) === 0 && Boolean(bot.inviteUrl);
  $("inviteBox").hidden = !showInvite;
  if (showInvite) $("inviteLink").href = bot.inviteUrl;
}

function renderActivity() {
  const list = $("activityList");
  list.innerHTML = "";
  const activities = state.status.activity ?? [];
  if (activities.length === 0) {
    const empty = el(
      "li",
      "activity-empty",
      botIsLive()
        ? "Nothing has happened yet. Once members start chatting, level-ups and drops will show up here."
        : "Turn the bot on and this feed will fill up with level-ups, cookie drops, and claims.",
    );
    list.append(empty);
    return;
  }

  const icons = { levelup: "★", drop: "🍪", claim: "✓", error: "!", info: "•" };
  for (const item of activities) {
    const li = el("li", "activity-item");
    li.dataset.type = item.type;
    const icon = el("span", "activity-icon", icons[item.type] ?? "•");
    icon.setAttribute("aria-hidden", "true");
    const copy = el("div");
    copy.append(el("p", "activity-text", item.text));
    const time = el("time", "activity-time", formatAgo(item.at));
    time.dateTime = new Date(item.at).toISOString();
    copy.append(time);
    li.append(icon, copy);
    list.append(li);
  }
}

function renderGlobal() {
  setPreviewBanner();
  renderConnection();
  renderGuildPicker();
  renderRunner();
  renderActivity();
}

function setGate(page, { title, text, linkText, mode, inviteUrl }) {
  const titleEl = $(`${page}GateTitle`);
  const textEl = $(`${page}GateText`);
  const link = $(`${page}GateLink`);
  titleEl.textContent = title;
  textEl.textContent = text;
  link.hidden = !linkText;
  if (!linkText) return;
  link.textContent = linkText;

  if (mode === "runner") {
    link.href = "#runner";
    link.dataset.goPage = "runner";
    delete link.dataset.retryConfig;
    link.target = "";
    link.rel = "";
  } else if (mode === "invite") {
    link.href = inviteUrl;
    link.target = "_blank";
    link.rel = "noreferrer";
    delete link.dataset.goPage;
    delete link.dataset.retryConfig;
  } else if (mode === "retry") {
    link.href = "#";
    link.dataset.retryConfig = "1";
    link.target = "";
    link.rel = "";
    delete link.dataset.goPage;
  }
}

/**
 * Returns true when the page should show its gate instead of its content.
 */
function renderGate(page) {
  if (!state.status) return true;
  const bot = state.status.bot;
  const live = botIsLive();
  const guild = selectedGuild();
  const pageNoun = page === "levels" ? "Level roles" : "Cookie drops";
  const pageCopy =
    page === "levels"
      ? "Level roles belong to a server. Start the bot, then pick your server in the menu at the top."
      : "A drop needs a channel. Start the bot, then pick your server in the menu at the top.";

  if (!live) {
    setGate(page, {
      title: "Turn the bot on first",
      text: pageCopy,
      linkText: "Go to runner",
      mode: "runner",
    });
    return true;
  }

  if (!guild) {
    if (bot.inviteUrl) {
      setGate(page, {
        title: "Invite the bot to a server",
        text: `${pageNoun} need a server. Invite the bot to yours, then pick that server in the menu at the top right.`,
        linkText: "Invite the bot",
        mode: "invite",
        inviteUrl: bot.inviteUrl,
      });
    } else {
      setGate(page, {
        title: "No server yet",
        text: "The bot is connected, but it isn't in a server. Invite it, then come back here.",
        linkText: "Back to runner",
        mode: "runner",
      });
    }
    return true;
  }

  if (state.configLoading && !state.configView) {
    setGate(page, {
      title: "Loading server settings…",
      text: `Fetching the roles and channels for ${guild.name}.`,
      linkText: "",
      mode: "runner",
    });
    return true;
  }

  if (!state.configView || state.configGuildId !== guild.id) {
    setGate(page, {
      title: "Couldn't load this server",
      text: state.configError || "The runner did not return the settings for this server.",
      linkText: "Try again",
      mode: "retry",
    });
    return true;
  }

  return false;
}

/* ---------- Level roles ---------- */

function renderWarnings(containerId, view) {
  const container = $(containerId);
  container.innerHTML = "";
  const warnings = [...(view.warnings ?? [])];

  const roleById = new Map(view.roles.map((role) => [role.id, role]));
  const dropChannel = view.config.drop.channelId
    ? view.channels.find((channel) => channel.id === view.config.drop.channelId)
    : null;
  if (containerId === "dropWarnings" && dropChannel && !dropChannel.canSend) {
    warnings.push(`The bot can no longer send messages in #${dropChannel.name}. Pick another drop channel.`);
  }

  for (const warning of warnings) {
    const callout = el("div", "callout");
    const copy = el("div");
    copy.append(el("strong", "", "Heads up"), el("p", "", warning));
    callout.append(copy);
    container.append(callout);
  }
}

function setSaveState(which, nextState, text) {
  state[`${which}SaveState`] = { state: nextState, text };
  const node = $(`${which}SaveState`);
  if (!node) return;
  node.textContent = text;
  node.dataset.state = nextState;

  clearTimeout(state[`${which}SaveTimer`]);
  if (nextState === "saved") {
    state[`${which}SaveTimer`] = setTimeout(() => {
      if (state[`${which}SaveState`].state === "saved") {
        state[`${which}SaveState`] = { state: "idle", text: "" };
        node.textContent = "";
        delete node.dataset.state;
      }
    }, 2200);
  }
}

function renderRoleSelect() {
  const view = state.configView;
  const select = $("roleSelect");
  const previous = select.value;
  select.innerHTML = "";

  const placeholder = el("option", "", view.roles.length ? "Choose a role" : "No roles available");
  placeholder.value = "";
  select.append(placeholder);

  const usedRoleIds = new Set(view.config.rewardRules.map((rule) => rule.roleId));
  for (const role of view.roles) {
    const used = usedRoleIds.has(role.id);
    const suffix = used ? " (already used)" : !role.assignable ? " (needs a higher bot role)" : "";
    const option = el("option", "", `@${role.name}${suffix}`);
    option.value = role.id;
    option.disabled = used;
    select.append(option);
  }

  if (previous && view.roles.some((role) => role.id === previous) && !usedRoleIds.has(previous)) {
    select.value = previous;
  } else {
    select.value = "";
  }
  select.disabled = state.levelsBusy || view.roles.length === 0;
  $("addLevelBtn").disabled = state.levelsBusy || view.roles.length === 0;
}

function renderRules() {
  const view = state.configView;
  const list = $("rulesList");
  const rules = view.config.rewardRules;
  list.innerHTML = "";

  const roleById = new Map(view.roles.map((role) => [role.id, role]));
  for (const rule of rules) {
    const row = el("div", "rule-row");
    row.dataset.roleId = rule.roleId;

    const prefixWrap = el("div", "rule-tag-wrap");
    prefixWrap.append(el("span", "rule-small-label", "Prefix"), el("span", "rule-tag", rule.prefix));

    const arrowOne = el("span", "rule-arrow", "→");
    arrowOne.setAttribute("aria-hidden", "true");

    const levelWrap = el("div", "rule-level");
    levelWrap.append(el("span", "rule-small-label", "Level"), el("span", "rule-level-value", String(rule.level)));

    const arrowTwo = el("span", "rule-arrow", "→");
    arrowTwo.setAttribute("aria-hidden", "true");

    const role = roleById.get(rule.roleId);
    const roleWrap = el("div", "rule-role");
    const dot = el("span", "role-dot");
    dot.style.backgroundColor = role?.color || "#f3b544";
    const roleCopy = el("div", "rule-role-copy");

    let note = "Ready to assign";
    let warning = false;
    if (!role) {
      note = "Role no longer exists — remove this level";
      warning = true;
    } else if (!role.assignable) {
      note = view.permissions.manageRoles
        ? "Move the bot's role above this one"
        : "Needs the Manage Roles permission";
      warning = true;
    }

    roleCopy.append(
      el("span", "rule-role-name", role ? `@${role.name}` : "Missing role"),
      el("span", `rule-role-note${warning ? " is-warning" : ""}`, note),
    );
    roleWrap.append(dot, roleCopy);

    const remove = el("button", "remove-rule");
    remove.type = "button";
    remove.dataset.removeRole = rule.roleId;
    remove.disabled = state.levelsBusy;
    remove.setAttribute("aria-label", `Remove level ${rule.level} (${role ? role.name : "missing role"})`);
    remove.innerHTML =
      '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg>';

    row.append(prefixWrap, arrowOne, levelWrap, arrowTwo, roleWrap, remove);
    list.append(row);
  }

  $("rulesEmpty").hidden = rules.length > 0;
  const count = rules.length;
  $("rulesSummary").textContent =
    count === 0
      ? "No levels yet."
      : `${count} level${count === 1 ? "" : "s"} connected${count ? ` · newest reward at level ${rules[count - 1].level}` : ""}.`;
}

function renderLevels() {
  const blocked = renderGate("levels");
  $("levelsGate").hidden = !blocked;
  $("levelsContent").hidden = blocked;
  if (blocked) return;

  const view = state.configView;
  renderWarnings("levelWarnings", view);
  renderRoleSelect();
  renderRules();
  $("replaceToggle").checked = view.config.replaceLowerRoles;
  $("replaceToggle").disabled = state.levelsBusy;

  $("levelsSaveState").textContent = state.levelSaveState.text;
  if (state.levelSaveState.state === "idle") delete $("levelsSaveState").dataset.state;
  else $("levelsSaveState").dataset.state = state.levelSaveState.state;

  if (state.levelError) {
    $("ruleError").textContent = state.levelError;
    $("ruleError").hidden = false;
  } else {
    $("ruleError").hidden = true;
  }
}

function lockLevelControls(busy) {
  $("replaceToggle").disabled = busy;
  $("addLevelBtn").disabled = busy;
  for (const button of document.querySelectorAll("[data-remove-role]")) {
    button.disabled = busy;
  }
}

async function saveLevels(nextConfig) {
  if (state.levelsBusy || !state.configGuildId) return false;
  const guildId = state.configGuildId;
  state.levelsBusy = true;
  lockLevelControls(true);
  setSaveState("levels", "saving", "Saving…");

  try {
    const view = await state.api.saveConfig(guildId, nextConfig);
    state.levelsBusy = false;
    state.configView = view;
    state.configGuildId = guildId;
    state.levelError = "";
    setSaveState("levels", "saved", "Saved");
    renderLevels();
    return true;
  } catch (error) {
    state.levelsBusy = false;
    state.levelError = error.message;
    setSaveState("levels", "error", "Not saved");
    renderLevels();
    return false;
  }
}

async function onAddLevel(event) {
  event.preventDefault();
  if (state.levelsBusy || !state.configView) return;

  const prefix = $("prefixInput").value.trim();
  const levelRaw = $("levelInput").value.trim();
  const level = Number(levelRaw);
  const roleId = $("roleSelect").value;

  if (!prefix) {
    state.levelError = "Give the level role a prefix, such as 1.";
  } else if (!levelRaw || !Number.isInteger(level) || level < 1 || level > 1000) {
    state.levelError = "Levels must be whole numbers from 1 to 1000.";
  } else if (!roleId) {
    state.levelError = "Pick the role to hand out at this level.";
  } else if (state.configView.config.rewardRules.some((rule) => rule.prefix.toLowerCase() === prefix.toLowerCase())) {
    state.levelError = `The prefix "${prefix}" is already in use.`;
  } else if (state.configView.config.rewardRules.some((rule) => rule.level === level)) {
    state.levelError = `Level ${level} already has a role.`;
  } else if (state.configView.config.rewardRules.some((rule) => rule.roleId === roleId)) {
    state.levelError = "That role is already assigned to another level.";
  } else {
    state.levelError = "";
  }

  if (state.levelError) {
    renderLevels();
    $("roleSelect").value = roleId;
    return;
  }

  const nextConfig = clone(state.configView.config);
  nextConfig.rewardRules.push({ prefix, level, roleId });
  nextConfig.rewardRules.sort((a, b) => a.level - b.level);

  const saved = await saveLevels(nextConfig);
  if (saved) {
    $("prefixInput").value = "";
    $("levelInput").value = "";
    delete $("levelInput").dataset.touched;
    $("roleSelect").value = "";
    $("prefixInput").focus();
    showToast(`Level ${level} now gives @${state.configView.roles.find((role) => role.id === roleId)?.name ?? "the role"}.`);
  }
}

async function onRemoveRule(roleId) {
  if (state.levelsBusy || !state.configView) return;
  const rule = state.configView.config.rewardRules.find((item) => item.roleId === roleId);
  if (!rule) return;
  const nextConfig = clone(state.configView.config);
  nextConfig.rewardRules = nextConfig.rewardRules.filter((item) => item.roleId !== roleId);
  const saved = await saveLevels(nextConfig);
  if (saved) showToast(`Removed the level ${rule.level} role.`);
}

async function onToggleReplace() {
  if (state.levelsBusy || !state.configView) return;
  const nextConfig = clone(state.configView.config);
  nextConfig.replaceLowerRoles = $("replaceToggle").checked;
  const saved = await saveLevels(nextConfig);
  if (saved) {
    showToast(
      nextConfig.replaceLowerRoles
        ? "Earlier level roles will be removed on promotion."
        : "Earlier level roles will be kept on promotion.",
    );
  }
}

/* ---------- Cookie drops ---------- */

function dropDraftFromView(view) {
  const config = view.config;
  return {
    channelId: config.drop.channelId || "",
    minTalkers: config.drop.minTalkers,
  };
}

function currentDropDraft() {
  if (state.dropDraftDirty && state.dropDraft) return state.dropDraft;
  return dropDraftFromView(state.configView);
}

function renderDropChannelSelect(draft) {
  const view = state.configView;
  const select = $("dropChannel");
  select.innerHTML = "";

  const none = el("option", "", "No channel (drops paused)");
  none.value = "";
  select.append(none);

  for (const channel of view.channels) {
    const option = el("option", "", `#${channel.name}${channel.canSend ? "" : " (bot can't send)"}`);
    option.value = channel.id;
    option.disabled = !channel.canSend;
    select.append(option);
  }
  select.value = draft.channelId;
  select.disabled = state.dropsBusy;
}

function updateTalkerPips(count, goal) {
  const container = $("talkerPips");
  container.innerHTML = "";
  const goalNumber = Math.max(1, Number(goal) || 1);
  const visualGoal = Math.min(goalNumber, 10);
  const filled = Math.min(count, visualGoal);
  for (let index = 0; index < visualGoal; index += 1) {
    const pip = el("span", `talker-pip${index < filled ? " is-filled" : ""}`);
    container.append(pip);
  }
  if (goalNumber > visualGoal) {
    const extra = el("span", "talker-pip is-extra", `+${goalNumber - visualGoal}`);
    extra.title = `${goalNumber - visualGoal} more needed`;
    container.append(extra);
  }
}

function renderDropLive({ updatePips = true } = {}) {
  if (!state.configView) return;
  const draft = currentDropDraft();
  const liveState = state.configView.dropState ?? {};
  const count = Number(liveState.currentTalkers) || 0;
  const goal = Number(draft.minTalkers) || 3;

  $("talkerCount").textContent = String(Math.min(count, 99));
  $("talkerGoal").textContent = `of ${goal} ${goal === 1 ? "person" : "people"}`;
  if (updatePips) updateTalkerPips(count, goal);

  const nextDropAt = liveState.nextDropAt;
  const nextEl = $("nextDropText");
  const channel = state.configView.channels.find((item) => item.id === draft.channelId);
  let text;
  if (!draft.channelId) {
    text = "Drops are paused until you choose a channel.";
  } else if (!channel || !channel.canSend) {
    text = "Choose a channel the bot can send messages in.";
  } else {
    const left = nextDropAt ? nextDropAt - Date.now() : null;
    const countdown = left === null ? "within the next 10 minutes" : formatCountdown(left);
    const meets = count >= goal;
    text = `Next check in ${countdown}${nextDropAt ? ` (${formatClock(nextDropAt)})` : ""} · ${
      meets ? "enough talkers — a drop is ready!" : `${Math.max(0, goal - count)} more ${goal - count === 1 ? "person" : "people"} needed`
    }`;
  }
  nextEl.textContent = text;
}

function renderDrops() {
  const blocked = renderGate("drops");
  $("dropsGate").hidden = !blocked;
  $("dropsContent").hidden = blocked;
  if (blocked) return;

  const view = state.configView;
  renderWarnings("dropWarnings", view);
  const draft = currentDropDraft();
  renderDropChannelSelect(draft);
  $("minTalkers").value = String(draft.minTalkers);
  $("minTalkers").disabled = state.dropsBusy;
  $("minusTalkers").disabled = state.dropsBusy || draft.minTalkers <= 1;
  $("plusTalkers").disabled = state.dropsBusy || draft.minTalkers >= MAX_TALKERS;
  renderDropLive({ updatePips: true });

  $("dropSaveState").textContent = state.dropSaveState.text;
  if (state.dropSaveState.state === "idle") delete $("dropSaveState").dataset.state;
  else $("dropSaveState").dataset.state = state.dropSaveState.state;

  if (state.dropError) {
    $("dropError").textContent = state.dropError;
    $("dropError").hidden = false;
  } else {
    $("dropError").hidden = true;
  }
}

function setDropBusy(busy) {
  state.dropsBusy = busy;
  $("dropChannel").disabled = busy;
  $("minTalkers").disabled = busy;
  $("minusTalkers").disabled = busy || Number($("minTalkers").value) <= 1;
  $("plusTalkers").disabled = busy || Number($("minTalkers").value) >= MAX_TALKERS;
}

async function performDropSave({ clearTimer = true } = {}) {
  if (!state.configView || !state.configGuildId) return false;
  const draft = currentDropDraft();
  if (state.dropsBusy) {
    // A save is in flight. The queued rerun below picks up the latest draft.
    return false;
  }

  if (draft.channelId) {
    const channel = state.configView.channels.find((item) => item.id === draft.channelId);
    if (!channel || !channel.canSend) {
      state.dropError = "The bot cannot send messages in that channel. Pick another channel.";
      setSaveState("drops", "error", "Not saved");
      renderDrops();
      return false;
    }
  }

  setDropBusy(true);
  state.dropsBusy = true;
  setSaveState("drops", "saving", "Saving…");
  const guildId = state.configGuildId;
  const nextConfig = clone(state.configView.config);
  nextConfig.drop = { channelId: draft.channelId || null, minTalkers: draft.minTalkers };

  try {
    const view = await state.api.saveConfig(guildId, nextConfig);
    state.configView = view;
    state.configGuildId = guildId;
    state.dropsBusy = false;
    state.dropDraftDirty = false;
    state.dropDraft = null;
    state.dropError = "";
    setSaveState("drops", "saved", "Saved");
    if (clearTimer) {
      clearTimeout(state.dropSaveTimerId);
      state.dropSaveTimerId = null;
    }
    renderDrops();
    return true;
  } catch (error) {
    state.dropsBusy = false;
    state.dropError = error.message;
    state.dropDraftDirty = true;
    state.dropDraft = draft;
    setSaveState("drops", "error", "Not saved");
    renderDrops();
    return false;
  }
}

function queueDropSave({ immediate = false } = {}) {
  clearTimeout(state.dropSaveTimerId);
  state.dropSaveTimerId = null;
  const run = async () => {
    state.dropSaveTimerId = null;
    const saved = await performDropSave();
    // If the draft changed while the request was in flight, save it next.
    if (state.dropDraftDirty && saved) {
      queueDropSave({ immediate: true });
    }
    return saved;
  };
  if (immediate) {
    state.dropSavePromise = run();
  } else {
    state.dropSaveTimerId = setTimeout(run, 550);
    state.dropSavePromise = Promise.resolve(true);
  }
}

function updateDropDraft(patch, { immediate = false } = {}) {
  if (!state.configView || state.dropsBusy) return;
  const draft = { ...currentDropDraft(), ...patch };
  state.dropDraft = draft;
  state.dropDraftDirty = true;
  state.dropError = "";
  $("dropError").hidden = true;
  $("minTalkers").value = String(draft.minTalkers);
  $("minusTalkers").disabled = draft.minTalkers <= 1;
  $("plusTalkers").disabled = draft.minTalkers >= MAX_TALKERS;
  setSaveState("drops", "saving", "Saving…");
  renderDropLive({ updatePips: true });
  queueDropSave({ immediate });
}

function onTalkerInput() {
  if (!state.configView || state.dropsBusy) return;
  const raw = $("minTalkers").value.trim();
  const value = parseMinTalkers(raw);
  if (value === null) {
    state.dropError = `Minimum talkers must be a whole number from 1 to ${MAX_TALKERS}.`;
    $("dropError").textContent = state.dropError;
    $("dropError").hidden = false;
    setSaveState("drops", "error", "Not saved");
    renderDropLive({ updatePips: true });
    return;
  }
  updateDropDraft({ minTalkers: value });
}

async function onGuildChange() {
  const nextId = $("guildSelect").value;
  if (!nextId || nextId === state.selectedGuildId) return;
  state.selectedGuildId = nextId;
  localStorage.setItem("cookieOven.guild", nextId);
  clearTimeout(state.dropSaveTimerId);
  state.dropSaveTimerId = null;
  state.dropDraftDirty = false;
  state.dropDraft = null;
  state.configView = null;
  state.configGuildId = null;
  state.configError = "";
  state.levelError = "";
  state.dropError = "";
  renderLevels();
  renderDrops();
  await loadConfig();
}

async function loadConfig() {
  const guild = selectedGuild();
  if (!botIsLive() || !guild) {
    state.configView = null;
    state.configGuildId = null;
    state.configLoading = false;
    renderLevels();
    renderDrops();
    return;
  }

  const requestId = ++state.configRequestId;
  state.configLoading = true;
  state.configError = "";
  renderLevels();
  renderDrops();

  try {
    const view = await state.api.getConfig(guild.id);
    if (requestId !== state.configRequestId) return;
    state.configLoading = false;
    state.configView = view;
    state.configGuildId = guild.id;
    state.configError = "";
    state.dropDraftDirty = false;
    state.dropDraft = null;
    renderLevels();
    renderDrops();
  } catch (error) {
    if (requestId !== state.configRequestId) return;
    state.configLoading = false;
    state.configView = null;
    state.configGuildId = null;
    state.configError = error.message;
    renderLevels();
    renderDrops();
  }
}

/* ---------- Status and actions ---------- */

async function refreshConfigLiveData() {
  if (!state.configView || !state.configGuildId || !botIsLive()) return;
  const guildId = state.configGuildId;
  const requestId = state.configRequestId;
  try {
    const view = await state.api.getConfig(guildId);
    if (requestId !== state.configRequestId || state.configGuildId !== guildId) return;
    state.configView.dropState = view.dropState;
    if (state.page === "drops") renderDropLive({ updatePips: true });
  } catch {
    // The next poll or manual refresh will surface any persistent problem.
  }
}

async function applyStatus(nextStatus, { afterStart = false } = {}) {
  const wasLive = botIsLive(state.status);
  const previousGuildId = state.selectedGuildId;
  state.status = nextStatus;
  const live = botIsLive();

  if (!live) {
    state.configRequestId += 1;
    state.configView = null;
    state.configGuildId = null;
    state.configLoading = false;
    state.dropDraftDirty = false;
    state.dropDraft = null;
    clearTimeout(state.dropSaveTimerId);
    state.dropSaveTimerId = null;
  }

  renderGlobal();
  renderLevels();
  renderDrops();

  if (live) {
    const guildChanged = !wasLive || afterStart || previousGuildId !== state.selectedGuildId;
    if (guildChanged || !state.configView) {
      await loadConfig();
    }
  }
}

async function pollStatus() {
  if (state.busyStart || state.busyStop) return;
  try {
    const status = await state.api.status();
    const previousJson = JSON.stringify({
      bot: state.status?.bot,
      guilds: state.status?.guilds,
      stats: state.status?.stats,
      activity: state.status?.activity,
    });
    const nextJson = JSON.stringify({
      bot: status.bot,
      guilds: status.guilds,
      stats: status.stats,
      activity: status.activity,
    });
    if (previousJson === nextJson) {
      await refreshConfigLiveData();
      return;
    }
    await applyStatus(status);
    await refreshConfigLiveData();
  } catch (error) {
    showToast(error.message, { error: true });
  }
}

async function onStart(event) {
  event.preventDefault();
  if (state.busyStart) return;
  const token = $("tokenInput").value.trim();
  if (!token) {
    state.tokenError = state.status.previewMode
      ? "Type anything to try the preview."
      : "Paste your bot token first.";
    renderRunner();
    $("tokenInput").focus();
    return;
  }

  state.busyStart = true;
  state.tokenError = "";
  renderRunner();
  $("tokenError").hidden = true;

  try {
    const status = await state.api.startBot(token);
    $("tokenInput").value = "";
    state.busyStart = false;
    await applyStatus(status, { afterStart: true });
    showToast(state.status.previewMode ? "Demo bot is on." : "Bot is on. Cookie counting has started.");
  } catch (error) {
    state.busyStart = false;
    state.tokenError = error.message;
    renderRunner();
    $("tokenError").hidden = false;
  }
}

async function onStop() {
  if (state.busyStop) return;
  state.busyStop = true;
  state.tokenError = "";
  renderRunner();
  try {
    const status = await state.api.stopBot();
    state.busyStop = false;
    await applyStatus(status);
    showToast("Bot turned off.");
  } catch (error) {
    state.busyStop = false;
    renderRunner();
    state.tokenError = error.message;
    showToast(error.message, { error: true });
  }
}

function setPage(page) {
  state.page = page;
  for (const button of document.querySelectorAll("[data-page]")) {
    const active = button.dataset.page === page;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  for (const panel of document.querySelectorAll("[data-page-panel]")) {
    panel.hidden = panel.dataset.pagePanel !== page;
  }
  if (window.location.hash !== `#${page}`) {
    history.replaceState(null, "", `#${page}`);
  }
  window.scrollTo({ top: 0, behavior: "auto" });
  renderLevels();
  renderDrops();
  if (page === "drops") refreshConfigLiveData();
}

function bindEvents() {
  for (const button of document.querySelectorAll("[data-page]")) {
    button.addEventListener("click", () => setPage(button.dataset.page));
  }
  for (const link of document.querySelectorAll("[data-page-link]")) {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      setPage(link.dataset.pageLink);
    });
  }

  document.addEventListener("click", (event) => {
    const goLink = event.target.closest("[data-go-page]");
    if (goLink) {
      event.preventDefault();
      setPage(goLink.dataset.goPage);
      return;
    }
    const retryLink = event.target.closest("[data-retry-config]");
    if (retryLink) {
      event.preventDefault();
      loadConfig();
    }
  });

  $("guildSelect").addEventListener("change", onGuildChange);
  $("startForm").addEventListener("submit", onStart);
  $("stopBtn").addEventListener("click", onStop);

  $("toggleToken").addEventListener("click", () => {
    const input = $("tokenInput");
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    $("toggleToken").setAttribute("aria-pressed", String(!showing));
    $("toggleToken").setAttribute("aria-label", showing ? "Show token" : "Hide token");
    input.focus();
  });

  $("tokenInput").addEventListener("input", () => {
    if (state.tokenError) {
      state.tokenError = "";
      $("tokenError").hidden = true;
    }
  });

  $("prefixInput").addEventListener("input", () => {
    const value = $("prefixInput").value.trim();
    if (/^\d{1,4}$/.test(value)) {
      const level = Number(value);
      if (level >= 1 && level <= 1000 && !$("levelInput").dataset.touched) {
        $("levelInput").value = String(level);
      }
    }
  });
  $("levelInput").addEventListener("input", () => {
    $("levelInput").dataset.touched = "1";
  });
  $("addLevelForm").addEventListener("submit", onAddLevel);
  $("rulesList").addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-role]");
    if (button) onRemoveRule(button.dataset.removeRole);
  });
  $("replaceToggle").addEventListener("change", onToggleReplace);

  $("dropChannel").addEventListener("change", () => {
    updateDropDraft({ channelId: $("dropChannel").value }, { immediate: true });
  });
  $("minusTalkers").addEventListener("click", () => {
    const current = parseMinTalkers($("minTalkers").value) ?? currentDropDraft().minTalkers;
    updateDropDraft({ minTalkers: Math.max(1, current - 1) });
  });
  $("plusTalkers").addEventListener("click", () => {
    const current = parseMinTalkers($("minTalkers").value) ?? currentDropDraft().minTalkers;
    updateDropDraft({ minTalkers: Math.min(MAX_TALKERS, current + 1) });
  });
  $("minTalkers").addEventListener("input", onTalkerInput);
  $("minTalkers").addEventListener("blur", () => {
    if (!state.configView || state.dropsBusy) return;
    if (parseMinTalkers($("minTalkers").value) === null) {
      const draft = currentDropDraft();
      $("minTalkers").value = String(draft.minTalkers);
      state.dropError = "";
      $("dropError").hidden = true;
      renderDropLive({ updatePips: true });
    }
  });

  window.addEventListener("hashchange", () => {
    const fromHash = window.location.hash.replace("#", "");
    if (["runner", "levels", "drops"].includes(fromHash) && fromHash !== state.page) {
      setPage(fromHash);
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) pollStatus();
  });
}

function startTicking() {
  state.clockTimer = setInterval(() => {
    if (state.page === "drops" && state.configView) {
      renderDropLive({ updatePips: false });
    }
    if (state.page === "runner") {
      // Keep the relative times in the feed fresh without refetching.
      for (const item of document.querySelectorAll(".activity-time")) {
        const timestamp = Date.parse(item.dateTime);
        if (Number.isFinite(timestamp)) item.textContent = formatAgo(timestamp);
      }
    }
  }, 1000);

  state.pollTimer = setInterval(() => {
    if (!document.hidden) pollStatus();
  }, 5000);
}

async function init() {
  try {
    state.api = await createApi();
  } catch (error) {
    showToast("The dashboard could not load. Refresh the page to try again.", { error: true });
    return;
  }

  bindEvents();
  const initialPage = ["runner", "levels", "drops"].includes(window.location.hash.replace("#", ""))
    ? window.location.hash.replace("#", "")
    : "runner";
  setPage(initialPage);

  try {
    const status = await state.api.status();
    await applyStatus(status, { afterStart: true });
  } catch (error) {
    $("connectionText").textContent = "Runner unreachable";
    $("connectionPill").dataset.status = "off";
    showToast(error.message, { error: true });
  }

  startTicking();
}

init();
