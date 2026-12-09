const { SlashCommandBuilder } = require('discord.js');
const { resolveLinkedTarget, replyPrivateInGuild } = require('./helpers');
const { buildProfilePayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('profile')
    .setDescription('Show combined player profile, achievements, weekly report, and activity summary')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Linked player to inspect (defaults to you)').setRequired(false)
    ),
  async execute(interaction, store) {
    const targetUser = await resolveLinkedTarget(interaction, store);
    if (!targetUser) return;

    await replyPrivateInGuild(
      interaction,
      await buildProfilePayload(store, interaction.guildId, targetUser)
    );
  },
};
