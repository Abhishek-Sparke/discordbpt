/**
 * Increments message counts for linked members in guild channels and DMs.
 */
async function handleMessageCreate(message, store) {
  if (!message || !message.author) return;
  if (message.author.bot || message.system) return;
  if (!(await store.isUserLinked(message.author.id))) return;

  await store.incrementMessageCount({
    guildId: message.guild ? message.guild.id : 'DM',
    userId: message.author.id,
    now: message.createdTimestamp || Date.now(),
  });
}

module.exports = {
  handleMessageCreate,
};
