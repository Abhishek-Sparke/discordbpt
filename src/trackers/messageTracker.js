const { EmbedBuilder } = require('discord.js');

/**
 * Builds an attractive level-up announcement payload for the configured channel.
 */
function buildLevelUpAnnouncement({
  userId,
  displayName,
  avatarUrl = null,
  newLevel,
  totalXp,
  nextLevelTotalXp,
}) {
  const embed = new EmbedBuilder()
    .setColor(0x57f287)
    .setTitle('🎉 Level Up!')
    .setDescription(
      `Congratulations <@${userId}>!\n\n` +
        `You've reached **Level ${newLevel}**!\n` +
        `Keep participating and earn more XP.\n\n` +
        `• **Current EXP:** ${Number(totalXp || 0).toLocaleString()} / ${Number(nextLevelTotalXp || 0).toLocaleString()}`
    )
    .setTimestamp(new Date())
    .setFooter({ text: `${displayName || 'Member'} • Server XP Leveling` });

  if (avatarUrl) {
    embed.setThumbnail(avatarUrl);
  }

  return {
    content: `🎉 Congratulations <@${userId}>! You've reached **Level ${newLevel}**!`,
    embeds: [embed],
    allowedMentions: { users: [userId] },
  };
}

/**
 * Automatically tracks eligible human-authored server messages and awards XP without requiring /link.
 * Excludes DMs, bots, Monitor's own messages, system messages, and unconfigured webhooks.
 */
async function handleMessageCreate(message, store, config = {}) {
  if (!message || !message.guild || !message.author) return null;
  if (message.author.bot || message.system) return null;
  if (message.client?.user?.id && message.author.id === message.client.user.id) return null;

  let settings = await store.getGuildMessageSettings(message.guild.id);
  if (!settings) {
    settings = await store.initializeGuildMessageTracking(message.guild.id, {
      platform: 'discord',
      xpEnabled: config.messageXpEnabled ?? true,
      xpCooldownSeconds: config.messageXpCooldownSeconds ?? 60,
      xpMin: config.messageXpMin ?? 15,
      xpMax: config.messageXpMax ?? 25,
      webhooksEnabled: config.countWebhookMessages ?? false,
    });
  }
  if (settings && !settings.trackingEnabled) return null;

  const allowWebhooks = Boolean(config.countWebhookMessages || settings?.webhooksEnabled);
  if (message.webhookId && !allowWebhooks) return null;

  const username = message.author.username || 'Unknown';
  const displayName =
    message.member?.displayName ||
    message.author.globalName ||
    message.author.username ||
    'Unknown';
  const avatarUrl =
    typeof message.author.displayAvatarURL === 'function'
      ? message.author.displayAvatarURL({ size: 128 })
      : message.author.avatarURL || null;

  const result = await store.awardMessageXp({
    guildId: message.guild.id,
    userId: message.author.id,
    username,
    displayName,
    avatarUrl,
    channelId: message.channel?.id || message.channelId || 'unknown',
    channelName: message.channel?.name || 'channel',
    messageId: message.id || null,
    now: message.createdTimestamp || Date.now(),
    xpAmount: config.xpAmount ?? null,
    platform: 'discord',
  });

  if (
    result?.leveledUp &&
    result.settings?.announcementsEnabled &&
    result.settings?.levelUpChannelId &&
    message.guild?.channels
  ) {
    const channelId = result.settings.levelUpChannelId;
    const channel =
      message.guild.channels.cache?.get?.(channelId) ||
      (await message.guild.channels.fetch?.(channelId).catch(() => null));

    if (channel && typeof channel.send === 'function') {
      await channel
        .send(
          buildLevelUpAnnouncement({
            userId: message.author.id,
            displayName,
            avatarUrl,
            newLevel: result.newLevel,
            totalXp: result.totalXp,
            nextLevelTotalXp: result.nextLevelTotalXp,
          })
        )
        .catch(() => {});
    }
  }

  return result;
}

/**
 * Automatically initializes server message & XP tracking when Monitor joins a Discord server.
 */
async function handleGuildMessageInit(guild, store, config = {}) {
  if (!guild?.id) return null;
  return store.initializeGuildMessageTracking(guild.id, {
    platform: 'discord',
    xpEnabled: config.messageXpEnabled ?? true,
    xpCooldownSeconds: config.messageXpCooldownSeconds ?? 60,
    xpMin: config.messageXpMin ?? 15,
    xpMax: config.messageXpMax ?? 25,
    webhooksEnabled: config.countWebhookMessages ?? false,
  });
}

module.exports = {
  handleMessageCreate,
  handleGuildMessageInit,
  buildLevelUpAnnouncement,
};
