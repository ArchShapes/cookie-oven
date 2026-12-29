/**
 * Works out which roles a member should gain and lose at a level-up.
 * Higher roles are only applied when this level has a configured reward.
 * Earlier rewards are removed only when a new reward is actually assigned.
 */
export function roleChangesForLevel(rules, newLevel, replaceLowerRoles) {
  const add = [
    ...new Set(
      (rules ?? [])
        .filter((rule) => rule.level === newLevel)
        .map((rule) => rule.roleId),
    ),
  ];

  if (add.length === 0 || !replaceLowerRoles) {
    return { add, remove: [] };
  }

  const remove = [
    ...new Set(
      (rules ?? [])
        .filter((rule) => rule.level < newLevel)
        .map((rule) => rule.roleId)
        .filter((roleId) => !add.includes(roleId)),
    ),
  ];

  return { add, remove };
}

const FRIENDLY_ERRORS = [
  [/invalid token|tokeninvalid|token missing|an invalid token was provided/i, "Discord rejected that token. Copy the bot token again from the Discord Developer Portal."],
  [/disallowed intents/i, "Discord rejected the bot's intents. Check the bot settings in the Developer Portal."],
  [/missing access|missing permissions/i, "Discord says the bot is missing access. Check its channel and role permissions."],
  [/unknown guild/i, "Discord could not find that server. Make sure the bot is still in it."],
  [/unknown channel/i, "That channel no longer exists. Pick another channel in the dashboard."],
  [/unknown role/i, "A reward role no longer exists. Update the level roles in the dashboard."],
  [/rate limit|429/i, "Discord is rate-limiting the bot. It will try again automatically."],
  [/timeout|timed out|took too long/i, "Discord took too long to respond. Check the connection and try again."],
  [/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network/i, "The runner could not reach Discord. Check the internet connection and try again."],
];

/** Keeps tokens out of logs and turns Discord errors into useful dashboard copy. */
export function describeDiscordError(error, token = null) {
  const raw = error instanceof Error ? error.message : String(error ?? "Unknown error");
  let message = raw;

  if (token) {
    message = message.split(token).join("[redacted]");
  }

  for (const [pattern, friendly] of FRIENDLY_ERRORS) {
    if (pattern.test(message)) return friendly;
  }

  const cleaned = message.replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, 240) : "Something went wrong while talking to Discord.";
}
