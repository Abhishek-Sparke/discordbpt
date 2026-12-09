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

  // Idempotent migration for existing databases created before avatar_url was added.
  try {
    await db.execute('ALTER TABLE linked_users ADD COLUMN avatar_url TEXT');
  } catch (err) {
    if (!String(err.message || '').toLowerCase().includes('duplicate column')) {
      throw err;
    }
  }

  return db;
}

module.exports = {
  openDatabase,
};
