const { SlashCommandBuilder } = require('discord.js');
const { resolveLinkedTarget } = require('./helpers');
const { buildRecentVcPayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('recvc')
    .setDescription('Show recent VC channel names and time spent')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Linked player to inspect (defaults to you)').setRequired(false)
    ),
  async execute(interaction, store) {
    const targetUser = await resolveLinkedTarget(interaction, store);
    if (!targetUser) return;

    await interaction.reply(await buildRecentVcPayload(store, interaction.guildId, targetUser));
  },
};
