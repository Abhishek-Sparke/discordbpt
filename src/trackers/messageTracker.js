/**
 * Increments message counts and records channel-level events for linked members.
 * Ignores bots, webhooks, system messages, and duplicate message IDs.
 */
async function handleMessageCreate(message, store) {
  if (!message || !message.author) return;
  if (message.author.bot || message.webhookId || message.system) return;
  if (!(await store.isUserLinked(message.author.id))) return;

  await store.incrementMessageCount({
    guildId: message.guild ? message.guild.id : 'DM',
    userId: message.author.id,
    channelId: message.channel?.id || 'DM',
    channelName: message.channel?.name || 'direct-message',
    messageId: message.id || null,
    now: message.createdTimestamp || Date.now(),
  });
}

module.exports = {
  handleMessageCreate,
};
