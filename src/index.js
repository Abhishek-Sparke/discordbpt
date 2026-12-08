const {
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  Partials,
} = require('discord.js');
const { getConfig, assertConfig } = require('./config');
const { openDatabase } = require('./db/database');
const { createStore } = require('./db/store');
const { commandMap } = require('./commands');
const { resolveGuildMember } = require('./commands/helpers');
const { performLink } = require('./commands/link');
const { handlePresenceUpdate, seedActivePresences } = require('./trackers/presenceTracker');
const { handleVoiceStateUpdate, seedActiveVoiceStates } = require('./trackers/voiceTracker');
const { handleMessageCreate } = require('./trackers/messageTracker');
const { startWebServer } = require('./web/server');
const {
  buildUnlinkedNotice,
  buildLinkSuccessPayload,
  buildStatusPayload,
  buildRecentGamesPayload,
  buildRotationPayload,
  buildHoursPayload,
  buildRecentVcPayload,
  buildMostVcPayload,
  buildTopMsgPayload,
} = require('./utils/views');

const VIEW_BUILDERS = {
  status: (store, guildId, user, member) => buildStatusPayload(store, guildId, user, member),
  recent: (store, guildId, user) => buildRecentGamesPayload(store, guildId, user),
  rotation: (store, guildId, user) => buildRotationPayload(store, guildId, user, 30),
  hours: (store, guildId, user) => buildHoursPayload(store, guildId, user),
  recvc: (store, guildId, user) => buildRecentVcPayload(store, guildId, user),
  mvc: (store, guildId, user) => buildMostVcPayload(store, guildId, user, false),
  topmsg: (store, guildId, user) => buildTopMsgPayload(store, guildId, user),
};

async function handleButtonInteraction(interaction, store) {
  if (interaction.customId === 'action:link_self') {
    const payload = await performLink(interaction, store);
    await interaction.reply(payload);
    return;
  }

  if (!interaction.customId.startsWith('cmd:')) return;

  const [, viewName, targetUserId] = interaction.customId.split(':');
  const buildView = VIEW_BUILDERS[viewName];
  if (!buildView) return;

  if (!(await store.isUserLinked(interaction.user.id))) {
    await interaction.reply(buildUnlinkedNotice(interaction.user, true));
    return;
  }

  const targetUser =
    targetUserId === interaction.user.id
      ? interaction.user
      : await interaction.client.users.fetch(targetUserId).catch(() => null);

  if (!targetUser || !(await store.isUserLinked(targetUser.id))) {
    await interaction.reply(
      buildUnlinkedNotice(targetUser || interaction.user, targetUser?.id === interaction.user.id)
    );
    return;
  }

  const member =
    viewName === 'status'
      ? await resolveGuildMember(interaction.client, interaction.guild, targetUser.id)
      : null;

  const payload = await buildView(store, interaction.guildId, targetUser, member);
  if (interaction.user.id === targetUser.id) {
    await interaction.update(payload);
  } else {
    await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
  }
}

async function handleDirectMessage(message, store) {
  if (message.guild || !message.author || message.author.bot || message.system) return;

  const linkedUser = await store.getLinkedUser(message.author.id);
  if (!linkedUser) {
    const notice = buildUnlinkedNotice(message.author, true);
    await message.reply({ embeds: notice.embeds, components: notice.components });
    return;
  }

  const keyword = (message.content || '').trim().toLowerCase().replace(/^[!/]+/, '').split(/\s+/)[0];
  const buildView = VIEW_BUILDERS[keyword];
  if (buildView) {
    const member =
      keyword === 'status'
        ? await resolveGuildMember(message.client, null, message.author.id)
        : null;
    await message.reply(await buildView(store, null, message.author, member));
    return;
  }

  await message.reply(buildLinkSuccessPayload(message.author, linkedUser));
}

async function main() {
  const config = getConfig();
  assertConfig(config, { requireToken: true, requireClientId: false });

  const db = await openDatabase(config);
  const store = createStore(db);

  // Close any stale open sessions left over from an unexpected crash.
  await store.flushAllActiveSessions();

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildPresences,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.DirectMessages,
    ],
    partials: [Partials.Channel],
  });

  async function syncKnownGuild(guild) {
    await store.upsertKnownGuild({
      guildId: guild.id,
      name: guild.name,
      iconUrl: guild.iconURL({ size: 128 }) || null,
      memberCount: guild.memberCount || 0,
    });
  }

  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`Logged in as ${readyClient.user.tag}`);
    try {
      for (const guild of readyClient.guilds.cache.values()) {
        await syncKnownGuild(guild);
      }
      await seedActivePresences(readyClient, store);
      await seedActiveVoiceStates(readyClient, store);
      console.log('Active PC game and VC sessions seeded.');
    } catch (err) {
      console.error('Error seeding active sessions:', err);
    }
  });

  client.on(Events.GuildCreate, async (guild) => {
    try {
      await syncKnownGuild(guild);
    } catch (err) {
      console.error('GuildCreate sync error:', err);
    }
  });

  client.on(Events.GuildDelete, async (guild) => {
    try {
      await store.deleteKnownGuild(guild.id);
    } catch (err) {
      console.error('GuildDelete sync error:', err);
    }
  });

  client.on(Events.PresenceUpdate, async (oldPresence, newPresence) => {
    try {
      await handlePresenceUpdate(oldPresence, newPresence, store);
    } catch (err) {
      console.error('PresenceUpdate error:', err);
    }
  });

  client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
    try {
      await handleVoiceStateUpdate(oldState, newState, store);
    } catch (err) {
      console.error('VoiceStateUpdate error:', err);
    }
  });

  client.on(Events.MessageCreate, async (message) => {
    try {
      await handleMessageCreate(message, store);
      await handleDirectMessage(message, store);
    } catch (err) {
      console.error('MessageCreate error:', err);
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (interaction.isChatInputCommand()) {
        const command = commandMap.get(interaction.commandName);
        if (!command) return;
        await command.execute(interaction, store);
        return;
      }

      if (interaction.isButton()) {
        await handleButtonInteraction(interaction, store);
      }
    } catch (err) {
      console.error('InteractionCreate error:', err);
      const errorMsg = {
        content: 'Something went wrong while processing that action.',
        flags: MessageFlags.Ephemeral,
      };
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(errorMsg).catch(() => {});
      } else if (interaction.isRepliable()) {
        await interaction.reply(errorMsg).catch(() => {});
      }
    }
  });

  let webHandle = null;
  startWebServer({ store, config, client })
    .then((handle) => {
      webHandle = handle;
      console.log(`Web dashboard running at http://localhost:${handle.port}`);
    })
    .catch((err) => {
      console.error('Failed to start web dashboard:', err);
    });

  const shutdown = async (signal) => {
    console.log(`Received ${signal}, flushing active sessions...`);
    try {
      if (webHandle) await webHandle.close();
      await store.flushAllActiveSessions();
      db.close();
    } catch (err) {
      console.error('Error during shutdown:', err);
    }
    client.destroy();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  await client.login(config.token);
}

if (process.env.VERCEL) {
  module.exports = require('../api/index');
} else {
  main().catch((err) => {
    console.error('Fatal startup error:', err);
    process.exit(1);
  });
}
