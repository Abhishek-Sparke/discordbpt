const { SlashCommandBuilder } = require('discord.js');
const { buildTopMsgPayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('topmsg')
    .setDescription('Show server message leaderboard, channel analytics, and member stats')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Inspect a specific server member').setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('period')
        .setDescription('Time filter')
        .addChoices(
          { name: 'Today', value: 'today' },
          { name: 'Last 7 days', value: '7d' },
          { name: 'Last 30 days', value: '30d' },
          { name: 'Last 90 days', value: '90d' },
          { name: 'All time', value: 'all' }
        )
        .setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('view')
        .setDescription('Analytics view')
        .addChoices(
          { name: 'Member leaderboard', value: 'members' },
          { name: 'Channel analytics', value: 'channels' }
        )
        .setRequired(false)
    ),
  async execute(interaction, store) {
    const optionUser = interaction.options.getUser('user');
    const targetUser = optionUser || interaction.user;
    const period = interaction.options.getString('period') || 'all';
    const subView = optionUser ? 'member' : interaction.options.getString('view') || 'members';

    await interaction.reply(
      await buildTopMsgPayload(store, interaction.guildId, targetUser, {
        period,
        subView,
        page: 1,
        inspectUserId: optionUser ? optionUser.id : null,
        guildName: interaction.guild?.name || null,
        guild: interaction.guild || null,
      })
    );
  },
};
