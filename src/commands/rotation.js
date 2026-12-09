const { SlashCommandBuilder } = require('discord.js');
const { resolveLinkedTarget, replyPrivateInGuild } = require('./helpers');
const { buildRotationPayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('rotation')
    .setDescription('Show your mostly repetitive PC games (game rotation) and analytics')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Linked player to inspect (defaults to you)').setRequired(false)
    )
    .addIntegerOption((opt) =>
      opt
        .setName('days')
        .setDescription('Time filter window (default: 30 days)')
        .addChoices(
          { name: 'Last 7 days', value: 7 },
          { name: 'Last 30 days', value: 30 },
          { name: 'Last 90 days', value: 90 },
          { name: 'All time', value: 0 }
        )
        .setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('sort')
        .setDescription('Sort order')
        .addChoices(
          { name: 'Most sessions', value: 'sessions' },
          { name: 'Highest total hours', value: 'hours' },
          { name: 'Recently played', value: 'recent' }
        )
        .setRequired(false)
    ),
  async execute(interaction, store) {
    const targetUser = await resolveLinkedTarget(interaction, store);
    if (!targetUser) return;

    const daysOpt = interaction.options.getInteger('days');
    const days = daysOpt === null ? 30 : daysOpt;
    const sortBy = interaction.options.getString('sort') || 'sessions';

    await replyPrivateInGuild(
      interaction,
      await buildRotationPayload(store, interaction.guildId, targetUser, { days, sortBy, page: 1 })
    );
  },
};
