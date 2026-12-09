const { SlashCommandBuilder } = require('discord.js');
const { buildXpLeaderboardPayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('level')
    .setDescription('Check your current server XP level, EXP progress, and rank')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Member whose level and EXP to check').setRequired(false)
    ),
  async execute(interaction, store) {
    const optionUser = interaction.options.getUser('user');
    const targetUser = optionUser || interaction.user;

    await interaction.reply(
      await buildXpLeaderboardPayload(store, interaction.guildId, targetUser, {
        subView: 'member',
        page: 1,
        inspectUserId: targetUser.id,
        guildName: interaction.guild?.name || null,
        guild: interaction.guild || null,
      })
    );
  },
};
