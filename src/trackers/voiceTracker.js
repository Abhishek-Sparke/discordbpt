/**
 * Updates voice channel sessions for linked members (ignores AFK channels).
 */
async function handleVoiceStateUpdate(_oldState, newState, store) {
  if (!newState || !newState.guild || !newState.id) return;
  if (newState.member?.user?.bot) return;
  if (!(await store.isUserLinked(newState.id))) return;

  const isAfk = Boolean(newState.channelId && newState.channelId === newState.guild.afkChannelId);
  const channelId = isAfk ? null : newState.channelId;
  const channelName = isAfk ? null : newState.channel?.name || null;

  await store.switchVcSession({
    guildId: newState.guild.id,
    userId: newState.id,
    channelId,
    channelName,
  });
}

/**
 * Seeds currently active VC sessions when the bot boots up.
 */
async function seedActiveVoiceStates(client, store) {
  for (const guild of client.guilds.cache.values()) {
    for (const voiceState of guild.voiceStates.cache.values()) {
      if (voiceState.member?.user?.bot) continue;
      if (!voiceState.channelId || voiceState.channelId === guild.afkChannelId) continue;
      if (!(await store.isUserLinked(voiceState.id))) continue;

      await store.switchVcSession({
        guildId: guild.id,
        userId: voiceState.id,
        channelId: voiceState.channelId,
        channelName: voiceState.channel?.name || 'Unknown VC',
      });
    }
  }
}

module.exports = {
  handleVoiceStateUpdate,
  seedActiveVoiceStates,
};
