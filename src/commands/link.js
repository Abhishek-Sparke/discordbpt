const { SlashCommandBuilder } = require('discord.js');
const { extractPcGames } = require('../trackers/pcGameDetector');
const { buildLinkSuccessPayload } = require('../utils/views');
const { replyPrivateInGuild } = require('./helpers');

/**
 * Links a Discord user, seeds any currently active PC game or VC session, and builds the action panel.
 */
async function performLink(interaction, store, gamerTag = null) {
  const user = interaction.user;
  const member = interaction.member;
  const displayName = member?.displayName || user.globalName || user.username;

  const linked = await store.linkUser({
    userId: user.id,
    username: user.username,
    displayName,
    gamerTag,
    avatarUrl: user.displayAvatarURL({ size: 128 }),
    guildId: interaction.guildId || null,
  });

  const guildsToSeed = interaction.guild
    ? [interaction.guild]
    : Array.from(interaction.client.guilds.cache.values());

  for (const guild of guildsToSeed) {
    const guildMember =
      guild.members.cache.get(user.id) || (await guild.members.fetch(user.id).catch(() => null));
    if (!guildMember) continue;

    const activeGames = extractPcGames(guildMember.presence);
    if (activeGames.length > 0) {
      await store.syncUserGames({
        guildId: guild.id,
        userId: user.id,
        activeGames,
      });
    }

    const vcChannel = guildMember.voice?.channel;
    if (vcChannel && vcChannel.id !== guild.afkChannelId) {
      await store.switchVcSession({
        guildId: guild.id,
        userId: user.id,
        channelId: vcChannel.id,
        channelName: vcChannel.name,
      });
    }
  }

  return buildLinkSuccessPayload(user, linked);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('link')
    .setDescription('Link your Discord account to start tracking PC games, VC, and messages')
    .addStringOption((opt) =>
      opt
        .setName('gamertag')
        .setDescription('Optional PC gamer tag / nickname to display on your profile')
        .setMaxLength(40)
        .setRequired(false)
    ),
  async execute(interaction, store) {
    const gamerTag = interaction.options.getString('gamertag');
    const payload = await performLink(interaction, store, gamerTag);
    await replyPrivateInGuild(interaction, payload);
  },
  performLink,
};
