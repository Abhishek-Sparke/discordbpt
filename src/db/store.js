const { isDesktopApplication } = require('../trackers/pcGameDetector');

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const CACHE_TTL_MS = 10 * 1000;

function getLocalStartOfDay(epochMs) {
  const d = new Date(epochMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function clipSeconds(startedAt, endedAt, windowStart, now) {
  const end = Math.min(endedAt, now);
  const start = windowStart > 0 ? Math.max(startedAt, windowStart) : startedAt;
  if (end <= start) return 0;
  return Math.floor((end - start) / 1000);
}

/**
 * Creates an async libSQL-backed store for linked users, PC game sessions, VC sessions, and messages.
 * Preserves existing records and supports strict per-guild isolation for server leaderboards.
 */
function createStore(db) {
  const leaderboardCache = new Map();

  function getCached(key) {
    const entry = leaderboardCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      leaderboardCache.delete(key);
      return null;
    }
    return entry.value;
  }

  function setCached(key, value) {
    leaderboardCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  function invalidateCache(guildId = null) {
    if (!guildId) {
      leaderboardCache.clear();
      return;
    }
    for (const key of leaderboardCache.keys()) {
      if (key.includes(`:${guildId}:`)) {
        leaderboardCache.delete(key);
      }
    }
  }

  async function queryAll(sql, args = [], executor = db) {
    const res = await executor.execute({ sql, args });
    return res.rows;
  }

  async function queryOne(sql, args = [], executor = db) {
    const res = await executor.execute({ sql, args });
    return res.rows[0] || null;
  }

  async function run(sql, args = [], executor = db) {
    return executor.execute({ sql, args });
  }

  async function withWriteTx(fn) {
    const tx = await db.transaction('write');
    try {
      const result = await fn(tx);
      await tx.commit();
      return result;
    } catch (err) {
      await tx.rollback().catch(() => {});
      throw err;
    }
  }

  async function ensureGuildLink({ guildId, userId, now = Date.now() }) {
    if (!guildId || guildId === 'DM') return;
    await run(
      `INSERT OR IGNORE INTO guild_links (guild_id, user_id, linked_at)
       VALUES (?, ?, ?)`,
      [guildId, userId, now]
    );
  }

  async function isUserLinkedInGuild(guildId, userId) {
    if (!guildId || guildId === 'DM') return isUserLinked(userId);
    if (!(await isUserLinked(userId))) return false;

    const direct = await queryOne(
      'SELECT 1 AS ok FROM guild_links WHERE guild_id = ? AND user_id = ?',
      [guildId, userId]
    );
    if (direct) return true;

    // Backfill membership for users who already have tracked history in this guild.
    const [gRow, vRow, mRow] = await Promise.all([
      queryOne('SELECT 1 AS ok FROM game_sessions WHERE guild_id = ? AND user_id = ? LIMIT 1', [guildId, userId]),
      queryOne('SELECT 1 AS ok FROM vc_sessions WHERE guild_id = ? AND user_id = ? LIMIT 1', [guildId, userId]),
      queryOne('SELECT 1 AS ok FROM message_counts WHERE guild_id = ? AND user_id = ? LIMIT 1', [guildId, userId]),
    ]);
    if (gRow || vRow || mRow) {
      await ensureGuildLink({ guildId, userId });
      return true;
    }
    return false;
  }

  async function linkUser({
    userId,
    username,
    displayName,
    gamerTag = null,
    avatarUrl = null,
    guildId = null,
    now = Date.now(),
  }) {
    const cleanTag = gamerTag ? gamerTag.trim() : null;
    await run(
      `INSERT INTO linked_users (user_id, username, display_name, gamer_tag, avatar_url, linked_at, is_active)
       VALUES (?, ?, ?, ?, ?, ?, 1)
       ON CONFLICT(user_id) DO UPDATE SET
         username = excluded.username,
         display_name = excluded.display_name,
         gamer_tag = COALESCE(excluded.gamer_tag, linked_users.gamer_tag),
         avatar_url = COALESCE(excluded.avatar_url, linked_users.avatar_url),
         linked_at = excluded.linked_at,
         is_active = 1`,
      [userId, username, displayName, cleanTag, avatarUrl, now]
    );
    if (guildId && guildId !== 'DM') {
      await ensureGuildLink({ guildId, userId, now });
    }
    invalidateCache(guildId);
    return queryOne(
      `SELECT user_id, username, display_name, gamer_tag, avatar_url, linked_at, is_active
       FROM linked_users
       WHERE user_id = ?`,
      [userId]
    );
  }

  async function unlinkUser(userId, { clearData = false, guildId = null } = {}) {
    await withWriteTx(async (tx) => {
      if (guildId && guildId !== 'DM') {
        await run('DELETE FROM guild_links WHERE guild_id = ? AND user_id = ?', [guildId, userId], tx);
      } else {
        await run('UPDATE linked_users SET is_active = 0 WHERE user_id = ?', [userId], tx);
      }

      if (clearData) {
        const whereClause = guildId && guildId !== 'DM' ? 'WHERE guild_id = ? AND user_id = ?' : 'WHERE user_id = ?';
        const args = guildId && guildId !== 'DM' ? [guildId, userId] : [userId];
        await run(`DELETE FROM active_game_sessions ${whereClause}`, args, tx);
        await run(`DELETE FROM game_sessions ${whereClause}`, args, tx);
        await run(`DELETE FROM active_vc_sessions ${whereClause}`, args, tx);
        await run(`DELETE FROM vc_sessions ${whereClause}`, args, tx);
        await run(`DELETE FROM message_counts ${whereClause}`, args, tx);
        await run(`DELETE FROM message_events ${whereClause}`, args, tx);
        if (!guildId || guildId === 'DM') {
          await run('DELETE FROM guild_links WHERE user_id = ?', [userId], tx);
        }
      }
    });
    invalidateCache(guildId);
  }

  async function getLinkedUser(userId) {
    const row = await queryOne(
      `SELECT user_id, username, display_name, gamer_tag, avatar_url, linked_at, is_active
       FROM linked_users
       WHERE user_id = ?`,
      [userId]
    );
    if (!row || Number(row.is_active) !== 1) return null;
    return row;
  }

  async function listLinkedUsers() {
    return queryAll(
      `SELECT user_id, username, display_name, gamer_tag, avatar_url, linked_at
       FROM linked_users
       WHERE is_active = 1
       ORDER BY linked_at DESC`
    );
  }

  async function upsertKnownGuild({
    guildId,
    name,
    iconUrl = null,
    memberCount = 0,
    now = Date.now(),
  }) {
    await run(
      `INSERT INTO known_guilds (guild_id, name, icon_url, member_count, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(guild_id) DO UPDATE SET
         name = excluded.name,
         icon_url = excluded.icon_url,
         member_count = excluded.member_count,
         updated_at = excluded.updated_at`,
      [guildId, name, iconUrl, memberCount, now]
    );
  }

  async function deleteKnownGuild(guildId) {
    await run('DELETE FROM known_guilds WHERE guild_id = ?', [guildId]);
  }

  async function listKnownGuilds() {
    const rows = await queryAll(
      `SELECT guild_id, name, icon_url, member_count, updated_at
       FROM known_guilds
       ORDER BY member_count DESC, name ASC`
    );
    return rows.map((r) => ({
      id: r.guild_id,
      name: r.name,
      iconUrl: r.icon_url || null,
      memberCount: Number(r.member_count || 0),
    }));
  }

  async function getGuildNameMap() {
    const rows = await listKnownGuilds();
    return new Map(rows.map((g) => [g.id, g.name]));
  }

  async function isUserLinked(userId) {
    return Boolean(await getLinkedUser(userId));
  }

  async function syncUserGames({ guildId, userId, activeGames, now = Date.now() }) {
    if (guildId && guildId !== 'DM') {
      await ensureGuildLink({ guildId, userId, now });
    }

    await withWriteTx(async (tx) => {
      const existing = await queryAll(
        `SELECT game_name, application_id, started_at
         FROM active_game_sessions
         WHERE guild_id = ? AND user_id = ?`,
        [guildId, userId],
        tx
      );

      const incomingByName = new Map();
      for (const game of activeGames) {
        if (game && game.gameName && !isDesktopApplication(game.gameName)) {
          incomingByName.set(game.gameName, game);
        }
      }

      const existingNames = new Set();
      for (const row of existing) {
        existingNames.add(row.game_name);
        if (!incomingByName.has(row.game_name)) {
          const durationSeconds = Math.max(0, Math.floor((now - Number(row.started_at)) / 1000));
          await run(
            `DELETE FROM active_game_sessions
             WHERE guild_id = ? AND user_id = ? AND game_name = ?`,
            [guildId, userId, row.game_name],
            tx
          );
          if (durationSeconds >= 1 && !isDesktopApplication(row.game_name)) {
            await run(
              `INSERT INTO game_sessions (guild_id, user_id, game_name, application_id, started_at, ended_at, duration_seconds)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
              [guildId, userId, row.game_name, row.application_id, row.started_at, now, durationSeconds],
              tx
            );
          }
        }
      }

      for (const [gameName, game] of incomingByName.entries()) {
        if (!existingNames.has(gameName)) {
          await run(
            `INSERT OR IGNORE INTO active_game_sessions (guild_id, user_id, game_name, application_id, started_at)
             VALUES (?, ?, ?, ?, ?)`,
            [guildId, userId, gameName, game.applicationId || null, now],
            tx
          );
        }
      }
    });
    invalidateCache(guildId);
  }

  async function switchVcSession({ guildId, userId, channelId = null, channelName = null, now = Date.now() }) {
    if (guildId && guildId !== 'DM') {
      await ensureGuildLink({ guildId, userId, now });
    }

    await withWriteTx(async (tx) => {
      const active = await queryOne(
        `SELECT channel_id, channel_name, started_at
         FROM active_vc_sessions
         WHERE guild_id = ? AND user_id = ?`,
        [guildId, userId],
        tx
      );

      if (active) {
        if (channelId && active.channel_id === channelId) {
          if (channelName && channelName !== active.channel_name) {
            await run(
              `UPDATE active_vc_sessions
               SET channel_name = ?
               WHERE guild_id = ? AND user_id = ?`,
              [channelName, guildId, userId],
              tx
            );
          }
          return;
        }

        const durationSeconds = Math.max(0, Math.floor((now - Number(active.started_at)) / 1000));
        await run(
          `DELETE FROM active_vc_sessions
           WHERE guild_id = ? AND user_id = ?`,
          [guildId, userId],
          tx
        );
        if (durationSeconds >= 1) {
          await run(
            `INSERT INTO vc_sessions (guild_id, user_id, channel_id, channel_name, started_at, ended_at, duration_seconds)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [guildId, userId, active.channel_id, active.channel_name, active.started_at, now, durationSeconds],
            tx
          );
        }
      }

      if (channelId && channelName) {
        await run(
          `INSERT INTO active_vc_sessions (guild_id, user_id, channel_id, channel_name, started_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(guild_id, user_id) DO UPDATE SET
             channel_id = excluded.channel_id,
             channel_name = excluded.channel_name,
             started_at = excluded.started_at`,
          [guildId, userId, channelId, channelName, now],
          tx
        );
      }
    });
    invalidateCache(guildId);
  }

  async function flushAllActiveSessions(now = Date.now()) {
    await withWriteTx(async (tx) => {
      const activeGames = await queryAll(
        'SELECT guild_id, user_id, game_name, application_id, started_at FROM active_game_sessions',
        [],
        tx
      );
      for (const row of activeGames) {
        const durationSeconds = Math.max(0, Math.floor((now - Number(row.started_at)) / 1000));
        if (durationSeconds >= 1 && !isDesktopApplication(row.game_name)) {
          await run(
            `INSERT INTO game_sessions (guild_id, user_id, game_name, application_id, started_at, ended_at, duration_seconds)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [row.guild_id, row.user_id, row.game_name, row.application_id, row.started_at, now, durationSeconds],
            tx
          );
        }
      }
      await run('DELETE FROM active_game_sessions', [], tx);

      const activeVcs = await queryAll(
        'SELECT guild_id, user_id, channel_id, channel_name, started_at FROM active_vc_sessions',
        [],
        tx
      );
      for (const row of activeVcs) {
        const durationSeconds = Math.max(0, Math.floor((now - Number(row.started_at)) / 1000));
        if (durationSeconds >= 1) {
          await run(
            `INSERT INTO vc_sessions (guild_id, user_id, channel_id, channel_name, started_at, ended_at, duration_seconds)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [row.guild_id, row.user_id, row.channel_id, row.channel_name, row.started_at, now, durationSeconds],
            tx
          );
        }
      }
      await run('DELETE FROM active_vc_sessions', [], tx);
    });
    invalidateCache();
  }

  async function incrementMessageCount({
    guildId,
    userId,
    channelId = 'unknown',
    channelName = 'general',
    messageId = null,
    now = Date.now(),
  }) {
    if (guildId && guildId !== 'DM') {
      await ensureGuildLink({ guildId, userId, now });
    }

    await withWriteTx(async (tx) => {
      if (messageId) {
        const res = await run(
          `INSERT OR IGNORE INTO message_events (guild_id, user_id, channel_id, channel_name, message_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [guildId, userId, channelId, channelName, messageId, now],
          tx
        );
        if (Number(res.rowsAffected || 0) === 0) {
          return; // Duplicate gateway replay — already counted
        }
      } else {
        await run(
          `INSERT INTO message_events (guild_id, user_id, channel_id, channel_name, message_id, created_at)
           VALUES (?, ?, ?, ?, NULL, ?)`,
          [guildId, userId, channelId, channelName, now],
          tx
        );
      }

      await run(
        `INSERT INTO message_counts (guild_id, user_id, message_count, last_message_at)
         VALUES (?, ?, 1, ?)
         ON CONFLICT(guild_id, user_id) DO UPDATE SET
           message_count = message_counts.message_count + 1,
           last_message_at = MAX(message_counts.last_message_at, excluded.last_message_at)`,
        [guildId, userId, now],
        tx
      );
    });
    invalidateCache(guildId);
  }

  async function getUserMessageStats(guildId, userId) {
    const row = guildId
      ? await queryOne(
          'SELECT message_count, last_message_at FROM message_counts WHERE guild_id = ? AND user_id = ?',
          [guildId, userId]
        )
      : await queryOne(
          'SELECT COALESCE(SUM(message_count), 0) AS message_count, MAX(last_message_at) AS last_message_at FROM message_counts WHERE user_id = ?',
          [userId]
        );
    return row
      ? {
          message_count: Number(row.message_count || 0),
          last_message_at: row.last_message_at ? Number(row.last_message_at) : null,
        }
      : { message_count: 0, last_message_at: null };
  }

  async function getActiveGameRows(guildId, userId) {
    const rows = guildId
      ? await queryAll(
          'SELECT game_name, application_id, started_at FROM active_game_sessions WHERE guild_id = ? AND user_id = ?',
          [guildId, userId]
        )
      : await queryAll(
          'SELECT game_name, application_id, MIN(started_at) AS started_at FROM active_game_sessions WHERE user_id = ? GROUP BY game_name',
          [userId]
        );
    return rows.filter((r) => !isDesktopApplication(r.game_name));
  }

  async function getActiveVcRows(guildId, userId) {
    if (guildId) {
      const row = await queryOne(
        'SELECT guild_id, channel_id, channel_name, started_at FROM active_vc_sessions WHERE guild_id = ? AND user_id = ?',
        [guildId, userId]
      );
      return row ? [row] : [];
    }
    return queryAll(
      'SELECT guild_id, channel_id, channel_name, started_at FROM active_vc_sessions WHERE user_id = ? ORDER BY started_at DESC',
      [userId]
    );
  }

  async function getCurrentActivitySnapshot(guildId, userId, { now = Date.now() } = {}) {
    const [linkedUser, activeGameRows, activeVcRows, messageStats] = await Promise.all([
      getLinkedUser(userId),
      getActiveGameRows(guildId, userId),
      getActiveVcRows(guildId, userId),
      getUserMessageStats(guildId, userId),
    ]);

    const activeGames = activeGameRows.map((row) => ({
      gameName: row.game_name,
      applicationId: row.application_id,
      startedAt: Number(row.started_at),
      durationSeconds: Math.max(0, Math.floor((now - Number(row.started_at)) / 1000)),
    }));

    const activeVcRow = activeVcRows[0] || null;
    const activeVc = activeVcRow
      ? {
          guildId: activeVcRow.guild_id || guildId || null,
          channelId: activeVcRow.channel_id,
          channelName: activeVcRow.channel_name,
          startedAt: Number(activeVcRow.started_at),
          durationSeconds: Math.max(0, Math.floor((now - Number(activeVcRow.started_at)) / 1000)),
        }
      : null;

    return {
      linkedUser,
      activeGames,
      activeVc,
      messageCount: messageStats.message_count,
    };
  }

  async function getTopMessagers(guildId, { limit = 10 } = {}) {
    if (!guildId || guildId === 'DM') {
      return [];
    }
    const rows = await queryAll(
      `SELECT mc.user_id, mc.message_count, mc.last_message_at,
              lu.username, lu.display_name, lu.avatar_url
       FROM message_counts mc
       INNER JOIN linked_users lu ON lu.user_id = mc.user_id AND lu.is_active = 1
       WHERE mc.guild_id = ?
       ORDER BY mc.message_count DESC, mc.last_message_at DESC
       LIMIT ?`,
      [guildId, limit]
    );
    return rows.map((r) => ({
      ...r,
      message_count: Number(r.message_count),
      last_message_at: Number(r.last_message_at),
    }));
  }

  async function getRecentGames(guildId, userId, { limit = 50, now = Date.now() } = {}) {
    const [activeRows, completedRows] = await Promise.all([
      getActiveGameRows(guildId, userId),
      guildId
        ? queryAll(
            'SELECT game_name, application_id, started_at, ended_at, duration_seconds FROM game_sessions WHERE guild_id = ? AND user_id = ? ORDER BY started_at DESC',
            [guildId, userId]
          )
        : queryAll(
            'SELECT game_name, application_id, started_at, ended_at, duration_seconds FROM game_sessions WHERE user_id = ? ORDER BY started_at DESC',
            [userId]
          ),
    ]);

    const byGame = new Map();
    const seenBuckets = new Set();

    const mergeSession = (gameName, applicationId, startedAt, endedAt, durationSeconds, isActive) => {
      if (isDesktopApplication(gameName)) return;
      const key = gameName.trim().toLowerCase();
      if (!guildId) {
        const bucket = `${key}:${Math.floor(startedAt / 5000)}`;
        if (seenBuckets.has(bucket)) return;
        seenBuckets.add(bucket);
      }

      const existing = byGame.get(key);
      if (!existing) {
        byGame.set(key, {
          gameName: gameName.trim(),
          applicationId,
          startedAt,
          endedAt,
          durationSeconds,
          totalSeconds: durationSeconds,
          currentSessionSeconds: isActive ? durationSeconds : 0,
          playCount: 1,
          isActive,
        });
        return;
      }

      existing.totalSeconds += durationSeconds;
      existing.playCount += 1;
      if (isActive) {
        existing.isActive = true;
        existing.currentSessionSeconds = Math.max(existing.currentSessionSeconds, durationSeconds);
      }
      if (startedAt > existing.startedAt) {
        existing.startedAt = startedAt;
        existing.endedAt = endedAt;
        existing.durationSeconds = durationSeconds;
      }
    };

    for (const row of activeRows) {
      const startedAt = Number(row.started_at);
      mergeSession(
        row.game_name,
        row.application_id,
        startedAt,
        now,
        Math.max(0, Math.floor((now - startedAt) / 1000)),
        true
      );
    }

    for (const row of completedRows) {
      mergeSession(
        row.game_name,
        row.application_id,
        Number(row.started_at),
        Number(row.ended_at),
        Number(row.duration_seconds),
        false
      );
    }

    return Array.from(byGame.values())
      .sort((a, b) => Number(b.isActive) - Number(a.isActive) || b.endedAt - a.endedAt || b.startedAt - a.startedAt)
      .slice(0, limit);
  }

  async function getGameRotationAnalytics(
    guildId,
    userId,
    { days = 30, sortBy = 'sessions', now = Date.now() } = {}
  ) {
    const windowStart = days > 0 ? now - days * 24 * 60 * 60 * 1000 : 0;
    const prevWindowStart = days > 0 ? windowStart - days * 24 * 60 * 60 * 1000 : 0;
    const queryCutoff = days > 0 ? prevWindowStart : 0;

    const [completed, active] = await Promise.all([
      guildId
        ? queryAll(
            'SELECT game_name, started_at, ended_at, duration_seconds FROM game_sessions WHERE guild_id = ? AND user_id = ? AND ended_at >= ?',
            [guildId, userId, queryCutoff]
          )
        : queryAll(
            'SELECT game_name, started_at, ended_at, duration_seconds FROM game_sessions WHERE user_id = ? AND ended_at >= ?',
            [userId, queryCutoff]
          ),
      getActiveGameRows(guildId, userId),
    ]);

    const seenBuckets = new Set();
    const byGame = new Map();
    const dayTotals = Array(7).fill(0);
    let totalSessions = 0;
    let totalSeconds = 0;
    let prevWindowSeconds = 0;

    const addSession = (gameName, startedAt, endedAt, isActive) => {
      if (isDesktopApplication(gameName)) return;
      const cleanName = gameName.trim();
      const key = cleanName.toLowerCase();

      if (!guildId) {
        const bucket = `${key}:${Math.floor(startedAt / 5000)}`;
        if (seenBuckets.has(bucket)) return;
        seenBuckets.add(bucket);
      }

      if (days > 0 && startedAt < windowStart) {
        const prevSec = Math.max(0, Math.floor((Math.min(endedAt, windowStart) - Math.max(startedAt, prevWindowStart)) / 1000));
        prevWindowSeconds += prevSec;
      }

      const sec = clipSeconds(startedAt, endedAt, windowStart, now);
      if (sec <= 0 && !isActive) return;

      totalSessions += 1;
      totalSeconds += sec;
      const dayIdx = new Date(Math.max(startedAt, windowStart)).getDay();
      dayTotals[dayIdx] += sec;

      const current = byGame.get(key) || {
        gameName: cleanName,
        playCount: 0,
        totalSeconds: 0,
        avgSessionSeconds: 0,
        lastPlayedAt: 0,
        isActive: false,
      };
      current.playCount += 1;
      current.totalSeconds += sec;
      current.lastPlayedAt = Math.max(current.lastPlayedAt, Math.min(endedAt, now));
      if (isActive) current.isActive = true;
      byGame.set(key, current);
    };

    for (const row of completed) {
      addSession(row.game_name, Number(row.started_at), Number(row.ended_at), false);
    }
    for (const row of active) {
      addSession(row.game_name, Number(row.started_at), now, true);
    }

    const games = Array.from(byGame.values()).map((g) => ({
      ...g,
      avgSessionSeconds: g.playCount > 0 ? Math.round(g.totalSeconds / g.playCount) : 0,
    }));

    games.sort((a, b) => {
      if (sortBy === 'hours') {
        return b.totalSeconds - a.totalSeconds || b.playCount - a.playCount;
      }
      if (sortBy === 'recent') {
        return Number(b.isActive) - Number(a.isActive) || b.lastPlayedAt - a.lastPlayedAt;
      }
      return b.playCount - a.playCount || b.totalSeconds - a.totalSeconds;
    });

    const byFreq = [...games].sort((a, b) => b.playCount - a.playCount || b.totalSeconds - a.totalSeconds);
    let bestDayIdx = -1;
    let bestDaySec = 0;
    for (let i = 0; i < 7; i += 1) {
      if (dayTotals[i] > bestDaySec) {
        bestDaySec = dayTotals[i];
        bestDayIdx = i;
      }
    }

    let trendPercent = null;
    if (days > 0 && prevWindowSeconds > 0) {
      trendPercent = Math.round(((totalSeconds - prevWindowSeconds) / prevWindowSeconds) * 100);
    }

    return {
      games,
      summary: {
        uniqueGames: games.length,
        totalSessions,
        totalSeconds,
        avgSessionSeconds: totalSessions > 0 ? Math.round(totalSeconds / totalSessions) : 0,
        mostFrequentGame: byFreq[0]?.gameName || null,
        mostActiveDay: bestDayIdx >= 0 ? DAY_NAMES[bestDayIdx] : null,
        trendPercent,
      },
    };
  }

  async function getGameRotation(guildId, userId, { limit = 10, days = 30, sortBy = 'sessions', now = Date.now() } = {}) {
    const analytics = await getGameRotationAnalytics(guildId, userId, { days, sortBy, now });
    return analytics.games.slice(0, limit);
  }

  async function getHighestHoursGames(guildId, userId, { limit = 10, days = 0, now = Date.now() } = {}) {
    const analytics = await getGameRotationAnalytics(guildId, userId, {
      days,
      sortBy: 'hours',
      now,
    });
    return analytics.games.slice(0, limit);
  }

  async function getTopGamersServerStats(guildId, { days = 0, limit = 10, now = Date.now() } = {}) {
    if (!guildId || guildId === 'DM') {
      return {
        players: [],
        summary: {
          totalTrackedPlayers: 0,
          totalGamingSeconds: 0,
          mostPlayedGame: null,
          topPlayer: null,
        },
      };
    }

    const cacheKey = `topGamers:${guildId}:${days}:${limit}`;
    const cached = getCached(cacheKey);
    if (cached && Math.abs(now - Date.now()) < 2000) {
      return cached;
    }

    const windowStart = days > 0 ? now - days * 24 * 60 * 60 * 1000 : 0;

    const [completed, active, linkedGuildRows] = await Promise.all([
      queryAll(
        `SELECT gs.user_id, gs.game_name, gs.started_at, gs.ended_at, gs.duration_seconds,
                lu.username, lu.display_name, lu.avatar_url
         FROM game_sessions gs
         INNER JOIN linked_users lu ON lu.user_id = gs.user_id AND lu.is_active = 1
         WHERE gs.guild_id = ? AND gs.ended_at >= ?`,
        [guildId, windowStart]
      ),
      queryAll(
        `SELECT ags.user_id, ags.game_name, ags.started_at,
                lu.username, lu.display_name, lu.avatar_url
         FROM active_game_sessions ags
         INNER JOIN linked_users lu ON lu.user_id = ags.user_id AND lu.is_active = 1
         WHERE ags.guild_id = ?`,
        [guildId]
      ),
      queryAll(
        `SELECT gl.user_id, lu.username, lu.display_name, lu.avatar_url
         FROM guild_links gl
         INNER JOIN linked_users lu ON lu.user_id = gl.user_id AND lu.is_active = 1
         WHERE gl.guild_id = ?`,
        [guildId]
      ),
    ]);

    const byUser = new Map();
    const serverGames = new Map();

    const ensureUser = (userId, username, displayName, avatarUrl) => {
      if (!byUser.has(userId)) {
        byUser.set(userId, {
          userId,
          username,
          displayName,
          avatarUrl: avatarUrl || null,
          totalSeconds: 0,
          sessionCount: 0,
          games: new Map(),
        });
      }
      return byUser.get(userId);
    };

    for (const row of linkedGuildRows) {
      ensureUser(row.user_id, row.username, row.display_name, row.avatar_url);
    }

    const addPlay = (row, startedAt, endedAt) => {
      if (isDesktopApplication(row.game_name)) return;
      const sec = clipSeconds(startedAt, endedAt, windowStart, now);
      if (sec <= 0) return;

      const userEntry = ensureUser(row.user_id, row.username, row.display_name, row.avatar_url);
      userEntry.totalSeconds += sec;
      userEntry.sessionCount += 1;

      const gameName = row.game_name.trim();
      userEntry.games.set(gameName, (userEntry.games.get(gameName) || 0) + sec);
      serverGames.set(gameName, (serverGames.get(gameName) || 0) + sec);
    };

    for (const row of completed) {
      addPlay(row, Number(row.started_at), Number(row.ended_at));
    }
    for (const row of active) {
      addPlay(row, Number(row.started_at), now);
    }

    const allPlayers = Array.from(byUser.values())
      .filter((u) => u.totalSeconds > 0)
      .map((u) => {
        let topGame = null;
        let topGameSec = 0;
        for (const [gName, sec] of u.games.entries()) {
          if (sec > topGameSec) {
            topGameSec = sec;
            topGame = gName;
          }
        }
        return {
          userId: u.userId,
          username: u.username,
          displayName: u.displayName,
          avatarUrl: u.avatarUrl,
          totalSeconds: u.totalSeconds,
          sessionCount: u.sessionCount,
          mostPlayedGame: topGame,
        };
      })
      .sort((a, b) => b.totalSeconds - a.totalSeconds || b.sessionCount - a.sessionCount);

    let mostPlayedGame = null;
    let mostPlayedSec = 0;
    for (const [gName, sec] of serverGames.entries()) {
      if (sec > mostPlayedSec) {
        mostPlayedSec = sec;
        mostPlayedGame = gName;
      }
    }

    const totalGamingSeconds = allPlayers.reduce((sum, p) => sum + p.totalSeconds, 0);
    const result = {
      players: allPlayers.slice(0, limit),
      summary: {
        totalTrackedPlayers: allPlayers.length,
        totalGamingSeconds,
        mostPlayedGame,
        topPlayer: allPlayers[0] || null,
      },
    };

    if (Math.abs(now - Date.now()) < 2000) {
      setCached(cacheKey, result);
    }
    return result;
  }

  async function getServerTopGamers(guildId, { limit = 10, days = 0, now = Date.now() } = {}) {
    if (!guildId || guildId === 'DM') {
      // Used by web dashboard global overview only; Discord command enforces guildId.
      const [completed, active] = await Promise.all([
        queryAll(
          `SELECT gs.user_id, gs.game_name, gs.duration_seconds, lu.username, lu.display_name
           FROM game_sessions gs
           INNER JOIN linked_users lu ON lu.user_id = gs.user_id AND lu.is_active = 1`
        ),
        queryAll(
          `SELECT ags.user_id, ags.game_name, ags.started_at, lu.username, lu.display_name
           FROM active_game_sessions ags
           INNER JOIN linked_users lu ON lu.user_id = ags.user_id AND lu.is_active = 1`
        ),
      ]);
      const byUser = new Map();
      const add = (userId, username, displayName, gameName, seconds) => {
        if (isDesktopApplication(gameName)) return;
        const current = byUser.get(userId) || { userId, username, displayName, totalSeconds: 0 };
        current.totalSeconds += seconds;
        byUser.set(userId, current);
      };
      for (const row of completed) {
        add(row.user_id, row.username, row.display_name, row.game_name, Number(row.duration_seconds));
      }
      for (const row of active) {
        add(
          row.user_id,
          row.username,
          row.display_name,
          row.game_name,
          Math.max(0, Math.floor((now - Number(row.started_at)) / 1000))
        );
      }
      return Array.from(byUser.values())
        .sort((a, b) => b.totalSeconds - a.totalSeconds)
        .slice(0, limit);
    }

    const stats = await getTopGamersServerStats(guildId, { days, limit, now });
    return stats.players;
  }

  async function getServerTopGames(guildId, { limit = 10, now = Date.now() } = {}) {
    const [completed, active] = await Promise.all([
      guildId
        ? queryAll(
            `SELECT gs.user_id, gs.game_name, gs.duration_seconds
             FROM game_sessions gs
             INNER JOIN linked_users lu ON lu.user_id = gs.user_id AND lu.is_active = 1
             WHERE gs.guild_id = ?`,
            [guildId]
          )
        : queryAll(
            `SELECT gs.user_id, gs.game_name, gs.duration_seconds
             FROM game_sessions gs
             INNER JOIN linked_users lu ON lu.user_id = gs.user_id AND lu.is_active = 1`
          ),
      guildId
        ? queryAll(
            `SELECT ags.user_id, ags.game_name, ags.started_at
             FROM active_game_sessions ags
             INNER JOIN linked_users lu ON lu.user_id = ags.user_id AND lu.is_active = 1
             WHERE ags.guild_id = ?`,
            [guildId]
          )
        : queryAll(
            `SELECT ags.user_id, ags.game_name, ags.started_at
             FROM active_game_sessions ags
             INNER JOIN linked_users lu ON lu.user_id = ags.user_id AND lu.is_active = 1`
          ),
    ]);

    const byGame = new Map();
    const add = (gameName, userId, seconds) => {
      if (isDesktopApplication(gameName)) return;
      const current = byGame.get(gameName) || {
        gameName,
        totalSeconds: 0,
        players: new Set(),
      };
      current.totalSeconds += seconds;
      current.players.add(userId);
      byGame.set(gameName, current);
    };

    for (const row of completed) {
      add(row.game_name, row.user_id, Number(row.duration_seconds));
    }
    for (const row of active) {
      add(row.game_name, row.user_id, Math.max(0, Math.floor((now - Number(row.started_at)) / 1000)));
    }

    return Array.from(byGame.values())
      .map((item) => ({
        gameName: item.gameName,
        totalSeconds: item.totalSeconds,
        playerCount: item.players.size,
      }))
      .sort((a, b) => b.totalSeconds - a.totalSeconds)
      .slice(0, limit);
  }

  /**
   * Returns individual recent voice sessions for a user, sorted most recent first, without duplicates.
   */
  async function getRecentVc(guildId, userId, { limit = 50, now = Date.now() } = {}) {
    const [activeRows, completedRows, guildNames] = await Promise.all([
      getActiveVcRows(guildId, userId),
      guildId
        ? queryAll(
            'SELECT guild_id, channel_id, channel_name, started_at, ended_at, duration_seconds FROM vc_sessions WHERE guild_id = ? AND user_id = ? ORDER BY started_at DESC LIMIT ?',
            [guildId, userId, limit]
          )
        : queryAll(
            'SELECT guild_id, channel_id, channel_name, started_at, ended_at, duration_seconds FROM vc_sessions WHERE user_id = ? ORDER BY started_at DESC LIMIT ?',
            [userId, limit]
          ),
      getGuildNameMap(),
    ]);

    const seen = new Set();
    const sessions = [];

    for (const row of activeRows) {
      const startedAt = Number(row.started_at);
      const rowGuildId = row.guild_id || guildId || null;
      const key = `${rowGuildId}:${row.channel_id}:${startedAt}`;
      if (seen.has(key)) continue;
      seen.add(key);

      sessions.push({
        guildId: rowGuildId,
        serverName: (rowGuildId && guildNames.get(rowGuildId)) || 'Discord Server',
        channelId: row.channel_id,
        channelName: row.channel_name,
        startedAt,
        endedAt: null,
        durationSeconds: Math.max(0, Math.floor((now - startedAt) / 1000)),
        visitCount: 1,
        totalSeconds: Math.max(0, Math.floor((now - startedAt) / 1000)),
        isActive: true,
      });
    }

    for (const row of completedRows) {
      const startedAt = Number(row.started_at);
      const endedAt = Number(row.ended_at);
      const dur = Number(row.duration_seconds);
      const rowGuildId = row.guild_id || guildId || null;
      const key = `${rowGuildId}:${row.channel_id}:${startedAt}`;
      if (seen.has(key)) continue;
      seen.add(key);

      sessions.push({
        guildId: rowGuildId,
        serverName: (rowGuildId && guildNames.get(rowGuildId)) || 'Discord Server',
        channelId: row.channel_id,
        channelName: row.channel_name,
        startedAt,
        endedAt,
        durationSeconds: dur,
        visitCount: 1,
        totalSeconds: dur,
        isActive: false,
      });
    }

    return sessions
      .sort((a, b) => Number(b.isActive) - Number(a.isActive) || b.startedAt - a.startedAt)
      .slice(0, limit);
  }

  async function getMostVcServerAnalytics(guildId, { days = 0, limit = 10, now = Date.now() } = {}) {
    if (!guildId || guildId === 'DM') {
      return {
        leaderboard: [],
        topChannels: [],
        peakHours: [],
        hourBuckets: [],
        summary: {
          totalVoiceSeconds: 0,
          totalSessions: 0,
          totalTrackedMembers: 0,
          mostActiveChannel: null,
          mostActiveMember: null,
          mostActiveDay: null,
        },
      };
    }

    const cacheKey = `mostVc:${guildId}:${days}:${limit}`;
    const cached = getCached(cacheKey);
    if (cached && Math.abs(now - Date.now()) < 2000) {
      return cached;
    }

    const windowStart = days > 0 ? now - days * 24 * 60 * 60 * 1000 : 0;

    const [completed, active] = await Promise.all([
      queryAll(
        `SELECT vs.user_id, vs.channel_id, vs.channel_name, vs.started_at, vs.ended_at, vs.duration_seconds,
                lu.username, lu.display_name, lu.avatar_url
         FROM vc_sessions vs
         INNER JOIN linked_users lu ON lu.user_id = vs.user_id AND lu.is_active = 1
         WHERE vs.guild_id = ? AND vs.ended_at >= ?`,
        [guildId, windowStart]
      ),
      queryAll(
        `SELECT avs.user_id, avs.channel_id, avs.channel_name, avs.started_at,
                lu.username, lu.display_name, lu.avatar_url
         FROM active_vc_sessions avs
         INNER JOIN linked_users lu ON lu.user_id = avs.user_id AND lu.is_active = 1
         WHERE avs.guild_id = ?`,
        [guildId]
      ),
    ]);

    const byMember = new Map();
    const byChannel = new Map();
    const dayTotals = Array(7).fill(0);
    const hourBuckets = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      totalSeconds: 0,
      sessionCount: 0,
    }));

    let totalVoiceSeconds = 0;
    let totalSessions = 0;

    const addVc = (row, startedAt, endedAt) => {
      const sec = clipSeconds(startedAt, endedAt, windowStart, now);
      if (sec <= 0) return;

      totalVoiceSeconds += sec;
      totalSessions += 1;

      const effectiveStart = Math.max(startedAt, windowStart);
      const effectiveEnd = Math.min(endedAt, now);
      dayTotals[new Date(effectiveStart).getDay()] += sec;

      const memberEntry = byMember.get(row.user_id) || {
        userId: row.user_id,
        username: row.username,
        displayName: row.display_name,
        avatarUrl: row.avatar_url || null,
        totalSeconds: 0,
        sessionCount: 0,
        avgSessionSeconds: 0,
      };
      memberEntry.totalSeconds += sec;
      memberEntry.sessionCount += 1;
      byMember.set(row.user_id, memberEntry);

      const channelEntry = byChannel.get(row.channel_id) || {
        channelId: row.channel_id,
        channelName: row.channel_name,
        totalSeconds: 0,
        visitCount: 0,
        lastJoinedAt: 0,
      };
      channelEntry.totalSeconds += sec;
      channelEntry.visitCount += 1;
      if (startedAt >= channelEntry.lastJoinedAt) {
        channelEntry.lastJoinedAt = startedAt;
        channelEntry.channelName = row.channel_name;
      }
      byChannel.set(row.channel_id, channelEntry);

      let cursor = effectiveStart;
      const touchedHours = new Set();
      while (cursor < effectiveEnd) {
        const d = new Date(cursor);
        const hour = d.getHours();
        const nextHour = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour + 1, 0, 0, 0).getTime();
        const sliceEnd = Math.min(effectiveEnd, nextHour);
        const sliceSec = Math.floor((sliceEnd - cursor) / 1000);
        hourBuckets[hour].totalSeconds += sliceSec;
        if (!touchedHours.has(hour)) {
          hourBuckets[hour].sessionCount += 1;
          touchedHours.add(hour);
        }
        cursor = sliceEnd;
      }
    };

    for (const row of completed) {
      addVc(row, Number(row.started_at), Number(row.ended_at));
    }
    for (const row of active) {
      addVc(row, Number(row.started_at), now);
    }

    const leaderboard = Array.from(byMember.values())
      .map((m) => ({
        ...m,
        avgSessionSeconds: m.sessionCount > 0 ? Math.round(m.totalSeconds / m.sessionCount) : 0,
      }))
      .sort((a, b) => b.totalSeconds - a.totalSeconds || b.sessionCount - a.sessionCount)
      .slice(0, limit);

    const topChannels = Array.from(byChannel.values())
      .sort((a, b) => b.totalSeconds - a.totalSeconds || b.visitCount - a.visitCount)
      .slice(0, limit);

    const peakHours = hourBuckets
      .filter((b) => b.totalSeconds > 0)
      .sort((a, b) => b.totalSeconds - a.totalSeconds || b.sessionCount - a.sessionCount)
      .slice(0, 5);

    let bestDayIdx = -1;
    let bestDaySec = 0;
    for (let i = 0; i < 7; i += 1) {
      if (dayTotals[i] > bestDaySec) {
        bestDaySec = dayTotals[i];
        bestDayIdx = i;
      }
    }

    const result = {
      leaderboard,
      topChannels,
      peakHours,
      hourBuckets,
      summary: {
        totalVoiceSeconds,
        totalSessions,
        totalTrackedMembers: byMember.size,
        mostActiveChannel: topChannels[0] || null,
        mostActiveMember: leaderboard[0] || null,
        mostActiveDay: bestDayIdx >= 0 ? DAY_NAMES[bestDayIdx] : null,
      },
    };

    if (Math.abs(now - Date.now()) < 2000) {
      setCached(cacheKey, result);
    }
    return result;
  }

  async function getMostVcStats(guildId, userId = null, { limit = 5, now = Date.now() } = {}) {
    const completedPromise = userId
      ? guildId
        ? queryAll(
            'SELECT channel_id, channel_name, started_at, ended_at, duration_seconds FROM vc_sessions WHERE guild_id = ? AND user_id = ?',
            [guildId, userId]
          )
        : queryAll(
            'SELECT channel_id, channel_name, started_at, ended_at, duration_seconds FROM vc_sessions WHERE user_id = ?',
            [userId]
          )
      : guildId
        ? queryAll(
            `SELECT vs.user_id, vs.channel_id, vs.channel_name, vs.started_at, vs.ended_at, vs.duration_seconds
             FROM vc_sessions vs
             INNER JOIN linked_users lu ON lu.user_id = vs.user_id AND lu.is_active = 1
             WHERE vs.guild_id = ?`,
            [guildId]
          )
        : queryAll(
            `SELECT vs.user_id, vs.channel_id, vs.channel_name, vs.started_at, vs.ended_at, vs.duration_seconds
             FROM vc_sessions vs
             INNER JOIN linked_users lu ON lu.user_id = vs.user_id AND lu.is_active = 1`
          );

    const activePromise = userId
      ? getActiveVcRows(guildId, userId)
      : guildId
        ? queryAll(
            `SELECT avs.user_id, avs.channel_id, avs.channel_name, avs.started_at
             FROM active_vc_sessions avs
             INNER JOIN linked_users lu ON lu.user_id = avs.user_id AND lu.is_active = 1
             WHERE avs.guild_id = ?`,
            [guildId]
          )
        : queryAll(
            `SELECT avs.user_id, avs.channel_id, avs.channel_name, avs.started_at
             FROM active_vc_sessions avs
             INNER JOIN linked_users lu ON lu.user_id = avs.user_id AND lu.is_active = 1`
          );

    const [completed, active] = await Promise.all([completedPromise, activePromise]);

    const sessions = [
      ...completed.map((r) => ({
        channelId: r.channel_id,
        channelName: r.channel_name,
        startedAt: Number(r.started_at),
        endedAt: Number(r.ended_at),
        durationSeconds: Number(r.duration_seconds),
      })),
      ...active.map((r) => ({
        channelId: r.channel_id,
        channelName: r.channel_name,
        startedAt: Number(r.started_at),
        endedAt: now,
        durationSeconds: Math.max(0, Math.floor((now - Number(r.started_at)) / 1000)),
      })),
    ];

    const byChannel = new Map();
    const hourBuckets = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      totalSeconds: 0,
      sessionCount: 0,
    }));

    for (const s of sessions) {
      const entry = byChannel.get(s.channelId) || {
        channelId: s.channelId,
        channelName: s.channelName,
        totalSeconds: 0,
        visitCount: 0,
        lastJoinedAt: 0,
      };
      entry.totalSeconds += s.durationSeconds;
      entry.visitCount += 1;
      if (s.startedAt >= entry.lastJoinedAt) {
        entry.lastJoinedAt = s.startedAt;
        entry.channelName = s.channelName;
      }
      byChannel.set(s.channelId, entry);

      if (s.endedAt > s.startedAt) {
        let cursor = s.startedAt;
        const touchedHours = new Set();
        while (cursor < s.endedAt) {
          const d = new Date(cursor);
          const hour = d.getHours();
          const nextHour = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour + 1, 0, 0, 0).getTime();
          const sliceEnd = Math.min(s.endedAt, nextHour);
          const sliceSec = Math.floor((sliceEnd - cursor) / 1000);
          hourBuckets[hour].totalSeconds += sliceSec;
          if (!touchedHours.has(hour)) {
            hourBuckets[hour].sessionCount += 1;
            touchedHours.add(hour);
          }
          cursor = sliceEnd;
        }
      }
    }

    const topChannels = Array.from(byChannel.values())
      .sort((a, b) => b.totalSeconds - a.totalSeconds || b.visitCount - a.visitCount)
      .slice(0, limit);

    const peakHours = hourBuckets
      .filter((b) => b.totalSeconds > 0)
      .sort((a, b) => b.totalSeconds - a.totalSeconds || b.sessionCount - a.sessionCount)
      .slice(0, limit);

    const totalSeconds = sessions.reduce((sum, s) => sum + s.durationSeconds, 0);

    return {
      totalSeconds,
      sessionCount: sessions.length,
      topChannels,
      peakHours,
      hourBuckets,
    };
  }

  /**
   * Server-wide message analytics combining message_events (time-windowed & channel-aware)
   * with legacy message_counts for all-time backward compatibility.
   */
  async function getTopMessagesAnalytics(guildId, { period = 'all', now = Date.now() } = {}) {
    if (!guildId || guildId === 'DM') {
      return {
        leaderboard: [],
        channels: [],
        summary: {
          totalMessages: 0,
          totalMembers: 0,
          avgPerDay: 0,
          mostActiveMember: null,
          mostActiveChannel: null,
          mostActiveDay: null,
          mostActiveHour: null,
          messagesToday: 0,
          messagesThisWeek: 0,
        },
      };
    }

    const cacheKey = `topMsg:${guildId}:${period}`;
    const cached = getCached(cacheKey);
    if (cached && Math.abs(now - Date.now()) < 2000) {
      return cached;
    }

    const todayStart = getLocalStartOfDay(now);
    const weekStart = now - 7 * 24 * 60 * 60 * 1000;
    let windowStart = 0;
    if (period === 'today') windowStart = todayStart;
    else if (period === '7d') windowStart = weekStart;
    else if (period === '30d') windowStart = now - 30 * 24 * 60 * 60 * 1000;
    else if (period === '90d') windowStart = now - 90 * 24 * 60 * 60 * 1000;

    const [events, legacyCounts, allEventsRecent] = await Promise.all([
      queryAll(
        `SELECT me.user_id, me.channel_id, me.channel_name, me.created_at,
                lu.username, lu.display_name, lu.avatar_url
         FROM message_events me
         INNER JOIN linked_users lu ON lu.user_id = me.user_id AND lu.is_active = 1
         WHERE me.guild_id = ? AND me.created_at >= ?`,
        [guildId, windowStart]
      ),
      period === 'all'
        ? queryAll(
            `SELECT mc.user_id, mc.message_count, mc.last_message_at,
                    lu.username, lu.display_name, lu.avatar_url
             FROM message_counts mc
             INNER JOIN linked_users lu ON lu.user_id = mc.user_id AND lu.is_active = 1
             WHERE mc.guild_id = ?`,
            [guildId]
          )
        : Promise.resolve([]),
      queryAll(
        `SELECT created_at
         FROM message_events
         WHERE guild_id = ? AND created_at >= ?`,
        [guildId, Math.min(todayStart, weekStart)]
      ),
    ]);

    let messagesToday = 0;
    let messagesThisWeek = 0;
    for (const ev of allEventsRecent) {
      const ts = Number(ev.created_at);
      if (ts >= todayStart) messagesToday += 1;
      if (ts >= weekStart) messagesThisWeek += 1;
    }

    const byMember = new Map();
    const byChannel = new Map();
    const dayCounts = Array(7).fill(0);
    const hourCounts = Array(24).fill(0);
    const activeDates = new Set();
    let earliestTs = now;

    for (const ev of events) {
      const ts = Number(ev.created_at);
      if (ts < earliestTs) earliestTs = ts;
      const d = new Date(ts);
      dayCounts[d.getDay()] += 1;
      hourCounts[d.getHours()] += 1;
      activeDates.add(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`);

      const m = byMember.get(ev.user_id) || {
        userId: ev.user_id,
        username: ev.username,
        displayName: ev.display_name,
        avatarUrl: ev.avatar_url || null,
        eventCount: 0,
        messageCount: 0,
        lastActiveAt: 0,
        channels: new Map(),
      };
      m.eventCount += 1;
      m.messageCount += 1;
      m.lastActiveAt = Math.max(m.lastActiveAt, ts);
      m.channels.set(ev.channel_name, (m.channels.get(ev.channel_name) || 0) + 1);
      byMember.set(ev.user_id, m);

      const ch = byChannel.get(ev.channel_id) || {
        channelId: ev.channel_id,
        channelName: ev.channel_name,
        totalMessages: 0,
        members: new Set(),
        dayCounts: Array(7).fill(0),
        lastActiveAt: 0,
      };
      ch.totalMessages += 1;
      ch.members.add(ev.user_id);
      ch.dayCounts[d.getDay()] += 1;
      if (ts >= ch.lastActiveAt) {
        ch.lastActiveAt = ts;
        ch.channelName = ev.channel_name;
      }
      byChannel.set(ev.channel_id, ch);
    }

    // Merge pre-upgrade message_counts for All Time view so existing counts are preserved.
    if (period === 'all') {
      for (const leg of legacyCounts) {
        const legCount = Number(leg.message_count || 0);
        const legLast = Number(leg.last_message_at || 0);
        const existing = byMember.get(leg.user_id);
        if (!existing) {
          if (legCount > 0) {
            byMember.set(leg.user_id, {
              userId: leg.user_id,
              username: leg.username,
              displayName: leg.display_name,
              avatarUrl: leg.avatar_url || null,
              eventCount: 0,
              messageCount: legCount,
              lastActiveAt: legLast,
              channels: new Map(),
            });
          }
        } else {
          existing.messageCount = Math.max(existing.messageCount, legCount);
          existing.lastActiveAt = Math.max(existing.lastActiveAt, legLast);
        }
      }
    }

    const totalMessages = Array.from(byMember.values()).reduce((sum, m) => sum + m.messageCount, 0);

    const leaderboard = Array.from(byMember.values())
      .map((m) => {
        let topChannelName = null;
        let topChCount = 0;
        for (const [chName, cnt] of m.channels.entries()) {
          if (cnt > topChCount) {
            topChCount = cnt;
            topChannelName = chName;
          }
        }
        return {
          userId: m.userId,
          username: m.username,
          displayName: m.displayName,
          avatarUrl: m.avatarUrl,
          messageCount: m.messageCount,
          percentage: totalMessages > 0 ? Number(((m.messageCount / totalMessages) * 100).toFixed(1)) : 0,
          topChannelName,
          lastActiveAt: m.lastActiveAt,
        };
      })
      .sort((a, b) => b.messageCount - a.messageCount || b.lastActiveAt - a.lastActiveAt);

    const spanDays =
      period === 'today'
        ? 1
        : period === '7d'
          ? 7
          : period === '30d'
            ? 30
            : period === '90d'
              ? 90
              : Math.max(1, activeDates.size, Math.ceil((now - earliestTs) / (24 * 60 * 60 * 1000)));

    const channels = Array.from(byChannel.values())
      .map((c) => {
        let bestDayIdx = -1;
        let bestDayCount = 0;
        for (let i = 0; i < 7; i += 1) {
          if (c.dayCounts[i] > bestDayCount) {
            bestDayCount = c.dayCounts[i];
            bestDayIdx = i;
          }
        }
        return {
          channelId: c.channelId,
          channelName: c.channelName,
          totalMessages: c.totalMessages,
          activeMembers: c.members.size,
          avgPerDay: Number((c.totalMessages / spanDays).toFixed(1)),
          mostActiveDay: bestDayIdx >= 0 ? DAY_NAMES[bestDayIdx] : null,
        };
      })
      .sort((a, b) => b.totalMessages - a.totalMessages || b.activeMembers - a.activeMembers);

    let bestDayIdx = -1;
    let bestDayVal = 0;
    for (let i = 0; i < 7; i += 1) {
      if (dayCounts[i] > bestDayVal) {
        bestDayVal = dayCounts[i];
        bestDayIdx = i;
      }
    }

    let bestHourIdx = -1;
    let bestHourVal = 0;
    for (let i = 0; i < 24; i += 1) {
      if (hourCounts[i] > bestHourVal) {
        bestHourVal = hourCounts[i];
        bestHourIdx = i;
      }
    }

    const result = {
      leaderboard,
      channels,
      summary: {
        totalMessages,
        totalMembers: leaderboard.length,
        avgPerDay: Number((totalMessages / spanDays).toFixed(1)),
        mostActiveMember: leaderboard[0] || null,
        mostActiveChannel: channels[0] || null,
        mostActiveDay: bestDayIdx >= 0 ? DAY_NAMES[bestDayIdx] : null,
        mostActiveHour: bestHourIdx >= 0 ? bestHourIdx : null,
        messagesToday,
        messagesThisWeek,
      },
    };

    if (Math.abs(now - Date.now()) < 2000) {
      setCached(cacheKey, result);
    }
    return result;
  }

  async function getMemberMessageAnalytics(guildId, userId, { now = Date.now() } = {}) {
    if (!guildId || guildId === 'DM') {
      return null;
    }

    const todayStart = getLocalStartOfDay(now);
    const weekStart = now - 7 * 24 * 60 * 60 * 1000;
    const monthStart = now - 30 * 24 * 60 * 60 * 1000;

    const [events, legacy, linked] = await Promise.all([
      queryAll(
        `SELECT channel_id, channel_name, created_at
         FROM message_events
         WHERE guild_id = ? AND user_id = ?`,
        [guildId, userId]
      ),
      getUserMessageStats(guildId, userId),
      getLinkedUser(userId),
    ]);

    let messagesToday = 0;
    let messagesThisWeek = 0;
    let messagesThisMonth = 0;
    let lastActiveAt = legacy.last_message_at || 0;
    let earliestAt = now;
    const byChannel = new Map();

    for (const ev of events) {
      const ts = Number(ev.created_at);
      if (ts < earliestAt) earliestAt = ts;
      if (ts > lastActiveAt) lastActiveAt = ts;
      if (ts >= todayStart) messagesToday += 1;
      if (ts >= weekStart) messagesThisWeek += 1;
      if (ts >= monthStart) messagesThisMonth += 1;
      byChannel.set(ev.channel_name, (byChannel.get(ev.channel_name) || 0) + 1);
    }

    let topChannelName = null;
    let topChannelCount = 0;
    for (const [chName, cnt] of byChannel.entries()) {
      if (cnt > topChannelCount) {
        topChannelCount = cnt;
        topChannelName = chName;
      }
    }

    const totalMessages = Math.max(events.length, legacy.message_count || 0);
    const activeSpanDays = Math.max(1, Math.ceil((now - earliestAt) / (24 * 60 * 60 * 1000)));

    return {
      userId,
      username: linked?.username || null,
      displayName: linked?.display_name || null,
      avatarUrl: linked?.avatar_url || null,
      totalMessages,
      messagesToday,
      messagesThisWeek,
      messagesThisMonth,
      topChannelName,
      avgDailyMessages: Number((totalMessages / activeSpanDays).toFixed(1)),
      lastActiveAt: lastActiveAt || null,
    };
  }

  /**
   * Raw timeline rows for future-ready heatmap, achievements, and weekly report analytics.
   */
  async function getUserTimelineEvents(guildId, userId, { days = 90, now = Date.now() } = {}) {
    const cutoff = days > 0 ? now - days * 24 * 60 * 60 * 1000 : 0;
    const [games, vcs, messages] = await Promise.all([
      guildId
        ? queryAll(
            'SELECT game_name, started_at, ended_at, duration_seconds FROM game_sessions WHERE guild_id = ? AND user_id = ? AND ended_at >= ?',
            [guildId, userId, cutoff]
          )
        : queryAll(
            'SELECT game_name, started_at, ended_at, duration_seconds FROM game_sessions WHERE user_id = ? AND ended_at >= ?',
            [userId, cutoff]
          ),
      guildId
        ? queryAll(
            'SELECT channel_name, started_at, ended_at, duration_seconds FROM vc_sessions WHERE guild_id = ? AND user_id = ? AND ended_at >= ?',
            [guildId, userId, cutoff]
          )
        : queryAll(
            'SELECT channel_name, started_at, ended_at, duration_seconds FROM vc_sessions WHERE user_id = ? AND ended_at >= ?',
            [userId, cutoff]
          ),
      guildId
        ? queryAll(
            'SELECT created_at FROM message_events WHERE guild_id = ? AND user_id = ? AND created_at >= ?',
            [guildId, userId, cutoff]
          )
        : queryAll(
            'SELECT created_at FROM message_events WHERE user_id = ? AND created_at >= ?',
            [userId, cutoff]
          ),
    ]);

    return {
      games: games.filter((g) => !isDesktopApplication(g.game_name)),
      vcs,
      messages,
    };
  }

  async function getDashboardOverview({ guildId = null, now = Date.now() } = {}) {
    const [users, topGamers, topGames, topMessagers, mostVc] = await Promise.all([
      listLinkedUsers(),
      getServerTopGamers(guildId, { limit: 10, now }),
      getServerTopGames(guildId, { limit: 10, now }),
      guildId ? getTopMessagers(guildId, { limit: 10 }) : Promise.resolve([]),
      getMostVcStats(guildId, null, { limit: 6, now }),
    ]);

    const totalGameSeconds = topGames.reduce((sum, g) => sum + g.totalSeconds, 0);
    const totalMsgRows = guildId
      ? topMessagers
      : await queryAll('SELECT COALESCE(SUM(message_count), 0) AS cnt FROM message_counts');
    const totalMessages = guildId
      ? totalMsgRows.reduce((sum, u) => sum + u.message_count, 0)
      : Number(totalMsgRows[0]?.cnt || 0);

    const players = await Promise.all(
      users.map(async (u) => {
        const snap = await getCurrentActivitySnapshot(guildId, u.user_id, { now });
        return {
          userId: u.user_id,
          username: u.username,
          displayName: u.display_name,
          gamerTag: u.gamer_tag,
          avatarUrl: u.avatar_url || null,
          linkedAt: Number(u.linked_at),
          activeGames: snap.activeGames,
          activeVc: snap.activeVc,
          messageCount: snap.messageCount,
        };
      })
    );

    return {
      summary: {
        linkedPlayers: players.length,
        activeGamersNow: players.filter((p) => p.activeGames.length > 0).length,
        activeVcNow: players.filter((p) => Boolean(p.activeVc)).length,
        totalGameSeconds,
        totalVcSeconds: mostVc.totalSeconds,
        totalMessages,
      },
      players,
      topGamers,
      topGames,
      topMessagers,
      mostVc,
    };
  }

  return {
    linkUser,
    unlinkUser,
    ensureGuildLink,
    isUserLinkedInGuild,
    getLinkedUser,
    listLinkedUsers,
    upsertKnownGuild,
    deleteKnownGuild,
    listKnownGuilds,
    isUserLinked,
    syncUserGames,
    switchVcSession,
    flushAllActiveSessions,
    incrementMessageCount,
    getUserMessageStats,
    getCurrentActivitySnapshot,
    getDashboardOverview,
    getTopMessagers,
    getTopMessagesAnalytics,
    getMemberMessageAnalytics,
    getRecentGames,
    getGameRotation,
    getGameRotationAnalytics,
    getHighestHoursGames,
    getServerTopGamers,
    getTopGamersServerStats,
    getServerTopGames,
    getRecentVc,
    getMostVcStats,
    getMostVcServerAnalytics,
    getUserTimelineEvents,
  };
}

module.exports = {
  createStore,
};
