const { ActivityType } = require('discord.js');

const NON_PC_PLATFORMS = new Set([
  'xbox',
  'ps4',
  'ps5',
  'switch',
  'ios',
  'android',
  'samsung',
  'embedded',
]);

/**
 * Extracts active PC games from a Discord Presence object.
 * Filters out non-game activities (Spotify, Custom Status, Streaming) and console/mobile platforms.
 */
function extractPcGames(presence) {
  if (!presence || !Array.isArray(presence.activities)) {
    return [];
  }

  const hasDesktopClient = Boolean(presence.clientStatus && presence.clientStatus.desktop);
  const seen = new Set();
  const games = [];

  for (const activity of presence.activities) {
    if (!activity || activity.type !== ActivityType.Playing) {
      continue;
    }

    const name = typeof activity.name === 'string' ? activity.name.trim() : '';
    if (!name) {
      continue;
    }

    const platform = typeof activity.platform === 'string' ? activity.platform.toLowerCase() : '';
    if (platform && NON_PC_PLATFORMS.has(platform)) {
      continue;
    }

    // Require desktop client presence unless Discord explicitly tagged the activity as desktop.
    if (!hasDesktopClient && platform !== 'desktop') {
      continue;
    }

    const dedupeKey = name.toLowerCase();
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);

    games.push({
      gameName: name,
      applicationId: activity.applicationId || null,
    });
  }

  return games;
}

module.exports = {
  extractPcGames,
  NON_PC_PLATFORMS,
};
