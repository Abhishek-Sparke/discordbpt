const { SlashCommandBuilder } = require('discord.js');
const { buildMostVcPayload } = require('../utils/views');
const { replyPrivateInGuild } = require('./helpers');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('mvc')
    .setDescription('Show server voice activity leaderboard, top VC channels, and peak timings')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Optional user context').setRequired(false)
    )
    .addIntegerOption((opt) =>
      opt
        .setName('days')
        .setDescription('Time filter window')
        .addChoices(
          { name: 'Last 7 days', value: 7 },
          { name: 'Last 30 days', value: 30 },
          { name: 'Last 90 days', value: 90 },
          { name: 'All time', value: 0 }
        )
        .setRequired(false)
    )
    .addBooleanOption((opt) =>
      opt.setName('server').setDescription('Show server-wide voice analytics').setRequired(false)
    ),
  async execute(interaction, store) {
    const targetUser = interaction.options.getUser('user') || interaction.user;
    const daysOpt = interaction.options.getInteger('days');
    const days = daysOpt === null ? 0 : daysOpt;

    await replyPrivateInGuild(
      interaction,
      await buildMostVcPayload(store, interaction.guildId, targetUser, {
        days,
        page: 1,
        guildName: interaction.guild?.name || null,
      })
    );
  },
};
