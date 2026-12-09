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

const DESKTOP_APP_NAMES = new Set([
  'code',
  'vs code',
  'vscode',
  'visual studio code',
  'visual studio',
  'cursor',
  'windsurf',
  'webstorm',
  'intellij idea',
  'pycharm',
  'android studio',
  'xcode',
  'sublime text',
  'notepad++',
  'atom',
  'eclipse',
  'clion',
  'goland',
  'rider',
  'phpstorm',
  'datagrip',
  'blender',
  'photoshop',
  'adobe photoshop',
  'illustrator',
  'adobe illustrator',
  'premiere pro',
  'adobe premiere pro',
  'after effects',
  'adobe after effects',
  'davinci resolve',
  'figma',
  'canva',
  'obs',
  'obs studio',
  'streamlabs',
  'streamlabs desktop',
  'discord',
  'spotify',
  'chrome',
  'google chrome',
  'brave',
  'firefox',
  'mozilla firefox',
  'opera',
  'opera gx',
  'edge',
  'microsoft edge',
  'vlc',
  'vlc media player',
  'postman',
  'insomnia',
  'docker desktop',
  'windows terminal',
  'terminal',
  'powershell',
  'command prompt',
  'slack',
  'zoom',
  'microsoft teams',
  'notion',
  'obsidian',
  'medal',
  'medal.tv',
  'geforce experience',
  'nvidia app',
  'razer synapse',
  'icue',
  'steelseries gg',
  'stream deck',
  'wallpaper engine',
  'foobar2000',
  'itunes',
  'apple music',
  'audacity',
  'gimp',
  'fl studio',
  'ableton live',
  'microsoft word',
  'microsoft excel',
  'microsoft powerpoint',
  'libreoffice',
]);

const DESKTOP_APP_PATTERNS = [
  /^visual studio code\b/i,
  /^vscode\b/i,
  /^adobe\s+(photoshop|premiere|after effects|illustrator|lightroom)/i,
  /^jetbrains\b/i,
];

/**
 * Returns true when an activity name belongs to an ordinary desktop application rather than a game.
 */
function isDesktopApplication(name) {
  if (typeof name !== 'string') return false;
  const normalized = name.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalized) return false;
  if (DESKTOP_APP_NAMES.has(normalized)) return true;
  return DESKTOP_APP_PATTERNS.some((re) => re.test(normalized));
}

/**
 * Classifies a Discord Presence into actual PC games, desktop apps, custom status, and other activities.
 */
function classifyPresenceActivities(presence) {
  const result = {
    pcGames: [],
    desktopApps: [],
    otherActivities: [],
    customStatus: null,
  };

  if (!presence || !Array.isArray(presence.activities)) {
    return result;
  }

  const hasDesktopClient = Boolean(presence.clientStatus && presence.clientStatus.desktop);
  const seenGames = new Set();
  const seenApps = new Set();

  for (const activity of presence.activities) {
    if (!activity) continue;

    if (activity.type === ActivityType.Custom) {
      const customText = [activity.emoji?.name, activity.state].filter(Boolean).join(' ').trim();
      if (customText && !result.customStatus) {
        result.customStatus = customText;
      }
      continue;
    }

    if (activity.type !== ActivityType.Playing) {
      result.otherActivities.push({
        type: activity.type,
        name: activity.name || '',
        details: activity.details || null,
        state: activity.state || null,
      });
      continue;
    }

    const name = typeof activity.name === 'string' ? activity.name.trim() : '';
    if (!name) continue;

    const platform = typeof activity.platform === 'string' ? activity.platform.toLowerCase() : '';
    if (platform && NON_PC_PLATFORMS.has(platform)) {
      continue;
    }

    if (!hasDesktopClient && platform !== 'desktop') {
      continue;
    }

    const dedupeKey = name.toLowerCase();
    const item = {
      gameName: name,
      applicationId: activity.applicationId || null,
      details: activity.details || null,
      state: activity.state || null,
    };

    if (isDesktopApplication(name)) {
      if (!seenApps.has(dedupeKey)) {
        seenApps.add(dedupeKey);
        result.desktopApps.push(item);
      }
    } else if (!seenGames.has(dedupeKey)) {
      seenGames.add(dedupeKey);
      result.pcGames.push(item);
    }
  }

  return result;
}

/**
 * Extracts active PC games (excluding desktop apps, non-PC platforms, and non-game statuses).
 */
function extractPcGames(presence) {
  return classifyPresenceActivities(presence).pcGames.map(({ gameName, applicationId }) => ({
    gameName,
    applicationId,
  }));
}

/**
 * Extracts active ordinary desktop applications (e.g., VS Code, OBS, Blender) from Discord Presence.
 */
function extractDesktopApps(presence) {
  return classifyPresenceActivities(presence).desktopApps;
}

module.exports = {
  extractPcGames,
  extractDesktopApps,
  classifyPresenceActivities,
  isDesktopApplication,
  NON_PC_PLATFORMS,
};
