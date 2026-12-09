const { SlashCommandBuilder } = require('discord.js');
const { resolveLinkedTarget, resolveGuildMember, replyPrivateInGuild } = require('./helpers');
const { buildStatusPayload } = require('../utils/views');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('Show current live status, PC game, voice channel, and Discord activity')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Linked player to inspect (defaults to you)').setRequired(false)
    ),
  async execute(interaction, store) {
    const targetUser = await resolveLinkedTarget(interaction, store);
    if (!targetUser) return;

    const member = await resolveGuildMember(interaction.client, interaction.guild, targetUser.id);
    await replyPrivateInGuild(
      interaction,
      await buildStatusPayload(store, interaction.guildId, targetUser, member)
    );
  },
};
