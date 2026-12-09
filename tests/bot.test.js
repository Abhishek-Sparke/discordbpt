const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ActivityType, MessageFlags } = require('discord.js');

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

  // Scenario 4: Click Rotation + Filter Select
  const rotBtn = makeComponentInteraction({ customId: 'cmd:rotation:u1', user: alice, guild: guildA, ownerId: 'u1', client });
  await handleButtonInteraction(rotBtn, store);
  assert.match(rotBtn.getUpdate().embeds[0].toJSON().title, /Game Rotation/);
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

  // Scenario 8: Clicking Top Messages from ephemeral dashboard posts a PUBLIC message for everyone!
  const msgBtn = makeComponentInteraction({
    customId: 'cmd:topmsg:u1',
    user: alice,
    guild: guildA,
    ownerId: 'u1',
    isSourceEphemeral: true,
    client,
  });
  await handleButtonInteraction(msgBtn, store);
  assert.equal(msgBtn.getUpdate(), null);
  assert.equal(msgBtn.getReply().flags, undefined);
  assert.match(msgBtn.getReply().embeds[0].toJSON().title, /Top Messages • Guild Alpha/);

  // Switching to channels view on the PUBLIC Top Messages card updates in-place publicly
  const msgChSel = makeComponentInteraction({
    customId: 'sel:topmsg:u1',
    user: alice,
    guild: guildA,
    ownerId: 'u1',
    isSourceEphemeral: false,
    values: ['channels:all'],
    client,
  });
  await handleSelectMenuInteraction(msgChSel, store);
  assert.match(msgChSel.getUpdate().embeds[0].toJSON().title, /Top Channels • Guild Alpha/);

  // Clicking Status from a PUBLIC Top Messages card opens an EPHEMERAL view only for the clicker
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

  // Scenario 9: Unlinked user CAN access /topmsg publicly in server (and /hours ephemerally)
  const unlinkedMsgCmd = makeCommandInteraction({ commandName: 'topmsg', user: unlinkedUser, guild: guildA, client });
  await commandMap.get('topmsg').execute(unlinkedMsgCmd, store);
  assert.equal(unlinkedMsgCmd.getReply().flags, undefined);
  assert.match(unlinkedMsgCmd.getReply().embeds[0].toJSON().title, /Top Messages • Guild Alpha/);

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

  const dmMsgCmd = makeCommandInteraction({ commandName: 'topmsg', user: alice, guild: null, client });
  await commandMap.get('topmsg').execute(dmMsgCmd, store);
  assert.match(
    dmMsgCmd.getReply().embeds[0].toJSON().description,
    /Top Messages is available inside a Discord server\./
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
    'topmsg',
    'profile',
  ]);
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

    const playerRes = await fetch(`${base}/api/player/u9`, { headers: { Cookie: cookieHeader } });
    assert.equal(playerRes.status, 200);
    const player = await playerRes.json();
    assert.equal(player.user.gamerTag, 'NeoPC');
    assert.equal(player.recentGames[0].gameName, 'Valorant');
    assert.equal(player.messageStats.message_count, 1);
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

test('Top Messages Redesign: automatic unlinked tracking, XP cooldowns, guild isolation, pagination & restart persistence', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'monitor-msg-'));
  const dbFile = path.join(tempDir, 'restart-test.db');

  try {
    let db = await openDatabase(dbFile);
    let store = createStore(db);

    const guildOne = { id: 'srv_one', name: 'Arcade Realm', iconURL: () => null };
    const guildTwo = { id: 'srv_two', name: 'Chill Lounge', iconURL: () => null };

    // 1. Bot joins a new server -> automatically initializes message tracking
    const settings = await handleGuildMessageInit(guildOne, store);
    assert.equal(settings.guildId, 'srv_one');
    assert.equal(settings.trackingEnabled, true);

    const t0 = Date.now() - 120 * 1000;
    const config = { messageXpEnabled: true, messageXpCooldownSeconds: 60, messageXpAmount: 20 };

    // 2-6. Unlinked members send messages without /link -> counts & XP update and appear on leaderboard
    const unlinkedAlice = makeUser('m_alice', 'unlinked_alice');
    const unlinkedBob = makeUser('m_bob', 'unlinked_bob');
    const fakeClient = {
      user: { id: 'bot_monitor' },
      users: { cache: new Map(), fetch: async () => null },
    };

    await handleMessageCreate(
      {
        id: 'ev1',
        guild: guildOne,
        client: fakeClient,
        channel: { id: 'ch_main', name: 'general' },
        author: unlinkedAlice,
        member: { displayName: 'Alice Gamer' },
        system: false,
        createdTimestamp: t0,
      },
      store,
      config
    );
    // Spam message 10s later (inside 60s XP cooldown): message count increases to 2, XP stays at 20
    await handleMessageCreate(
      {
        id: 'ev2',
        guild: guildOne,
        client: fakeClient,
        channel: { id: 'ch_main', name: 'general' },
        author: unlinkedAlice,
        member: { displayName: 'Alice Gamer' },
        system: false,
        createdTimestamp: t0 + 10 * 1000,
      },
      store,
      config
    );
    // Message 70s later (past cooldown): count = 3, XP = 40
    await handleMessageCreate(
      {
        id: 'ev3',
        guild: guildOne,
        client: fakeClient,
        channel: { id: 'ch_main', name: 'general' },
        author: unlinkedAlice,
        member: { displayName: 'Alice Gamer' },
        system: false,
        createdTimestamp: t0 + 70 * 1000,
      },
      store,
      config
    );
    // Another unlinked member sends a message
    await handleMessageCreate(
      {
        id: 'ev4',
        guild: guildOne,
        client: fakeClient,
        channel: { id: 'ch_main', name: 'general' },
        author: unlinkedBob,
        member: { displayName: 'Bob Chat' },
        system: false,
        createdTimestamp: t0 + 80 * 1000,
      },
      store,
      config
    );
    // Bot message excluded
    await handleMessageCreate(
      {
        id: 'ev_bot',
        guild: guildOne,
        client: fakeClient,
        channel: { id: 'ch_main', name: 'general' },
        author: { id: 'some_bot', username: 'HelperBot', bot: true },
        system: false,
        createdTimestamp: t0 + 85 * 1000,
      },
      store,
      config
    );

    // Neither Alice nor Bob called /link
    assert.equal(await store.isUserLinked('m_alice'), false);
    assert.equal(await store.isUserLinked('m_bob'), false);

    const statsAlice = await store.getUserMessageStats('srv_one', 'm_alice');
    assert.equal(statsAlice.message_count, 3);
    assert.equal(statsAlice.total_xp, 40); // Anti-spam cooldown prevented 3rd XP award

    // 7-8. Alice sends messages in a second guild -> isolated per guild
    await handleGuildMessageInit(guildTwo, store);
    await handleMessageCreate(
      {
        id: 'ev_g2_1',
        guild: guildTwo,
        client: fakeClient,
        channel: { id: 'ch_two', name: 'lobby' },
        author: unlinkedAlice,
        member: { displayName: 'Alice Gamer' },
        system: false,
        createdTimestamp: t0 + 90 * 1000,
      },
      store,
      config
    );

    const g1Analytics = await store.getTopMessagesAnalytics('srv_one');
    const g2Analytics = await store.getTopMessagesAnalytics('srv_two');
    assert.equal(g1Analytics.summary.totalMessages, 4);
    assert.equal(g1Analytics.summary.totalMembers, 2);
    assert.equal(g1Analytics.leaderboard[0].userId, 'm_alice');
    assert.equal(g1Analytics.leaderboard[0].messageCount, 3);
    assert.equal(g2Analytics.summary.totalMessages, 1);
    assert.equal(g2Analytics.summary.totalMembers, 1);

    // 10-11. Multiple unlinked users add up to 12 members -> pagination works across pages
    for (let i = 1; i <= 10; i += 1) {
      await handleMessageCreate(
        {
          id: `ev_extra_${i}`,
          guild: guildOne,
          client: fakeClient,
          channel: { id: 'ch_main', name: 'general' },
          author: { id: `m_extra_${i}`, username: `member${i}`, bot: false, displayAvatarURL: () => null },
          member: { displayName: `Member ${i}` },
          system: false,
          createdTimestamp: t0 + i * 100,
        },
        store,
        config
      );
    }

    const page1Cmd = makeCommandInteraction({ commandName: 'topmsg', user: unlinkedBob, guild: guildOne, client: fakeClient });
    await commandMap.get('topmsg').execute(page1Cmd, store);
    const p1Reply = page1Cmd.getReply();
    assert.equal(p1Reply.flags, undefined); // Public to server
    const p1Embed = p1Reply.embeds[0].toJSON();
    assert.equal(p1Embed.title, 'Top Messages • Arcade Realm');
    assert.match(p1Embed.description, /Alice Gamer.*\*\*3\*\* messages/);
    assert.match(p1Embed.footer.text, /Page 1\/2/);

    // Different user clicks Next ▶ -> works cleanly and produces Page 2/2
    const nextBtn = makeComponentInteraction({
      customId: 'pg:topmsg:m_bob:2:members:all:next',
      user: unlinkedAlice,
      guild: guildOne,
      ownerId: 'm_bob',
      isSourceEphemeral: false,
      client: fakeClient,
    });
    await handleButtonInteraction(nextBtn, store);
    const nextPayload = nextBtn.getReply() || nextBtn.getUpdate();
    assert.match(nextPayload.embeds[0].toJSON().footer.text, /Page 2\/2/);

    // 12. DM restriction
    const dmCmd = makeCommandInteraction({ commandName: 'topmsg', user: unlinkedAlice, guild: null, client: fakeClient });
    await commandMap.get('topmsg').execute(dmCmd, store);
    assert.match(
      dmCmd.getReply().embeds[0].toJSON().description,
      /^Top Messages is available inside a Discord server\.$/
    );

    // 13. Bot restarts without losing statistics
    db.close();
    db = await openDatabase(dbFile);
    store = createStore(db);
    const afterRestart = await store.getTopMessagesAnalytics('srv_one');
    assert.equal(afterRestart.summary.totalMessages, 14);
    assert.equal(afterRestart.summary.totalMembers, 12);
    assert.equal(afterRestart.leaderboard[0].userId, 'm_alice');
    assert.equal(afterRestart.leaderboard[0].totalXp, 40);

    // 14. Legacy message_counts safe migration preserves counts without fabricating XP/levels
    await db.execute({
      sql: `INSERT OR IGNORE INTO message_counts (guild_id, user_id, message_count, last_message_at)
            VALUES (?, ?, ?, ?)`,
      args: ['srv_one', 'legacy_user', 250, t0],
    });
    db.close();
    db = await openDatabase(dbFile);
    store = createStore(db);
    const legacyMigrated = await store.getUserMessageStats('srv_one', 'legacy_user');
    assert.equal(legacyMigrated.message_count, 250);
    assert.equal(legacyMigrated.total_xp, 0);
    assert.equal(legacyMigrated.level, 0);

    db.close();
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows may briefly hold SQLite WAL handle after close
    }
  }
});
