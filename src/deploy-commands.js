const {
  REST,
  Routes,
  InteractionContextType,
  ApplicationIntegrationType,
} = require('discord.js');
const { getConfig, assertConfig } = require('./config');
const { commandList } = require('./commands');

async function registerCommands() {
  const config = getConfig();
  assertConfig(config, { requireToken: true, requireClientId: true });

  const guildOnly = process.argv.includes('--guild-only');
  const rest = new REST({ version: '10' }).setToken(config.token);

  const body = commandList.map((cmd) => ({
    ...cmd.data.toJSON(),
    contexts: [
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel,
    ],
    integration_types: [
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall,
    ],
  }));

  if (guildOnly && config.guildId) {
    console.log(`Registering ${body.length} guild-only slash command(s) for guild ${config.guildId}...`);
    await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), { body });
    console.log('Guild-only slash commands registered successfully.');
    return;
  }

  console.log(`Registering ${body.length} global slash command(s) for servers and DMs...`);
  await rest.put(Routes.applicationCommands(config.clientId), { body });

  // Remove guild-scoped duplicates so commands do not appear twice in your test server.
  if (config.guildId) {
    await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), { body: [] });
    console.log(`Cleared duplicate guild commands for guild ${config.guildId}.`);
  }

  console.log('Global slash commands registered successfully (works in servers and private DMs).');
}

registerCommands().catch((err) => {
  console.error('Failed to register slash commands:', err);
  process.exitCode = 1;
});
