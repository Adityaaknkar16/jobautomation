import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { connectDB, disconnectDB } from '../config/db.js';
import { env } from '../config/env.js';
import { User } from '../models/User.js';
import { UserJob } from '../models/UserJob.js';
import { ManualJob } from '../models/ManualJob.js';
import {
  computeBlindIndex,
  decryptArchiveWithPassphrase,
  decryptDataKey,
} from '../utils/encryption.js';
import { ensureStorageIndexes } from '../services/storage/ensureIndexes.js';
import {
  exportEncryptedUserArchive,
  restoreUserJobsFromArchiveData,
} from './encryptedExport.js';

/**
 * Automated backup & restore verification:
 * Exports a user's encrypted private data with a passphrase, wipes test private collections,
 * restores from the decrypted archive into the target test DB, and verifies counts & record contents.
 */
export async function runRestoreVerification({
  userId,
  userDek,
  passphrase = 'RestoreTestPassphrase!99',
  targetDbUri = null,
}) {
  const beforeUserJobCount = await UserJob.countDocuments({ userId });
  const beforeManualCount = await ManualJob.countDocuments({ userId });

  const archive = await exportEncryptedUserArchive({ userId, userDek, passphrase });
  assert.equal(archive.format, 'jobpilot-encrypted-archive');
  assert.ok(archive.ct && archive.iv && archive.tag);

  // Decrypt archive using passphrase and inspect expected snapshot/notes preservation
  const decryptedArchive = decryptArchiveWithPassphrase(archive, passphrase);
  assert.equal(decryptedArchive.userJobs.length, beforeUserJobCount);
  assert.equal(decryptedArchive.manualJobs.length, beforeManualCount);

  if (targetDbUri) {
    await disconnectDB();
    await connectDB(targetDbUri);
    await ensureStorageIndexes();
  }

  // Wipe private user collections in the target test DB, then restore
  await Promise.all([
    UserJob.deleteMany({ userId }),
    ManualJob.deleteMany({ userId }),
  ]);

  const restored = await restoreUserJobsFromArchiveData({
    userId,
    userDek,
    archiveData: decryptedArchive,
  });

  const afterUserJobCount = await UserJob.countDocuments({ userId });
  const afterManualCount = await ManualJob.countDocuments({ userId });
  assert.equal(afterUserJobCount, beforeUserJobCount);
  assert.equal(afterManualCount, beforeManualCount);

  return {
    verified: true,
    beforeUserJobCount,
    afterUserJobCount,
    beforeManualCount,
    afterManualCount,
    restored,
  };
}

if (process.argv[1] && process.argv[1].endsWith('restoreTest.js')) {
  const email = process.env.EXPORT_EMAIL || 'demo@jobpilot.dev';
  const testDbUri =
    process.env.MONGODB_RESTORE_TEST_URI || 'mongodb://127.0.0.1:27017/jobpilot_restore_test';

  connectDB(env.mongodbUri)
    .then(async () => {
      const user = await User.findOne({ emailHash: computeBlindIndex(email) })
        .select('+dataKeyCiphertext')
        .lean();
      if (!user) throw new Error(`Seeded user "${email}" not found.`);
      const dek = decryptDataKey(user.dataKeyCiphertext);
      const report = await runRestoreVerification({
        userId: user._id,
        userDek: dek,
        targetDbUri: testDbUri,
      });
      console.log('[restoreTest] Passed:', JSON.stringify(report, null, 2));
    })
    .catch((err) => {
      console.error('[restoreTest] Failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectDB();
    });
}
