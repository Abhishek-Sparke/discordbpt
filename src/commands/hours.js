const { SlashCommandBuilder } = require('discord.js');
const { resolveLinkedTarget } = require('./helpers');
const { buildHoursPayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('hours')
    .setDescription('Show highest PC gaming hours played and server top gamers')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Linked player to inspect (defaults to you)').setRequired(false)
    ),
  async execute(interaction, store) {
    const targetUser = await resolveLinkedTarget(interaction, store);
    if (!targetUser) return;

    await interaction.reply(await buildHoursPayload(store, interaction.guildId, targetUser));
  },
};
