import mongoose from 'mongoose';
import { Company } from '../../models/Company.js';
import { DiscoveryRun } from '../../models/DiscoveryRun.js';
import { IngestError } from '../../models/IngestError.js';
import { JobVersion } from '../../models/JobVersion.js';
import { ManualJob } from '../../models/ManualJob.js';
import { PublicJob } from '../../models/PublicJob.js';
import { RawPayload } from '../../models/RawPayload.js';
import { UserJob } from '../../models/UserJob.js';

const STORAGE_MODELS = [
  PublicJob,
  JobVersion,
  Company,
  DiscoveryRun,
  UserJob,
  ManualJob,
  RawPayload,
  IngestError,
];

/**
 * Explicitly create all indexes defined on storage models without relying on autoIndex in production.
 */
export async function ensureStorageIndexes({ sync = false } = {}) {
  const results = [];
  for (const Model of STORAGE_MODELS) {
    if (sync) {
      await Model.syncIndexes();
    } else {
      await Model.createIndexes();
    }
    results.push(Model.collection.collectionName);
  }
  return results;
}

/**
 * Inspect the execution plan for the primary UserJob inbox query to prove index usage.
 */
export async function explainInboxQuery({ userId, status = 'new', minScore = 0, limit = 30 }) {
  const uid = mongoose.isValidObjectId(userId) ? new mongoose.Types.ObjectId(String(userId)) : userId;
  const match = {
    userId: uid,
    status,
    ...(minScore > 0 ? { matchScore: { $gte: minScore } } : {}),
  };
  return UserJob.find(match)
    .sort({ matchScore: -1, _id: -1 })
    .limit(limit)
    .explain('executionStats');
}
