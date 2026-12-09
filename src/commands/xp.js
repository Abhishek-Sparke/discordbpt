const { SlashCommandBuilder } = require('discord.js');
const { buildXpLeaderboardPayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('xp')
    .setDescription('Show the server XP leaderboard or check a member rank and EXP')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Check a specific member level and EXP').setRequired(false)
    ),
  async execute(interaction, store) {
    const optionUser = interaction.options.getUser('user');
    const targetUser = optionUser || interaction.user;
    const subView = optionUser ? 'member' : 'leaderboard';

    await interaction.reply(
      await buildXpLeaderboardPayload(store, interaction.guildId, targetUser, {
        subView,
        page: 1,
        inspectUserId: optionUser ? optionUser.id : null,
        guildName: interaction.guild?.name || null,
        guild: interaction.guild || null,
      })
    );
  },
};
