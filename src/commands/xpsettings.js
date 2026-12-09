const { ChannelType, EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { replyPrivateInGuild } = require('./helpers');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('xpsettings')
    .setDescription('Configure server XP rewards, cooldown, and level-up announcements (Admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addChannelOption((opt) =>
      opt
        .setName('channel')
        .setDescription('Channel for level-up announcements')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setRequired(false)
    )
    .addBooleanOption((opt) =>
      opt.setName('announcements').setDescription('Enable or disable level-up announcements').setRequired(false)
    )
    .addIntegerOption((opt) =>
      opt.setName('min_xp').setDescription('Minimum XP earned per message (default 15)').setMinValue(1).setMaxValue(1000).setRequired(false)
    )
    .addIntegerOption((opt) =>
      opt.setName('max_xp').setDescription('Maximum XP earned per message (default 25)').setMinValue(1).setMaxValue(1000).setRequired(false)
    )
    .addIntegerOption((opt) =>
      opt.setName('cooldown').setDescription('XP cooldown in seconds (default 60)').setMinValue(0).setMaxValue(86400).setRequired(false)
    )
    .addBooleanOption((opt) =>
      opt.setName('enabled').setDescription('Enable or disable XP earning in this server').setRequired(false)
    ),
  async execute(interaction, store) {
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'XP settings can only be configured inside a Discord server.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({
        content: 'You need the **Manage Server** permission to change XP settings.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const channel = interaction.options.getChannel('channel');
    const announcements = interaction.options.getBoolean('announcements');
    const minXp = interaction.options.getInteger('min_xp');
    const maxXp = interaction.options.getInteger('max_xp');
    const cooldown = interaction.options.getInteger('cooldown');
    const enabled = interaction.options.getBoolean('enabled');

    const current = (await store.getGuildMessageSettings(interaction.guildId)) || {
      xpMin: 15,
      xpMax: 25,
    };

    const nextMin = minXp ?? current.xpMin;
    const nextMax = maxXp ?? current.xpMax;
    if (nextMin > nextMax) {
      await interaction.reply({
        content: `Invalid XP range: **min_xp (${nextMin})** cannot be greater than **max_xp (${nextMax})**.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const updates = {};
    if (channel) updates.levelUpChannelId = channel.id;
    if (announcements !== null) updates.announcementsEnabled = announcements;
    if (minXp !== null) updates.xpMin = minXp;
    if (maxXp !== null) updates.xpMax = maxXp;
    if (cooldown !== null) updates.xpCooldownSeconds = cooldown;
    if (enabled !== null) updates.xpEnabled = enabled;

    const saved =
      Object.keys(updates).length > 0
        ? await store.updateGuildXpSettings(interaction.guildId, updates)
        : await store.initializeGuildMessageTracking(interaction.guildId);

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle(`XP Settings • ${interaction.guild?.name || 'Server'}`)
      .setDescription(
        `• **XP Tracking:** ${saved.xpEnabled ? 'Enabled' : 'Disabled'}\n` +
          `• **XP Reward Range:** **${saved.xpMin} – ${saved.xpMax} XP** per eligible message\n` +
          `• **XP Cooldown:** **${saved.xpCooldownSeconds}s** per member\n` +
          `• **Level-Up Announcements:** ${saved.announcementsEnabled ? 'Enabled' : 'Disabled'}\n` +
          `• **Announcement Channel:** ${saved.levelUpChannelId ? `<#${saved.levelUpChannelId}>` : 'Not set (run `/xpsettings channel:#channel`)'}`
      )
      .setTimestamp(new Date());

    await replyPrivateInGuild(interaction, { embeds: [embed] });
  },
};
