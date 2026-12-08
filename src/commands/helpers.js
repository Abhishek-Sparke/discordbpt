const { buildUnlinkedNotice } = require('../utils/views');

/**
 * Resolves the target Discord user and ensures both requester and target are linked.
 * Replies with an ephemeral link prompt if not linked and returns null.
 */
async function resolveLinkedTarget(interaction, store) {
  const requesterId = interaction.user.id;
  if (!(await store.isUserLinked(requesterId))) {
    await interaction.reply(buildUnlinkedNotice(interaction.user, true));
    return null;
  }

  const optionUser = interaction.options?.getUser?.('user') || null;
  const targetUser = optionUser || interaction.user;

  if (!(await store.isUserLinked(targetUser.id))) {
    await interaction.reply(buildUnlinkedNotice(targetUser, targetUser.id === requesterId));
    return null;
  }

  return targetUser;
}

/**
 * Finds a guild member for live presence/voice inspection, falling back across mutual guilds in DMs.
 */
async function resolveGuildMember(client, guild, userId) {
  if (guild) {
    return guild.members.cache.get(userId) || (await guild.members.fetch(userId).catch(() => null));
  }

  let fallback = null;
  for (const mutualGuild of client.guilds.cache.values()) {
    const member =
      mutualGuild.members.cache.get(userId) ||
      (await mutualGuild.members.fetch(userId).catch(() => null));
    if (!member) continue;
    if (member.presence || member.voice?.channel) {
      return member;
    }
    if (!fallback) fallback = member;
  }

  return fallback;
}

module.exports = {
  resolveLinkedTarget,
  resolveGuildMember,
};
