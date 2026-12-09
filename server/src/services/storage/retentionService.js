import mongoose from 'mongoose';
import { IngestError } from '../../models/IngestError.js';
import { JobVersion } from '../../models/JobVersion.js';
import { ManualJob } from '../../models/ManualJob.js';
import { PublicJob } from '../../models/PublicJob.js';
import { RawPayload } from '../../models/RawPayload.js';
import { UserJob } from '../../models/UserJob.js';
import { Company } from '../../models/Company.js';
import { DiscoveryRun } from '../../models/DiscoveryRun.js';
import { Job } from '../../models/Job.js';

const DEFAULT_ATLAS_LIMIT_MB = Number(process.env.ATLAS_STORAGE_LIMIT_MB || 512);

/**
 * Enforce retention rules on `jobs`, `job_versions`, `user_jobs`, and `raw_payloads`:
 * - Drop embeddings on closed shared jobs.
 * - Delete shared jobs closed > 30 days ago ONLY if no user has saved/applied/tracked them (dismissed-only is prunable).
 * - Prune heavy fields from dismissed `user_jobs` older than 14 days while keeping `{ userId, jobId, status }`.
 */
export async function pruneStorageData({
  now = new Date(),
  closedRetentionDays = 30,
  dismissedRetentionDays = 14,
} = {}) {
  const closedCutoff = new Date(now.getTime() - closedRetentionDays * 24 * 60 * 60 * 1000);
  const dismissedCutoff = new Date(now.getTime() - dismissedRetentionDays * 24 * 60 * 60 * 1000);

  // 1. Drop embeddings on all closed jobs immediately to reclaim vector space
  const embResult = await PublicJob.updateMany(
    { status: 'closed', 'embedding.vector': { $exists: true, $ne: null } },
    { $unset: { embedding: 1 } }
  );

  // 2. Identify closed shared jobs older than closedCutoff
  const expiredClosedJobs = await PublicJob.find({
    status: 'closed',
    closedAt: { $ne: null, $lt: closedCutoff },
  })
    .select('_id')
    .lean();

  let deletedClosedJobs = 0;
  let keptSavedClosedJobs = 0;
  let deletedJobVersions = 0;
  let deletedOrphanDismissedLinks = 0;

  if (expiredClosedJobs.length > 0) {
    const expiredIds = expiredClosedJobs.map((j) => j._id);
    // Keep any job saved/applied/tracked (status != 'dismissed' and != 'new') by any user
    const activeLinks = await UserJob.find({
      jobId: { $in: expiredIds },
      status: { $in: ['saved', 'applied', 'interview', 'offer', 'rejected'] },
    })
      .select('jobId')
      .lean();

    const protectedSet = new Set(activeLinks.map((u) => String(u.jobId)));
    const deletableIds = expiredIds.filter((id) => !protectedSet.has(String(id)));
    keptSavedClosedJobs = expiredIds.length - deletableIds.length;

    if (deletableIds.length > 0) {
      const [jobDelRes, verDelRes, userLinkDelRes] = await Promise.all([
        PublicJob.deleteMany({ _id: { $in: deletableIds } }),
        JobVersion.deleteMany({ jobId: { $in: deletableIds } }),
        UserJob.deleteMany({ jobId: { $in: deletableIds }, status: { $in: ['new', 'dismissed'] } }),
      ]);
      deletedClosedJobs = jobDelRes.deletedCount || 0;
      deletedJobVersions = verDelRes.deletedCount || 0;
      deletedOrphanDismissedLinks = userLinkDelRes.deletedCount || 0;
    }
  }

  // 3. Strip heavy fields on dismissed user_jobs older than 14 days
  const dismissedRes = await UserJob.updateMany(
    {
      status: 'dismissed',
      dismissedHeavyPruned: { $ne: true },
      statusUpdatedAt: { $lt: dismissedCutoff },
    },
    {
      $set: {
        dismissedHeavyPruned: true,
        whyMatched: [],
        whatsMissing: [],
        tags: [],
        events: [],
        notesEncrypted: null,
        snapshotEncrypted: null,
        resumeNoteEncrypted: null,
        appliedAnswersEncrypted: null,
        contactNotesEncrypted: null,
      },
      $unset: { scoreBreakdown: 1 },
    }
  );

  return {
    prunedAt: now.toISOString(),
    droppedClosedEmbeddings: embResult.modifiedCount ?? 0,
    deletedClosedJobs,
    keptSavedClosedJobs,
    deletedJobVersions,
    deletedOrphanDismissedLinks,
    prunedOldDismissedUserJobs: dismissedRes.modifiedCount ?? 0,
  };
}

/**
 * Compute per-collection document counts, storage byte sizes, largest contributors, and 70% capacity alerts.
 */
export async function getStorageMetrics({ atlasLimitMb = DEFAULT_ATLAS_LIMIT_MB } = {}) {
  const models = [
    PublicJob,
    JobVersion,
    UserJob,
    ManualJob,
    Company,
    DiscoveryRun,
    RawPayload,
    IngestError,
    Job,
  ];

  const db = mongoose.connection?.readyState === 1 ? mongoose.connection.db : null;
  const collections = [];
  let totalDataBytes = 0;
  let totalStorageBytes = 0;
  let totalIndexBytes = 0;

  for (const Model of models) {
    const colName = Model.collection.collectionName;
    const count = await Model.countDocuments().catch(() => 0);
    let dataBytes = 0;
    let storageBytes = 0;
    let indexBytes = 0;

    if (db) {
      try {
        const stats = await db.command({ collStats: colName });
        dataBytes = Number(stats.size || 0);
        storageBytes = Number(stats.storageSize || 0);
        indexBytes = Number(stats.totalIndexSize || 0);
      } catch {
        // Fallback estimation when collStats is restricted on shared tier
        dataBytes = count * 1024;
        storageBytes = dataBytes;
      }
    }

    totalDataBytes += dataBytes;
    totalStorageBytes += storageBytes;
    totalIndexBytes += indexBytes;

    collections.push({
      collection: colName,
      documents: count,
      dataBytes,
      storageBytes,
      indexBytes,
      totalBytes: storageBytes + indexBytes,
      sizeMb: Number(((storageBytes + indexBytes) / (1024 * 1024)).toFixed(3)),
    });
  }

  let dbStatsTotalMb = Number(((totalStorageBytes + totalIndexBytes) / (1024 * 1024)).toFixed(3));
  if (db) {
    try {
      const dbStats = await db.stats();
      const mongoReportedMb = Number(
        (((dbStats.storageSize || 0) + (dbStats.indexSize || 0)) / (1024 * 1024)).toFixed(3)
      );
      if (mongoReportedMb > 0) dbStatsTotalMb = mongoReportedMb;
    } catch {
      // Keep summed collection total
    }
  }

  collections.sort((a, b) => b.totalBytes - a.totalBytes);
  const limitMb = Math.max(1, Number(atlasLimitMb || 512));
  const usagePct = Number(Math.min(100, (dbStatsTotalMb / limitMb) * 100).toFixed(1));

  return {
    checkedAt: new Date().toISOString(),
    atlasLimitMb: limitMb,
    usedMb: dbStatsTotalMb,
    usagePct,
    warning70Pct: usagePct >= 70,
    totalDataBytes,
    totalStorageBytes,
    totalIndexBytes,
    biggestContributors: collections.slice(0, 5),
    collections,
  };
}
