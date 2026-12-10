import mongoose from 'mongoose';
import { Company } from '../../models/Company.js';
import { DiscoveryRun } from '../../models/DiscoveryRun.js';
import { DiscoveryUserRun } from '../../models/DiscoveryUserRun.js';
import { IngestError } from '../../models/IngestError.js';
import { Job } from '../../models/Job.js';
import { JobVersion } from '../../models/JobVersion.js';
import { ManualJob } from '../../models/ManualJob.js';
import { PublicJob } from '../../models/PublicJob.js';
import { RawPayload } from '../../models/RawPayload.js';
import { SourceRegistry } from '../../models/SourceRegistry.js';
import { UserJob } from '../../models/UserJob.js';
import { computeJobFingerprint } from './saveJobService.js';

const STORAGE_MODELS = [
  PublicJob,
  JobVersion,
  Company,
  DiscoveryRun,
  DiscoveryUserRun,
  UserJob,
  ManualJob,
  RawPayload,
  IngestError,
  SourceRegistry,
];

const LEGACY_JOB_INDEX_NAMES = new Set([
  'userId_1',
  'userId_1_status_1_order_1',
  'userId_1_company_1_title_1',
  'canonicalUrlHash_1',
  'jdFingerprint_1',
  'followUpDate_1',
  'status_1',
]);

async function hasCollection(db, name) {
  const cols = await db.listCollections({ name }, { nameOnly: true }).toArray();
  return cols.length > 0;
}

/**
 * Reconcile legacy documents/indexes in `jobs` before enforcing `PublicJob` unique indexes:
 *  1) Move legacy private `Job` docs (`userId` present without `fingerprint`) into `tracker_jobs` without data loss.
 *  2) Backfill or deduplicate any remaining docs in `jobs` with missing/null/empty `fingerprint` or invalid `canonicalUrl`.
 *  3) Drop legacy `Job`-only indexes or stale non-unique/non-sparse versions of `fingerprint_1` / `canonicalUrl_1` on `jobs`.
 */
export async function reconcileLegacyJobsCollection(db = mongoose.connection?.db) {
  if (!db) return { migratedToTracker: 0, repairedPublicDocs: 0, dedupedPublicDocs: 0 };

  let migratedToTracker = 0;
  let repairedPublicDocs = 0;
  let dedupedPublicDocs = 0;

  if (await hasCollection(db, 'jobs')) {
    const jobsCol = db.collection('jobs');
    const trackerCol = db.collection('tracker_jobs');

    // 1. Migrate legacy user-scoped tracker documents out of shared `jobs` into `tracker_jobs`
    const legacyPrivateFilter = {
      userId: { $exists: true, $ne: null },
      $or: [{ fingerprint: { $exists: false } }, { fingerprint: null }, { fingerprint: '' }],
    };
    while (true) {
      const batch = await jobsCol.find(legacyPrivateFilter).limit(500).toArray();
      if (batch.length === 0) break;

      await trackerCol.bulkWrite(
        batch.map((doc) => ({
          updateOne: {
            filter: { _id: doc._id },
            update: { $setOnInsert: doc },
            upsert: true,
          },
        })),
        { ordered: false }
      );

      const batchIds = batch.map((d) => d._id);
      const verified = await trackerCol
        .find({ _id: { $in: batchIds } }, { projection: { _id: 1 } })
        .toArray();
      const verifiedIds = verified.map((d) => d._id);
      if (verifiedIds.length > 0) {
        await jobsCol.deleteMany({ _id: { $in: verifiedIds } });
        migratedToTracker += verifiedIds.length;
      } else {
        break;
      }
    }

    // 2. Backfill missing/null/empty fingerprints on any remaining docs in `jobs`
    const missingFpFilter = {
      $or: [{ fingerprint: { $exists: false } }, { fingerprint: null }, { fingerprint: '' }],
    };
    const missingFpDocs = await jobsCol.find(missingFpFilter).toArray();
    if (missingFpDocs.length > 0) {
      const existingFps = await jobsCol
        .find({ fingerprint: { $type: 'string', $ne: '' } }, { projection: { fingerprint: 1 } })
        .toArray();
      const usedFps = new Set(existingFps.map((d) => d.fingerprint));
      const backfillOps = [];
      const dropIds = [];

      for (const doc of missingFpDocs) {
        if (!doc.title && !doc.company) {
          dropIds.push(doc._id);
          continue;
        }
        const fp = computeJobFingerprint({
          company: doc.company || 'unknown',
          normalizedTitle: doc.normalizedTitle || doc.title || String(doc._id),
          locations: Array.isArray(doc.locations) ? doc.locations : [],
          remoteType: doc.remoteType || 'unknown',
        });
        if (usedFps.has(fp)) {
          dropIds.push(doc._id);
          continue;
        }
        usedFps.add(fp);
        backfillOps.push({
          updateOne: {
            filter: { _id: doc._id },
            update: { $set: { fingerprint: fp } },
          },
        });
      }

      if (backfillOps.length > 0) {
        await jobsCol.bulkWrite(backfillOps, { ordered: false });
        repairedPublicDocs += backfillOps.length;
      }
      if (dropIds.length > 0) {
        await jobsCol.deleteMany({ _id: { $in: dropIds } });
        dedupedPublicDocs += dropIds.length;
      }
    }

    // 3. Remove null/empty canonicalUrl fields so unique sparse index never collides on ""/null
    await jobsCol.updateMany(
      { $or: [{ canonicalUrl: null }, { canonicalUrl: '' }] },
      { $unset: { canonicalUrl: '' } }
    );

    // 4. Deduplicate any pre-existing duplicate fingerprints or duplicate canonicalUrls
    const dupFps = await jobsCol
      .aggregate([
        { $match: { fingerprint: { $type: 'string', $ne: '' } } },
        { $sort: { updatedAt: -1, _id: -1 } },
        { $group: { _id: '$fingerprint', ids: { $push: '$_id' }, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
      ])
      .toArray();
    for (const grp of dupFps) {
      const duplicateIds = grp.ids.slice(1);
      if (duplicateIds.length > 0) {
        await jobsCol.deleteMany({ _id: { $in: duplicateIds } });
        dedupedPublicDocs += duplicateIds.length;
      }
    }

    const dupUrls = await jobsCol
      .aggregate([
        { $match: { canonicalUrl: { $type: 'string', $ne: '' } } },
        { $sort: { updatedAt: -1, _id: -1 } },
        { $group: { _id: '$canonicalUrl', ids: { $push: '$_id' }, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
      ])
      .toArray();
    for (const grp of dupUrls) {
      const dupUrlIds = grp.ids.slice(1);
      if (dupUrlIds.length > 0) {
        await jobsCol.updateMany({ _id: { $in: dupUrlIds } }, { $unset: { canonicalUrl: '' } });
      }
    }

    // 5. Drop legacy `Job` indexes or misconfigured `fingerprint_1` / `canonicalUrl_1` indexes on `jobs`
    const existingIndexes = await jobsCol.indexes().catch(() => []);
    for (const idx of existingIndexes) {
      if (
        LEGACY_JOB_INDEX_NAMES.has(idx.name) ||
        (idx.name === 'fingerprint_1' && !idx.unique) ||
        (idx.name === 'canonicalUrl_1' && (!idx.unique || !idx.sparse))
      ) {
        await jobsCol.dropIndex(idx.name).catch(() => {});
      }
    }
  }

  // Defensive cleanup for `companies` unique normalizedName index
  if (await hasCollection(db, 'companies')) {
    const companiesCol = db.collection('companies');
    await companiesCol.deleteMany({
      $or: [{ normalizedName: { $exists: false } }, { normalizedName: null }, { normalizedName: '' }],
    });
    const dupCompanies = await companiesCol
      .aggregate([
        { $sort: { updatedAt: -1, _id: -1 } },
        { $group: { _id: '$normalizedName', ids: { $push: '$_id' }, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
      ])
      .toArray();
    for (const grp of dupCompanies) {
      if (grp.ids.length > 1) {
        await companiesCol.deleteMany({ _id: { $in: grp.ids.slice(1) } });
      }
    }
  }

  if (migratedToTracker > 0 || repairedPublicDocs > 0 || dedupedPublicDocs > 0) {
    console.log(
      `[db] Reconciled legacy jobs collection: migrated=${migratedToTracker} to tracker_jobs, repaired=${repairedPublicDocs}, deduped=${dedupedPublicDocs}`
    );
  }

  return { migratedToTracker, repairedPublicDocs, dedupedPublicDocs };
}

/**
 * Explicitly create all indexes defined on storage models without relying on autoIndex in production.
 */
export async function ensureStorageIndexes({ sync = false } = {}) {
  if (mongoose.connection?.readyState === 1 && mongoose.connection?.db) {
    await reconcileLegacyJobsCollection(mongoose.connection.db);
  }

  const results = [];
  for (const Model of STORAGE_MODELS) {
    if (sync) {
      await Model.syncIndexes();
    } else {
      await Model.createIndexes();
    }
    results.push(Model.collection.collectionName);
  }
  await Job.createIndexes();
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
