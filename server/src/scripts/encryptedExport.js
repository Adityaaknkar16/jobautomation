import fs from 'node:fs';
import { connectDB, disconnectDB } from '../config/db.js';
import { env } from '../config/env.js';
import { User } from '../models/User.js';
import { UserJob } from '../models/UserJob.js';
import { ManualJob } from '../models/ManualJob.js';
import { Profile } from '../models/Profile.js';
import { Job } from '../models/Job.js';
import {
  computeBlindIndex,
  decryptDataKey,
  encryptArchiveWithPassphrase,
  encryptEnvelope,
} from '../utils/encryption.js';
import {
  decryptJobDoc,
  decryptProfileDoc,
} from '../services/fieldCrypto.js';
import {
  decryptManualJobDoc,
  decryptUserJobPrivateFields,
} from '../services/storage/userJobRepository.js';

export async function exportEncryptedUserArchive({ userId, userDek, passphrase }) {
  const [profileDoc, userJobDocs, manualJobDocs, trackerJobDocs] = await Promise.all([
    Profile.findOne({ userId }).lean(),
    UserJob.find({ userId }).lean(),
    ManualJob.find({ userId }).lean(),
    Job.find({ userId }).lean(),
  ]);

  const payload = {
    exportedAt: new Date().toISOString(),
    userId: String(userId),
    profile: decryptProfileDoc(profileDoc, userDek),
    userJobs: userJobDocs.map((uj) => ({
      ...uj,
      notesEncrypted: undefined,
      snapshotEncrypted: undefined,
      resumeNoteEncrypted: undefined,
      appliedAnswersEncrypted: undefined,
      contactNotesEncrypted: undefined,
      ...decryptUserJobPrivateFields(uj, userDek),
    })),
    manualJobs: manualJobDocs.map((mj) => decryptManualJobDoc(mj, userDek)),
    trackerJobs: trackerJobDocs.map((j) => decryptJobDoc(j, userDek)),
  };

  return encryptArchiveWithPassphrase(payload, passphrase);
}

export async function restoreUserJobsFromArchiveData({ userId, userDek, archiveData }) {
  let restoredUserJobs = 0;
  let restoredManualJobs = 0;

  for (const mj of archiveData.manualJobs || []) {
    await ManualJob.create({
      _id: mj._id,
      userId,
      linkedSharedJobId: mj.linkedSharedJobId || null,
      fingerprint: mj.fingerprint || `restored_${mj._id}`,
      title: mj.title,
      normalizedTitle: mj.normalizedTitle || '',
      company: mj.company,
      companyDomain: mj.companyDomain || '',
      locations: mj.locations || [],
      remoteType: mj.remoteType || 'unknown',
      salary: mj.salary || { min: null, max: null, currency: null, period: null, isEstimate: false, rawText: '' },
      employmentType: mj.employmentType || 'unknown',
      seniority: mj.seniority || 'unknown',
      experience: mj.experience || { minYears: null, maxYears: null },
      skills: mj.skills || [],
      postedAt: mj.postedAt || null,
      status: mj.status || 'open',
      source: mj.source || 'manual',
      applyUrlEncrypted: mj.applyUrl ? encryptEnvelope(mj.applyUrl, userDek) : null,
      descriptionEncrypted: mj.descriptionText ? encryptEnvelope(mj.descriptionText, userDek) : null,
      notesEncrypted: mj.notes ? encryptEnvelope(mj.notes, userDek) : null,
      schemaVersion: 1,
    });
    restoredManualJobs += 1;
  }

  for (const uj of archiveData.userJobs || []) {
    await UserJob.create({
      _id: uj._id,
      userId,
      jobId: uj.jobId || null,
      manualJobId: uj.manualJobId || null,
      status: uj.status || 'saved',
      statusUpdatedAt: uj.statusUpdatedAt || new Date(),
      followUpAt: uj.followUpAt || null,
      matchScore: uj.matchScore ?? 0,
      verdict: uj.verdict || 'maybe',
      scoreBreakdown: uj.scoreBreakdown || undefined,
      whyMatched: uj.whyMatched || [],
      whatsMissing: uj.whatsMissing || [],
      tags: uj.tags || [],
      events: uj.events || [],
      appliedAt: uj.appliedAt || null,
      source: uj.source || 'discovery',
      notesEncrypted: uj.notes ? encryptEnvelope(uj.notes, userDek) : null,
      snapshotEncrypted: uj.snapshot ? encryptEnvelope(JSON.stringify(uj.snapshot), userDek) : null,
      resumeNoteEncrypted: uj.resumeNote ? encryptEnvelope(uj.resumeNote, userDek) : null,
      appliedAnswersEncrypted: uj.appliedAnswers?.length
        ? encryptEnvelope(JSON.stringify(uj.appliedAnswers), userDek)
        : null,
      contactNotesEncrypted: uj.contactNotes ? encryptEnvelope(uj.contactNotes, userDek) : null,
      schemaVersion: 1,
    });
    restoredUserJobs += 1;
  }

  return { restoredUserJobs, restoredManualJobs };
}

if (process.argv[1] && process.argv[1].endsWith('encryptedExport.js')) {
  const email = process.env.EXPORT_EMAIL;
  const passphrase = process.env.EXPORT_PASSPHRASE;
  const outPath = process.argv[2] || 'jobpilot-encrypted-backup.json';

  if (!email || !passphrase) {
    console.error('Set EXPORT_EMAIL and EXPORT_PASSPHRASE env variables to run encrypted export.');
    process.exit(1);
  }

  connectDB(env.mongodbUri)
    .then(async () => {
      const user = await User.findOne({ emailHash: computeBlindIndex(email) })
        .select('+dataKeyCiphertext')
        .lean();
      if (!user) throw new Error('User not found.');
      const dek = decryptDataKey(user.dataKeyCiphertext);
      const archive = await exportEncryptedUserArchive({ userId: user._id, userDek: dek, passphrase });
      fs.writeFileSync(outPath, JSON.stringify(archive, null, 2), 'utf8');
      console.log(`[encryptedExport] Wrote encrypted archive to ${outPath}`);
    })
    .catch((err) => {
      console.error('[encryptedExport] Failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectDB();
    });
}
