const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ActivityType } = require('discord.js');
const { extractPcGames } = require('../trackers/pcGameDetector');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const ACTIVITY_LABELS = {
  [ActivityType.Streaming]: 'Streaming',
  [ActivityType.Listening]: 'Listening',
  [ActivityType.Watching]: 'Watching',
  [ActivityType.Competing]: 'Competing',
};

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendRedirect(res, location) {
  res.writeHead(302, { Location: location });
  res.end();
}

function getLiveDiscordState(client, userId, guildId = null) {
  if (!client || !client.guilds) return null;

  const guilds = guildId
    ? [client.guilds.cache.get(guildId)].filter(Boolean)
    : Array.from(client.guilds.cache.values());

  let chosenMember = null;
  for (const guild of guilds) {
    const member = guild.members.cache.get(userId);
    if (!member) continue;
    if (member.presence || member.voice?.channel) {
      chosenMember = member;
      break;
    }
    if (!chosenMember) chosenMember = member;
  }

  if (!chosenMember) return null;

  const presence = chosenMember.presence;
  const activities = Array.isArray(presence?.activities) ? presence.activities : [];
  const custom = activities.find((a) => a.type === ActivityType.Custom);
  const customStatus = custom
    ? [custom.emoji?.name, custom.state].filter(Boolean).join(' ').trim()
    : null;

  const platforms = [];
  if (presence?.clientStatus?.desktop) platforms.push('PC');
  if (presence?.clientStatus?.mobile) platforms.push('Mobile');
  if (presence?.clientStatus?.web) platforms.push('Web');

  const otherActivities = activities
    .filter((a) => ACTIVITY_LABELS[a.type])
    .map((a) => ({
      type: ACTIVITY_LABELS[a.type],
      name: a.name,
      details: a.details || null,
      state: a.state || null,
    }));

  const pcGamesLive = extractPcGames(presence);

  return {
    avatarUrl: chosenMember.user.displayAvatarURL({ size: 128 }),
    presenceStatus: presence?.status || 'offline',
    platforms,
    customStatus,
    pcGamesLive,
    otherActivities,
    voiceChannel:
      chosenMember.voice?.channel &&
      chosenMember.voice.channel.id !== chosenMember.guild.afkChannelId
        ? {
            id: chosenMember.voice.channel.id,
            name: chosenMember.voice.channel.name,
            muted: Boolean(chosenMember.voice.selfMute || chosenMember.voice.serverMute),
            deafened: Boolean(chosenMember.voice.selfDeaf || chosenMember.voice.serverDeaf),
            streaming: Boolean(chosenMember.voice.streaming),
            camera: Boolean(chosenMember.voice.selfVideo),
          }
        : null,
  };
}

function buildBotInviteUrl(clientId) {
  if (!clientId) return null;
  const params = new URLSearchParams({
    client_id: clientId,
    permissions: '274877975552',
    scope: 'bot applications.commands',
  });
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

/**
 * Creates the HTTP request handler for the Monitor web dashboard & JSON API.
 */
function createWebHandler({
  store,
  config,
  client = null,
  publicDir = path.resolve(__dirname, '../../public'),
}) {
  function signOauthState() {
    const issuedAt = Date.now().toString(36);
    const nonce = crypto.randomBytes(8).toString('hex');
    const payload = `${issuedAt}.${nonce}`;
    const sig = crypto
      .createHmac('sha256', config.clientSecret || 'dev-secret')
      .update(payload)
      .digest('hex');
    return `${payload}.${sig}`;
  }

  function verifyOauthState(state) {
    if (!state || typeof state !== 'string') return false;
    const parts = state.split('.');
    if (parts.length !== 3) return false;
    const [issuedAtStr, nonce, sig] = parts;
    const issuedAt = Number.parseInt(issuedAtStr, 36);
    if (!Number.isFinite(issuedAt) || Date.now() - issuedAt > 10 * 60 * 1000) return false;
    const expected = crypto
      .createHmac('sha256', config.clientSecret || 'dev-secret')
      .update(`${issuedAtStr}.${nonce}`)
      .digest('hex');
    if (sig.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  }

  function buildFallbackLiveState(player) {
    const isActive =
      (player.activeGames && player.activeGames.length > 0) || Boolean(player.activeVc);
    return {
      avatarUrl: player.avatarUrl || null,
      presenceStatus: isActive ? 'online' : 'offline',
      platforms: [],
      customStatus: null,
      pcGamesLive: [],
      otherActivities: [],
      voiceChannel: null,
    };
  }

  return async function handleRequest(req, res) {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = reqUrl.pathname;

      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }

      if (pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          botReady: Boolean(client && client.isReady && client.isReady()),
          botTag: client?.user?.tag || null,
          cloudDb: Boolean(config.tursoUrl),
        });
        return;
      }

      if (pathname === '/api/overview') {
        const guildIdParam = (reqUrl.searchParams.get('guildId') || '').trim() || null;
        const overview = await store.getDashboardOverview({ guildId: guildIdParam });
        const oauthEnabled = Boolean(config.clientId && config.clientSecret && config.oauthRedirectUri);

        const guilds = client?.guilds?.cache
          ? Array.from(client.guilds.cache.values()).map((g) => ({
              id: g.id,
              name: g.name,
              memberCount: g.memberCount,
            }))
          : [];

        const enrichedPlayers = overview.players.map((player) => ({
          ...player,
          live: getLiveDiscordState(client, player.userId, guildIdParam) || buildFallbackLiveState(player),
        }));

        sendJson(res, 200, {
          bot: {
            tag: client?.user?.tag || 'Monitor',
            avatarUrl: client?.user?.displayAvatarURL?.({ size: 128 }) || null,
            ready: Boolean(client && client.isReady && client.isReady()),
            cloudMode: Boolean(config.tursoUrl && !client),
            inviteUrl: buildBotInviteUrl(config.clientId),
            oauthEnabled,
            oauthLoginUrl: oauthEnabled ? '/auth/login' : null,
            guilds,
          },
          ...overview,
          players: enrichedPlayers,
        });
        return;
      }

      if (pathname.startsWith('/api/player/')) {
        const userId = decodeURIComponent(pathname.slice('/api/player/'.length)).trim();
        if (!userId) {
          sendJson(res, 400, { error: 'Missing userId' });
          return;
        }

        const linkedUser = await store.getLinkedUser(userId);
        if (!linkedUser) {
          sendJson(res, 404, { error: 'Linked player not found' });
          return;
        }

        const guildIdParam = (reqUrl.searchParams.get('guildId') || '').trim() || null;
        const parsedDays = Number.parseInt(reqUrl.searchParams.get('days') || '30', 10);
        const days = Number.isFinite(parsedDays) && parsedDays >= 0 ? parsedDays : 30;

        const [snapshot, recentGames, rotation, highestHours, recentVc, mostVc, messageStats] =
          await Promise.all([
            store.getCurrentActivitySnapshot(guildIdParam, userId),
            store.getRecentGames(guildIdParam, userId, { limit: 15 }),
            store.getGameRotation(guildIdParam, userId, { limit: 15, days }),
            store.getHighestHoursGames(guildIdParam, userId, { limit: 15 }),
            store.getRecentVc(guildIdParam, userId, { limit: 15 }),
            store.getMostVcStats(guildIdParam, userId, { limit: 8 }),
            store.getUserMessageStats(guildIdParam, userId),
          ]);

        const live =
          getLiveDiscordState(client, userId, guildIdParam) ||
          buildFallbackLiveState({
            avatarUrl: linkedUser.avatar_url || null,
            activeGames: snapshot.activeGames,
            activeVc: snapshot.activeVc,
          });

        sendJson(res, 200, {
          user: {
            userId: linkedUser.user_id,
            username: linkedUser.username,
            displayName: linkedUser.display_name,
            gamerTag: linkedUser.gamer_tag,
            avatarUrl: linkedUser.avatar_url || null,
            linkedAt: Number(linkedUser.linked_at),
            live,
          },
          snapshot,
          recentGames,
          rotation,
          highestHours,
          recentVc,
          mostVc,
          messageStats,
        });
        return;
      }

      if (pathname === '/auth/login') {
        if (!config.clientId || !config.clientSecret || !config.oauthRedirectUri) {
          sendJson(res, 501, {
            error: 'Discord OAuth2 is not configured. Set CLIENT_SECRET and OAUTH_REDIRECT_URI in .env.',
          });
          return;
        }

        const state = signOauthState();
        const params = new URLSearchParams({
          client_id: config.clientId,
          response_type: 'code',
          redirect_uri: config.oauthRedirectUri,
          scope: 'identify',
          state,
        });
        sendRedirect(res, `https://discord.com/oauth2/authorize?${params.toString()}`);
        return;
      }

      if (pathname === '/auth/callback') {
        if (!config.clientId || !config.clientSecret || !config.oauthRedirectUri) {
          sendJson(res, 501, { error: 'Discord OAuth2 is not configured.' });
          return;
        }

        const code = reqUrl.searchParams.get('code');
        const state = reqUrl.searchParams.get('state');
        if (!code || !verifyOauthState(state)) {
          sendJson(res, 400, { error: 'Invalid or expired OAuth2 state.' });
          return;
        }

        const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: config.clientId,
            client_secret: config.clientSecret,
            grant_type: 'authorization_code',
            code,
            redirect_uri: config.oauthRedirectUri,
          }),
        });
        if (!tokenRes.ok) {
          sendJson(res, 502, { error: 'Failed to exchange Discord OAuth2 code.' });
          return;
        }

        const tokenData = await tokenRes.json();
        const userRes = await fetch('https://discord.com/api/users/@me', {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        });
        if (!userRes.ok) {
          sendJson(res, 502, { error: 'Failed to fetch Discord user profile.' });
          return;
        }

        const discordUser = await userRes.json();
        const avatarUrl = discordUser.avatar
          ? `https://cdn.discordapp.com/avatars/${discordUser.id}/${discordUser.avatar}.png?size=128`
          : null;

        await store.linkUser({
          userId: discordUser.id,
          username: discordUser.username,
          displayName: discordUser.global_name || discordUser.username,
          avatarUrl,
        });

        sendRedirect(res, `/?linked=${encodeURIComponent(discordUser.id)}`);
        return;
      }

      // Serve static files safely from publicDir (SPA routes / and /dashboard serve index.html)
      const relativePath =
        pathname === '/' || pathname === '/dashboard' || pathname === '/dashboard/'
          ? 'index.html'
          : pathname.replace(/^\/+/, '');
      const resolvedPath = path.resolve(publicDir, relativePath);
      const resolvedPublicRoot = path.resolve(publicDir);
      if (
        !resolvedPath.startsWith(resolvedPublicRoot + path.sep) &&
        resolvedPath !== resolvedPublicRoot
      ) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }

      if (!fs.existsSync(resolvedPath) || fs.statSync(resolvedPath).isDirectory()) {
        sendJson(res, 404, { error: 'Not found' });
        return;
      }

      const ext = path.extname(resolvedPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      });
      fs.createReadStream(resolvedPath).pipe(res);
    } catch (err) {
      console.error('Web server request error:', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal server error' });
      }
    }
  };
}

/**
 * Starts the HTTP dashboard server on the configured port.
 */
function startWebServer({ store, config, client = null, port = config.webPort, host = '127.0.0.1' }) {
  const handler = createWebHandler({ store, config, client });
  const server = http.createServer(handler);

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const address = server.address();
      resolve({
        server,
        port: typeof address === 'object' && address ? address.port : port,
        close: () =>
          new Promise((resClose) => {
            server.close(() => resClose());
          }),
      });
    });
  });
}

module.exports = {
  createWebHandler,
  startWebServer,
};
