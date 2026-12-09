/**
 * Computes XP required to advance from `level` to `level + 1`.
 */
function xpRequiredForLevel(level) {
  const safeLevel = Math.max(0, Math.floor(Number(level) || 0));
  return 5 * safeLevel * safeLevel + 50 * safeLevel + 100;
}

/**
 * Derives current level and progress toward next level from accumulated message XP.
 * Never fabricates levels when totalXp is 0.
 */
function computeLevelProgress(totalXp) {
  const safeTotalXp = Math.max(0, Math.floor(Number(totalXp) || 0));
  let level = 0;
  let remaining = safeTotalXp;

  while (true) {
    const needed = xpRequiredForLevel(level);
    if (remaining < needed) {
      const progressPercent = needed > 0 ? Math.min(99, Math.floor((remaining / needed) * 100)) : 0;
      return {
        level,
        totalXp: safeTotalXp,
        currentLevelXp: remaining,
        neededXp: needed,
        progressPercent,
      };
    }
    remaining -= needed;
    level += 1;
  }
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
  xpRequiredForLevel,
  computeLevelProgress,
  buildXpProgressBar,
};
