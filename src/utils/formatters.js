const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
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
 * Slices an array into a safe 1-indexed page.
 */
function paginateItems(items, requestedPage = 1, pageSize = 5) {
  const safeList = Array.isArray(items) ? items : [];
  const totalItems = safeList.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const page = Math.min(Math.max(1, Number(requestedPage) || 1), totalPages);
  const start = (page - 1) * pageSize;
  return {
    pageItems: safeList.slice(start, start + pageSize),
    page,
    totalPages,
    totalItems,
    startIndex: start,
  };
}

/**
 * Builds the preserved 7-button main dashboard navigation rows.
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
      .setCustomId(`cmd:xp:${targetUserId}`)
      .setLabel('XP Leaderboard')
      .setStyle(ButtonStyle.Secondary)
  );

  return [row1, row2];
}

/**
 * Builds pagination, refresh, and optional back buttons for sub-views.
 */
function buildPaginationRow({
  view,
  targetUserId,
  page = 1,
  totalPages = 1,
  paramA = '0',
  paramB = '0',
  includeBack = false,
  includeFirstLast = false,
  backView = view,
  backParamA = 'leaderboard',
  backParamB = paramB,
}) {
  const buttons = [];
  if (includeFirstLast) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`pg:${view}:${targetUserId}:1:${paramA}:${paramB}:first`)
        .setLabel('⏮ First')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page <= 1)
    );
  }
  buttons.push(
    new ButtonBuilder()
      .setCustomId(`pg:${view}:${targetUserId}:${Math.max(1, page - 1)}:${paramA}:${paramB}:prev`)
      .setLabel('◀ Previous')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page <= 1),
    new ButtonBuilder()
      .setCustomId(`pg:${view}:${targetUserId}:${Math.min(totalPages, page + 1)}:${paramA}:${paramB}:next`)
      .setLabel('Next ▶')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= totalPages)
  );
  if (includeFirstLast) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`pg:${view}:${targetUserId}:${Math.max(1, totalPages)}:${paramA}:${paramB}:last`)
        .setLabel('Last ⏭')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page >= totalPages)
    );
  }
  buttons.push(
    new ButtonBuilder()
      .setCustomId(`pg:${view}:${targetUserId}:${page}:${paramA}:${paramB}:refresh`)
      .setLabel('Refresh')
      .setStyle(ButtonStyle.Secondary)
  );

  if (includeBack) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`pg:${backView}:${targetUserId}:1:${backParamA}:${backParamB}:back`)
        .setLabel('Back')
        .setStyle(ButtonStyle.Primary)
    );
  }

  return new ActionRowBuilder().addComponents(...buttons);
}

/**
 * Builds a single-select menu row for time filters, sort orders, or sub-views.
 */
function buildSelectRow(customId, placeholder, options) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(customId)
    .setPlaceholder(placeholder)
    .addOptions(options);
  return new ActionRowBuilder().addComponents(menu);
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
  paginateItems,
  buildActionMenuRows,
  buildPaginationRow,
  buildSelectRow,
  buildLinkPromptRow,
};
