const { SlashCommandBuilder } = require('discord.js');
const { resolveLinkedTarget } = require('./helpers');
const { buildMostVcPayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('mvc')
    .setDescription('Show most visited VC channel names and peak VC timings')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Linked player to inspect (defaults to you)').setRequired(false)
    )
    .addBooleanOption((opt) =>
      opt
        .setName('server')
        .setDescription('Show stats across the whole server instead of one player')
        .setRequired(false)
    ),
  async execute(interaction, store) {
    const targetUser = await resolveLinkedTarget(interaction, store);
    if (!targetUser) return;

    const serverWide = interaction.options.getBoolean('server') || false;
    await interaction.reply(await buildMostVcPayload(store, interaction.guildId, targetUser, serverWide));
  },
};
