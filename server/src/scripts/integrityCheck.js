import { connectDB, disconnectDB } from '../config/db.js';
import { env } from '../config/env.js';
import { runDataIntegrityAudit } from '../services/storage/integrityService.js';

async function main() {
  await connectDB(env.mongodbUri);
  const report = await runDataIntegrityAudit();
  console.log('[integrity] Report:', JSON.stringify(report, null, 2));
  if (!report.ok) {
    process.exitCode = 2;
  }
}

main()
  .catch((err) => {
    console.error('[integrity] Failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDB();
  });
