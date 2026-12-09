const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ActivityType, MessageFlags, PermissionFlagsBits } = require('discord.js');

const { openDatabase } = require('../src/db/database');
const { createStore } = require('../src/db/store');
const {
  extractPcGames,
  extractDesktopApps,
  classifyPresenceActivities,
  isDesktopApplication,
} = require('../src/trackers/pcGameDetector');
const { handlePresenceUpdate } = require('../src/trackers/presenceTracker');
const { handleVoiceStateUpdate } = require('../src/trackers/voiceTracker');
const { handleMessageCreate, handleGuildMessageInit } = require('../src/trackers/messageTracker');
const { formatDuration, formatHours, formatHourRange } = require('../src/utils/formatters');
const { computeLevelProgress, totalXpForLevel, rollRandomXp } = require('../src/utils/levels');
const { commandList, commandMap } = require('../src/commands');
const {
  handleButtonInteraction,
  handleSelectMenuInteraction,
} = require('../src/bot/interactions');
const {
  computeActivityHeatmap,
  computeAchievements,
  computeWeeklyReport,
} = require('../src/analytics/extras');
const { startWebServer, SESSION_COOKIE_NAME } = require('../src/web/server');
const vercelHandler = require('../api/index');

function makeUser(id, username) {
  return {
    id,
    username,
    globalName: username,
    bot: false,
    displayAvatarURL: () => `https://example.com/${username}.png`,
  };
}

function makeCommandInteraction({ commandName, user, guild = null, options = {}, client = null }) {
  let replyPayload = null;
  return {
    commandName,
    user,
    member: guild ? { displayName: user.username } : null,
    guild,
    guildId: guild ? guild.id : null,
    client: client || {
      guilds: { cache: new Map(guild ? [[guild.id, guild]] : []) },
      users: { fetch: async () => null },
    },
    options: {
      getUser: (k) => options[k] ?? null,
      getChannel: (k) => options[k] ?? null,
      getInteger: (k) => (k in options ? options[k] : null),
      getString: (k) => options[k] ?? null,
      getBoolean: (k) => (k in options ? options[k] : null),
    },
    async reply(payload) {
      replyPayload = payload;
    },
    getReply: () => replyPayload,
  };
}

function makeComponentInteraction({
  customId,
  user,
  guild = null,
  values = [],
  ownerId = null,
  isSourceEphemeral = true,
  client = null,
}) {
  let replyPayload = null;
  let updatePayload = null;
  return {
    customId,
    user,
    values,
    guild,
    guildId: guild ? guild.id : null,
    message: {
      flags: { has: (flag) => isSourceEphemeral && flag === MessageFlags.Ephemeral },
      interactionMetadata: ownerId ? { user: { id: ownerId } } : null,
    },
    client: client || {
      guilds: { cache: new Map(guild ? [[guild.id, guild]] : []) },
      users: { fetch: async (id) => makeUser(id, `user_${id}`) },
    },
    async reply(payload) {
      replyPayload = payload;
    },
    async update(payload) {
      updatePayload = payload;
    },
    getReply: () => replyPayload,
    getUpdate: () => updatePayload,
  };
}

test('pcGameDetector separates actual PC games from desktop apps like VS Code', () => {
  const presence = {
    clientStatus: { desktop: 'online', mobile: 'idle' },
    activities: [
      { type: ActivityType.Playing, name: 'Valorant', applicationId: '111', details: 'Competitive' },
      { type: ActivityType.Playing, name: 'valorant', applicationId: '111' }, // duplicate
      { type: ActivityType.Playing, name: 'Visual Studio Code', details: 'Editing store.js' },
      { type: ActivityType.Playing, name: 'Code' },
      { type: ActivityType.Playing, name: 'Halo Infinite', platform: 'xbox' },
      { type: ActivityType.Playing, name: 'Spider-Man 2', platform: 'ps5' },
      { type: ActivityType.Listening, name: 'Spotify', details: 'Track A', state: 'Artist B' },
      { type: ActivityType.Custom, state: 'AFK' },
    ],
  };

  assert.equal(isDesktopApplication('Visual Studio Code'), true);
  assert.equal(isDesktopApplication('Code'), true);
  assert.equal(isDesktopApplication('Valorant'), false);

  const games = extractPcGames(presence);
  assert.deepEqual(games, [{ gameName: 'Valorant', applicationId: '111' }]);

  const apps = extractDesktopApps(presence);
  assert.equal(apps.length, 2);
  assert.equal(apps[0].gameName, 'Visual Studio Code');

  const classified = classifyPresenceActivities(presence);
  assert.equal(classified.customStatus, 'AFK');
  assert.equal(classified.otherActivities[0].name, 'Spotify');

  const mobileOnly = extractPcGames({
    clientStatus: { mobile: 'online' },
    activities: [{ type: ActivityType.Playing, name: 'Wild Rift' }],
  });
  assert.deepEqual(mobileOnly, []);
});

test('libSQL store handles game rotation, server-only isolation, VC sessions, and message analytics', async () => {
  const db = await openDatabase(':memory:');
  const store = createStore(db);

  const base = new Date(2026, 11, 8, 20, 0, 0, 0).getTime();
  await store.upsertKnownGuild({ guildId: 'g1', name: 'Alpha Squad', memberCount: 10, now: base });
  await store.upsertKnownGuild({ guildId: 'g2', name: 'Beta Squad', memberCount: 8, now: base });

  await store.linkUser({ userId: 'u1', username: 'alice', displayName: 'Alice', guildId: 'g1', now: base });
  await store.linkUser({ userId: 'u2', username: 'bob', displayName: 'Bob', guildId: 'g2', now: base });

  // Alice plays Valorant (2h), CS2 (1h), Valorant (30m) in g1; VS Code should be excluded
  await store.syncUserGames({
    guildId: 'g1',
    userId: 'u1',
    activeGames: [
      { gameName: 'Valorant', applicationId: 'app1' },
      { gameName: 'Visual Studio Code', applicationId: 'vscode' },
    ],
    now: base,
  });
  await store.syncUserGames({
    guildId: 'g1',
    userId: 'u1',
    activeGames: [{ gameName: 'CS2', applicationId: 'app2' }],
    now: base + 2 * 3600 * 1000,
  });
  await store.syncUserGames({
    guildId: 'g1',
    userId: 'u1',
    activeGames: [{ gameName: 'Valorant', applicationId: 'app1' }],
    now: base + 3 * 3600 * 1000,
  });
  await store.syncUserGames({
    guildId: 'g1',
    userId: 'u1',
    activeGames: [],
    now: base + 3.5 * 3600 * 1000,
  });

  // Bob plays Elden Ring (5h) in g2 (must NOT leak into g1 leaderboards!)
  await store.syncUserGames({
    guildId: 'g2',
    userId: 'u2',
    activeGames: [{ gameName: 'Elden Ring', applicationId: 'er' }],
    now: base,
  });
  await store.syncUserGames({
    guildId: 'g2',
    userId: 'u2',
    activeGames: [],
    now: base + 5 * 3600 * 1000,
  });

  const recent = await store.getRecentGames('g1', 'u1', { now: base + 3.5 * 3600 * 1000 });
  assert.equal(recent.length, 2);
  assert.equal(recent[0].gameName, 'Valorant');
  assert.equal(recent[0].totalSeconds, 9000);
  assert.equal(recent[0].playCount, 2);

  const rot = await store.getGameRotationAnalytics('g1', 'u1', {
    days: 30,
    sortBy: 'sessions',
    now: base + 4 * 3600 * 1000,
  });
  assert.equal(rot.summary.uniqueGames, 2);
  assert.equal(rot.summary.totalSessions, 3);
  assert.equal(rot.summary.totalSeconds, 12600);
  assert.equal(rot.summary.mostFrequentGame, 'Valorant');

  // Server Top Gamers isolation
  const g1Top = await store.getTopGamersServerStats('g1', { now: base + 4 * 3600 * 1000 });
  assert.equal(g1Top.players.length, 1);
  assert.equal(g1Top.players[0].username, 'alice');
  assert.equal(g1Top.players[0].mostPlayedGame, 'Valorant');

  const g2Top = await store.getTopGamersServerStats('g2', { now: base + 5 * 3600 * 1000 });
  assert.equal(g2Top.players.length, 1);
  assert.equal(g2Top.players[0].username, 'bob');

  // VC sessions (individual chronological entries + server VC analytics)
  await store.switchVcSession({ guildId: 'g1', userId: 'u1', channelId: 'vc1', channelName: 'Squad VC', now: base });
  await store.switchVcSession({
    guildId: 'g1',
    userId: 'u1',
    channelId: 'vc2',
    channelName: 'Chill VC',
    now: base + 90 * 60 * 1000,
  });
  await store.switchVcSession({
    guildId: 'g1',
    userId: 'u1',
    channelId: null,
    channelName: null,
    now: base + 120 * 60 * 1000,
  });

  const recVc = await store.getRecentVc('g1', 'u1', { now: base + 120 * 60 * 1000 });
  assert.equal(recVc[0].channelName, 'Chill VC');
  assert.equal(recVc[0].serverName, 'Alpha Squad');
  assert.equal(recVc[0].durationSeconds, 1800);
  assert.equal(recVc[1].channelName, 'Squad VC');
  assert.equal(recVc[1].durationSeconds, 5400);

  const mvcServer = await store.getMostVcServerAnalytics('g1', { now: base + 120 * 60 * 1000 });
  assert.equal(mvcServer.leaderboard[0].username, 'alice');
  assert.equal(mvcServer.summary.mostActiveChannel.channelName, 'Squad VC');

  // Message events (dedupe by messageId + channel analytics + member analytics)
  await store.incrementMessageCount({
    guildId: 'g1',
    userId: 'u1',
    channelId: 'ch1',
    channelName: 'general',
    messageId: 'msg1',
    now: base,
  });
  // Duplicate replay with same messageId must be ignored
  await store.incrementMessageCount({
    guildId: 'g1',
    userId: 'u1',
    channelId: 'ch1',
    channelName: 'general',
    messageId: 'msg1',
    now: base,
  });
  await store.incrementMessageCount({
    guildId: 'g1',
    userId: 'u1',
    channelId: 'ch2',
    channelName: 'gaming',
    messageId: 'msg2',
    now: base + 1000,
  });
  await store.incrementMessageCount({
    guildId: 'g1',
    userId: 'u1',
    channelId: 'ch2',
    channelName: 'gaming',
    messageId: 'msg3',
    now: base + 2000,
  });

  const msgAnalytics = await store.getTopMessagesAnalytics('g1', { period: 'all', now: base + 5000 });
  assert.equal(msgAnalytics.summary.totalMessages, 3);
  assert.equal(msgAnalytics.leaderboard[0].messageCount, 3);
  assert.equal(msgAnalytics.leaderboard[0].topChannelName, 'gaming');
  assert.equal(msgAnalytics.channels[0].channelName, 'gaming');
  assert.equal(msgAnalytics.channels[0].totalMessages, 2);

  // Bot restart while sessions are active persists them cleanly (Scenario 16)
  await store.syncUserGames({
    guildId: 'g1',
    userId: 'u1',
    activeGames: [{ gameName: 'Apex Legends', applicationId: 'apex' }],
    now: base + 4 * 3600 * 1000,
  });
  await store.switchVcSession({
    guildId: 'g1',
    userId: 'u1',
    channelId: 'vc1',
    channelName: 'Squad VC',
    now: base + 4 * 3600 * 1000,
  });
  await store.flushAllActiveSessions(base + 4.5 * 3600 * 1000);
  const afterFlushGames = await store.getRecentGames('g1', 'u1', { now: base + 4.5 * 3600 * 1000 });
  assert.equal(afterFlushGames[0].gameName, 'Apex Legends');
  assert.equal(afterFlushGames[0].isActive, false);
  assert.equal(afterFlushGames[0].totalSeconds, 1800);

  db.close();
});

test('Trackers ignore unlinked users, bots, webhooks, and AFK channels', async () => {
  const db = await openDatabase(':memory:');
  const store = createStore(db);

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

  await store.linkUser({ userId: 'u2', username: 'bob', displayName: 'Bob', guildId: 'g1' });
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

  // Unlinked member message is STILL counted automatically (no /link required for messages)
  await handleMessageCreate(
    {
      id: 'm_unlinked',
      guild: { id: 'g1' },
      channel: { id: 'c1', name: 'general' },
      author: { id: 'u_unlinked_msg', username: 'novalink', bot: false },
      system: false,
      createdTimestamp: Date.now(),
    },
    store
  );
  assert.equal((await store.getUserMessageStats('g1', 'u_unlinked_msg')).message_count, 1);

  // Bot & Monitor's own messages & system messages ignored
  await handleMessageCreate(
    {
      id: 'b1',
      guild: { id: 'g1' },
      channel: { id: 'c1', name: 'general' },
      author: { id: 'bot1', username: 'OtherBot', bot: true },
      system: false,
      createdTimestamp: Date.now(),
    },
    store
  );
  await handleMessageCreate(
    {
      id: 'sys1',
      guild: { id: 'g1' },
      channel: { id: 'c1', name: 'general' },
      author: { id: 'u2', username: 'bob', bot: false },
      system: true,
      createdTimestamp: Date.now(),
    },
    store
  );
  await handleMessageCreate(
    {
      id: 'self1',
      guild: { id: 'g1' },
      client: { user: { id: 'monitor_bot_id' } },
      channel: { id: 'c1', name: 'general' },
      author: { id: 'monitor_bot_id', username: 'Monitor', bot: false },
      system: false,
      createdTimestamp: Date.now(),
    },
    store
  );
  assert.equal((await store.getUserMessageStats('g1', 'bot1')).message_count, 0);
  assert.equal((await store.getUserMessageStats('g1', 'monitor_bot_id')).message_count, 0);

  // Webhook ignored by default
  await handleMessageCreate(
    {
      id: 'w1',
      webhookId: 'hook1',
      guild: { id: 'g1' },
      channel: { id: 'c1', name: 'general' },
      author: { id: 'u2', bot: false },
      system: false,
      createdTimestamp: Date.now(),
    },
    store
  );
  assert.equal((await store.getUserMessageStats('g1', 'u2')).message_count, 0);

  // Real user message counted
  await handleMessageCreate(
    {
      id: 'm1',
      guild: { id: 'g1' },
      channel: { id: 'c1', name: 'general' },
      author: { id: 'u2', bot: false },
      system: false,
      createdTimestamp: Date.now(),
    },
    store
  );
  assert.equal((await store.getUserMessageStats('g1', 'u2')).message_count, 1);

  db.close();
});

test('Phase 5 Scenarios 1-15: Server commands, 7 buttons, pagination, DM restrictions, unlinked access & concurrency', async () => {
  const db = await openDatabase(':memory:');
  const store = createStore(db);
  const now = Date.now();

  const alice = makeUser('u1', 'alice');
  const unlinkedUser = makeUser('u99', 'stranger');
  const guildA = {
    id: 'gA',
    name: 'Guild Alpha',
    afkChannelId: 'afk',
    members: {
      cache: new Map([
        [
          'u1',
          {
            user: alice,
            presence: {
              status: 'online',
              clientStatus: { desktop: 'online' },
              activities: [
                { type: ActivityType.Playing, name: 'Valorant', details: 'Ranked' },
                { type: ActivityType.Playing, name: 'Visual Studio Code', details: 'Coding' },
              ],
            },
            voice: { channel: { id: 'vc1', name: 'Main VC' }, selfMute: false },
          },
        ],
      ]),
      fetch: async () => null,
    },
  };
  const guildB = { id: 'gB', name: 'Guild Beta', afkChannelId: 'afk', members: { cache: new Map(), fetch: async () => null } };

  await store.upsertKnownGuild({ guildId: 'gA', name: 'Guild Alpha', memberCount: 5, now });
  await store.upsertKnownGuild({ guildId: 'gB', name: 'Guild Beta', memberCount: 5, now });
  await store.linkUser({ userId: 'u1', username: 'alice', displayName: 'Alice', guildId: 'gA', now });
  await store.ensureGuildLink({ guildId: 'gB', userId: 'u1', now });

  // Add 7 distinct games in Guild Alpha so pagination (5 per page) has 2 pages
  for (let i = 1; i <= 7; i += 1) {
    await store.syncUserGames({
      guildId: 'gA',
      userId: 'u1',
      activeGames: [{ gameName: `Game ${i}`, applicationId: `app${i}` }],
      now: now - (20 - i) * 3600 * 1000,
    });
    await store.syncUserGames({
      guildId: 'gA',
      userId: 'u1',
      activeGames: [],
      now: now - (20 - i) * 3600 * 1000 + 1800 * 1000,
    });
  }
  await store.switchVcSession({ guildId: 'gA', userId: 'u1', channelId: 'vc1', channelName: 'Main VC', now: now - 3600 * 1000 });
  await store.switchVcSession({ guildId: 'gA', userId: 'u1', channelId: null, channelName: null, now: now - 1800 * 1000 });
  await store.incrementMessageCount({ guildId: 'gA', userId: 'u1', channelId: 'c1', channelName: 'general', messageId: 'm1', now });

  const client = {
    guilds: { cache: new Map([['gA', guildA], ['gB', guildB]]) },
    users: { fetch: async (id) => (id === 'u1' ? alice : makeUser(id, `u_${id}`)) },
  };

  // Scenario 1: /recent in a server is ephemeral (user-only) and preserves 7 main buttons
  const recentCmd = makeCommandInteraction({ commandName: 'recent', user: alice, guild: guildA, client });
  await commandMap.get('recent').execute(recentCmd, store);
  assert.equal(recentCmd.getReply().flags, MessageFlags.Ephemeral);
  const recentJson = recentCmd.getReply().embeds[0].toJSON();
  assert.equal(recentJson.title, 'Recent PC Games • alice');
  assert.match(recentJson.footer.text, /Page 1\/2/);
  assert.equal(recentCmd.getReply().components[0].components.length, 4);
  assert.equal(recentCmd.getReply().components[1].components.length, 3);
  assert.equal(recentCmd.getReply().components[1].components[2].toJSON().label, 'XP Leaderboard');

  // Scenario 2: Click Status -> separates PC game from Desktop App (VS Code)
  const statusBtn = makeComponentInteraction({ customId: 'cmd:status:u1', user: alice, guild: guildA, ownerId: 'u1', client });
  await handleButtonInteraction(statusBtn, store);
  const statusEmbed = statusBtn.getUpdate().embeds[0].toJSON();
  assert.equal(statusEmbed.title, 'Status • alice');
  assert.match(statusEmbed.fields[0].value, /Valorant/);
  assert.match(statusEmbed.fields[1].value, /Visual Studio Code/);

  // Scenario 3: Click Recent Games + Next page button
  const recBtn = makeComponentInteraction({ customId: 'pg:recent:u1:2:0:0:next', user: alice, guild: guildA, ownerId: 'u1', client });
  await handleButtonInteraction(recBtn, store);
  assert.match(recBtn.getUpdate().embeds[0].toJSON().footer.text, /Page 2\/2/);

  // Scenario 4: Click Rotation + Filter Select (shows Total Played per game; no Activity Trend, sessions, or avg)
  const rotBtn = makeComponentInteraction({ customId: 'cmd:rotation:u1', user: alice, guild: guildA, ownerId: 'u1', client });
  await handleButtonInteraction(rotBtn, store);
  const rotEmbed = rotBtn.getUpdate().embeds[0].toJSON();
  assert.match(rotEmbed.title, /Game Rotation/);
  assert.match(rotEmbed.description, /Total Played:/);
  assert.equal(/Activity Trend|sessions|Avg Session|\bavg\b/i.test(JSON.stringify(rotEmbed)), false);
  const rotSel = makeComponentInteraction({ customId: 'sel:rotation:u1', user: alice, guild: guildA, ownerId: 'u1', values: ['7:hours'], client });
  await handleSelectMenuInteraction(rotSel, store);
  assert.match(rotSel.getUpdate().embeds[0].toJSON().title, /Last 7 Days/);

  // Scenario 5: Click Highest Hours -> Top Gamers • Server Name (NO Global Top PC Gamers!)
  const hrsBtn = makeComponentInteraction({ customId: 'cmd:hours:u1', user: alice, guild: guildA, ownerId: 'u1', client });
  await handleButtonInteraction(hrsBtn, store);
  const hrsEmbed = hrsBtn.getUpdate().embeds[0].toJSON();
  assert.equal(hrsEmbed.title, 'Top Gamers • Guild Alpha');
  assert.equal(JSON.stringify(hrsEmbed).includes('Global Top PC Gamers'), false);

  // Scenario 6 & 7: Recent VC & Most VC
  const rvcBtn = makeComponentInteraction({ customId: 'cmd:recvc:u1', user: alice, guild: guildA, ownerId: 'u1', client });
  await handleButtonInteraction(rvcBtn, store);
  assert.match(rvcBtn.getUpdate().embeds[0].toJSON().description, /Main VC/);

  const mvcBtn = makeComponentInteraction({ customId: 'cmd:mvc:u1', user: alice, guild: guildA, ownerId: 'u1', client });
  await handleButtonInteraction(mvcBtn, store);
  assert.match(mvcBtn.getUpdate().embeds[0].toJSON().title, /Most VC • Guild Alpha/);

  // Scenario 8: Clicking XP Leaderboard from ephemeral dashboard posts a PUBLIC message for everyone!
  const msgBtn = makeComponentInteraction({
    customId: 'cmd:xp:u1',
    user: alice,
    guild: guildA,
    ownerId: 'u1',
    isSourceEphemeral: true,
    client,
  });
  await handleButtonInteraction(msgBtn, store);
  assert.equal(msgBtn.getUpdate(), null);
  assert.equal(msgBtn.getReply().flags, undefined);
  const xpEmbed = msgBtn.getReply().embeds[0].toJSON();
  assert.equal(xpEmbed.title, 'Leaderboard');
  assert.equal(xpEmbed.author.name, 'XP Leaderboard • Guild Alpha');
  assert.match(xpEmbed.description, /Click here for the complete leaderboard/);

  // Selecting member rank on the PUBLIC XP Leaderboard card updates in-place publicly
  const msgChSel = makeComponentInteraction({
    customId: 'sel:xp:u1',
    user: alice,
    guild: guildA,
    ownerId: 'u1',
    isSourceEphemeral: false,
    values: ['member:u1'],
    client,
  });
  await handleSelectMenuInteraction(msgChSel, store);
  assert.match(msgChSel.getUpdate().embeds[0].toJSON().title, /Alice — Level \d+/);

  // Clicking Status from a PUBLIC XP Leaderboard card opens an EPHEMERAL view only for the clicker
  const statusFromPublicBtn = makeComponentInteraction({
    customId: 'cmd:status:u1',
    user: alice,
    guild: guildA,
    ownerId: 'u1',
    isSourceEphemeral: false,
    client,
  });
  await handleButtonInteraction(statusFromPublicBtn, store);
  assert.equal(statusFromPublicBtn.getUpdate(), null);
  assert.equal(statusFromPublicBtn.getReply().flags, MessageFlags.Ephemeral);

  // Scenario 9: Unlinked user CAN access /xp publicly in server (and /hours ephemerally)
  const unlinkedMsgCmd = makeCommandInteraction({ commandName: 'xp', user: unlinkedUser, guild: guildA, client });
  await commandMap.get('xp').execute(unlinkedMsgCmd, store);
  assert.equal(unlinkedMsgCmd.getReply().flags, undefined);
  assert.equal(unlinkedMsgCmd.getReply().embeds[0].toJSON().title, 'Leaderboard');
  assert.equal(unlinkedMsgCmd.getReply().embeds[0].toJSON().author.name, 'XP Leaderboard • Guild Alpha');

  const unlinkedHoursCmd = makeCommandInteraction({ commandName: 'hours', user: unlinkedUser, guild: guildA, client });
  await commandMap.get('hours').execute(unlinkedHoursCmd, store);
  assert.equal(unlinkedHoursCmd.getReply().flags, MessageFlags.Ephemeral);

  // Scenario 10: Guild Beta is completely isolated from Guild Alpha
  const guildBHoursCmd = makeCommandInteraction({ commandName: 'hours', user: alice, guild: guildB, client });
  await commandMap.get('hours').execute(guildBHoursCmd, store);
  const gBEmbed = guildBHoursCmd.getReply().embeds[0].toJSON();
  assert.equal(gBEmbed.title, 'Top Gamers • Guild Beta');
  assert.match(gBEmbed.fields[0].value, /No server PC gaming data/);

  // Scenario 11: /recent in DM works
  const dmRecentCmd = makeCommandInteraction({ commandName: 'recent', user: alice, guild: null, client });
  await commandMap.get('recent').execute(dmRecentCmd, store);
  assert.equal(dmRecentCmd.getReply().embeds[0].toJSON().title, 'Recent PC Games • alice');

  // Scenarios 12, 13, 14: Server leaderboards are disabled in DM
  const dmHoursCmd = makeCommandInteraction({ commandName: 'hours', user: alice, guild: null, client });
  await commandMap.get('hours').execute(dmHoursCmd, store);
  assert.match(
    dmHoursCmd.getReply().embeds[0].toJSON().fields[1].value,
    /Server leaderboard is only available inside a linked Discord server\./
  );

  const dmMvcCmd = makeCommandInteraction({ commandName: 'mvc', user: alice, guild: null, client });
  await commandMap.get('mvc').execute(dmMvcCmd, store);
  assert.match(
    dmMvcCmd.getReply().embeds[0].toJSON().description,
    /Server voice analytics are only available inside a linked Discord server\./
  );

  const dmMsgCmd = makeCommandInteraction({ commandName: 'xp', user: alice, guild: null, client });
  await commandMap.get('xp').execute(dmMsgCmd, store);
  assert.match(
    dmMsgCmd.getReply().embeds[0].toJSON().description,
    /XP Leaderboard is only available inside a Discord server\./
  );

  // Scenario 15: Concurrent button click on non-topmsg view by another user returns ephemeral reply instead of overwriting
  const concurrentBtn = makeComponentInteraction({
    customId: 'cmd:hours:u1',
    user: unlinkedUser,
    guild: guildA,
    ownerId: 'u1',
    isSourceEphemeral: false,
    client,
  });
  await handleButtonInteraction(concurrentBtn, store);
  assert.equal(concurrentBtn.getUpdate(), null);
  assert.equal(concurrentBtn.getReply().flags, MessageFlags.Ephemeral);

  db.close();
});

test('Future-ready analytics: heatmap, achievements, and weekly report compute from real records', () => {
  const now = new Date(2026, 11, 8, 18, 0, 0, 0).getTime();
  const midnightSession = new Date(2026, 11, 6, 1, 0, 0, 0).getTime(); // Sunday 1 AM
  const timeline = {
    games: [
      { game_name: 'Valorant', started_at: midnightSession, ended_at: midnightSession + 7200000, duration_seconds: 7200 },
    ],
    vcs: [{ channel_name: 'Squad VC', started_at: now - 3600000, ended_at: now, duration_seconds: 3600 }],
    messages: [{ created_at: now - 1000 }],
  };

  const heatmap = computeActivityHeatmap(timeline, { days: 7, now });
  assert.equal(heatmap.days.length, 7);
  assert.ok(heatmap.mostActiveDay);

  const badges = computeAchievements({
    totalGameSeconds: 100 * 3600,
    uniqueGamesCount: 6,
    totalVcSeconds: 12 * 3600,
    totalMessages: 550,
    timeline,
  });
  assert.equal(badges.length, 6);

  const weekly = computeWeeklyReport(timeline, { now });
  assert.equal(weekly.gamingSeconds, 7200);
  assert.equal(weekly.vcSeconds, 3600);
  assert.equal(weekly.messagesSent, 1);
});

test('Formatters and slash command definitions are valid', () => {
  assert.equal(formatDuration(3665), '1h 1m');
  assert.equal(formatDuration(125), '2m 5s');
  assert.equal(formatHours(5400), '1.5 hrs');
  assert.equal(formatHourRange(20), '8:00 PM - 9:00 PM');

  const jsonCommands = commandList.map((c) => c.data.toJSON());
  const names = jsonCommands.map((c) => c.name);
  assert.deepEqual(names, [
    'link',
    'unlink',
    'status',
    'recent',
    'rotation',
    'hours',
    'recvc',
    'mvc',
    'xp',
    'level',
    'xpsettings',
    'profile',
  ]);
  assert.equal(commandMap.has('topmsg'), false);
});

test('Web dashboard server serves HTML, logo, overview API, and player stats API', async () => {
  const db = await openDatabase(':memory:');
  const store = createStore(db);
  const now = Date.now();

  await store.linkUser({
    userId: 'u9',
    username: 'neo',
    displayName: 'Neo',
    gamerTag: 'NeoPC',
    avatarUrl: 'https://example.com/neo.png',
    guildId: 'g1',
    now,
  });
  await store.syncUserGames({
    guildId: 'g1',
    userId: 'u9',
    activeGames: [{ gameName: 'Valorant', applicationId: 'v1' }],
    now: now - 300000,
  });
  await store.incrementMessageCount({
    guildId: 'g1',
    userId: 'u9',
    channelId: 'c1',
    channelName: 'general',
    messageId: 'msg9',
    now,
  });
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
    assert.match(await htmlRes.text(), /Monitor/);

    const logoRes = await fetch(`${base}/logo.jpg`);
    assert.equal(logoRes.status, 200);
    assert.equal(logoRes.headers.get('content-type'), 'image/jpeg');

    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal((await healthRes.json()).ok, true);

    const headHealthRes = await fetch(`${base}/api/health`, { method: 'HEAD' });
    assert.equal(headHealthRes.status, 200);

    // Unauthenticated requests must not expose servers or player profiles
    const overviewAnon = await (await fetch(`${base}/api/overview`)).json();
    assert.equal(overviewAnon.auth.loggedIn, false);
    assert.equal(overviewAnon.bot.guilds.length, 0);
    assert.equal(overviewAnon.players.length, 0);

    const playerAnonRes = await fetch(`${base}/api/player/u9`);
    assert.equal(playerAnonRes.status, 401);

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

    const overviewAuth = await (
      await fetch(`${base}/api/overview`, { headers: { Cookie: cookieHeader } })
    ).json();
    assert.equal(overviewAuth.auth.loggedIn, true);
    assert.equal(overviewAuth.players[0].username, 'neo');
    assert.equal(overviewAuth.bot.guilds[0].name, 'Test Squad');

    const playerRes = await fetch(`${base}/api/player/u9?guildId=g1`, { headers: { Cookie: cookieHeader } });
    assert.equal(playerRes.status, 200);
    const player = await playerRes.json();
    assert.equal(player.user.gamerTag, 'NeoPC');
    assert.equal(player.recentGames[0].gameName, 'Valorant');
    assert.equal(player.messageStats.message_count, 1);
    assert.ok(player.xpStats);
    assert.equal(player.xpStats.rank, 1);
    assert.ok(player.xpStats.totalXp >= 15);

    // Public Complete XP Leaderboard SPA route + API
    const lbHtmlRes = await fetch(`${base}/leaderboard`);
    assert.equal(lbHtmlRes.status, 200);
    assert.match(await lbHtmlRes.text(), /view-leaderboard/);

    const lbApiRes = await fetch(`${base}/api/leaderboard?guildId=g1&page=1`);
    assert.equal(lbApiRes.status, 200);
    const lbData = await lbApiRes.json();
    assert.equal(lbData.guild.name, 'Test Squad');
    assert.equal(lbData.entries.length, 1);
    assert.equal(lbData.entries[0].userId, 'u9');
    assert.equal(lbData.guilds.length, 0); // Anon request does not leak other server lists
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
    assert.equal(JSON.parse(bodyText).ok, true);
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevTursoUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = prevTursoUrl;
    if (prevTursoToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prevTursoToken;
  }
});

test('XP Leveling System & Leaderboard: formula, random XP, cooldowns, level-up channel, ranking by EXP, isolation & migrations', async () => {
  // Progressive formula matches Arcane/AmariBot milestones
  assert.equal(totalXpForLevel(0), 0);
  assert.equal(totalXpForLevel(1), 35);
  const p43 = computeLevelProgress(35889);
  assert.equal(p43.level, 43);
  assert.equal(p43.nextLevelTotalXp, 37015);
  const p28 = computeLevelProgress(14816);
  assert.equal(p28.level, 28);
  assert.equal(p28.nextLevelTotalXp, 15715);
  const p26 = computeLevelProgress(13224);
  assert.equal(p26.level, 26);
  assert.equal(p26.nextLevelTotalXp, 13555);

  // Random XP rewards always remain inside [15, 25]
  for (let i = 0; i < 40; i += 1) {
    const rolled = rollRandomXp(15, 25);
    assert.ok(rolled >= 15 && rolled <= 25, `Unexpected roll ${rolled}`);
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-xp-'));
  const dbFile = path.join(tempDir, 'xp-test.db');

  try {
    let db = await openDatabase(dbFile);
    let store = createStore(db);

    const announcements = [];
    const levelChannel = {
      id: 'ch_levels',
      send: async (payload) => {
        announcements.push(payload);
      },
    };
    const guildOne = {
      id: 'xp_srv_1',
      name: 'Valor Realm',
      iconURL: () => null,
      channels: {
        cache: new Map([['ch_levels', levelChannel]]),
        fetch: async (id) => (id === 'ch_levels' ? levelChannel : null),
      },
    };
    const guildTwo = {
      id: 'xp_srv_2',
      name: 'Indie Cafe',
      iconURL: () => null,
      channels: { cache: new Map(), fetch: async () => null },
    };

    const unlinkedAlice = makeUser('xp_alice', 'alice_xp');
    const unlinkedBob = makeUser('xp_bob', 'bob_xp');
    const fakeClient = {
      user: { id: 'bot_monitor' },
      users: { cache: new Map(), fetch: async () => null },
    };

    // Admin configures level-up channel, announcements, XP range & cooldown via /xpsettings
    const adminCmd = makeCommandInteraction({
      commandName: 'xpsettings',
      user: unlinkedAlice,
      guild: guildOne,
      client: fakeClient,
      options: {
        channel: levelChannel,
        announcements: true,
        min_xp: 20,
        max_xp: 25,
        cooldown: 60,
        enabled: true,
      },
    });
    adminCmd.memberPermissions = { has: (perm) => perm === PermissionFlagsBits.ManageGuild };
    await commandMap.get('xpsettings').execute(adminCmd, store);
    assert.equal(adminCmd.getReply().flags, MessageFlags.Ephemeral);
    assert.match(adminCmd.getReply().embeds[0].toJSON().description, /20 – 25 XP/);
    assert.match(adminCmd.getReply().embeds[0].toJSON().description, /<#ch_levels>/);

    const t0 = Date.now() - 300 * 1000;

    // Bob spams 5 messages within 15 seconds (only 1st earns XP -> high message count, low XP)
    for (let i = 0; i < 5; i += 1) {
      await handleMessageCreate(
        {
          id: `bob_spam_${i}`,
          guild: guildOne,
          client: fakeClient,
          channel: { id: 'ch_main', name: 'general' },
          author: unlinkedBob,
          member: { displayName: 'Bob Spammer' },
          system: false,
          createdTimestamp: t0 + i * 3000,
        },
        store,
        { xpAmount: 20 }
      );
    }

    // Alice sends 2 eligible messages 65s apart -> earns 20 + 20 = 40 EXP (crosses Level 1 threshold 35!)
    await handleMessageCreate(
      {
        id: 'alice_m1',
        guild: guildOne,
        client: fakeClient,
        channel: { id: 'ch_main', name: 'general' },
        author: unlinkedAlice,
        member: { displayName: 'Alice Champ' },
        system: false,
        createdTimestamp: t0,
      },
      store,
      { xpAmount: 20 }
    );
    // Duplicate gateway event must NOT award extra XP or emit level-up
    await handleMessageCreate(
      {
        id: 'alice_m2',
        guild: guildOne,
        client: fakeClient,
        channel: { id: 'ch_main', name: 'general' },
        author: unlinkedAlice,
        member: { displayName: 'Alice Champ' },
        system: false,
        createdTimestamp: t0 + 65 * 1000,
      },
      store,
      { xpAmount: 20 }
    );
    await handleMessageCreate(
      {
        id: 'alice_m2',
        guild: guildOne,
        client: fakeClient,
        channel: { id: 'ch_main', name: 'general' },
        author: unlinkedAlice,
        member: { displayName: 'Alice Champ' },
        system: false,
        createdTimestamp: t0 + 65 * 1000,
      },
      store,
      { xpAmount: 20 }
    );

    // Level-up announcement fired ONCE for Alice reaching Level 1
    assert.equal(announcements.length, 1);
    assert.match(announcements[0].content, /<@xp_alice>/);
    assert.match(announcements[0].content, /Level 1/);

    // Ranking MUST be by total EXP (Alice: 2 msgs / 40 EXP > Bob: 5 msgs / 20 EXP)
    const lb1 = await store.getXpLeaderboard('xp_srv_1');
    assert.equal(lb1.entries[0].userId, 'xp_alice');
    assert.equal(lb1.entries[0].totalXp, 40);
    assert.equal(lb1.entries[0].level, 1);
    assert.equal(lb1.entries[1].userId, 'xp_bob');
    assert.equal(lb1.entries[1].totalXp, 20);
    assert.equal(lb1.entries[1].level, 0);

    // Server isolation & Discord vs Micup platform isolation
    await handleMessageCreate(
      {
        id: 'alice_srv2',
        guild: guildTwo,
        client: fakeClient,
        channel: { id: 'ch_cafe', name: 'cafe' },
        author: unlinkedAlice,
        member: { displayName: 'Alice Champ' },
        system: false,
        createdTimestamp: t0 + 90 * 1000,
      },
      store,
      { xpAmount: 15 }
    );
    await store.awardMessageXp({
      guildId: 'xp_srv_1',
      userId: 'micup_u1',
      username: 'MicupPlayer',
      platform: 'micup',
      xpAmount: 500,
      now: t0,
    });
    const lb2 = await store.getXpLeaderboard('xp_srv_2');
    assert.equal(lb2.entries.length, 1);
    assert.equal(lb2.entries[0].totalXp, 15);
    const lbMicup = await store.getXpLeaderboard('xp_srv_1', { platform: 'micup' });
    assert.equal(lbMicup.entries.length, 1);
    assert.equal(lb1.entries.some((e) => e.userId === 'micup_u1'), false);

    // Add 10 more members -> 12 total -> test Arcane/AmariBot embed + First/Prev/Next/Last/Refresh buttons
    for (let i = 1; i <= 10; i += 1) {
      await handleMessageCreate(
        {
          id: `xp_extra_${i}`,
          guild: guildOne,
          client: fakeClient,
          channel: { id: 'ch_main', name: 'general' },
          author: { id: `xp_u_${i}`, username: `ranker${i}`, bot: false, displayAvatarURL: () => null },
          member: { displayName: `Ranker ${i}` },
          system: false,
          createdTimestamp: t0 + i * 100,
        },
        store,
        { xpAmount: 25 - i }
      );
    }

    const xpCmd = makeCommandInteraction({ commandName: 'xp', user: unlinkedBob, guild: guildOne, client: fakeClient });
    await commandMap.get('xp').execute(xpCmd, store);
    const xpReply = xpCmd.getReply();
    assert.equal(xpReply.flags, undefined); // Public to all
    assert.deepEqual(xpReply.allowedMentions, { parse: [] });
    const embedJson = xpReply.embeds[0].toJSON();
    assert.equal(embedJson.title, 'Leaderboard');
    assert.equal(embedJson.author.name, 'XP Leaderboard • Valor Realm');
    assert.match(embedJson.description, /Click here for the complete leaderboard/);
    assert.match(embedJson.description, /🥇 <@xp_alice>\s+Level: \*\*1\*\*\s+EXP: \*\*40\*\* \/ \*\*55\*\*/);
    assert.match(embedJson.description, /🥈 <@xp_u_1>/);
    assert.match(embedJson.footer.text, /Page 1 \/ 2/);
    // Pagination row has First, Previous, Next, Last, Refresh
    assert.equal(xpReply.components[3].components.length, 5);

    const lastBtn = makeComponentInteraction({
      customId: 'pg:xp:xp_bob:2:leaderboard:0:last',
      user: unlinkedAlice,
      guild: guildOne,
      ownerId: 'xp_bob',
      isSourceEphemeral: false,
      client: fakeClient,
    });
    await handleButtonInteraction(lastBtn, store);
    const lastPayload = lastBtn.getReply() || lastBtn.getUpdate();
    assert.match(lastPayload.embeds[0].toJSON().footer.text, /Page 2 \/ 2/);

    // /level command works for unlinked members and shows current level, rank & EXP progress
    const levelSelfCmd = makeCommandInteraction({
      commandName: 'level',
      user: unlinkedAlice,
      guild: guildOne,
      client: fakeClient,
    });
    await commandMap.get('level').execute(levelSelfCmd, store);
    const levelEmbed = levelSelfCmd.getReply().embeds[0].toJSON();
    assert.equal(levelEmbed.title, 'Alice Champ — Level 1');
    assert.equal(levelEmbed.author.name, 'Level & EXP • Valor Realm');
    assert.notEqual(levelEmbed.title, embedJson.title);
    assert.match(levelEmbed.description, /Server Rank:\*\* #1 of 12/);
    assert.match(levelEmbed.description, /Current Level:\*\* \*\*Level 1\*\*/);
    assert.match(levelEmbed.description, /\*\*40\*\* \/ \*\*55\*\*/);

    // DM restriction exact text
    const dmXpCmd = makeCommandInteraction({ commandName: 'xp', user: unlinkedAlice, guild: null, client: fakeClient });
    await commandMap.get('xp').execute(dmXpCmd, store);
    assert.match(
      dmXpCmd.getReply().embeds[0].toJSON().description,
      /^XP Leaderboard is only available inside a Discord server\.$/
    );

    const dmLevelCmd = makeCommandInteraction({ commandName: 'level', user: unlinkedAlice, guild: null, client: fakeClient });
    await commandMap.get('level').execute(dmLevelCmd, store);
    assert.match(
      dmLevelCmd.getReply().embeds[0].toJSON().description,
      /^XP Leaderboard is only available inside a Discord server\.$/
    );

    // Safe migration from legacy server_message_stats (0 XP stays 0, existing XP preserved) & restart persistence
    await db.execute({
      sql: `INSERT OR IGNORE INTO server_message_stats (
              guild_id, user_id, username, display_name, message_count, total_xp, level, last_message_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: ['xp_srv_1', 'migrated_xp_user', 'oldxp', 'Old XP User', 500, 120, 4, t0, t0],
    });
    db.close();
    db = await openDatabase(dbFile);
    store = createStore(db);

    const migratedStats = await store.getMemberXpStats('xp_srv_1', 'migrated_xp_user');
    assert.equal(migratedStats.totalXp, 120);
    assert.equal(migratedStats.level, 3); // 20*(3-1)^2 + 35 = 115 <= 120 < 215
    const afterRestart = await store.getXpLeaderboard('xp_srv_1');
    assert.equal(afterRestart.summary.totalMembers, 13);

    db.close();
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows may briefly hold SQLite WAL handle after close
    }
  }
});
