require('dotenv').config();
const { startServer } = require('./web/server');
const { startBot } = require('./bot');
const { validateConfig } = require('./fastspring/catalog');

async function main() {
  // Fail fast if src/config.js names a product that isn't in the live catalog.
  await validateConfig();

  // Start the Express server first so the /webhook endpoint is ready before the
  // bot begins accepting Discord interactions.
  await startServer();
  await startBot();
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
