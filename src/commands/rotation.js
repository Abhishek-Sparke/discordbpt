const { SlashCommandBuilder } = require('discord.js');
const { resolveLinkedTarget } = require('./helpers');
const { buildRotationPayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('rotation')
    .setDescription('Show your mostly repetitive PC games (game rotation)')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Linked player to inspect (defaults to you)').setRequired(false)
    )
    .addIntegerOption((opt) =>
      opt
        .setName('days')
        .setDescription('Lookback window in days (default: 30)')
        .setMinValue(1)
        .setMaxValue(365)
        .setRequired(false)
    ),
  async execute(interaction, store) {
    const targetUser = await resolveLinkedTarget(interaction, store);
    if (!targetUser) return;

    const days = interaction.options.getInteger('days') || 30;
    await interaction.reply(await buildRotationPayload(store, interaction.guildId, targetUser, days));
  },
};
