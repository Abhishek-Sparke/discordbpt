const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { ActivityType } = require('discord.js');

const { openDatabase } = require('../src/db/database');
const { createStore } = require('../src/db/store');
const { extractPcGames } = require('../src/trackers/pcGameDetector');
const { handlePresenceUpdate } = require('../src/trackers/presenceTracker');
const { handleVoiceStateUpdate } = require('../src/trackers/voiceTracker');
const { handleMessageCreate } = require('../src/trackers/messageTracker');
const { formatDuration, formatHours, formatHourRange } = require('../src/utils/formatters');
const { buildStatusPayload, buildRecentGamesPayload } = require('../src/utils/views');
const { commandList } = require('../src/commands');
const { startWebServer, SESSION_COOKIE_NAME } = require('../src/web/server');
const vercelHandler = require('../api/index');

test('extractPcGames only returns PC Playing activities', () => {
  const presence = {
    clientStatus: { desktop: 'online', mobile: 'idle' },
    activities: [
      { type: ActivityType.Playing, name: 'Valorant', applicationId: '111' },
      { type: ActivityType.Playing, name: 'valorant', applicationId: '111' }, // duplicate
      { type: ActivityType.Playing, name: 'Halo Infinite', platform: 'xbox' },
      { type: ActivityType.Playing, name: 'Spider-Man 2', platform: 'ps5' },
      { type: ActivityType.Listening, name: 'Spotify' },
      { type: ActivityType.CustomStatus, name: 'AFK' },
    ],
  };

  const games = extractPcGames(presence);
  assert.deepEqual(games, [{ gameName: 'Valorant', applicationId: '111' }]);

  const mobileOnly = extractPcGames({
    clientStatus: { mobile: 'online' },
    activities: [{ type: ActivityType.Playing, name: 'Wild Rift' }],
  });
  assert.deepEqual(mobileOnly, []);
});

test('libSQL store tracks link, PC games, rotation, hours, VC, and messages', async () => {
  const db = await openDatabase(':memory:');
  const store = createStore(db);

  const guildId = 'g1';
  const userId = 'u1';
  const base = new Date(2026, 11, 8, 20, 0, 0, 0).getTime(); // 8:00 PM local

  assert.equal(await store.isUserLinked(userId), false);
  await store.linkUser({ userId, username: 'alice', displayName: 'Alice', gamerTag: 'AlicePC', now: base });
  assert.equal(await store.isUserLinked(userId), true);

  // Session 1: Valorant for 2 hours
  await store.syncUserGames({
    guildId,
    userId,
    activeGames: [{ gameName: 'Valorant', applicationId: 'app1' }],
    now: base,
  });
  await store.syncUserGames({
    guildId,
    userId,
    activeGames: [{ gameName: 'CS2', applicationId: 'app2' }],
    now: base + 2 * 3600 * 1000,
  });
  // Session 2: CS2 for 1 hour, then switch back to Valorant for 30 mins
  await store.syncUserGames({
    guildId,
    userId,
    activeGames: [{ gameName: 'Valorant', applicationId: 'app1' }],
    now: base + 3 * 3600 * 1000,
  });
  await store.syncUserGames({
    guildId,
    userId,
    activeGames: [],
    now: base + 3.5 * 3600 * 1000,
  });

  const recent = await store.getRecentGames(guildId, userId, { now: base + 3.5 * 3600 * 1000 });
  assert.equal(recent.length, 2);
  assert.equal(recent[0].gameName, 'Valorant');
  assert.equal(recent[0].durationSeconds, 1800);
  assert.equal(recent[0].totalSeconds, 9000);
  assert.equal(recent[0].playCount, 2);
  assert.equal(recent[1].gameName, 'CS2');

  const rotation = await store.getGameRotation(guildId, userId, { days: 30, now: base + 4 * 3600 * 1000 });
  assert.equal(rotation[0].gameName, 'Valorant');
  assert.equal(rotation[0].playCount, 2);
  assert.equal(rotation[0].totalSeconds, 9000);

  const hours = await store.getHighestHoursGames(guildId, userId, { now: base + 4 * 3600 * 1000 });
  assert.equal(hours[0].gameName, 'Valorant');
  assert.equal(hours[0].totalSeconds, 9000);
  assert.equal(hours[1].gameName, 'CS2');
  assert.equal(hours[1].totalSeconds, 3600);

  // VC sessions: Squad VC for 90 mins, then Chill VC for 30 mins
  await store.switchVcSession({ guildId, userId, channelId: 'vc1', channelName: 'Squad VC', now: base });
  await store.switchVcSession({
    guildId,
    userId,
    channelId: 'vc2',
    channelName: 'Chill VC',
    now: base + 90 * 60 * 1000,
  });
  await store.switchVcSession({
    guildId,
    userId,
    channelId: null,
    channelName: null,
    now: base + 120 * 60 * 1000,
  });

  const recVc = await store.getRecentVc(guildId, userId, { now: base + 120 * 60 * 1000 });
  assert.equal(recVc[0].channelName, 'Chill VC');
  assert.equal(recVc[0].durationSeconds, 1800);
  assert.equal(recVc[1].channelName, 'Squad VC');
  assert.equal(recVc[1].durationSeconds, 5400);

  const mvc = await store.getMostVcStats(guildId, userId, { now: base + 120 * 60 * 1000 });
  assert.equal(mvc.topChannels[0].channelName, 'Squad VC');
  assert.equal(mvc.topChannels[0].totalSeconds, 5400);
  assert.equal(mvc.peakHours[0].hour, 21); // 9 PM hour had 3600s across 2 sessions
  assert.equal(mvc.peakHours[0].totalSeconds, 3600);
  assert.equal(mvc.peakHours[0].sessionCount, 2);
  assert.equal(mvc.peakHours[1].hour, 20); // 8 PM hour had 3600s across 1 session

  // Messages
  await store.incrementMessageCount({ guildId, userId, now: base });
  await store.incrementMessageCount({ guildId, userId, now: base + 1000 });
  const topMsg = await store.getTopMessagers(guildId);
  assert.equal(topMsg.length, 1);
  assert.equal(topMsg[0].message_count, 2);

  // Unlink with clearData
  await store.unlinkUser(userId, { clearData: true });
  assert.equal(await store.isUserLinked(userId), false);
  assert.equal((await store.getRecentGames(guildId, userId)).length, 0);

  db.close();
});

test('Trackers ignore unlinked users, bots, and AFK channels', async () => {
  const db = await openDatabase(':memory:');
  const store = createStore(db);

  // Unlinked presence ignored
  await handlePresenceUpdate(
    null,
    {
      guild: { id: 'g1' },
      userId: 'u2',
      user: { bot: false },
      clientStatus: { desktop: 'online' },
      activities: [{ type: ActivityType.Playing, name: 'Minecraft' }],
    },
    store
  );
  assert.equal((await store.getRecentGames('g1', 'u2')).length, 0);

  // Linked user works, AFK channel ignored
  await store.linkUser({ userId: 'u2', username: 'bob', displayName: 'Bob' });
  await handleVoiceStateUpdate(
    {},
    {
      id: 'u2',
      guild: { id: 'g1', afkChannelId: 'afk1' },
      member: { user: { bot: false } },
      channelId: 'afk1',
      channel: { name: 'AFK' },
    },
    store
  );
  assert.equal((await store.getRecentVc('g1', 'u2')).length, 0);

  // Linked message increments
  await handleMessageCreate(
    {
      guild: { id: 'g1' },
      author: { id: 'u2', bot: false },
      system: false,
      createdTimestamp: Date.now(),
    },
    store
  );
  assert.equal((await store.getUserMessageStats('g1', 'u2')).message_count, 1);

  db.close();
});

test('Formatters and slash command definitions are valid', () => {
  assert.equal(formatDuration(3665), '1h 1m');
  assert.equal(formatDuration(125), '2m 5s');
  assert.equal(formatHours(5400), '1.5 hrs');
  assert.equal(formatHourRange(20), '8:00 PM - 9:00 PM');

  const jsonCommands = commandList.map((c) => c.data.toJSON());
  const names = jsonCommands.map((c) => c.name);
  assert.deepEqual(names, ['link', 'unlink', 'status', 'recent', 'rotation', 'hours', 'recvc', 'mvc', 'topmsg']);
});

test('buildStatusPayload renders live PC game, VC, custom status, and other activity', async () => {
  const db = await openDatabase(':memory:');
  const store = createStore(db);
  const now = Date.now();
  await store.linkUser({
    userId: 'u3',
    username: 'charlie',
    displayName: 'Charlie',
    gamerTag: 'CharPC',
    avatarUrl: 'https://example.com/avatar.png',
    now,
  });
  await store.syncUserGames({
    guildId: 'g1',
    userId: 'u3',
    activeGames: [{ gameName: 'Elden Ring', applicationId: 'er1' }],
    now: now - 120000,
  });
  await store.switchVcSession({
    guildId: 'g1',
    userId: 'u3',
    channelId: 'vc9',
    channelName: 'Raid VC',
    now: now - 60000,
  });

  const fakeUser = {
    id: 'u3',
    username: 'charlie',
    displayAvatarURL: () => 'https://example.com/avatar.png',
  };
  const fakeMember = {
    guild: { afkChannelId: 'afk99' },
    presence: {
      status: 'online',
      clientStatus: { desktop: 'online' },
      activities: [
        { type: ActivityType.Custom, state: 'Grinding bosses' },
        { type: ActivityType.Playing, name: 'Elden Ring', details: 'Shadow of the Erdtree' },
        { type: ActivityType.Listening, name: 'Spotify', details: 'Track A', state: 'Artist B' },
      ],
    },
    voice: {
      channel: { id: 'vc9', name: 'Raid VC' },
      selfMute: true,
    },
  };

  const payload = await buildStatusPayload(store, 'g1', fakeUser, fakeMember);
  const embed = payload.embeds[0].toJSON();
  assert.equal(embed.title, 'Current Activity • charlie');
  assert.match(embed.description, /Online \(PC\)/);
  assert.match(embed.description, /Grinding bosses/);
  assert.match(embed.fields[0].value, /Elden Ring/);
  assert.match(embed.fields[1].value, /Raid VC/);
  assert.match(embed.fields[3].value, /Spotify/);
  assert.equal(payload.components[0].components[0].data.label, 'Status');

  const recentEmbed = (await buildRecentGamesPayload(store, 'g1', fakeUser)).embeds[0].toJSON();
  assert.equal(recentEmbed.title, 'Recent PC Games • charlie');
  assert.match(recentEmbed.description, /<t:\d+:f>/);
  assert.equal(recentEmbed.description.includes('—'), false);

  // Verify DM / global mode (guildId = null) aggregates the user's tracked data
  await store.incrementMessageCount({ guildId: 'g1', userId: 'u3', now });
  await store.incrementMessageCount({ guildId: 'DM', userId: 'u3', now });
  const dmSnap = await store.getCurrentActivitySnapshot(null, 'u3', { now });
  assert.equal(dmSnap.activeGames.length, 1);
  assert.equal(dmSnap.activeVc.channelName, 'Raid VC');
  assert.equal(dmSnap.messageCount, 2);
  assert.equal((await store.getRecentGames(null, 'u3', { now })).length, 1);
  assert.equal((await store.getRecentVc(null, 'u3', { now })).length, 1);

  db.close();
});

test('Web dashboard server serves HTML, overview API, and player stats API', async () => {
  const db = await openDatabase(':memory:');
  const store = createStore(db);
  const now = Date.now();

  await store.linkUser({
    userId: 'u9',
    username: 'neo',
    displayName: 'Neo',
    gamerTag: 'NeoPC',
    avatarUrl: 'https://example.com/neo.png',
    now,
  });
  await store.syncUserGames({
    guildId: 'g1',
    userId: 'u9',
    activeGames: [{ gameName: 'Valorant', applicationId: 'v1' }],
    now: now - 300000,
  });
  await store.incrementMessageCount({ guildId: 'g1', userId: 'u9', now });
  await store.upsertKnownGuild({ guildId: 'g1', name: 'Test Squad', memberCount: 12, now });

  const web = await startWebServer({
    store,
    config: { clientId: '12345', clientSecret: 'secret123', oauthRedirectUri: '', webPort: 0 },
    client: null,
    port: 0,
  });

  try {
    const base = `http://127.0.0.1:${web.port}`;

    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Monitor/);

    const dashRes = await fetch(`${base}/dashboard`);
    assert.equal(dashRes.status, 200);

    const serversRes = await fetch(`${base}/servers`);
    assert.equal(serversRes.status, 200);

    const logoRes = await fetch(`${base}/logo.jpg`);
    assert.equal(logoRes.status, 200);
    assert.equal(logoRes.headers.get('content-type'), 'image/jpeg');

    const loginRes = await fetch(`${base}/auth/login`, { redirect: 'manual' });
    assert.equal(loginRes.status, 302);
    const location = loginRes.headers.get('location') || '';
    assert.match(location, /discord\.com\/oauth2\/authorize/);
    assert.match(location, /scope=identify\+guilds/);

    const logoutRes = await fetch(`${base}/auth/logout`, { redirect: 'manual' });
    assert.equal(logoutRes.status, 302);
    assert.match(logoutRes.headers.get('set-cookie') || '', /Max-Age=0/);

    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);

    const headHealthRes = await fetch(`${base}/api/health`, { method: 'HEAD' });
    assert.equal(headHealthRes.status, 200);

    // Unauthenticated requests must not expose servers or player profiles
    const overviewAnonRes = await fetch(`${base}/api/overview`);
    assert.equal(overviewAnonRes.status, 200);
    const overviewAnon = await overviewAnonRes.json();
    assert.equal(overviewAnon.summary.linkedPlayers, 1);
    assert.equal(overviewAnon.auth.loggedIn, false);
    assert.equal(overviewAnon.bot.guilds.length, 0);
    assert.equal(overviewAnon.players.length, 0);

    const playerAnonRes = await fetch(`${base}/api/player/u9`);
    assert.equal(playerAnonRes.status, 401);

    // Authenticated request with signed session cookie exposes mutual servers & player stats
    const sessionBody = Buffer.from(
      JSON.stringify({
        user: { userId: 'u9', username: 'neo', displayName: 'Neo', avatarUrl: null },
        servers: [{ id: 'g1', name: 'Test Squad', owner: true, iconUrl: null }],
        guildIds: ['g1'],
        exp: Date.now() + 60000,
      }),
      'utf8'
    ).toString('base64url');
    const sessionSig = crypto.createHmac('sha256', 'secret123').update(sessionBody).digest('base64url');
    const cookieHeader = `${SESSION_COOKIE_NAME}=${encodeURIComponent(`${sessionBody}.${sessionSig}`)}`;

    const overviewAuthRes = await fetch(`${base}/api/overview`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(overviewAuthRes.status, 200);
    const overviewAuth = await overviewAuthRes.json();
    assert.equal(overviewAuth.auth.loggedIn, true);
    assert.equal(overviewAuth.players[0].username, 'neo');
    assert.equal(overviewAuth.players[0].live.avatarUrl, 'https://example.com/neo.png');
    assert.equal(overviewAuth.bot.guilds[0].name, 'Test Squad');

    const playerRes = await fetch(`${base}/api/player/u9`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(playerRes.status, 200);
    const player = await playerRes.json();
    assert.equal(player.user.gamerTag, 'NeoPC');
    assert.equal(player.recentGames[0].gameName, 'Valorant');
    assert.equal(player.messageStats.message_count, 1);

    const missingRes = await fetch(`${base}/api/player/does-not-exist`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(missingRes.status, 404);
  } finally {
    await web.close();
    db.close();
  }
});

test('Vercel serverless handler responds to /api/health', async () => {
  const prevVercel = process.env.VERCEL;
  const prevTursoUrl = process.env.TURSO_DATABASE_URL;
  const prevTursoToken = process.env.TURSO_AUTH_TOKEN;

  process.env.VERCEL = '1';
  process.env.TURSO_DATABASE_URL = '';
  process.env.TURSO_AUTH_TOKEN = '';
  try {
    let statusCode = 0;
    let bodyText = '';
    const fakeRes = {
      writeHead(code) {
        statusCode = code;
      },
      end(chunk) {
        bodyText = String(chunk || '');
      },
    };

    await vercelHandler(
      { method: 'GET', url: '/api/health', headers: { host: 'localhost' } },
      fakeRes
    );

    assert.equal(statusCode, 200);
    const parsed = JSON.parse(bodyText);
    assert.equal(parsed.ok, true);
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevTursoUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = prevTursoUrl;
    if (prevTursoToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prevTursoToken;
  }
});
