const { ActivityType, EmbedBuilder, MessageFlags } = require('discord.js');
const { extractPcGames } = require('../trackers/pcGameDetector');
const {
  formatDuration,
  formatHours,
  formatHourRange,
  formatRelativeTimestamp,
  formatDateTime,
  buildActionMenuRows,
  buildLinkPromptRow,
} = require('./formatters');

const STATUS_LABELS = {
  online: '🟢 Online',
  idle: '🟡 Idle',
  dnd: '🔴 Do Not Disturb',
  offline: '⚫ Offline / Invisible',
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

function applyStandardCardLayout(embed, user, footerNote = null) {
  embed.setAuthor({
    name: user.username,
    iconURL: user.displayAvatarURL(),
  });
  embed.setTimestamp(new Date());
  if (footerNote) {
    embed.setFooter({ text: footerNote });
  }
  return embed;
}

function buildUnlinkedNotice(targetUser, isSelf) {
  const description = isSelf
    ? 'You need to link your Discord account before tracking and viewing stats. Click **Link Discord Account** below or run `/link`!'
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

function buildLinkSuccessPayload(user, linkedRecord) {
  const tagLine = linkedRecord.gamer_tag ? `\n**Gamer Tag:** \`${linkedRecord.gamer_tag}\`` : '';
  const embed = applyStandardCardLayout(
    new EmbedBuilder()
      .setColor(COLORS.SUCCESS)
      .setTitle('Discord Account Linked')
      .setDescription(
        `Your Discord account (**${user.username}**) is linked and tracking PC games, VC sessions, and messages.${tagLine}\n\n` +
          '**Commands (or click a button below):**\n' +
          '• `/status` · Live status, current PC game & VC activity\n' +
          '• `/recent` · Recent unique PC games with date & time\n' +
          '• `/rotation` · Most repetitive games in your rotation\n' +
          '• `/hours` · Highest hours played & top PC gamers\n' +
          '• `/recvc` · Recent VC channels, time spent & date\n' +
          '• `/mvc` · Most visited VC channel & peak VC timings\n' +
          '• `/topmsg` · Most messages sent leaderboard\n' +
          '• `/unlink` · Stop tracking & unlink your account'
      ),
    user,
    'Tip: Keep Discord Activity Privacy ON so PC game names are shared.'
  );

  return {
    embeds: [embed],
    components: buildActionMenuRows(user.id),
  };
}

async function buildRecentGamesPayload(store, guildId, targetUser) {
  const games = await store.getRecentGames(guildId, targetUser.id, { limit: 10 });
  const lines = games.map((g, idx) => {
    const sessionsTag = g.playCount > 1 ? ` (${g.playCount}x)` : '';
    const when = g.isActive
      ? `🟢 Playing now · started ${formatDateTime(g.startedAt)}`
      : `${formatDateTime(g.endedAt)} (${formatRelativeTimestamp(g.endedAt)})`;
    return `**${idx + 1}. ${g.gameName}** · \`${formatDuration(g.totalSeconds)}\`${sessionsTag} · ${when}`;
  });

  const embed = applyStandardCardLayout(
    new EmbedBuilder()
      .setColor(COLORS.PRIMARY)
      .setTitle(`Recent PC Games • ${targetUser.username}`)
      .setDescription(
        lines.length > 0
          ? lines.join('\n')
          : 'No PC game sessions recorded yet. Launch a PC game with Discord Activity sharing enabled!'
      ),
    targetUser,
    'Unique recent PC games · Total time and last played date & time'
  );

  return {
    embeds: [embed],
    components: buildActionMenuRows(targetUser.id),
  };
}

async function buildRotationPayload(store, guildId, targetUser, days = 30) {
  const rotation = await store.getGameRotation(guildId, targetUser.id, { limit: 10, days });
  const lines = rotation.map((g, idx) => {
    const activeBadge = g.isActive ? ' 🟢' : '';
    return `**${idx + 1}. ${g.gameName}**${activeBadge} · **${g.playCount}** sessions · \`${formatDuration(g.totalSeconds)}\` · ${formatDateTime(g.lastPlayedAt)}`;
  });

  const embed = applyStandardCardLayout(
    new EmbedBuilder()
      .setColor(COLORS.INFO)
      .setTitle(`Game Rotation (Last ${days} Days) • ${targetUser.username}`)
      .setDescription(
        lines.length > 0
          ? lines.join('\n')
          : `No PC games played in the last ${days} days.`
      ),
    targetUser,
    'Ranked by most frequently played sessions, then total hours'
  );

  return {
    embeds: [embed],
    components: buildActionMenuRows(targetUser.id),
  };
}

async function buildHoursPayload(store, guildId, targetUser) {
  const [userGames, topGamers] = await Promise.all([
    store.getHighestHoursGames(guildId, targetUser.id, { limit: 8 }),
    store.getServerTopGamers(guildId, { limit: 5 }),
  ]);

  const userTotalSec = userGames.reduce((sum, g) => sum + g.totalSeconds, 0);
  const userLines = userGames.map((g, idx) => {
    const activeBadge = g.isActive ? ' 🟢' : '';
    return `**${idx + 1}. ${g.gameName}**${activeBadge} · **${formatHours(g.totalSeconds)}** (${g.playCount}x)`;
  });

  const serverLines = topGamers.map(
    (u, idx) => `**${idx + 1}. ${u.displayName || u.username}** · **${formatHours(u.totalSeconds)}**`
  );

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
          name: guildId ? 'Server Top PC Gamers' : 'Global Top PC Gamers',
          value: serverLines.length > 0 ? serverLines.join('\n') : 'No gaming data yet.',
        }
      ),
    targetUser,
    'All-time PC gaming hours across tracked sessions'
  );

  return {
    embeds: [embed],
    components: buildActionMenuRows(targetUser.id),
  };
}

async function buildRecentVcPayload(store, guildId, targetUser) {
  const sessions = await store.getRecentVc(guildId, targetUser.id, { limit: 10 });
  const lines = sessions.map((v, idx) => {
    const visitsTag = v.visitCount > 1 ? ` (${v.visitCount}x)` : '';
    const when = v.isActive
      ? `🟢 In VC now · joined ${formatDateTime(v.startedAt)}`
      : `${formatDateTime(v.endedAt)} (${formatRelativeTimestamp(v.endedAt)})`;
    return `**${idx + 1}. ${v.channelName}** · \`${formatDuration(v.totalSeconds)}\`${visitsTag} · ${when}`;
  });

  const embed = applyStandardCardLayout(
    new EmbedBuilder()
      .setColor(COLORS.INFO)
      .setTitle(`Recent Voice Channels • ${targetUser.username}`)
      .setDescription(
        lines.length > 0
          ? lines.join('\n')
          : 'No voice channel sessions recorded yet.'
      ),
    targetUser,
    'Recent VC channels · Total time, visit count, and date & time'
  );

  return {
    embeds: [embed],
    components: buildActionMenuRows(targetUser.id),
  };
}

async function buildMostVcPayload(store, guildId, targetUser, serverWide = false) {
  const stats = await store.getMostVcStats(guildId, serverWide ? null : targetUser.id, { limit: 5 });

  const channelLines = stats.topChannels.map(
    (c, idx) =>
      `**${idx + 1}. ${c.channelName}** · \`${formatDuration(c.totalSeconds)}\` (${c.visitCount} visits)`
  );

  const timingLines = stats.peakHours.map(
    (h, idx) =>
      `**${idx + 1}. ${formatHourRange(h.hour)}** · \`${formatDuration(h.totalSeconds)}\` (${h.sessionCount} sessions)`
  );

  const titlePrefix = serverWide
    ? `${guildId ? 'Server' : 'Global'} Most VC & Timings`
    : `Most VC & Timings • ${targetUser.username}`;
  const embed = new EmbedBuilder()
    .setColor(COLORS.PRIMARY)
    .setTitle(titlePrefix)
    .setDescription(
      `Total VC Time: **${formatDuration(stats.totalSeconds)}** across **${stats.sessionCount}** session(s).`
    )
    .addFields(
      {
        name: 'Top VC Channels',
        value: channelLines.length > 0 ? channelLines.join('\n') : 'No VC channel data yet.',
      },
      {
        name: 'Peak VC Timings (Local Time)',
        value: timingLines.length > 0 ? timingLines.join('\n') : 'No VC timing data yet.',
      }
    )
    .setTimestamp(new Date())
    .setFooter({ text: 'Most active voice channels and peak hours of the day' });

  if (!serverWide) {
    embed.setAuthor({
      name: targetUser.username,
      iconURL: targetUser.displayAvatarURL(),
    });
  }

  return {
    embeds: [embed],
    components: buildActionMenuRows(targetUser.id),
  };
}

async function buildTopMsgPayload(store, guildId, targetUser) {
  const [userStats, topUsers] = await Promise.all([
    store.getUserMessageStats(guildId, targetUser.id),
    store.getTopMessagers(guildId, { limit: 10 }),
  ]);

  const lines = topUsers.map(
    (u, idx) => `**${idx + 1}. ${u.display_name || u.username}** · **${u.message_count.toLocaleString()}** msgs`
  );

  const lastMsgText = userStats.last_message_at
    ? ` · Last active ${formatDateTime(userStats.last_message_at)}`
    : '';

  const embed = applyStandardCardLayout(
    new EmbedBuilder()
      .setColor(COLORS.SUCCESS)
      .setTitle(`Most Messages Sent • ${targetUser.username}`)
      .addFields(
        {
          name: `${targetUser.username}'s Count`,
          value: `**${userStats.message_count.toLocaleString()}** messages${lastMsgText}`,
        },
        {
          name: guildId ? 'Server Leaderboard (Linked Players)' : 'Overall Leaderboard (Linked Players)',
          value: lines.length > 0 ? lines.join('\n') : 'No messages tracked yet.',
        }
      ),
    targetUser,
    'Message counts for linked players'
  );

  return {
    embeds: [embed],
    components: buildActionMenuRows(targetUser.id),
  };
}

async function buildStatusPayload(store, guildId, targetUser, member = null) {
  const snapshot = await store.getCurrentActivitySnapshot(guildId, targetUser.id);
  const presence = member?.presence || null;
  const statusKey = presence?.status || 'offline';
  const statusLabel = STATUS_LABELS[statusKey] || STATUS_LABELS.offline;

  const clientPlatforms = [];
  if (presence?.clientStatus?.desktop) clientPlatforms.push('PC');
  if (presence?.clientStatus?.mobile) clientPlatforms.push('Mobile');
  if (presence?.clientStatus?.web) clientPlatforms.push('Web');
  const platformText = clientPlatforms.length > 0 ? clientPlatforms.join(', ') : 'None';

  const activities = Array.isArray(presence?.activities) ? presence.activities : [];
  const customActivity = activities.find((a) => a.type === ActivityType.Custom);
  const customText = customActivity
    ? [customActivity.emoji?.name, customActivity.state].filter(Boolean).join(' ').trim()
    : '';

  const pcGames = extractPcGames(presence);
  const trackedGameByName = new Map(
    snapshot.activeGames.map((g) => [g.gameName.toLowerCase(), g])
  );
  const playingByName = new Map(
    activities
      .filter((a) => a.type === ActivityType.Playing && a.name)
      .map((a) => [a.name.trim().toLowerCase(), a])
  );

  const gameLines = [];
  const renderedGames = new Set();
  for (const game of pcGames) {
    const key = game.gameName.toLowerCase();
    renderedGames.add(key);
    const tracked = trackedGameByName.get(key);
    const liveActivity = playingByName.get(key);
    const extra = [liveActivity?.details, liveActivity?.state].filter(Boolean).join(' · ');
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

  const otherActivityLines = activities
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
      .setTitle(`Current Activity • ${targetUser.username}`)
      .setDescription(
        `**Status:** ${statusLabel} (${platformText})${tagText}` +
          `\n**Checked:** ${formatDateTime(Date.now())}` +
          (customText ? `\n**Custom Status:** ${customText}` : '')
      )
      .addFields(
        {
          name: 'Current PC Game',
          value: gameLines.length > 0 ? gameLines.join('\n') : 'No PC game detected right now.',
        },
        {
          name: 'Voice Channel',
          value: vcText,
        },
        {
          name: 'Tracked Messages',
          value: `**${snapshot.messageCount.toLocaleString()}** messages`,
          inline: true,
        }
      ),
    targetUser,
    'Live Discord presence, PC game, and voice activity'
  );

  if (otherActivityLines.length > 0) {
    embed.addFields({
      name: 'Other Discord Activity',
      value: otherActivityLines.join('\n'),
    });
  }

  return {
    embeds: [embed],
    components: buildActionMenuRows(targetUser.id),
  };
}

module.exports = {
  buildUnlinkedNotice,
  buildLinkSuccessPayload,
  buildStatusPayload,
  buildRecentGamesPayload,
  buildRotationPayload,
  buildHoursPayload,
  buildRecentVcPayload,
  buildMostVcPayload,
  buildTopMsgPayload,
};
