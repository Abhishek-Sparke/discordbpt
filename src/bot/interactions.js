const { MessageFlags } = require('discord.js');
const { resolveGuildMember, replyPrivateInGuild } = require('../commands/helpers');
const { performLink } = require('../commands/link');
const {
  buildUnlinkedNotice,
  buildLinkSuccessPayload,
  buildStatusPayload,
  buildRecentGamesPayload,
  buildRotationPayload,
  buildHoursPayload,
  buildRecentVcPayload,
  buildMostVcPayload,
  buildXpLeaderboardPayload,
} = require('../utils/views');

const PUBLIC_SERVER_VIEWS = new Set(['hours', 'mvc', 'xp', 'topmsg']);

async function renderViewPayload({
  viewName,
  store,
  interaction,
  targetUser,
  options = {},
}) {
  const guildId = interaction.guildId || null;
  const guildName = interaction.guild?.name || null;

  switch (viewName) {
    case 'status': {
      const member = await resolveGuildMember(interaction.client, interaction.guild, targetUser.id);
      return buildStatusPayload(store, guildId, targetUser, member);
    }
    case 'recent':
      return buildRecentGamesPayload(store, guildId, targetUser, {
        page: options.page || 1,
        pageSize: 5,
      });
    case 'rotation':
      return buildRotationPayload(store, guildId, targetUser, {
        days: options.days ?? 30,
        sortBy: options.sortBy || 'sessions',
        page: options.page || 1,
        pageSize: 5,
      });
    case 'hours': {
      const isTargetLinked = await store.isUserLinked(targetUser.id);
      return buildHoursPayload(store, guildId, targetUser, {
        days: options.days ?? 0,
        guildName,
        isTargetLinked,
      });
    }
    case 'recvc':
      return buildRecentVcPayload(store, guildId, targetUser, {
        page: options.page || 1,
        pageSize: 5,
      });
    case 'mvc':
      return buildMostVcPayload(store, guildId, targetUser, {
        days: options.days ?? 0,
        page: options.page || 1,
        guildName,
      });
    case 'xp':
    case 'topmsg':
      return buildXpLeaderboardPayload(store, guildId, targetUser, {
        subView: options.subView || 'leaderboard',
        page: options.page || 1,
        inspectUserId: options.inspectUserId || null,
        guildName,
        guild: interaction.guild || null,
      });
    default:
      return null;
  }
}

async function resolveInteractiveTargetAndAuth(interaction, store, viewName, targetUserId) {
  const isServerPublicView = Boolean(interaction.guildId) && PUBLIC_SERVER_VIEWS.has(viewName);

  if (!isServerPublicView && !(await store.isUserLinked(interaction.user.id))) {
    await interaction.reply(buildUnlinkedNotice(interaction.user, true));
    return null;
  }

  let targetUser =
    targetUserId === interaction.user.id
      ? interaction.user
      : await interaction.client.users.fetch(targetUserId).catch(() => null);

  if (!targetUser) {
    if (isServerPublicView) {
      targetUser = interaction.user;
    } else {
      await interaction.reply(buildUnlinkedNotice(interaction.user, true));
      return null;
    }
  }

  if (!isServerPublicView && !(await store.isUserLinked(targetUser.id))) {
    await interaction.reply(
      buildUnlinkedNotice(targetUser, targetUser.id === interaction.user.id)
    );
    return null;
  }

  return targetUser;
}

async function respondToComponent(interaction, viewName, targetUserId, payload) {
  const originalOwnerId = interaction.message?.interactionMetadata?.user?.id || null;
  const isOwner = interaction.user.id === targetUserId || interaction.user.id === originalOwnerId;
  const isGuild = Boolean(interaction.guildId);
  const isSourceEphemeral = Boolean(interaction.message?.flags?.has?.(MessageFlags.Ephemeral));

  // In DMs, update in-place for owner or reply normally.
  if (!isGuild) {
    if (isOwner) {
      await interaction.update(payload);
    } else {
      await interaction.reply(payload);
    }
    return;
  }

  // Only XP Leaderboard appears publicly to everyone in the server.
  if (viewName === 'xp' || viewName === 'topmsg') {
    if (!isSourceEphemeral && isOwner) {
      await interaction.update(payload);
    } else {
      await interaction.reply(payload);
    }
    return;
  }

  // All other views are strictly private (ephemeral) to the user inside a server.
  if (isSourceEphemeral && isOwner) {
    await interaction.update(payload);
  } else {
    await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
  }
}

async function handleButtonInteraction(interaction, store) {
  if (interaction.customId === 'action:link_self') {
    const payload = await performLink(interaction, store);
    await replyPrivateInGuild(interaction, payload);
    return;
  }

  if (interaction.customId.startsWith('cmd:')) {
    const [, viewName, targetUserId] = interaction.customId.split(':');
    const targetUser = await resolveInteractiveTargetAndAuth(
      interaction,
      store,
      viewName,
      targetUserId
    );
    if (!targetUser) return;

    const payload = await renderViewPayload({ viewName, store, interaction, targetUser });
    if (!payload) return;
    await respondToComponent(interaction, viewName, targetUserId, payload);
    return;
  }

  if (interaction.customId.startsWith('pg:')) {
    const [, viewName, targetUserId, pageStr, paramA, paramB] = interaction.customId.split(':');
    const resolvedTarget = await resolveInteractiveTargetAndAuth(
      interaction,
      store,
      viewName,
      targetUserId
    );
    if (!resolvedTarget) return;

    const originalOwnerId = interaction.message?.interactionMetadata?.user?.id || null;
    const isOwner = interaction.user.id === targetUserId || interaction.user.id === originalOwnerId;
    const renderTarget =
      (viewName === 'xp' || viewName === 'topmsg') && !isOwner && interaction.guildId
        ? interaction.user
        : resolvedTarget;

    const page = Math.max(1, Number.parseInt(pageStr, 10) || 1);
    const options = { page };
    if (viewName === 'rotation') {
      options.days = Number.parseInt(paramA, 10);
      if (Number.isNaN(options.days)) options.days = 30;
      options.sortBy = paramB || 'sessions';
    } else if (viewName === 'hours' || viewName === 'mvc') {
      options.days = Number.parseInt(paramA, 10);
      if (Number.isNaN(options.days)) options.days = 0;
    } else if (viewName === 'xp' || viewName === 'topmsg') {
      options.subView = paramA === 'member' ? 'member' : 'leaderboard';
      options.inspectUserId = paramB && paramB !== '0' ? paramB : null;
    }

    const payload = await renderViewPayload({
      viewName,
      store,
      interaction,
      targetUser: renderTarget,
      options,
    });
    if (!payload) return;
    await respondToComponent(interaction, viewName, targetUserId, payload);
  }
}

async function handleSelectMenuInteraction(interaction, store) {
  if (!interaction.customId.startsWith('sel:')) return;

  const [, viewName, targetUserId] = interaction.customId.split(':');
  const selectedValue = interaction.values?.[0] || '';
  const resolvedTarget = await resolveInteractiveTargetAndAuth(
    interaction,
    store,
    viewName,
    targetUserId
  );
  if (!resolvedTarget) return;

  const originalOwnerId = interaction.message?.interactionMetadata?.user?.id || null;
  const isOwner = interaction.user.id === targetUserId || interaction.user.id === originalOwnerId;
  const targetUser =
    (viewName === 'xp' || viewName === 'topmsg') && !isOwner && interaction.guildId
      ? interaction.user
      : resolvedTarget;

  const options = { page: 1 };
  if (viewName === 'rotation') {
    const [daysStr, sortBy] = selectedValue.split(':');
    const parsed = Number.parseInt(daysStr, 10);
    options.days = Number.isNaN(parsed) ? 30 : parsed;
    options.sortBy = sortBy || 'sessions';
  } else if (viewName === 'hours' || viewName === 'mvc') {
    const parsed = Number.parseInt(selectedValue, 10);
    options.days = Number.isNaN(parsed) ? 0 : parsed;
  } else if (viewName === 'xp' || viewName === 'topmsg') {
    if (selectedValue.startsWith('member:')) {
      const [, inspectUserId] = selectedValue.split(':');
      options.subView = 'member';
      options.inspectUserId = inspectUserId || null;
    } else {
      options.subView = 'leaderboard';
    }
  }

  const payload = await renderViewPayload({ viewName, store, interaction, targetUser, options });
  if (!payload) return;
  await respondToComponent(interaction, viewName, targetUserId, payload);
}

async function handleDirectMessage(message, store) {
  if (message.guild || !message.author || message.author.bot || message.system) return;

  const linkedUser = await store.getLinkedUser(message.author.id);
  if (!linkedUser) {
    const notice = buildUnlinkedNotice(message.author, true);
    await message.reply({ embeds: notice.embeds, components: notice.components });
    return;
  }

  const keyword = (message.content || '').trim().toLowerCase().replace(/^[!/]+/, '').split(/\s+/)[0];
  const supported = new Set(['status', 'recent', 'rotation', 'hours', 'recvc', 'mvc', 'xp', 'topmsg']);
  if (supported.has(keyword)) {
    const fakeInteraction = {
      guildId: null,
      guild: null,
      client: message.client,
      user: message.author,
    };
    const payload = await renderViewPayload({
      viewName: keyword,
      store,
      interaction: fakeInteraction,
      targetUser: message.author,
    });
    if (payload) {
      await message.reply(payload);
      return;
    }
  }

  await message.reply(buildLinkSuccessPayload(message.author, linkedUser));
}

module.exports = {
  handleButtonInteraction,
  handleSelectMenuInteraction,
  handleDirectMessage,
  renderViewPayload,
};
