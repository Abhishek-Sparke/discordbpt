const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ActivityType } = require('discord.js');
const { extractPcGames } = require('../trackers/pcGameDetector');

const SESSION_COOKIE_NAME = 'monitor_session';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const ACTIVITY_LABELS = {
  [ActivityType.Streaming]: 'Streaming',
  [ActivityType.Listening]: 'Listening',
  [ActivityType.Watching]: 'Watching',
  [ActivityType.Competing]: 'Competing',
};

function sendJson(res, statusCode, data, method = 'GET') {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(method === 'HEAD' ? undefined : body);
}

function sendRedirect(res, location, extraHeaders = {}) {
  res.writeHead(302, { Location: location, ...extraHeaders });
  res.end();
}

function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const result = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

function resolveRedirectUri(req, config) {
  if (config.oauthRedirectUri) return config.oauthRedirectUri;
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = String(
    req.headers['x-forwarded-host'] || req.headers.host || `localhost:${config.webPort || 3000}`
  )
    .split(',')[0]
    .trim();
  return `${proto}://${host}/auth/callback`;
}

function buildBotInviteUrl(clientId, guildId = null) {
  if (!clientId) return null;
  const params = new URLSearchParams({
    client_id: clientId,
    permissions: '274877975552',
    scope: 'bot applications.commands',
  });
  if (guildId) {
    params.set('guild_id', guildId);
    params.set('disable_guild_select', 'false');
  }
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

function hasManagePermission(guild) {
  if (guild.owner) return true;
  try {
    const perms = BigInt(guild.permissions || '0');
    const MANAGE_GUILD = 0x20n;
    const ADMINISTRATOR = 0x8n;
    return (perms & MANAGE_GUILD) !== 0n || (perms & ADMINISTRATOR) !== 0n;
  } catch {
    return false;
  }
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

/**
 * Creates the HTTP request handler for the Monitor web dashboard & JSON API.
 */
function createWebHandler({
  store,
  config,
  client = null,
  publicDir = path.resolve(__dirname, '../../public'),
}) {
  const hmacSecret = config.clientSecret || config.token || 'dev-monitor-secret';

  function signToken(payloadObj) {
    const body = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', hmacSecret).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  function verifyToken(token) {
    if (!token || typeof token !== 'string') return null;
    const dot = token.indexOf('.');
    if (dot <= 0) return null;
    const body = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expected = crypto.createHmac('sha256', hmacSecret).update(body).digest('base64url');
    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    try {
      const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      if (parsed.exp && Date.now() > parsed.exp) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function readSession(req) {
    const cookies = parseCookies(req);
    return verifyToken(cookies[SESSION_COOKIE_NAME]);
  }

  function buildSessionCookie(req, value, maxAge = SESSION_TTL_SECONDS) {
    const isHttps = String(req.headers['x-forwarded-proto'] || '').includes('https');
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${maxAge}`,
    ];
    if (isHttps) parts.push('Secure');
    return parts.join('; ');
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

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }

      if (pathname === '/api/health') {
        sendJson(
          res,
          200,
          {
            ok: true,
            botReady: Boolean(client && client.isReady && client.isReady()),
            botTag: client?.user?.tag || null,
            cloudDb: Boolean(config.tursoUrl),
          },
          req.method
        );
        return;
      }

      if (pathname === '/api/overview') {
        const session = readSession(req);
        const loggedIn = Boolean(session?.user);
        const guildIdParam = loggedIn
          ? (reqUrl.searchParams.get('guildId') || '').trim() || null
          : null;

        const [overview, knownGuilds] = await Promise.all([
          store.getDashboardOverview({ guildId: guildIdParam }),
          loggedIn ? store.listKnownGuilds() : Promise.resolve([]),
        ]);

        const oauthConfigured = Boolean(config.clientId && config.clientSecret);
        const allInstalledGuilds = loggedIn
          ? client?.guilds?.cache
            ? Array.from(client.guilds.cache.values()).map((g) => ({
                id: g.id,
                name: g.name,
                iconUrl: g.iconURL({ size: 128 }) || null,
                memberCount: g.memberCount,
              }))
            : knownGuilds
          : [];

        const userGuildIds = new Set(session?.guildIds || []);
        const visibleGuilds = loggedIn
          ? userGuildIds.size > 0
            ? allInstalledGuilds.filter((g) => userGuildIds.has(g.id))
            : allInstalledGuilds
          : [];

        const installedGuildIds = new Set(allInstalledGuilds.map((g) => g.id));
        const sessionServers = loggedIn
          ? (session?.servers || []).map((g) => ({
              ...g,
              botInstalled: installedGuildIds.has(g.id),
              inviteUrl: buildBotInviteUrl(config.clientId, g.id),
            }))
          : [];

        const enrichedPlayers = loggedIn
          ? overview.players.map((player) => ({
              ...player,
              live:
                getLiveDiscordState(client, player.userId, guildIdParam) ||
                buildFallbackLiveState(player),
            }))
          : [];

        sendJson(res, 200, {
          bot: {
            tag: client?.user?.tag || 'Monitor',
            avatarUrl: client?.user?.displayAvatarURL?.({ size: 128 }) || null,
            ready: Boolean(client && client.isReady && client.isReady()),
            cloudMode: Boolean(config.tursoUrl && !client),
            inviteUrl: buildBotInviteUrl(config.clientId),
            oauthConfigured,
            oauthLoginUrl: '/auth/login',
            guilds: visibleGuilds,
          },
          auth: {
            loggedIn,
            user: session?.user || null,
            servers: sessionServers,
          },
          summary: overview.summary,
          players: enrichedPlayers,
          topGamers: loggedIn ? overview.topGamers : [],
          topGames: loggedIn ? overview.topGames : [],
          topMessagers: loggedIn ? overview.topMessagers : [],
          mostVc: loggedIn
            ? overview.mostVc
            : {
                totalSeconds: overview.summary.totalVcSeconds,
                sessionCount: 0,
                topChannels: [],
                peakHours: [],
                hourBuckets: [],
              },
        });
        return;
      }

      if (pathname === '/api/leaderboard') {
        const session = readSession(req);
        const loggedIn = Boolean(session?.user);
        const knownGuilds = await store.listKnownGuilds();
        const allInstalledGuilds = client?.guilds?.cache
          ? Array.from(client.guilds.cache.values()).map((g) => ({
              id: g.id,
              name: g.name,
              iconUrl: g.iconURL({ size: 128 }) || null,
              memberCount: g.memberCount,
            }))
          : knownGuilds;

        const userGuildIds = new Set(session?.guildIds || []);
        const visibleGuilds = loggedIn
          ? userGuildIds.size > 0
            ? allInstalledGuilds.filter((g) => userGuildIds.has(g.id))
            : allInstalledGuilds
          : [];

        let guildIdParam = (reqUrl.searchParams.get('guildId') || '').trim() || null;
        if (!guildIdParam && visibleGuilds.length > 0) {
          guildIdParam = visibleGuilds[0].id;
        }

        const page = Math.max(1, Number.parseInt(reqUrl.searchParams.get('page') || '1', 10) || 1);
        const rawPageSize = Number.parseInt(reqUrl.searchParams.get('pageSize') || '10', 10) || 10;
        const pageSize = Math.min(50, Math.max(1, rawPageSize));
        const searchQuery = (reqUrl.searchParams.get('q') || '').trim().toLowerCase();

        if (!guildIdParam || guildIdParam === 'DM') {
          sendJson(res, 200, {
            guild: null,
            guilds: visibleGuilds,
            loggedIn,
            summary: { totalMembers: 0, totalXp: 0, topMember: null },
            page: 1,
            totalPages: 1,
            totalItems: 0,
            entries: [],
          });
          return;
        }

        const guildMeta =
          allInstalledGuilds.find((g) => g.id === guildIdParam) ||
          knownGuilds.find((g) => g.id === guildIdParam) || {
            id: guildIdParam,
            name: 'Discord Server',
            iconUrl: null,
            memberCount: 0,
          };

        const lb = await store.getXpLeaderboard(guildIdParam, { platform: 'discord' });
        const filteredEntries = searchQuery
          ? lb.entries.filter(
              (e) =>
                (e.username && e.username.toLowerCase().includes(searchQuery)) ||
                (e.displayName && e.displayName.toLowerCase().includes(searchQuery)) ||
                e.userId.includes(searchQuery)
            )
          : lb.entries;

        const totalItems = filteredEntries.length;
        const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
        const safePage = Math.min(page, totalPages);
        const start = (safePage - 1) * pageSize;

        sendJson(res, 200, {
          guild: guildMeta,
          guilds: visibleGuilds,
          loggedIn,
          summary: lb.summary,
          page: safePage,
          totalPages,
          totalItems,
          entries: filteredEntries.slice(start, start + pageSize),
        });
        return;
      }

      if (pathname.startsWith('/api/player/')) {
        const session = readSession(req);
        if (!session?.user) {
          sendJson(res, 401, { error: 'Login with Discord required' });
          return;
        }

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

        const [snapshot, recentGames, rotation, highestHours, recentVc, mostVc, messageStats, xpStats] =
          await Promise.all([
            store.getCurrentActivitySnapshot(guildIdParam, userId),
            store.getRecentGames(guildIdParam, userId, { limit: 15 }),
            store.getGameRotation(guildIdParam, userId, { limit: 15, days }),
            store.getHighestHoursGames(guildIdParam, userId, { limit: 15 }),
            store.getRecentVc(guildIdParam, userId, { limit: 15 }),
            store.getMostVcStats(guildIdParam, userId, { limit: 8 }),
            store.getUserMessageStats(guildIdParam, userId),
            guildIdParam ? store.getMemberXpStats(guildIdParam, userId) : Promise.resolve(null),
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
          xpStats,
        });
        return;
      }

      if (pathname === '/auth/login') {
        if (!config.clientId || !config.clientSecret) {
          sendRedirect(res, '/?auth_error=oauth_unconfigured');
          return;
        }

        const redirectUri = resolveRedirectUri(req, config);
        const state = signToken({
          nonce: crypto.randomBytes(10).toString('hex'),
          redirectUri,
          exp: Date.now() + 10 * 60 * 1000,
        });

        const params = new URLSearchParams({
          client_id: config.clientId,
          response_type: 'code',
          redirect_uri: redirectUri,
          scope: 'identify guilds',
          state,
        });
        sendRedirect(res, `https://discord.com/oauth2/authorize?${params.toString()}`);
        return;
      }

      if (pathname === '/auth/callback') {
        if (!config.clientId || !config.clientSecret) {
          sendRedirect(res, '/?auth_error=oauth_unconfigured');
          return;
        }

        const code = reqUrl.searchParams.get('code');
        const statePayload = verifyToken(reqUrl.searchParams.get('state'));
        if (!code || !statePayload) {
          sendRedirect(res, '/?auth_error=invalid_state');
          return;
        }

        const redirectUri = statePayload.redirectUri || resolveRedirectUri(req, config);
        const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: config.clientId,
            client_secret: config.clientSecret,
            grant_type: 'authorization_code',
            code,
            redirect_uri: redirectUri,
          }),
        });
        if (!tokenRes.ok) {
          sendRedirect(res, '/?auth_error=token_exchange_failed');
          return;
        }

        const tokenData = await tokenRes.json();
        const authHeaders = { Authorization: `Bearer ${tokenData.access_token}` };
        const [userRes, guildsRes] = await Promise.all([
          fetch('https://discord.com/api/users/@me', { headers: authHeaders }),
          fetch('https://discord.com/api/users/@me/guilds', { headers: authHeaders }),
        ]);

        if (!userRes.ok) {
          sendRedirect(res, '/?auth_error=user_fetch_failed');
          return;
        }

        const discordUser = await userRes.json();
        const rawGuilds = guildsRes.ok ? await guildsRes.json() : [];
        const avatarUrl = discordUser.avatar
          ? `https://cdn.discordapp.com/avatars/${discordUser.id}/${discordUser.avatar}.png?size=128`
          : null;

        await store.linkUser({
          userId: discordUser.id,
          username: discordUser.username,
          displayName: discordUser.global_name || discordUser.username,
          avatarUrl,
        });

        const manageableServers = Array.isArray(rawGuilds)
          ? rawGuilds
              .filter(hasManagePermission)
              .slice(0, 30)
              .map((g) => ({
                id: g.id,
                name: g.name,
                owner: Boolean(g.owner),
                iconUrl: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128` : null,
              }))
          : [];

        const memberGuildIds = Array.isArray(rawGuilds)
          ? rawGuilds.map((g) => g.id).slice(0, 100)
          : [];

        const sessionCookie = buildSessionCookie(
          req,
          signToken({
            user: {
              userId: discordUser.id,
              username: discordUser.username,
              displayName: discordUser.global_name || discordUser.username,
              avatarUrl,
            },
            servers: manageableServers,
            guildIds: memberGuildIds,
            exp: Date.now() + SESSION_TTL_SECONDS * 1000,
          })
        );

        sendRedirect(res, `/servers?linked=${encodeURIComponent(discordUser.id)}`, {
          'Set-Cookie': sessionCookie,
        });
        return;
      }

      if (pathname === '/auth/logout') {
        sendRedirect(res, '/', {
          'Set-Cookie': buildSessionCookie(req, '', 0),
        });
        return;
      }

      // Serve static files safely from publicDir (SPA routes /, /dashboard, /servers, /leaderboard serve index.html)
      const isSpaRoute =
        pathname === '/' ||
        pathname === '/dashboard' ||
        pathname === '/dashboard/' ||
        pathname === '/servers' ||
        pathname === '/servers/' ||
        pathname === '/leaderboard' ||
        pathname === '/leaderboard/';
      const relativePath = isSpaRoute ? 'index.html' : pathname.replace(/^\/+/, '');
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
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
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
function startWebServer({
  store,
  config,
  client = null,
  port = config.webPort,
  host = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1'),
}) {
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
  SESSION_COOKIE_NAME,
};
