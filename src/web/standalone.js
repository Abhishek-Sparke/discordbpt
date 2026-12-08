const { getConfig } = require('../config');
const { openDatabase } = require('../db/database');
const { createStore } = require('../db/store');
const { startWebServer } = require('./server');

async function main() {
  const config = getConfig();
  const db = await openDatabase(config);
  const store = createStore(db);

  const handle = await startWebServer({ store, config, client: null });
  console.log(`Standalone web dashboard running at http://localhost:${handle.port}`);

  const shutdown = async () => {
    await handle.close();
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Web server failed to start:', err);
  process.exit(1);
});
