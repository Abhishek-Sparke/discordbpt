/**
 * Creates an async libSQL-backed store for linked users, PC game sessions, VC sessions, and messages.
 * Works identically against local SQLite files, :memory:, and Turso cloud databases.
 */
function createStore(db) {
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

  async function linkUser({
    userId,
    username,
    displayName,
    gamerTag = null,
    avatarUrl = null,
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
    return queryOne(
      `SELECT user_id, username, display_name, gamer_tag, avatar_url, linked_at, is_active
       FROM linked_users
       WHERE user_id = ?`,
      [userId]
    );
  }

  async function unlinkUser(userId, { clearData = false } = {}) {
    return withWriteTx(async (tx) => {
      await run('UPDATE linked_users SET is_active = 0 WHERE user_id = ?', [userId], tx);
      if (clearData) {
        await run('DELETE FROM active_game_sessions WHERE user_id = ?', [userId], tx);
        await run('DELETE FROM game_sessions WHERE user_id = ?', [userId], tx);
        await run('DELETE FROM active_vc_sessions WHERE user_id = ?', [userId], tx);
        await run('DELETE FROM vc_sessions WHERE user_id = ?', [userId], tx);
        await run('DELETE FROM message_counts WHERE user_id = ?', [userId], tx);
      }
    });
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

  async function isUserLinked(userId) {
    return Boolean(await getLinkedUser(userId));
  }

  async function syncUserGames({ guildId, userId, activeGames, now = Date.now() }) {
    return withWriteTx(async (tx) => {
      const existing = await queryAll(
        `SELECT game_name, application_id, started_at
         FROM active_game_sessions
         WHERE guild_id = ? AND user_id = ?`,
        [guildId, userId],
        tx
      );

      const incomingByName = new Map();
      for (const game of activeGames) {
        if (game && game.gameName) {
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
          if (durationSeconds >= 1) {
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
  }

  async function switchVcSession({ guildId, userId, channelId = null, channelName = null, now = Date.now() }) {
    return withWriteTx(async (tx) => {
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
  }

  async function flushAllActiveSessions(now = Date.now()) {
    return withWriteTx(async (tx) => {
      const activeGames = await queryAll(
        'SELECT guild_id, user_id, game_name, application_id, started_at FROM active_game_sessions',
        [],
        tx
      );
      for (const row of activeGames) {
        const durationSeconds = Math.max(0, Math.floor((now - Number(row.started_at)) / 1000));
        if (durationSeconds >= 1) {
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
  }

  async function incrementMessageCount({ guildId, userId, now = Date.now() }) {
    await run(
      `INSERT INTO message_counts (guild_id, user_id, message_count, last_message_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(guild_id, user_id) DO UPDATE SET
         message_count = message_counts.message_count + 1,
         last_message_at = excluded.last_message_at`,
      [guildId, userId, now]
    );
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
    return guildId
      ? queryAll(
          'SELECT game_name, application_id, started_at FROM active_game_sessions WHERE guild_id = ? AND user_id = ?',
          [guildId, userId]
        )
      : queryAll(
          'SELECT game_name, application_id, MIN(started_at) AS started_at FROM active_game_sessions WHERE user_id = ? GROUP BY game_name',
          [userId]
        );
  }

  async function getActiveVcRows(guildId, userId) {
    if (guildId) {
      const row = await queryOne(
        'SELECT channel_id, channel_name, started_at FROM active_vc_sessions WHERE guild_id = ? AND user_id = ?',
        [guildId, userId]
      );
      return row ? [row] : [];
    }
    return queryAll(
      'SELECT channel_id, channel_name, started_at FROM active_vc_sessions WHERE user_id = ? ORDER BY started_at DESC',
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
    const rows = guildId
      ? await queryAll(
          `SELECT mc.user_id, mc.message_count, mc.last_message_at,
                  lu.username, lu.display_name
           FROM message_counts mc
           INNER JOIN linked_users lu ON lu.user_id = mc.user_id AND lu.is_active = 1
           WHERE mc.guild_id = ?
           ORDER BY mc.message_count DESC, mc.last_message_at DESC
           LIMIT ?`,
          [guildId, limit]
        )
      : await queryAll(
          `SELECT mc.user_id, SUM(mc.message_count) AS message_count, MAX(mc.last_message_at) AS last_message_at,
                  lu.username, lu.display_name
           FROM message_counts mc
           INNER JOIN linked_users lu ON lu.user_id = mc.user_id AND lu.is_active = 1
           GROUP BY mc.user_id
           ORDER BY message_count DESC, last_message_at DESC
           LIMIT ?`,
          [limit]
        );
    return rows.map((r) => ({
      ...r,
      message_count: Number(r.message_count),
      last_message_at: Number(r.last_message_at),
    }));
  }

  async function getRecentGames(guildId, userId, { limit = 10, now = Date.now() } = {}) {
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
          playCount: 1,
          isActive,
        });
        return;
      }

      existing.totalSeconds += durationSeconds;
      existing.playCount += 1;
      if (isActive) existing.isActive = true;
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

  async function getGameRotation(guildId, userId, { limit = 10, days = 30, now = Date.now() } = {}) {
    const cutoff = days > 0 ? now - days * 24 * 60 * 60 * 1000 : 0;
    const [completed, active] = await Promise.all([
      guildId
        ? queryAll(
            'SELECT game_name, started_at, ended_at, duration_seconds FROM game_sessions WHERE guild_id = ? AND user_id = ? AND ended_at >= ?',
            [guildId, userId, cutoff]
          )
        : queryAll(
            'SELECT game_name, started_at, ended_at, duration_seconds FROM game_sessions WHERE user_id = ? AND ended_at >= ?',
            [userId, cutoff]
          ),
      getActiveGameRows(guildId, userId),
    ]);

    const byGame = new Map();
    const accumulate = (gameName, durationSeconds, lastPlayedAt, isActive) => {
      const current = byGame.get(gameName) || {
        gameName,
        playCount: 0,
        totalSeconds: 0,
        lastPlayedAt: 0,
        isActive: false,
      };
      current.playCount += 1;
      current.totalSeconds += durationSeconds;
      current.lastPlayedAt = Math.max(current.lastPlayedAt, lastPlayedAt);
      if (isActive) current.isActive = true;
      byGame.set(gameName, current);
    };

    for (const row of completed) {
      accumulate(row.game_name, Number(row.duration_seconds), Number(row.ended_at), false);
    }
    for (const row of active) {
      const durationSeconds = Math.max(0, Math.floor((now - Number(row.started_at)) / 1000));
      accumulate(row.game_name, durationSeconds, now, true);
    }

    return Array.from(byGame.values())
      .sort((a, b) => b.playCount - a.playCount || b.totalSeconds - a.totalSeconds)
      .slice(0, limit);
  }

  async function getHighestHoursGames(guildId, userId, { limit = 10, now = Date.now() } = {}) {
    const [completed, active] = await Promise.all([
      guildId
        ? queryAll(
            'SELECT game_name, duration_seconds FROM game_sessions WHERE guild_id = ? AND user_id = ?',
            [guildId, userId]
          )
        : queryAll('SELECT game_name, duration_seconds FROM game_sessions WHERE user_id = ?', [userId]),
      getActiveGameRows(guildId, userId),
    ]);

    const byGame = new Map();
    const accumulate = (gameName, durationSeconds, isActive) => {
      const current = byGame.get(gameName) || {
        gameName,
        playCount: 0,
        totalSeconds: 0,
        isActive: false,
      };
      current.playCount += 1;
      current.totalSeconds += durationSeconds;
      if (isActive) current.isActive = true;
      byGame.set(gameName, current);
    };

    for (const row of completed) {
      accumulate(row.game_name, Number(row.duration_seconds), false);
    }
    for (const row of active) {
      const durationSeconds = Math.max(0, Math.floor((now - Number(row.started_at)) / 1000));
      accumulate(row.game_name, durationSeconds, true);
    }

    return Array.from(byGame.values())
      .sort((a, b) => b.totalSeconds - a.totalSeconds || b.playCount - a.playCount)
      .slice(0, limit);
  }

  async function getServerTopGamers(guildId, { limit = 10, now = Date.now() } = {}) {
    const [completed, active] = await Promise.all([
      guildId
        ? queryAll(
            `SELECT gs.user_id, gs.game_name, gs.duration_seconds, lu.username, lu.display_name
             FROM game_sessions gs
             INNER JOIN linked_users lu ON lu.user_id = gs.user_id AND lu.is_active = 1
             WHERE gs.guild_id = ?`,
            [guildId]
          )
        : queryAll(
            `SELECT gs.user_id, gs.game_name, gs.duration_seconds, lu.username, lu.display_name
             FROM game_sessions gs
             INNER JOIN linked_users lu ON lu.user_id = gs.user_id AND lu.is_active = 1`
          ),
      guildId
        ? queryAll(
            `SELECT ags.user_id, ags.game_name, ags.started_at, lu.username, lu.display_name
             FROM active_game_sessions ags
             INNER JOIN linked_users lu ON lu.user_id = ags.user_id AND lu.is_active = 1
             WHERE ags.guild_id = ?`,
            [guildId]
          )
        : queryAll(
            `SELECT ags.user_id, ags.game_name, ags.started_at, lu.username, lu.display_name
             FROM active_game_sessions ags
             INNER JOIN linked_users lu ON lu.user_id = ags.user_id AND lu.is_active = 1`
          ),
    ]);

    const byUser = new Map();
    const add = (userId, username, displayName, seconds) => {
      const current = byUser.get(userId) || {
        userId,
        username,
        displayName,
        totalSeconds: 0,
      };
      current.totalSeconds += seconds;
      byUser.set(userId, current);
    };

    for (const row of completed) {
      add(row.user_id, row.username, row.display_name, Number(row.duration_seconds));
    }
    for (const row of active) {
      add(
        row.user_id,
        row.username,
        row.display_name,
        Math.max(0, Math.floor((now - Number(row.started_at)) / 1000))
      );
    }

    return Array.from(byUser.values())
      .sort((a, b) => b.totalSeconds - a.totalSeconds)
      .slice(0, limit);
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

  async function getRecentVc(guildId, userId, { limit = 10, now = Date.now() } = {}) {
    const [activeRows, completedRows] = await Promise.all([
      getActiveVcRows(guildId, userId),
      guildId
        ? queryAll(
            'SELECT channel_id, channel_name, started_at, ended_at, duration_seconds FROM vc_sessions WHERE guild_id = ? AND user_id = ? ORDER BY started_at DESC',
            [guildId, userId]
          )
        : queryAll(
            'SELECT channel_id, channel_name, started_at, ended_at, duration_seconds FROM vc_sessions WHERE user_id = ? ORDER BY started_at DESC',
            [userId]
          ),
    ]);

    const byChannel = new Map();
    const seenBuckets = new Set();

    const mergeVc = (channelId, channelName, startedAt, endedAt, durationSeconds, isActive) => {
      if (!guildId) {
        const bucket = `${channelId}:${Math.floor(startedAt / 5000)}`;
        if (seenBuckets.has(bucket)) return;
        seenBuckets.add(bucket);
      }

      const existing = byChannel.get(channelId);
      if (!existing) {
        byChannel.set(channelId, {
          channelId,
          channelName,
          startedAt,
          endedAt,
          durationSeconds,
          totalSeconds: durationSeconds,
          visitCount: 1,
          isActive,
        });
        return;
      }

      existing.totalSeconds += durationSeconds;
      existing.visitCount += 1;
      if (isActive) existing.isActive = true;
      if (startedAt > existing.startedAt) {
        existing.startedAt = startedAt;
        existing.endedAt = endedAt;
        existing.durationSeconds = durationSeconds;
        existing.channelName = channelName;
      }
    };

    for (const row of activeRows) {
      const startedAt = Number(row.started_at);
      mergeVc(
        row.channel_id,
        row.channel_name,
        startedAt,
        now,
        Math.max(0, Math.floor((now - startedAt) / 1000)),
        true
      );
    }

    for (const row of completedRows) {
      mergeVc(
        row.channel_id,
        row.channel_name,
        Number(row.started_at),
        Number(row.ended_at),
        Number(row.duration_seconds),
        false
      );
    }

    return Array.from(byChannel.values())
      .sort((a, b) => Number(b.isActive) - Number(a.isActive) || b.endedAt - a.endedAt || b.startedAt - a.startedAt)
      .slice(0, limit);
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

  async function getDashboardOverview({ guildId = null, now = Date.now() } = {}) {
    const [users, topGamers, topGames, topMessagers, mostVc] = await Promise.all([
      listLinkedUsers(),
      getServerTopGamers(guildId, { limit: 10, now }),
      getServerTopGames(guildId, { limit: 10, now }),
      getTopMessagers(guildId, { limit: 10 }),
      getMostVcStats(guildId, null, { limit: 6, now }),
    ]);

    const totalGameSeconds = topGames.reduce((sum, g) => sum + g.totalSeconds, 0);
    const totalMessages = topMessagers.reduce((sum, u) => sum + u.message_count, 0);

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
    getRecentGames,
    getGameRotation,
    getHighestHoursGames,
    getServerTopGamers,
    getServerTopGames,
    getRecentVc,
    getMostVcStats,
  };
}

module.exports = {
  createStore,
};
