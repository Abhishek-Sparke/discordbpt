const path = require('node:path');
require('dotenv').config();

/**
 * Loads and returns application configuration from environment variables.
 */
function getConfig() {
  const parsedPort = Number.parseInt(process.env.WEB_PORT || process.env.PORT || '3000', 10);
  const parsedCooldown = Number.parseInt(process.env.MESSAGE_XP_COOLDOWN_SEC || '60', 10);
  const parsedXpMin = Number.parseInt(process.env.MESSAGE_XP_MIN || '15', 10);
  const parsedXpMax = Number.parseInt(process.env.MESSAGE_XP_MAX || '25', 10);
  const xpEnabledRaw = (process.env.MESSAGE_XP_ENABLED || 'true').trim().toLowerCase();
  const webhookRaw = (process.env.COUNT_WEBHOOK_MESSAGES || 'false').trim().toLowerCase();
  const oauthRedirectUri = (process.env.OAUTH_REDIRECT_URI || '').trim();
  let webPublicUrl = (process.env.WEB_PUBLIC_URL || '').trim();
  if (!webPublicUrl && oauthRedirectUri) {
    try {
      const parsed = new URL(oauthRedirectUri);
      if (!/localhost|127\.0\.0\.1/i.test(parsed.hostname)) {
        webPublicUrl = parsed.origin;
      }
    } catch {
      // Ignore malformed redirect URI
    }
  }
  const safeMin = Number.isFinite(parsedXpMin) && parsedXpMin >= 0 ? parsedXpMin : 15;
  const safeMax = Number.isFinite(parsedXpMax) && parsedXpMax >= safeMin ? parsedXpMax : Math.max(safeMin, 25);
  return {
    token: (process.env.DISCORD_TOKEN || '').trim(),
    clientId: (process.env.CLIENT_ID || '').trim(),
    clientSecret: (process.env.CLIENT_SECRET || '').trim(),
    oauthRedirectUri,
    webPublicUrl,
    guildId: (process.env.GUILD_ID || '').trim(),
    dbPath: path.resolve(process.cwd(), process.env.DB_PATH || './data/bot.db'),
    tursoUrl: (process.env.TURSO_DATABASE_URL || '').trim(),
    tursoAuthToken: (process.env.TURSO_AUTH_TOKEN || '').trim(),
    webPort: Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3000,
    messageXpEnabled: xpEnabledRaw !== 'false' && xpEnabledRaw !== '0' && xpEnabledRaw !== 'no',
    messageXpCooldownSeconds: Number.isFinite(parsedCooldown) && parsedCooldown >= 0 ? parsedCooldown : 60,
    messageXpMin: safeMin,
    messageXpMax: safeMax,
    countWebhookMessages: webhookRaw === 'true' || webhookRaw === '1' || webhookRaw === 'yes',
  };
}

/**
 * Validates required Discord credentials before connecting or registering commands.
 */
function assertConfig(config, { requireToken = true, requireClientId = true } = {}) {
  const missing = [];
  if (requireToken && !config.token) {
    missing.push('DISCORD_TOKEN');
  }
  if (requireClientId && !config.clientId) {
    missing.push('CLIENT_ID');
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}. Copy .env.example to .env and fill in your credentials.`
    );
  }
}

module.exports = {
  getConfig,
  assertConfig,
};
