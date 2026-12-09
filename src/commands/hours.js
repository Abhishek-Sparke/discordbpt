const { SlashCommandBuilder } = require('discord.js');
const { buildHoursPayload, buildUnlinkedNotice } = require('../utils/views');
const { replyPrivateInGuild } = require('./helpers');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('hours')
    .setDescription('Show highest PC gaming hours played and server Top Gamers leaderboard')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Linked player to inspect (defaults to you)').setRequired(false)
    )
    .addIntegerOption((opt) =>
      opt
        .setName('period')
        .setDescription('Leaderboard ranking period')
        .addChoices(
          { name: 'Weekly (7 days)', value: 7 },
          { name: 'Monthly (30 days)', value: 30 },
          { name: 'All time', value: 0 }
        )
        .setRequired(false)
    ),
  async execute(interaction, store) {
    const optionUser = interaction.options.getUser('user');
    const targetUser = optionUser || interaction.user;
    const periodOpt = interaction.options.getInteger('period');
    const days = periodOpt === null ? 0 : periodOpt;

    if (!interaction.guildId) {
      if (!(await store.isUserLinked(interaction.user.id))) {
        await interaction.reply(buildUnlinkedNotice(interaction.user, true));
        return;
      }
      if (optionUser && !(await store.isUserLinked(optionUser.id))) {
        await interaction.reply(buildUnlinkedNotice(optionUser, false));
        return;
      }
      await interaction.reply(
        await buildHoursPayload(store, null, targetUser, { days, isTargetLinked: true })
      );
      return;
    }

    const isTargetLinked = await store.isUserLinked(targetUser.id);
    await replyPrivateInGuild(
      interaction,
      await buildHoursPayload(store, interaction.guildId, targetUser, {
        days,
        guildName: interaction.guild?.name || null,
        isTargetLinked,
      })
    );
  },
};
