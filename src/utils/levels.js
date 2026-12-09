const crypto = require('node:crypto');

/**
 * Progressive cumulative XP required to reach `level`.
 *
 * Formula:
 * - Level 0: 0 EXP
 * - Level L (L >= 1): 20 * (L - 1)^2 + 35 EXP
 *
 * Progression milestones:
 * - Level 1: 35 EXP
 * - Level 26: 12,535 EXP (next Level 27 at 13,555 EXP)
 * - Level 28: 14,615 EXP (next Level 29 at 15,715 EXP)
 * - Level 43: 35,315 EXP (next Level 44 at 37,015 EXP)
 */
function totalXpForLevel(level) {
  const safeLevel = Math.max(0, Math.floor(Number(level) || 0));
  if (safeLevel === 0) return 0;
  return 20 * (safeLevel - 1) * (safeLevel - 1) + 35;
}

/**
 * XP span needed to advance across `level` (from `level` to `level + 1`).
 */
function xpRequiredForLevel(level) {
  const safeLevel = Math.max(0, Math.floor(Number(level) || 0));
  return totalXpForLevel(safeLevel + 1) - totalXpForLevel(safeLevel);
}

/**
 * Derives current level and progress toward next level from accumulated total XP.
 */
function computeLevelProgress(totalXp) {
  const safeTotalXp = Math.max(0, Math.floor(Number(totalXp) || 0));
  let level = 0;

  if (safeTotalXp >= 35) {
    level = Math.floor(Math.sqrt((safeTotalXp - 35) / 20)) + 1;
    while (totalXpForLevel(level + 1) <= safeTotalXp) {
      level += 1;
    }
    while (level > 0 && totalXpForLevel(level) > safeTotalXp) {
      level -= 1;
    }
  }

  const currentLevelStartXp = totalXpForLevel(level);
  const nextLevelTotalXp = totalXpForLevel(level + 1);
  const currentLevelXp = safeTotalXp - currentLevelStartXp;
  const neededXp = nextLevelTotalXp - currentLevelStartXp;
  const progressPercent =
    neededXp > 0 ? Math.min(99, Math.floor((currentLevelXp / neededXp) * 100)) : 0;

  return {
    level,
    totalXp: safeTotalXp,
    currentLevelStartXp,
    nextLevelTotalXp,
    currentLevelXp,
    neededXp,
    progressPercent,
  };
}

/**
 * Picks a fair uniform random integer XP reward inside [minXp, maxXp].
 */
function rollRandomXp(minXp = 15, maxXp = 25) {
  const low = Math.max(0, Math.floor(Number(minXp) || 0));
  const high = Math.max(low, Math.floor(Number(maxXp) || low));
  if (low === high) return low;
  return crypto.randomInt(low, high + 1);
}

/**
 * Renders a compact unicode progress bar for XP progress.
 */
function buildXpProgressBar(progressPercent, width = 10) {
  const safePct = Math.max(0, Math.min(100, Number(progressPercent) || 0));
  const filled = Math.round((safePct / 100) * width);
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))}`;
}

module.exports = {
  totalXpForLevel,
  xpRequiredForLevel,
  computeLevelProgress,
  rollRandomXp,
  buildXpProgressBar,
};
