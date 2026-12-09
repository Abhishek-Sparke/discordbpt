const { SlashCommandBuilder } = require('discord.js');
const { resolveLinkedTarget, replyPrivateInGuild } = require('./helpers');
const { buildRecentVcPayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('recvc')
    .setDescription('Show recent VC channel names, servers, timestamps, and duration')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Linked player to inspect (defaults to you)').setRequired(false)
    )
    .addIntegerOption((opt) =>
      opt.setName('page').setDescription('Page number (5 sessions per page)').setMinValue(1).setRequired(false)
    ),
  async execute(interaction, store) {
    const targetUser = await resolveLinkedTarget(interaction, store);
    if (!targetUser) return;

    const page = interaction.options.getInteger('page') || 1;
    await replyPrivateInGuild(
      interaction,
      await buildRecentVcPayload(store, interaction.guildId, targetUser, { page, pageSize: 5 })
    );
  },
};
