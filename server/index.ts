import pg from 'pg';
import { createApp } from './app.js';
import { startBot } from './bot.js';
import { loadConfig } from './config.js';
import { migrate } from './domain.js';

const config = loadConfig(process.env);
const pool = new pg.Pool({ connectionString: config.DATABASE_URL, connectionTimeoutMillis: 10_000 });
pool.on('error', () => console.error('Idle PostgreSQL connection lost'));
await migrate(pool);
const stopBot = startBot(pool, config);
const server = createApp(pool, config).listen(config.PORT, '0.0.0.0', () => console.log(`Listening on port ${config.PORT}`));
server.requestTimeout = 60_000;
async function shutdown() {
  server.close();
  await stopBot();
  await pool.end();
}
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
