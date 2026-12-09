import { connectDB, disconnectDB } from '../config/db.js';
import { env } from '../config/env.js';
import { pruneStorageData, getStorageMetrics } from '../services/storage/retentionService.js';

async function main() {
  await connectDB(env.mongodbUri);
  const res = await pruneStorageData();
  const stats = await getStorageMetrics();
  console.log('[prune] Retention cleanup complete:', JSON.stringify({ ...res, storage: stats }, null, 2));
}

main()
  .catch((err) => {
    console.error('[prune] Failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDB();
  });
