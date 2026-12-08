const { SlashCommandBuilder, MessageFlags } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('unlink')
    .setDescription('Unlink your Discord account and stop tracking')
    .addBooleanOption((opt) =>
      opt
        .setName('clear_data')
        .setDescription('Also delete your recorded game, VC, and message history')
        .setRequired(false)
    ),
  async execute(interaction, store) {
    const clearData = interaction.options.getBoolean('clear_data') || false;
    if (!(await store.isUserLinked(interaction.user.id))) {
      await interaction.reply({
        content: 'Your account is not currently linked.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await store.unlinkUser(interaction.user.id, { clearData });
    await interaction.reply({
      content: clearData
        ? 'Your account has been unlinked and all your tracked history has been deleted.'
        : 'Your account has been unlinked and tracking is paused. Run `/link` anytime to resume.',
      flags: MessageFlags.Ephemeral,
    });
  },
};
