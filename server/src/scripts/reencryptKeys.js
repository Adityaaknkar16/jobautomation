import { connectDB, disconnectDB } from '../config/db.js';
import { env } from '../config/env.js';
import { User } from '../models/User.js';
import { UserJob } from '../models/UserJob.js';
import { ManualJob } from '../models/ManualJob.js';
import {
  decryptDataKey,
  encryptDataKey,
  generateDataKey,
  rotateEnvelopeCiphertext,
  rotateMasterWrapping,
} from '../utils/encryption.js';

/**
 * Rotate master key wrapping for all user DEKs and optionally rotate every user's DEK across
 * encrypted `user_jobs` & `manual_jobs` envelopes (`{ v, iv, tag, ct }`).
 */
export async function runKeyRotationBatch({
  rotateUserDeks = false,
  targetMasterVersion = env.activeMasterKeyVersion,
} = {}) {
  const users = await User.find({}).select('+dataKeyCiphertext +twoFactorSecretEncrypted');
  let masterRewrapped = 0;
  let userDekRotated = 0;

  for (const user of users) {
    if (rotateUserDeks) {
      const oldDek = decryptDataKey(user.dataKeyCiphertext);
      const newDek = generateDataKey();
      const nextKeyVer = `dek_${Date.now()}`;

      const userJobs = await UserJob.find({ userId: user._id });
      for (const uj of userJobs) {
        let dirty = false;
        for (const f of [
          'notesEncrypted',
          'snapshotEncrypted',
          'resumeNoteEncrypted',
          'appliedAnswersEncrypted',
          'contactNotesEncrypted',
        ]) {
          if (uj[f]) {
            uj[f] = rotateEnvelopeCiphertext(uj[f], oldDek, newDek, nextKeyVer);
            dirty = true;
          }
        }
        if (dirty) await uj.save();
      }

      const manualJobs = await ManualJob.find({ userId: user._id });
      for (const mj of manualJobs) {
        let dirty = false;
        for (const f of ['applyUrlEncrypted', 'descriptionEncrypted', 'notesEncrypted']) {
          if (mj[f]) {
            mj[f] = rotateEnvelopeCiphertext(mj[f], oldDek, newDek, nextKeyVer);
            dirty = true;
          }
        }
        if (dirty) await mj.save();
      }

      user.dataKeyCiphertext = encryptDataKey(newDek, env.masterKeys, targetMasterVersion);
      user.dataKeyVersion = targetMasterVersion;
      await user.save();
      userDekRotated += 1;
    } else if (user.dataKeyVersion !== targetMasterVersion) {
      const rotated = rotateMasterWrapping(user.dataKeyCiphertext, env.masterKeys, targetMasterVersion);
      user.dataKeyCiphertext = rotated.dataKeyCiphertext;
      user.dataKeyVersion = rotated.dataKeyVersion;
      await user.save();
      masterRewrapped += 1;
    }
  }

  return {
    masterRewrapped,
    userDekRotated,
    targetMasterVersion,
  };
}

if (process.argv[1] && process.argv[1].endsWith('reencryptKeys.js')) {
  const rotateUserDeks = process.argv.includes('--rotate-deks');
  connectDB(env.mongodbUri)
    .then(async () => {
      const res = await runKeyRotationBatch({ rotateUserDeks });
      console.log('[reencryptKeys] Result:', JSON.stringify(res, null, 2));
    })
    .catch((err) => {
      console.error('[reencryptKeys] Failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectDB();
    });
}
