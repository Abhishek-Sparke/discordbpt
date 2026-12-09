/**
 * Automatically tracks eligible human-authored server messages without requiring /link.
 * Excludes DMs, bots, Monitor's own messages, system messages, and unconfigured webhooks.
 */
async function handleMessageCreate(message, store, config = {}) {
  if (!message || !message.guild || !message.author) return;
  if (message.author.bot || message.system) return;
  if (message.client?.user?.id && message.author.id === message.client.user.id) return;

  const settings = await store.getGuildMessageSettings(message.guild.id);
  if (settings && !settings.trackingEnabled) return;

  const allowWebhooks = Boolean(config.countWebhookMessages || settings?.webhooksEnabled);
  if (message.webhookId && !allowWebhooks) return;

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

  await store.incrementMessageCount({
    guildId: message.guild.id,
    userId: message.author.id,
    username,
    displayName,
    avatarUrl,
    channelId: message.channel?.id || message.channelId || 'unknown',
    channelName: message.channel?.name || 'channel',
    messageId: message.id || null,
    now: message.createdTimestamp || Date.now(),
    xpEnabled: config.messageXpEnabled ?? settings?.xpEnabled ?? true,
    xpCooldownMs:
      ((config.messageXpCooldownSeconds ?? settings?.xpCooldownSeconds ?? 60) * 1000),
    xpAmount: config.messageXpAmount ?? 15,
  });
}

/**
 * Automatically initializes server message tracking when Monitor joins a Discord server.
 */
async function handleGuildMessageInit(guild, store) {
  if (!guild?.id) return null;
  return store.initializeGuildMessageTracking(guild.id, {
    platform: 'discord',
  });
}

module.exports = {
  handleMessageCreate,
  handleGuildMessageInit,
};
