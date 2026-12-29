import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  TextDisplayBuilder,
} from "discord.js";
import {
  CONTAINER_COLORS,
  DROP_AMOUNT,
  DROP_BUTTON_PREFIX,
} from "./constants.js";

export const DROP_TEXT = "Click the button below to get free cookies! 🍪";

function cleanName(name) {
  const value = String(name ?? "a member").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return value || "a member";
}

function buttonLabelFor(claimedByName) {
  const name = cleanName(claimedByName);
  const characters = [...name];
  const shortName = characters.length > 67 ? `${characters.slice(0, 66).join("")}…` : name;
  return `Claimed by ${shortName}!`;
}

/**
 * Components V2 container: no embed, no plain content field.
 * The mentioned user is the only allowed ping.
 */
export function buildLevelUpPayload(userId, level) {
  const container = new ContainerBuilder()
    .setAccentColor(CONTAINER_COLORS.cookieGold)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`<@${userId}> just reached level ${level}!`),
    );

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [], users: [userId] },
  };
}

/**
 * Components V2 container with a persistent custom_id so the button still works
 * after a runner restart. Once claimed, the button is disabled and its label is
 * "Claimed by <user>!".
 */
export function buildDropPayload(drop) {
  const claimed = Boolean(drop?.claimedBy);
  const button = new ButtonBuilder()
    .setCustomId(`${DROP_BUTTON_PREFIX}${drop.id}`)
    .setStyle(claimed ? ButtonStyle.Secondary : ButtonStyle.Success)
    .setDisabled(claimed);

  if (claimed) {
    button.setLabel(buttonLabelFor(drop.claimedByName));
  } else {
    button.setLabel("Get");
  }

  const container = new ContainerBuilder()
    .setAccentColor(claimed ? CONTAINER_COLORS.claimedTan : CONTAINER_COLORS.cookieGold)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(DROP_TEXT))
    .addActionRowComponents(new ActionRowBuilder().addComponents(button));

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
}

export function buildDropContainer(drop) {
  return buildDropPayload(drop).components[0];
}

export function dropAmountLabel() {
  return `${DROP_AMOUNT} cookies`;
}
