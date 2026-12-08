const { extractPcGames } = require('./pcGameDetector');

/**
 * Updates PC game sessions when a linked member's Discord presence changes.
 */
async function handlePresenceUpdate(_oldPresence, newPresence, store) {
  if (!newPresence || !newPresence.guild || !newPresence.userId) return;
  if (newPresence.user?.bot) return;
  if (!(await store.isUserLinked(newPresence.userId))) return;

  const activeGames = extractPcGames(newPresence);
  await store.syncUserGames({
    guildId: newPresence.guild.id,
    userId: newPresence.userId,
    activeGames,
  });
}

/**
 * Seeds currently active PC game sessions when the bot boots up.
 */
async function seedActivePresences(client, store) {
  for (const guild of client.guilds.cache.values()) {
    for (const presence of guild.presences.cache.values()) {
      if (presence.user?.bot) continue;
      if (!(await store.isUserLinked(presence.userId))) continue;

      const activeGames = extractPcGames(presence);
      if (activeGames.length > 0) {
        await store.syncUserGames({
          guildId: guild.id,
          userId: presence.userId,
          activeGames,
        });
      }
    }
  }
}

module.exports = {
  handlePresenceUpdate,
  seedActivePresences,
};
