const path = require('node:path');
const { getConfig } = require('../src/config');
const { openDatabase } = require('../src/db/database');
const { createStore } = require('../src/db/store');
const { createWebHandler } = require('../src/web/server');

let handlerPromise = null;

async function getHandler() {
  if (!handlerPromise) {
    handlerPromise = (async () => {
      const config = getConfig();
      const dbConfig =
        !config.tursoUrl && process.env.VERCEL
          ? { dbPath: ':memory:' }
          : config;

      const db = await openDatabase(dbConfig);
      const store = createStore(db);
      return createWebHandler({
        store,
        config,
        client: null,
        publicDir: path.resolve(__dirname, '../public'),
      });
    })();
  }
  return handlerPromise;
}

module.exports = async function vercelHandler(req, res) {
  const handle = await getHandler();
  return handle(req, res);
};
