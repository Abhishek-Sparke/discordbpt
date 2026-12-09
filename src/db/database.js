const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS linked_users (
    user_id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    gamer_tag TEXT,
    avatar_url TEXT,
    linked_at INTEGER NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS active_game_sessions (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    game_name TEXT NOT NULL,
    application_id TEXT,
    started_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id, game_name)
  )`,
  `CREATE TABLE IF NOT EXISTS game_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    game_name TEXT NOT NULL,
    application_id TEXT,
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    duration_seconds INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_game_sessions_user
    ON game_sessions (guild_id, user_id, started_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_game_sessions_game
    ON game_sessions (guild_id, game_name)`,
  `CREATE TABLE IF NOT EXISTS active_vc_sessions (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    channel_name TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS vc_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    channel_name TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    duration_seconds INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_vc_sessions_user
    ON vc_sessions (guild_id, user_id, started_at DESC)`,
  `CREATE TABLE IF NOT EXISTS message_counts (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    message_count INTEGER NOT NULL DEFAULT 0,
    last_message_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS guild_message_settings (
    guild_id TEXT PRIMARY KEY,
    platform TEXT NOT NULL DEFAULT 'discord',
    tracking_enabled INTEGER NOT NULL DEFAULT 1,
    webhooks_enabled INTEGER NOT NULL DEFAULT 0,
    xp_enabled INTEGER NOT NULL DEFAULT 1,
    xp_cooldown_seconds INTEGER NOT NULL DEFAULT 60,
    xp_min INTEGER NOT NULL DEFAULT 15,
    xp_max INTEGER NOT NULL DEFAULT 25,
    level_up_channel_id TEXT,
    announcements_enabled INTEGER NOT NULL DEFAULT 1,
    tracking_started_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS server_xp (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT 'discord',
    username TEXT,
    display_name TEXT,
    avatar_url TEXT,
    total_xp INTEGER NOT NULL DEFAULT 0,
    current_level INTEGER NOT NULL DEFAULT 0,
    last_xp_awarded_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_server_xp_leaderboard
    ON server_xp (guild_id, total_xp DESC, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_server_xp_platform_guild
    ON server_xp (platform, guild_id, total_xp DESC, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS server_message_stats (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    username TEXT,
    display_name TEXT,
    avatar_url TEXT,
    message_count INTEGER NOT NULL DEFAULT 0,
    daily_count INTEGER NOT NULL DEFAULT 0,
    weekly_count INTEGER NOT NULL DEFAULT 0,
    monthly_count INTEGER NOT NULL DEFAULT 0,
    daily_key TEXT,
    weekly_key TEXT,
    monthly_key TEXT,
    total_xp INTEGER NOT NULL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 0,
    last_xp_at INTEGER,
    last_message_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_server_message_stats_rank
    ON server_message_stats (guild_id, message_count DESC, last_message_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_server_message_stats_daily
    ON server_message_stats (guild_id, daily_key, daily_count DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_server_message_stats_weekly
    ON server_message_stats (guild_id, weekly_key, weekly_count DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_server_message_stats_monthly
    ON server_message_stats (guild_id, monthly_key, monthly_count DESC)`,
  `CREATE TABLE IF NOT EXISTS known_guilds (
    guild_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    icon_url TEXT,
    member_count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS guild_links (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    linked_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS message_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    channel_name TEXT NOT NULL,
    message_id TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_game_sessions_guild_ended
    ON game_sessions (guild_id, ended_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_vc_sessions_guild_ended
    ON vc_sessions (guild_id, ended_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_vc_sessions_guild_channel
    ON vc_sessions (guild_id, channel_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_message_events_msg_id
    ON message_events (guild_id, message_id) WHERE message_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_message_events_guild_time
    ON message_events (guild_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_message_events_guild_user
    ON message_events (guild_id, user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_message_events_guild_channel
    ON message_events (guild_id, channel_id, created_at DESC)`,
];

/**
 * Opens a libSQL database (Turso cloud when tursoUrl is set, otherwise local SQLite file or :memory:).
 */
async function openDatabase(targetOrConfig) {
  let url;
  let authToken;
  let isLocalFile = false;

  if (typeof targetOrConfig === 'string') {
    if (targetOrConfig === ':memory:') {
      url = ':memory:';
    } else {
      fs.mkdirSync(path.dirname(targetOrConfig), { recursive: true });
      url = pathToFileURL(targetOrConfig).href;
      isLocalFile = true;
    }
  } else {
    const { dbPath, tursoUrl, tursoAuthToken } = targetOrConfig || {};
    if (tursoUrl) {
      url = tursoUrl;
      authToken = tursoAuthToken || undefined;
    } else if (!dbPath || dbPath === ':memory:') {
      url = ':memory:';
    } else {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      url = pathToFileURL(dbPath).href;
      isLocalFile = true;
    }
  }

  const isRemoteUrl = /^(libsql|https?|wss?):\/\//i.test(url);
  const { createClient } = isRemoteUrl
    ? require('@libsql/client/web')
    : require('@libsql/client');

  const db = createClient(authToken ? { url, authToken } : { url });

  if (isLocalFile) {
    await db.execute('PRAGMA journal_mode = WAL');
  }

  for (const sql of SCHEMA_STATEMENTS) {
    await db.execute(sql);
  }

  // Idempotent column migrations for existing databases.
  const columnMigrations = [
    'ALTER TABLE linked_users ADD COLUMN avatar_url TEXT',
    'ALTER TABLE guild_message_settings ADD COLUMN xp_min INTEGER NOT NULL DEFAULT 15',
    'ALTER TABLE guild_message_settings ADD COLUMN xp_max INTEGER NOT NULL DEFAULT 25',
    'ALTER TABLE guild_message_settings ADD COLUMN level_up_channel_id TEXT',
    'ALTER TABLE guild_message_settings ADD COLUMN announcements_enabled INTEGER NOT NULL DEFAULT 1',
  ];
  for (const alterSql of columnMigrations) {
    try {
      await db.execute(alterSql);
    } catch (err) {
      if (!String(err.message || '').toLowerCase().includes('duplicate column')) {
        throw err;
      }
    }
  }

  // Safe migration: backfill any legacy message_counts into server_message_stats
  // without fabricating XP/levels or removing legacy rows.
  await db.execute(
    `INSERT OR IGNORE INTO server_message_stats (
      guild_id, user_id, username, display_name, avatar_url,
      message_count, daily_count, weekly_count, monthly_count,
      total_xp, level, last_xp_at, last_message_at, updated_at
    )
    SELECT
      mc.guild_id,
      mc.user_id,
      lu.username,
      lu.display_name,
      lu.avatar_url,
      mc.message_count,
      0, 0, 0,
      0, 0, NULL,
      mc.last_message_at,
      mc.last_message_at
    FROM message_counts mc
    LEFT JOIN linked_users lu ON lu.user_id = mc.user_id
    WHERE mc.guild_id IS NOT NULL AND mc.guild_id != 'DM'`
  );

  // Safe migration: backfill existing earned XP from server_message_stats into server_xp
  // without fabricating XP from message counts or losing existing records.
  await db.execute(
    `INSERT OR IGNORE INTO server_xp (
      guild_id, user_id, platform, username, display_name, avatar_url,
      total_xp, current_level, last_xp_awarded_at, created_at, updated_at
    )
    SELECT
      sms.guild_id,
      sms.user_id,
      'discord',
      sms.username,
      sms.display_name,
      sms.avatar_url,
      sms.total_xp,
      sms.level,
      sms.last_xp_at,
      sms.updated_at,
      sms.updated_at
    FROM server_message_stats sms
    WHERE sms.guild_id IS NOT NULL AND sms.guild_id != 'DM' AND sms.total_xp > 0`
  );

  return db;
}

module.exports = {
  openDatabase,
};
