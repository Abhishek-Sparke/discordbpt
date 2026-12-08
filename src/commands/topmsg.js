const { SlashCommandBuilder } = require('discord.js');
const { resolveLinkedTarget } = require('./helpers');
const { buildTopMsgPayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('topmsg')
    .setDescription('Show most messages sent in the server and your message count')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Linked player to inspect (defaults to you)').setRequired(false)
    ),
  async execute(interaction, store) {
    const targetUser = await resolveLinkedTarget(interaction, store);
    if (!targetUser) return;

    await interaction.reply(await buildTopMsgPayload(store, interaction.guildId, targetUser));
  },
};
