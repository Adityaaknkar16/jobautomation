import { env } from './config/env.js';
import { connectDB, disconnectDB } from './config/db.js';
import { ensureStorageIndexes } from './services/storage/ensureIndexes.js';
import { createApp } from './app.js';

async function bootstrap() {
  await connectDB(env.mongodbUri);
  await ensureStorageIndexes();
  console.log(`[db] Connected to MongoDB & ensured storage indexes`);

  const app = createApp();
  const server = app.listen(env.port, () => {
    console.log(`[server] JobPilot API listening on http://localhost:${env.port}/api/v1`);
  });

  const shutdown = async (signal) => {
    console.log(`[server] Received ${signal}, shutting down...`);
    server.close(async () => {
      await disconnectDB();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  console.error('[server] Fatal startup error:', err);
  process.exit(1);
});
