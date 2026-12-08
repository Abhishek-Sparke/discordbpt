const { SlashCommandBuilder } = require('discord.js');
const { resolveLinkedTarget } = require('./helpers');
const { buildRecentGamesPayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('recent')
    .setDescription('Show recently played PC games and session durations')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Linked player to inspect (defaults to you)').setRequired(false)
    ),
  async execute(interaction, store) {
    const targetUser = await resolveLinkedTarget(interaction, store);
    if (!targetUser) return;

    await interaction.reply(await buildRecentGamesPayload(store, interaction.guildId, targetUser));
  },
};
