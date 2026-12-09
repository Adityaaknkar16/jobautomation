import {
  EMPLOYMENT_TYPES,
  PUBLIC_JOB_STATUSES,
  PublicJob,
  REMOTE_TYPES,
  SENIORITY_LEVELS,
} from '../../models/PublicJob.js';
import { USER_JOB_STATUSES, USER_JOB_VERDICTS, UserJob } from '../../models/UserJob.js';

/**
 * Audit storage invariants: missing fingerprints, orphaned user_jobs, duplicate fingerprints,
 * invalid enum values, and impossible salary/experience/score values.
 */
export async function runDataIntegrityAudit({ sampleLimit = 20 } = {}) {
  const [
    missingFingerprintDocs,
    dupFingerprintAgg,
    invalidPublicEnumDocs,
    impossiblePublicValues,
    userJobLinks,
    invalidUserJobDocs,
    impossibleScoreDocs,
  ] = await Promise.all([
    PublicJob.find({ $or: [{ fingerprint: { $exists: false } }, { fingerprint: '' }] })
      .select('_id title company')
      .limit(sampleLimit)
      .lean(),
    PublicJob.aggregate([
      { $group: { _id: '$fingerprint', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: sampleLimit },
    ]),
    PublicJob.find({
      $or: [
        { status: { $nin: PUBLIC_JOB_STATUSES } },
        { remoteType: { $nin: REMOTE_TYPES } },
        { employmentType: { $nin: EMPLOYMENT_TYPES } },
        { seniority: { $nin: SENIORITY_LEVELS } },
      ],
    })
      .select('_id status remoteType employmentType seniority')
      .limit(sampleLimit)
      .lean(),
    PublicJob.find({
      $or: [
        { 'salary.min': { $lt: 0 } },
        { 'salary.max': { $lt: 0 } },
        {
          $and: [
            { 'salary.min': { $ne: null } },
            { 'salary.max': { $ne: null } },
            { $expr: { $gt: ['$salary.min', '$salary.max'] } },
          ],
        },
        {
          $and: [
            { 'experience.minYears': { $ne: null } },
            { 'experience.maxYears': { $ne: null } },
            { $expr: { $gt: ['$experience.minYears', '$experience.maxYears'] } },
          ],
        },
      ],
    })
      .select('_id salary experience')
      .limit(sampleLimit)
      .lean(),
    UserJob.find({ jobId: { $ne: null } }).select('_id jobId').lean(),
    UserJob.find({
      $or: [{ status: { $nin: USER_JOB_STATUSES } }, { verdict: { $nin: USER_JOB_VERDICTS } }],
    })
      .select('_id status verdict')
      .limit(sampleLimit)
      .lean(),
    UserJob.find({
      $or: [{ matchScore: { $lt: 0 } }, { matchScore: { $gt: 100 } }],
    })
      .select('_id matchScore')
      .limit(sampleLimit)
      .lean(),
  ]);

  let orphanUserJobs = [];
  if (userJobLinks.length > 0) {
    const jobIds = Array.from(new Set(userJobLinks.map((u) => String(u.jobId))));
    const existingJobs = await PublicJob.find({ _id: { $in: jobIds } }).select('_id').lean();
    const existingSet = new Set(existingJobs.map((j) => String(j._id)));
    orphanUserJobs = userJobLinks
      .filter((u) => !existingSet.has(String(u.jobId)))
      .slice(0, sampleLimit)
      .map((u) => ({ userJobId: String(u._id), missingJobId: String(u.jobId) }));
  }

  const issueCount =
    missingFingerprintDocs.length +
    dupFingerprintAgg.length +
    invalidPublicEnumDocs.length +
    impossiblePublicValues.length +
    orphanUserJobs.length +
    invalidUserJobDocs.length +
    impossibleScoreDocs.length;

  return {
    ok: issueCount === 0,
    issueCount,
    checkedAt: new Date().toISOString(),
    counts: {
      missingFingerprint: missingFingerprintDocs.length,
      duplicateFingerprints: dupFingerprintAgg.length,
      invalidPublicEnums: invalidPublicEnumDocs.length,
      impossiblePublicValues: impossiblePublicValues.length,
      orphanUserJobs: orphanUserJobs.length,
      invalidUserJobEnums: invalidUserJobDocs.length,
      impossibleUserJobScores: impossibleScoreDocs.length,
    },
    samples: {
      missingFingerprintDocs,
      dupFingerprintAgg,
      invalidPublicEnumDocs,
      impossiblePublicValues,
      orphanUserJobs,
      invalidUserJobDocs,
      impossibleScoreDocs,
    },
  };
}
