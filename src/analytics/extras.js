const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function toDateKey(epochMs) {
  const d = new Date(epochMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Builds a daily activity heatmap (gaming, VC, messages) plus peak hour and day of week.
 */
function computeActivityHeatmap(timeline, { days = 30, now = Date.now() } = {}) {
  const byDay = new Map();
  const hourActivity = Array(24).fill(0);
  const weekdayActivity = Array(7).fill(0);

  for (let i = days - 1; i >= 0; i -= 1) {
    const key = toDateKey(now - i * 24 * 60 * 60 * 1000);
    byDay.set(key, { date: key, gameSeconds: 0, vcSeconds: 0, messages: 0 });
  }

  const ensureDay = (ts) => {
    const key = toDateKey(ts);
    if (!byDay.has(key)) {
      byDay.set(key, { date: key, gameSeconds: 0, vcSeconds: 0, messages: 0 });
    }
    return byDay.get(key);
  };

  for (const g of timeline.games || []) {
    const ts = Number(g.started_at);
    const sec = Number(g.duration_seconds || 0);
    const entry = ensureDay(ts);
    entry.gameSeconds += sec;
    const d = new Date(ts);
    hourActivity[d.getHours()] += sec;
    weekdayActivity[d.getDay()] += sec;
  }

  for (const v of timeline.vcs || []) {
    const ts = Number(v.started_at);
    const sec = Number(v.duration_seconds || 0);
    const entry = ensureDay(ts);
    entry.vcSeconds += sec;
    const d = new Date(ts);
    hourActivity[d.getHours()] += sec;
    weekdayActivity[d.getDay()] += sec;
  }

  for (const m of timeline.messages || []) {
    const ts = Number(m.created_at);
    const entry = ensureDay(ts);
    entry.messages += 1;
    const d = new Date(ts);
    hourActivity[d.getHours()] += 60; // weight 1 message as 1 active minute for combined peak detection
    weekdayActivity[d.getDay()] += 60;
  }

  let peakHour = 0;
  for (let h = 1; h < 24; h += 1) {
    if (hourActivity[h] > hourActivity[peakHour]) peakHour = h;
  }

  let peakDayIdx = 0;
  for (let d = 1; d < 7; d += 1) {
    if (weekdayActivity[d] > weekdayActivity[peakDayIdx]) peakDayIdx = d;
  }

  return {
    days: Array.from(byDay.values()).sort((a, b) => a.date.localeCompare(b.date)),
    mostActiveHour: hourActivity[peakHour] > 0 ? peakHour : null,
    mostActiveDay: weekdayActivity[peakDayIdx] > 0 ? DAY_NAMES[peakDayIdx] : null,
  };
}

/**
 * Evaluates real achievement badges from a user's tracked gaming, VC, and message stats.
 */
function computeAchievements({
  totalGameSeconds = 0,
  uniqueGamesCount = 0,
  totalVcSeconds = 0,
  totalMessages = 0,
  timeline = { games: [], vcs: [], messages: [] },
}) {
  const badges = [];

  let nightSeconds = 0;
  let weekendSeconds = 0;
  for (const g of timeline.games || []) {
    const d = new Date(Number(g.started_at));
    const h = d.getHours();
    const day = d.getDay();
    const sec = Number(g.duration_seconds || 0);
    if (h >= 0 && h < 5) nightSeconds += sec;
    if (day === 0 || day === 6) weekendSeconds += sec;
  }

  if (nightSeconds >= 3600) {
    badges.push({ id: 'night_owl', name: 'Night Owl', description: 'Played 1+ hour after midnight' });
  }
  if (weekendSeconds >= 2 * 3600) {
    badges.push({ id: 'weekend_gamer', name: 'Weekend Gamer', description: 'Played 2+ hours on weekends' });
  }
  if (totalGameSeconds >= 100 * 3600) {
    badges.push({ id: 'hundred_hours', name: '100 Hours Club', description: 'Logged 100+ PC gaming hours' });
  }
  if (uniqueGamesCount >= 5) {
    badges.push({ id: 'game_explorer', name: 'Game Explorer', description: 'Played 5+ unique PC games' });
  }
  if (totalVcSeconds >= 10 * 3600) {
    badges.push({ id: 'voice_regular', name: 'Voice Regular', description: 'Spent 10+ hours in voice channels' });
  }
  if (totalMessages >= 500) {
    badges.push({ id: 'social_butterfly', name: 'Social Butterfly', description: 'Sent 500+ tracked messages' });
  }

  return badges;
}

/**
 * Computes a 7-day activity report with week-over-week comparison.
 */
function computeWeeklyReport(timeline, { now = Date.now() } = {}) {
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  const currentStart = now - weekMs;
  const prevStart = now - 2 * weekMs;

  let gameSec = 0;
  let prevGameSec = 0;
  let vcSec = 0;
  let prevVcSec = 0;
  let msgs = 0;
  let prevMsgs = 0;

  const gameMap = new Map();
  const dayTotals = Array(7).fill(0);

  for (const g of timeline.games || []) {
    const ts = Number(g.ended_at || g.started_at);
    const sec = Number(g.duration_seconds || 0);
    if (ts >= currentStart) {
      gameSec += sec;
      gameMap.set(g.game_name, (gameMap.get(g.game_name) || 0) + sec);
      dayTotals[new Date(Number(g.started_at)).getDay()] += sec;
    } else if (ts >= prevStart) {
      prevGameSec += sec;
    }
  }

  for (const v of timeline.vcs || []) {
    const ts = Number(v.ended_at || v.started_at);
    const sec = Number(v.duration_seconds || 0);
    if (ts >= currentStart) {
      vcSec += sec;
      dayTotals[new Date(Number(v.started_at)).getDay()] += sec;
    } else if (ts >= prevStart) {
      prevVcSec += sec;
    }
  }

  for (const m of timeline.messages || []) {
    const ts = Number(m.created_at);
    if (ts >= currentStart) msgs += 1;
    else if (ts >= prevStart) prevMsgs += 1;
  }

  const topGames = Array.from(gameMap.entries())
    .map(([gameName, totalSeconds]) => ({ gameName, totalSeconds }))
    .sort((a, b) => b.totalSeconds - a.totalSeconds)
    .slice(0, 5);

  let bestDayIdx = -1;
  let bestDayVal = 0;
  for (let i = 0; i < 7; i += 1) {
    if (dayTotals[i] > bestDayVal) {
      bestDayVal = dayTotals[i];
      bestDayIdx = i;
    }
  }

  const pctDelta = (cur, prev) => (prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null);

  return {
    gamingSeconds: gameSec,
    vcSeconds: vcSec,
    messagesSent: msgs,
    topGames,
    mostActiveDay: bestDayIdx >= 0 ? DAY_NAMES[bestDayIdx] : null,
    deltas: {
      gamingPercent: pctDelta(gameSec, prevGameSec),
      vcPercent: pctDelta(vcSec, prevVcSec),
      messagesPercent: pctDelta(msgs, prevMsgs),
    },
  };
}

module.exports = {
  computeActivityHeatmap,
  computeAchievements,
  computeWeeklyReport,
};
