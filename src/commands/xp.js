const { SlashCommandBuilder } = require('discord.js');
const { buildXpLeaderboardPayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('xp')
    .setDescription('Show the server XP Leaderboard with levels and EXP rankings'),
  async execute(interaction, store) {
    await interaction.reply(
      await buildXpLeaderboardPayload(store, interaction.guildId, interaction.user, {
        subView: 'leaderboard',
        page: 1,
        guildName: interaction.guild?.name || null,
        guild: interaction.guild || null,
      })
    );
  },
};
