import { config } from './src/config.js';
import { createApp } from './src/app.js';
import { migrate, pool } from './src/db.js';
import { log } from './src/logger.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// RDS can still be starting when the task starts, so retry for about a minute before giving up.
async function migrateWithRetry(attempts = 12, delayMs = 5000) {
  for (let i = 1; ; i++) {
    try {
      await migrate();
      return;
    } catch (err) {
      if (i >= attempts) throw err;
      log('warn', 'database not ready, retrying', { attempt: i, error: err.message });
      await sleep(delayMs);
    }
  }
}

async function main() {
  await migrateWithRetry();

  const server = createApp().listen(config.port, () => {
    log('info', 'preflight-api listening', { port: config.port });
  });
  // Longer than the ALB idle timeout (60 s), so the ALB never reuses a connection the server just closed.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    log('info', 'shutting down', { signal });
    // ECS waits 30 s after SIGTERM: finish in-flight requests, then close the pool.
    setTimeout(() => process.exit(1), 25_000).unref();
    server.close(async () => {
      await pool.end().catch(() => {});
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (err) => {
  log('error', 'unhandled rejection', { error: String(err?.message || err) });
  process.exit(1);
});

main().catch((err) => {
  log('error', 'startup failed', { error: err.message });
  process.exit(1);
});
