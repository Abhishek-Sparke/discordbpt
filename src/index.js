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
const { handlePresenceUpdate, seedActivePresences } = require('./trackers/presenceTracker');
const { handleVoiceStateUpdate, seedActiveVoiceStates } = require('./trackers/voiceTracker');
const { handleMessageCreate, handleGuildMessageInit } = require('./trackers/messageTracker');
const { startWebServer } = require('./web/server');
const {
  handleButtonInteraction,
  handleSelectMenuInteraction,
  handleDirectMessage,
} = require('./bot/interactions');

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
    await handleGuildMessageInit(guild, store, config);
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
      await handleMessageCreate(message, store, config);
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
        return;
      }

      if (interaction.isStringSelectMenu()) {
        await handleSelectMenuInteraction(interaction, store);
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
