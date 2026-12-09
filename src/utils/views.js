const {
  ActionRowBuilder,
  ActivityType,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
} = require('discord.js');
const { classifyPresenceActivities } = require('../trackers/pcGameDetector');
const { computeLevelProgress, buildXpProgressBar } = require('./levels');
const {
  computeActivityHeatmap,
  computeAchievements,
  computeWeeklyReport,
} = require('../analytics/extras');
const {
  formatDuration,
  formatHours,
  formatHourRange,
  formatRelativeTimestamp,
  formatDateTime,
  paginateItems,
  buildActionMenuRows,
  buildPaginationRow,
  buildSelectRow,
  buildLinkPromptRow,
} = require('./formatters');

const STATUS_LABELS = {
  online: '🟢 Online',
  idle: '🟡 Idle',
  dnd: '🔴 Do Not Disturb',
  offline: '⚫ Offline',
};

const ACTIVITY_TYPE_LABELS = {
  [ActivityType.Streaming]: 'Streaming',
  [ActivityType.Listening]: 'Listening',
  [ActivityType.Watching]: 'Watching',
  [ActivityType.Competing]: 'Competing',
};

const COLORS = {
  PRIMARY: 0x5865f2,
  SUCCESS: 0x57f287,
  WARNING: 0xfee75c,
  INFO: 0x00b0f4,
};

const PERIOD_LABELS = {
  today: 'Daily (Today)',
  '7d': 'Weekly (7 Days)',
  '30d': 'Monthly (30 Days)',
  '90d': 'Last 90 Days',
  all: 'All Time',
  '7': 'Last 7 Days',
  '30': 'Last 30 Days',
  '90': 'Last 90 Days',
  '0': 'All Time',
};

function applyStandardCardLayout(embed, user, footerNote = null) {
  if (user) {
    embed.setAuthor({
      name: user.username,
      iconURL: user.displayAvatarURL(),
    });
  }
  embed.setTimestamp(new Date());
  if (footerNote) {
    embed.setFooter({ text: footerNote });
  }
  return embed;
}

function buildUnlinkedNotice(targetUser, isSelf) {
  const description = isSelf
    ? 'You need to link your Discord account before tracking and viewing personal stats. Click **Link Discord Account** below or run `/link`!'
    : `**${targetUser.username}** has not linked their account to the bot yet. Ask them to run \`/link\`.`;

  const embed = new EmbedBuilder()
    .setColor(COLORS.WARNING)
    .setTitle('Account Not Linked')
    .setDescription(description)
    .setTimestamp(new Date());

  return {
    embeds: [embed],
    components: isSelf ? [buildLinkPromptRow()] : [],
    flags: MessageFlags.Ephemeral,
  };
}

function buildServerOnlyNotice(title, message, targetUser) {
  const embed = applyStandardCardLayout(
    new EmbedBuilder()
      .setColor(COLORS.WARNING)
      .setTitle(title)
      .setDescription(message),
    targetUser,
    'Use this command inside a Discord server'
  );

  return {
    embeds: [embed],
    components: buildActionMenuRows(targetUser.id),
  };
}

function buildLinkSuccessPayload(user, linkedRecord) {
  const tagLine = linkedRecord.gamer_tag ? `\n**Gamer Tag:** \`${linkedRecord.gamer_tag}\`` : '';
  const embed = applyStandardCardLayout(
    new EmbedBuilder()
      .setColor(COLORS.SUCCESS)
      .setTitle('Discord Account Linked')
      .setDescription(
        `Your Discord account (**${user.username}**) is linked and tracking PC games, VC sessions, and messages.${tagLine}\n\n` +
          '**Dashboard Commands (or click a button below):**\n' +
          '• `/status` · Live status, PC games, desktop apps & VC activity\n' +
          '• `/recent` · Recent PC games with pagination & timestamps\n' +
          '• `/rotation` · Game rotation analytics, time filters & trends\n' +
          '• `/hours` · Personal highest hours & server Top Gamers\n' +
          '• `/recvc` · Recent voice sessions with join/leave times\n' +
          '• `/mvc` · Server voice leaderboard & peak VC timings\n' +
          '• `/xp` · Server XP leaderboard & EXP rankings\n' +
          '• `/level` · Check your current level, rank & EXP progress\n' +
          '• `/xpsettings` · Configure level-up channel, XP range & cooldown\n' +
          '• `/unlink` · Stop tracking & unlink your account'
      ),
    user,
    'Tip: Keep Discord Activity Privacy ON so PC games are detected.'
  );

  return {
    embeds: [embed],
    components: buildActionMenuRows(user.id),
  };
}

async function buildStatusPayload(store, guildId, targetUser, member = null) {
  const now = Date.now();
  const snapshot = await store.getCurrentActivitySnapshot(guildId, targetUser.id, { now });
  const presence = member?.presence || null;
  const statusKey = presence?.status || 'offline';
  const statusLabel = STATUS_LABELS[statusKey] || STATUS_LABELS.offline;

  const clientPlatforms = [];
  if (presence?.clientStatus?.desktop) clientPlatforms.push('PC');
  if (presence?.clientStatus?.mobile) clientPlatforms.push('Mobile');
  if (presence?.clientStatus?.web) clientPlatforms.push('Web');
  const platformText = clientPlatforms.length > 0 ? clientPlatforms.join(', ') : 'None detected';

  const classified = classifyPresenceActivities(presence);
  const trackedGameByName = new Map(
    snapshot.activeGames.map((g) => [g.gameName.toLowerCase(), g])
  );

  const gameLines = [];
  const renderedGames = new Set();
  for (const game of classified.pcGames) {
    const key = game.gameName.toLowerCase();
    renderedGames.add(key);
    const tracked = trackedGameByName.get(key);
    const extra = [game.details, game.state].filter(Boolean).join(' · ');
    const duration = tracked ? ` · \`${formatDuration(tracked.durationSeconds)}\`` : '';
    const started = tracked ? ` · started ${formatDateTime(tracked.startedAt)}` : '';
    const extraLine = extra ? `\n  *${extra}*` : '';
    gameLines.push(`🎮 **${game.gameName}**${duration}${started}${extraLine}`);
  }
  for (const tracked of snapshot.activeGames) {
    const key = tracked.gameName.toLowerCase();
    if (renderedGames.has(key)) continue;
    gameLines.push(
      `🎮 **${tracked.gameName}** · \`${formatDuration(tracked.durationSeconds)}\` · started ${formatDateTime(tracked.startedAt)}`
    );
  }

  const desktopAppLines = classified.desktopApps.map((app) => {
    const extra = [app.details, app.state].filter(Boolean).join(' · ');
    return `💻 **${app.gameName}**${extra ? ` (${extra})` : ''}`;
  });

  const otherActivityLines = classified.otherActivities
    .filter((a) => ACTIVITY_TYPE_LABELS[a.type])
    .map((a) => {
      const verb = ACTIVITY_TYPE_LABELS[a.type];
      const detail = [a.details, a.state].filter(Boolean).join(' · ');
      return `• **${verb}:** ${a.name}${detail ? ` (${detail})` : ''}`;
    });

  const voice = member?.voice;
  let vcText = 'Not in a voice channel';
  if (voice?.channel) {
    if (voice.channel.id === member.guild?.afkChannelId) {
      vcText = `💤 In AFK channel (**${voice.channel.name}**)`;
    } else {
      const flags = [];
      if (voice.selfMute || voice.serverMute) flags.push('Muted');
      if (voice.selfDeaf || voice.serverDeaf) flags.push('Deafened');
      if (voice.streaming) flags.push('Streaming');
      if (voice.selfVideo) flags.push('Camera');
      const duration = snapshot.activeVc
        ? ` · \`${formatDuration(snapshot.activeVc.durationSeconds)}\` · joined ${formatDateTime(snapshot.activeVc.startedAt)}`
        : '';
      const flagText = flags.length > 0 ? ` (${flags.join(', ')})` : '';
      vcText = `🔊 **${voice.channel.name}**${duration}${flagText}`;
    }
  } else if (snapshot.activeVc) {
    vcText = `🔊 **${snapshot.activeVc.channelName}** · \`${formatDuration(snapshot.activeVc.durationSeconds)}\` · joined ${formatDateTime(snapshot.activeVc.startedAt)}`;
  }

  const tagText = snapshot.linkedUser?.gamer_tag ? ` · Tag: \`${snapshot.linkedUser.gamer_tag}\`` : '';
  const trackingLine = snapshot.linkedUser
    ? `Linked (${formatDateTime(Number(snapshot.linkedUser.linked_at))}) · **${snapshot.messageCount.toLocaleString()}** msgs`
    : 'Not linked';

  const embed = applyStandardCardLayout(
    new EmbedBuilder()
      .setColor(
        statusKey === 'dnd'
          ? 0xed4245
          : statusKey === 'idle'
            ? 0xfee75c
            : statusKey === 'online'
              ? COLORS.SUCCESS
              : COLORS.INFO
      )
      .setTitle(`Status • ${targetUser.username}`)
      .setDescription(
        `**Status:** ${statusLabel}\n` +
          `**Device / Platform:** ${platformText}${tagText}\n` +
          `**Last Checked:** ${formatDateTime(now)} (${formatRelativeTimestamp(now)})` +
          (classified.customStatus ? `\n**Custom Status:** ${classified.customStatus}` : '')
      )
      .addFields(
        {
          name: 'Current PC Game',
          value: gameLines.length > 0 ? gameLines.join('\n') : 'No PC game detected right now.',
        },
        {
          name: 'Current PC Desktop Activity',
          value:
            desktopAppLines.length > 0
              ? desktopAppLines.join('\n')
              : 'No desktop applications reported.',
        },
        {
          name: 'Voice Channel',
          value: vcText,
        },
        {
          name: 'Tracking Info',
          value: trackingLine,
        }
      ),
    targetUser,
    'Desktop apps (e.g. VS Code) are tracked separately from games'
  );

  if (otherActivityLines.length > 0) {
    embed.addFields({
      name: 'Other Discord Activity',
      value: otherActivityLines.join('\n'),
    });
  }

  const components = [
    ...buildActionMenuRows(targetUser.id),
    buildPaginationRow({ view: 'status', targetUserId: targetUser.id, page: 1, totalPages: 1 }),
  ];

  return {
    embeds: [embed],
    components,
  };
}

async function buildRecentGamesPayload(store, guildId, targetUser, { page = 1, pageSize = 5 } = {}) {
  const allGames = await store.getRecentGames(guildId, targetUser.id, { limit: 50 });
  const paged = paginateItems(allGames, page, pageSize);

  const lines = paged.pageItems.map((g, idx) => {
    const rank = paged.startIndex + idx + 1;
    const statusLine = g.isActive
      ? `🟢 Playing now (\`${formatDuration(g.currentSessionSeconds)}\`) · started ${formatDateTime(g.startedAt)}`
      : `${formatDateTime(g.endedAt)} (${formatRelativeTimestamp(g.endedAt)})`;
    return `**${rank}. ${g.gameName}** · \`${formatDuration(g.totalSeconds)}\` (${g.playCount} ${g.playCount === 1 ? 'session' : 'sessions'})\n└ ${statusLine}`;
  });

  const embed = applyStandardCardLayout(
    new EmbedBuilder()
      .setColor(COLORS.PRIMARY)
      .setTitle(`Recent PC Games • ${targetUser.username}`)
      .setDescription(
        lines.length > 0
          ? lines.join('\n\n')
          : 'No PC games recorded yet. Launch a PC game with Discord Activity sharing enabled!'
      ),
    targetUser,
    `Page ${paged.page}/${paged.totalPages} · ${paged.totalItems} game(s) · Excludes desktop apps`
  );

  const components = [
    ...buildActionMenuRows(targetUser.id),
    buildPaginationRow({
      view: 'recent',
      targetUserId: targetUser.id,
      page: paged.page,
      totalPages: paged.totalPages,
    }),
  ];

  return {
    embeds: [embed],
    components,
  };
}

async function buildRotationPayload(
  store,
  guildId,
  targetUser,
  { days = 30, sortBy = 'sessions', page = 1, pageSize = 5 } = {}
) {
  const analytics = await store.getGameRotationAnalytics(guildId, targetUser.id, { days, sortBy });
  const paged = paginateItems(analytics.games, page, pageSize);
  const s = analytics.summary;

  const lines = paged.pageItems.map((g, idx) => {
    const rank = paged.startIndex + idx + 1;
    const activeBadge = g.isActive ? ' 🟢' : '';
    return (
      `**${rank}. ${g.gameName}**${activeBadge}\n` +
      `└ Total Played: \`${formatDuration(g.totalSeconds)}\` (${formatHours(g.totalSeconds)}) · ${formatDateTime(g.lastPlayedAt)}`
    );
  });

  const periodLabel = PERIOD_LABELS[String(days)] || `Last ${days} Days`;
  const sortLabel =
    sortBy === 'hours' ? 'Highest Hours' : sortBy === 'recent' ? 'Recently Played' : 'Most Played';

  const embed = applyStandardCardLayout(
    new EmbedBuilder()
      .setColor(COLORS.INFO)
      .setTitle(`Game Rotation (${periodLabel}) • ${targetUser.username}`)
      .setDescription(
        lines.length > 0
          ? lines.join('\n\n')
          : `No PC games played in ${periodLabel.toLowerCase()}.`
      )
      .addFields({
        name: 'Rotation Summary',
        value:
          `• **Unique Games:** ${s.uniqueGames} · **Total Played:** \`${formatDuration(s.totalSeconds)}\` (${formatHours(s.totalSeconds)})\n` +
          `• **Top Game:** ${s.mostFrequentGame || 'None'} · **Most Active Day:** ${s.mostActiveDay || 'N/A'}`,
      }),
    targetUser,
    `Sorted by: ${sortLabel} · Page ${paged.page}/${paged.totalPages}`
  );

  const filterRow = buildSelectRow(
    `sel:rotation:${targetUser.id}`,
    `Filter: ${periodLabel} • ${sortLabel}`,
    [
      { label: 'Last 7 Days • Most Played', value: '7:sessions', default: days === 7 && sortBy === 'sessions' },
      { label: 'Last 30 Days • Most Played', value: '30:sessions', default: days === 30 && sortBy === 'sessions' },
      { label: 'Last 90 Days • Most Played', value: '90:sessions', default: days === 90 && sortBy === 'sessions' },
      { label: 'All Time • Most Played', value: '0:sessions', default: days === 0 && sortBy === 'sessions' },
      { label: `${periodLabel} • Highest Hours`, value: `${days}:hours`, default: sortBy === 'hours' },
      { label: `${periodLabel} • Recently Played`, value: `${days}:recent`, default: sortBy === 'recent' },
    ]
  );

  const components = [
    ...buildActionMenuRows(targetUser.id),
    filterRow,
    buildPaginationRow({
      view: 'rotation',
      targetUserId: targetUser.id,
      page: paged.page,
      totalPages: paged.totalPages,
      paramA: String(days),
      paramB: sortBy,
    }),
  ];

  return {
    embeds: [embed],
    components,
  };
}

async function buildHoursPayload(
  store,
  guildId,
  targetUser,
  { days = 0, guildName = null, isTargetLinked = true } = {}
) {
  if (!guildId || guildId === 'DM') {
    const userGames = isTargetLinked
      ? await store.getHighestHoursGames(null, targetUser.id, { limit: 8, days })
      : [];
    const userTotalSec = userGames.reduce((sum, g) => sum + g.totalSeconds, 0);
    const userLines = userGames.map((g, idx) => {
      const activeBadge = g.isActive ? ' 🟢' : '';
      return `**${idx + 1}. ${g.gameName}**${activeBadge} · **${formatHours(g.totalSeconds)}** (${g.playCount}x)`;
    });

    const embed = applyStandardCardLayout(
      new EmbedBuilder()
        .setColor(COLORS.PRIMARY)
        .setTitle(`Highest Hours Played • ${targetUser.username}`)
        .addFields(
          {
            name: `Your Top PC Games (Total: ${formatHours(userTotalSec)})`,
            value: userLines.length > 0 ? userLines.join('\n') : 'No PC gaming hours recorded yet.',
          },
          {
            name: 'Top Gamers',
            value: 'Server leaderboard is only available inside a linked Discord server.',
          }
        ),
      targetUser,
      'DM Mode · Server leaderboards are disabled in DMs'
    );

    return {
      embeds: [embed],
      components: buildActionMenuRows(targetUser.id),
    };
  }

  const periodLabel = days === 7 ? 'Weekly (7d)' : days === 30 ? 'Monthly (30d)' : 'All Time';
  const [userGames, topGamersStats] = await Promise.all([
    isTargetLinked ? store.getHighestHoursGames(guildId, targetUser.id, { limit: 5, days }) : Promise.resolve([]),
    store.getTopGamersServerStats(guildId, { days, limit: 10 }),
  ]);

  const userTotalSec = userGames.reduce((sum, g) => sum + g.totalSeconds, 0);
  const userLines = userGames.map((g, idx) => {
    const activeBadge = g.isActive ? ' 🟢' : '';
    return `**${idx + 1}. ${g.gameName}**${activeBadge} · **${formatHours(g.totalSeconds)}** (${g.playCount}x)`;
  });

  const serverLines = topGamersStats.players.map((u, idx) => {
    const topGameTxt = u.mostPlayedGame ? ` · Top: ${u.mostPlayedGame}` : '';
    return `**${idx + 1}. ${u.displayName || u.username}** · **${formatHours(u.totalSeconds)}** (${u.sessionCount}x)${topGameTxt}`;
  });

  const s = topGamersStats.summary;
  const embed = new EmbedBuilder()
    .setColor(COLORS.PRIMARY)
    .setTitle(`Top Gamers • ${guildName || 'Server'}`)
    .setTimestamp(new Date())
    .setFooter({ text: `${periodLabel} • Server-specific leaderboard` });

  if (s.topPlayer?.avatarUrl) {
    embed.setThumbnail(s.topPlayer.avatarUrl);
  } else {
    embed.setThumbnail(targetUser.displayAvatarURL());
  }

  embed.setAuthor({
    name: targetUser.username,
    iconURL: targetUser.displayAvatarURL(),
  });

  embed.addFields(
    {
      name: `Top Gamers (${periodLabel})`,
      value: serverLines.length > 0 ? serverLines.join('\n') : 'No server PC gaming data for this period yet.',
    },
    {
      name: 'Server Leaderboard Summary',
      value:
        `• **Tracked Players:** ${s.totalTrackedPlayers} · **Total Hours:** ${formatHours(s.totalGamingSeconds)}\n` +
        `• **Most Played Game:** ${s.mostPlayedGame || 'None'}\n` +
        `• **#1 Ranked Player:** ${s.topPlayer ? `${s.topPlayer.displayName || s.topPlayer.username} (${formatHours(s.topPlayer.totalSeconds)})` : 'None'}`,
    },
    {
      name: isTargetLinked
        ? `${targetUser.username}'s Top PC Games (${formatHours(userTotalSec)})`
        : 'Your Personal Tracking',
      value: isTargetLinked
        ? userLines.length > 0
          ? userLines.join('\n')
          : 'No PC gaming hours recorded yet.'
        : 'Run `/link` to track your personal PC gaming hours!',
    }
  );

  const filterRow = buildSelectRow(
    `sel:hours:${targetUser.id}`,
    `Period: ${periodLabel}`,
    [
      { label: 'Weekly Leaderboard (7 Days)', value: '7', default: days === 7 },
      { label: 'Monthly Leaderboard (30 Days)', value: '30', default: days === 30 },
      { label: 'All-Time Leaderboard', value: '0', default: days === 0 },
    ]
  );

  const components = [
    ...buildActionMenuRows(targetUser.id),
    filterRow,
    buildPaginationRow({
      view: 'hours',
      targetUserId: targetUser.id,
      page: 1,
      totalPages: 1,
      paramA: String(days),
    }),
  ];

  return {
    embeds: [embed],
    components,
  };
}

async function buildRecentVcPayload(store, guildId, targetUser, { page = 1, pageSize = 5 } = {}) {
  const allSessions = await store.getRecentVc(guildId, targetUser.id, { limit: 50 });
  const paged = paginateItems(allSessions, page, pageSize);

  const lines = paged.pageItems.map((v, idx) => {
    const rank = paged.startIndex + idx + 1;
    const leftText = v.isActive ? '🟢 Currently in VC' : formatDateTime(v.endedAt);
    return (
      `**${rank}. ${v.channelName}** (${v.serverName}) · \`${formatDuration(v.durationSeconds)}\`\n` +
      `└ Joined: ${formatDateTime(v.joinedAt || v.startedAt)} · Left: ${leftText}`
    );
  });

  const embed = applyStandardCardLayout(
    new EmbedBuilder()
      .setColor(COLORS.INFO)
      .setTitle(`Recent Voice Channels • ${targetUser.username}`)
      .setDescription(
        lines.length > 0
          ? lines.join('\n\n')
          : 'No voice channel sessions recorded yet.'
      ),
    targetUser,
    `Page ${paged.page}/${paged.totalPages} · ${paged.totalItems} session(s)`
  );

  const components = [
    ...buildActionMenuRows(targetUser.id),
    buildPaginationRow({
      view: 'recvc',
      targetUserId: targetUser.id,
      page: paged.page,
      totalPages: paged.totalPages,
    }),
  ];

  return {
    embeds: [embed],
    components,
  };
}

async function buildMostVcPayload(
  store,
  guildId,
  targetUser,
  { days = 0, page = 1, pageSize = 10, guildName = null } = {}
) {
  if (!guildId || guildId === 'DM') {
    return buildServerOnlyNotice(
      'Most VC',
      'Server voice analytics are only available inside a linked Discord server.',
      targetUser
    );
  }

  const periodLabel = PERIOD_LABELS[String(days)] || `Last ${days} Days`;
  const analytics = await store.getMostVcServerAnalytics(guildId, { days, limit: 25 });
  const paged = paginateItems(analytics.leaderboard, page, pageSize);
  const s = analytics.summary;

  const memberLines = paged.pageItems.map((m, idx) => {
    const rank = paged.startIndex + idx + 1;
    return `**${rank}. ${m.displayName || m.username}** · **${formatHours(m.totalSeconds)}** (${m.sessionCount} sessions · avg \`${formatDuration(m.avgSessionSeconds)}\`)`;
  });

  const channelLines = analytics.topChannels
    .slice(0, 5)
    .map((c, idx) => `**${idx + 1}. ${c.channelName}** · \`${formatDuration(c.totalSeconds)}\` (${c.visitCount} visits)`);

  const peakLines = analytics.peakHours
    .slice(0, 3)
    .map((h, idx) => `**${idx + 1}. ${formatHourRange(h.hour)}** · \`${formatDuration(h.totalSeconds)}\``);

  const embed = applyStandardCardLayout(
    new EmbedBuilder()
      .setColor(COLORS.PRIMARY)
      .setTitle(`Most VC • ${guildName || 'Server'} (${periodLabel})`)
      .setDescription(
        memberLines.length > 0
          ? memberLines.join('\n')
          : 'No voice channel participation recorded in this period yet.'
      )
      .addFields(
        {
          name: 'Server Voice Summary',
          value:
            `• **Total Voice Hours:** ${formatHours(s.totalVoiceSeconds)} (${s.totalSessions} sessions)\n` +
            `• **Tracked Members:** ${s.totalTrackedMembers} · **Most Active Day:** ${s.mostActiveDay || 'N/A'}\n` +
            `• **Most Active Channel:** ${s.mostActiveChannel ? `${s.mostActiveChannel.channelName} (${formatHours(s.mostActiveChannel.totalSeconds)})` : 'None'}\n` +
            `• **Top Participant:** ${s.mostActiveMember ? `${s.mostActiveMember.displayName || s.mostActiveMember.username} (${formatHours(s.mostActiveMember.totalSeconds)})` : 'None'}`,
        },
        {
          name: 'Top Voice Channels',
          value: channelLines.length > 0 ? channelLines.join('\n') : 'No channel data yet.',
        },
        {
          name: 'Peak VC Timings (Local Time)',
          value: peakLines.length > 0 ? peakLines.join('\n') : 'No timing data yet.',
        }
      ),
    targetUser,
    `Page ${paged.page}/${paged.totalPages} · Server-specific voice analytics`
  );

  const filterRow = buildSelectRow(
    `sel:mvc:${targetUser.id}`,
    `Time Filter: ${periodLabel}`,
    [
      { label: 'Last 7 Days', value: '7', default: days === 7 },
      { label: 'Last 30 Days', value: '30', default: days === 30 },
      { label: 'Last 90 Days', value: '90', default: days === 90 },
      { label: 'All Time', value: '0', default: days === 0 },
    ]
  );

  const components = [
    ...buildActionMenuRows(targetUser.id),
    filterRow,
    buildPaginationRow({
      view: 'mvc',
      targetUserId: targetUser.id,
      page: paged.page,
      totalPages: paged.totalPages,
      paramA: String(days),
    }),
  ];

  return {
    embeds: [embed],
    components,
  };
}

function getRankPrefix(rank) {
  if (rank === 1) return '🥇';
  if (rank === 2) return '🥈';
  if (rank === 3) return '🥉';
  return `**${rank}.**`;
}

async function buildXpLeaderboardPayload(
  store,
  guildId,
  targetUser,
  {
    subView = 'leaderboard',
    page = 1,
    inspectUserId = null,
    guildName = null,
    guild = null,
    webPublicUrl = null,
  } = {}
) {
  if (!guildId || guildId === 'DM') {
    return buildServerOnlyNotice(
      'XP Leaderboard',
      'XP Leaderboard is only available inside a Discord server.',
      targetUser
    );
  }

  const lb = await store.getXpLeaderboard(guildId, { platform: 'discord' });

  const resolveMemberMeta = (userId, current = {}) => {
    const cachedMember = guild?.members?.cache?.get(userId) || null;
    const cachedUser = cachedMember?.user || guild?.client?.users?.cache?.get(userId) || null;
    const username = current.username || cachedUser?.username || null;
    const displayName =
      current.displayName ||
      cachedMember?.displayName ||
      cachedUser?.globalName ||
      username ||
      `Member ${String(userId).slice(-4)}`;
    const avatarUrl =
      current.avatarUrl ||
      (typeof cachedUser?.displayAvatarURL === 'function' ? cachedUser.displayAvatarURL({ size: 128 }) : null) ||
      null;
    return { username, displayName, avatarUrl };
  };

  for (const entry of lb.entries) {
    const resolved = resolveMemberMeta(entry.userId, entry);
    entry.username = resolved.username;
    entry.displayName = resolved.displayName;
    entry.avatarUrl = resolved.avatarUrl;
  }

  // Public Member Rank / Level Card Sub-View (used by /level and Inspect Member)
  if (subView === 'member') {
    const chosenId = inspectUserId || targetUser.id;
    const stats = await store.getMemberXpStats(guildId, chosenId, { platform: 'discord' });
    const resolved = resolveMemberMeta(chosenId, {
      username: stats?.username || (chosenId === targetUser.id ? targetUser.username : null),
      displayName:
        stats?.displayName ||
        (chosenId === targetUser.id ? targetUser.globalName || targetUser.username : null),
      avatarUrl: stats?.avatarUrl || (chosenId === targetUser.id ? targetUser.displayAvatarURL() : null),
    });
    const prog = computeLevelProgress(stats?.totalXp || 0);
    const xpBar = buildXpProgressBar(prog.progressPercent, 12);
    const xpRemaining = Math.max(0, prog.nextLevelTotalXp - prog.totalXp);

    const embed = new EmbedBuilder()
      .setColor(COLORS.SUCCESS)
      .setTitle(`${resolved.displayName} — Level ${prog.level}`)
      .setThumbnail(resolved.avatarUrl || targetUser.displayAvatarURL())
      .setAuthor({
        name: `Level & EXP • ${guildName || 'Server'}`,
        iconURL: guild?.iconURL?.({ size: 128 }) || targetUser.displayAvatarURL(),
      })
      .setDescription(
        `<@${chosenId}>\n` +
          `• **Server Rank:** ${stats?.rank ? `#${stats.rank} of ${stats.totalMembers}` : 'Unranked'}\n` +
          `• **Current Level:** **Level ${prog.level}**\n` +
          `• **Total EXP:** **${prog.totalXp.toLocaleString()}** / **${prog.nextLevelTotalXp.toLocaleString()}** (${xpRemaining.toLocaleString()} EXP to Level ${prog.level + 1})\n` +
          `• **Level Progress:** \`${xpBar}\` **${prog.progressPercent}%** (${prog.currentLevelXp.toLocaleString()} / ${prog.neededXp.toLocaleString()} EXP)`
      )
      .setTimestamp(new Date())
      .setFooter({ text: `${guildName || 'Server'} • Use /xp to view the server leaderboard` });

    const levelActionsRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`pg:xp:${targetUser.id}:1:member:${chosenId}:refresh`)
        .setLabel('Refresh')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`cmd:xp:${targetUser.id}`)
        .setLabel('View XP Leaderboard')
        .setStyle(ButtonStyle.Primary)
    );

    const components = [
      ...buildActionMenuRows(targetUser.id),
      levelActionsRow,
    ];

    return {
      embeds: [embed],
      components,
      allowedMentions: { parse: [] },
    };
  }

  // Default: Arcane / AmariBot-style Server XP Leaderboard (10 members per page)
  const paged = paginateItems(lb.entries, page, 10);
  const lines = paged.pageItems.map((u) => {
    const prefix = getRankPrefix(u.rank);
    return (
      `${prefix} <@${u.userId}>\n` +
      `   Level: **${u.level}**\n` +
      `   EXP: **${u.totalXp.toLocaleString()}** / **${u.nextLevelTotalXp.toLocaleString()}**`
    );
  });

  const cleanWebBase = (webPublicUrl || process.env.WEB_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const webLinkLine = cleanWebBase
    ? `[Click here for the complete leaderboard](${cleanWebBase}/?guildId=${encodeURIComponent(guildId)}#leaderboard)`
    : '**Click here for the complete leaderboard** — navigate pages using the buttons below.';

  const embed = new EmbedBuilder()
    .setColor(COLORS.PRIMARY)
    .setTitle('Leaderboard')
    .setAuthor({
      name: `XP Leaderboard • ${guildName || 'Server'}`,
      iconURL: guild?.iconURL?.({ size: 128 }) || targetUser.displayAvatarURL(),
    })
    .setDescription(
      `${webLinkLine}\n\n` +
        (lines.length > 0
          ? lines.join('\n\n')
          : 'No XP earned in this server yet. Send a message to start earning EXP!')
    )
    .setTimestamp(new Date())
    .setFooter({
      text: `Page ${paged.page} / ${paged.totalPages} · ${paged.totalItems} ranked member(s)`,
    });

  const topAvatar =
    lb.summary.topMember?.avatarUrl ||
    guild?.iconURL?.({ size: 128 }) ||
    targetUser.displayAvatarURL();
  if (topAvatar) {
    embed.setThumbnail(topAvatar);
  }

  const memberOptions = [
    {
      label: `Complete Leaderboard (Page ${paged.page}/${paged.totalPages})`,
      value: 'leaderboard',
      default: true,
    },
    {
      label: 'My XP & Level Progress',
      value: `member:${targetUser.id}`,
    },
  ];

  for (const m of lb.entries.slice(0, 15)) {
    if (m.userId === targetUser.id) continue;
    memberOptions.push({
      label: `#${m.rank} ${String(m.displayName || m.username || m.userId).slice(0, 32)} (Lvl ${m.level})`,
      value: `member:${m.userId}`,
    });
  }

  const components = [
    ...buildActionMenuRows(targetUser.id),
    buildSelectRow(`sel:xp:${targetUser.id}`, 'Check Member Rank / Complete Leaderboard', memberOptions.slice(0, 25)),
    buildPaginationRow({
      view: 'xp',
      targetUserId: targetUser.id,
      page: paged.page,
      totalPages: paged.totalPages,
      paramA: 'leaderboard',
      paramB: '0',
      includeFirstLast: true,
    }),
  ];

  return {
    embeds: [embed],
    components,
    allowedMentions: { parse: [] },
  };
}

async function buildProfilePayload(store, guildId, targetUser) {
  const [rotAll, recentGames, vcStats, msgStats, timeline] = await Promise.all([
    store.getGameRotationAnalytics(guildId, targetUser.id, { days: 0, sortBy: 'hours' }),
    store.getRecentGames(guildId, targetUser.id, { limit: 3 }),
    store.getMostVcStats(guildId, targetUser.id, { limit: 3 }),
    store.getUserMessageStats(guildId, targetUser.id),
    store.getUserTimelineEvents(guildId, targetUser.id, { days: 90 }),
  ]);

  const heatmap = computeActivityHeatmap(timeline, { days: 30 });
  const weekly = computeWeeklyReport(timeline);
  const badges = computeAchievements({
    totalGameSeconds: rotAll.summary.totalSeconds,
    uniqueGamesCount: rotAll.summary.uniqueGames,
    totalVcSeconds: vcStats.totalSeconds,
    totalMessages: msgStats.message_count,
    timeline,
  });

  const favLines = rotAll.games
    .slice(0, 3)
    .map((g, i) => `**${i + 1}. ${g.gameName}** · ${formatHours(g.totalSeconds)}`);
  const recLines = recentGames.map((g) => `• ${g.gameName} (\`${formatDuration(g.totalSeconds)}\`)`);
  const badgeLines = badges.map((b) => `🏅 **${b.name}** — ${b.description}`);

  const fmtDelta = (p) => (p === null ? '' : p >= 0 ? ` (▲ +${p}%)` : ` (▼ ${p}%)`);
  const embed = applyStandardCardLayout(
    new EmbedBuilder()
      .setColor(COLORS.PRIMARY)
      .setTitle(`Player Profile • ${targetUser.username}`)
      .addFields(
        {
          name: 'Overview',
          value:
            `• **Gaming:** ${formatHours(rotAll.summary.totalSeconds)} (${rotAll.summary.uniqueGames} games)\n` +
            `• **Voice:** ${formatHours(vcStats.totalSeconds)} (${vcStats.sessionCount} sessions)\n` +
            `• **Messages:** ${msgStats.message_count.toLocaleString()}`,
        },
        {
          name: 'Favourite Games',
          value: favLines.length > 0 ? favLines.join('\n') : 'No games recorded yet.',
          inline: true,
        },
        {
          name: 'Recent Games',
          value: recLines.length > 0 ? recLines.join('\n') : 'None yet.',
          inline: true,
        },
        {
          name: 'Weekly Report (7d)',
          value:
            `• **Gaming:** ${formatHours(weekly.gamingSeconds)}${fmtDelta(weekly.deltas.gamingPercent)}\n` +
            `• **Voice:** ${formatHours(weekly.vcSeconds)}${fmtDelta(weekly.deltas.vcPercent)}\n` +
            `• **Messages:** ${weekly.messagesSent.toLocaleString()}${fmtDelta(weekly.deltas.messagesPercent)}\n` +
            `• **Most Active Day:** ${heatmap.mostActiveDay || 'N/A'} · **Peak Hour:** ${heatmap.mostActiveHour !== null ? formatHourRange(heatmap.mostActiveHour) : 'N/A'}`,
        },
        {
          name: `Achievements (${badges.length})`,
          value: badgeLines.length > 0 ? badgeLines.join('\n') : 'Keep playing and chatting to unlock badges!',
        }
      ),
    targetUser,
    'Combined profile · Achievements & 30-day activity summary'
  );

  return {
    embeds: [embed],
    components: buildActionMenuRows(targetUser.id),
  };
}

module.exports = {
  buildUnlinkedNotice,
  buildServerOnlyNotice,
  buildLinkSuccessPayload,
  buildStatusPayload,
  buildRecentGamesPayload,
  buildRotationPayload,
  buildHoursPayload,
  buildRecentVcPayload,
  buildMostVcPayload,
  buildXpLeaderboardPayload,
  buildTopMsgPayload: buildXpLeaderboardPayload,
  buildProfilePayload,
};
