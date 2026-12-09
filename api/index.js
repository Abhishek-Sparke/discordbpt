const path = require('node:path');
const { getConfig } = require('../src/config');
const { openDatabase } = require('../src/db/database');
const { createStore } = require('../src/db/store');
const { createWebHandler } = require('../src/web/server');

let handlerPromise = null;

function createMissingTursoStore() {
  return {
    async getDashboardOverview() {
      return {
        summary: {
          linkedPlayers: 0,
          activeGamersNow: 0,
          activeVcNow: 0,
          totalGameSeconds: 0,
          totalVcSeconds: 0,
          totalMessages: 0,
        },
        players: [],
        topGamers: [],
        topGames: [],
        topMessagers: [],
        mostVc: { totalSeconds: 0, sessionCount: 0, topChannels: [], peakHours: [], hourBuckets: [] },
      };
    },
    async listKnownGuilds() {
      return [];
    },
    async getLinkedUser() {
      return null;
    },
    async getXpLeaderboard() {
      return { entries: [], summary: { totalMembers: 0, totalXp: 0, topMember: null } };
    },
    async getMemberXpStats() {
      return null;
    },
    async getGuildMessageSettings() {
      return null;
    },
  };
}

async function getHandler() {
  if (!handlerPromise) {
    handlerPromise = (async () => {
      const config = getConfig();
      const store = config.tursoUrl
        ? createStore(await openDatabase(config))
        : createMissingTursoStore();

      return createWebHandler({
        store,
        config,
        client: null,
        publicDir: path.resolve(__dirname, '../public'),
      });
    })().catch((err) => {
      handlerPromise = null;
      throw err;
    });
  }
  return handlerPromise;
}

module.exports = async function vercelHandler(req, res) {
  try {
    const handle = await getHandler();
    return await handle(req, res);
  } catch (err) {
    console.error('Vercel handler error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Server error', details: err.message }));
    }
  }
};
