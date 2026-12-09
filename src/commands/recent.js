const { SlashCommandBuilder } = require('discord.js');
const { resolveLinkedTarget, replyPrivateInGuild } = require('./helpers');
const { buildRecentGamesPayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('recent')
    .setDescription('Show recently played PC games and session durations')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Linked player to inspect (defaults to you)').setRequired(false)
    )
    .addIntegerOption((opt) =>
      opt.setName('page').setDescription('Page number (5 games per page)').setMinValue(1).setRequired(false)
    ),
  async execute(interaction, store) {
    const targetUser = await resolveLinkedTarget(interaction, store);
    if (!targetUser) return;

    const page = interaction.options.getInteger('page') || 1;
    await replyPrivateInGuild(
      interaction,
      await buildRecentGamesPayload(store, interaction.guildId, targetUser, { page, pageSize: 5 })
    );
  },
};
