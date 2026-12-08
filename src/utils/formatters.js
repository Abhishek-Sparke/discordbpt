const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');

/**
 * Formats seconds into a human-readable duration (e.g., "3h 14m", "12m 30s").
 */
function formatDuration(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

/**
 * Formats seconds into decimal hours (e.g., "14.5 hrs").
 */
function formatHours(totalSeconds) {
  const hours = Math.max(0, totalSeconds || 0) / 3600;
  return `${hours.toFixed(1)} hrs`;
}

/**
 * Formats a 24-hour index (0-23) into a readable 1-hour window (e.g., "8:00 PM - 9:00 PM").
 */
function formatHourRange(hour24) {
  const formatSingle = (h) => {
    const normalized = ((h % 24) + 24) % 24;
    const suffix = normalized >= 12 ? 'PM' : 'AM';
    const hour12 = normalized % 12 === 0 ? 12 : normalized % 12;
    return `${hour12}:00 ${suffix}`;
  };
  return `${formatSingle(hour24)} - ${formatSingle(hour24 + 1)}`;
}

/**
 * Formats an epoch-ms timestamp into a Discord relative timestamp tag.
 */
function formatRelativeTimestamp(epochMs) {
  return `<t:${Math.floor(epochMs / 1000)}:R>`;
}

/**
 * Formats an epoch-ms timestamp into a Discord full date and time tag.
 */
function formatDateTime(epochMs) {
  return `<t:${Math.floor(epochMs / 1000)}:f>`;
}

/**
 * Builds interactive quick-action buttons so linked users can trigger any stats view directly.
 */
function buildActionMenuRows(targetUserId) {
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`cmd:status:${targetUserId}`)
      .setLabel('Status')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`cmd:recent:${targetUserId}`)
      .setLabel('Recent Games')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`cmd:rotation:${targetUserId}`)
      .setLabel('Rotation')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`cmd:hours:${targetUserId}`)
      .setLabel('Highest Hours')
      .setStyle(ButtonStyle.Primary)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`cmd:recvc:${targetUserId}`)
      .setLabel('Recent VC')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`cmd:mvc:${targetUserId}`)
      .setLabel('Most VC')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`cmd:topmsg:${targetUserId}`)
      .setLabel('Top Messages')
      .setStyle(ButtonStyle.Secondary)
  );

  return [row1, row2];
}

/**
 * Builds a single "Link Account" button for users who have not linked yet.
 */
function buildLinkPromptRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('action:link_self')
      .setLabel('Link Discord Account')
      .setStyle(ButtonStyle.Success)
  );
}

module.exports = {
  formatDuration,
  formatHours,
  formatHourRange,
  formatRelativeTimestamp,
  formatDateTime,
  buildActionMenuRows,
  buildLinkPromptRow,
};
