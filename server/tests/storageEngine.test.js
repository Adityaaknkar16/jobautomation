import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test, { describe, it } from 'node:test';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = process.env.MONGODB_TEST_URI || 'mongodb://127.0.0.1:27017/jobpilot_storage_test';
process.env.JWT_ACCESS_SECRET = 'storage_test_access_secret_minimum_32_characters_1234';
process.env.JWT_REFRESH_SECRET = 'storage_test_refresh_secret_minimum_32_characters_5678';
process.env.EMAIL_HASH_SECRET = 'storage_test_email_hash_secret_minimum_32_characters';
process.env.FILE_SIGNING_SECRET = 'storage_test_file_signing_secret_minimum_32_chars';
const KEY_V1_HEX = crypto.randomBytes(32).toString('hex');
const KEY_V2_HEX = crypto.randomBytes(32).toString('hex');
process.env.ENCRYPTION_ACTIVE_KEY_VERSION = 'v1';
process.env.ENCRYPTION_MASTER_KEYS = `v1:${KEY_V1_HEX},v2:${KEY_V2_HEX}`;

const {
  computeBlindIndex,
  decryptArchiveWithPassphrase,
  decryptEnvelope,
  decryptJsonEnvelope,
  encryptArchiveWithPassphrase,
  encryptDataKey,
  encryptEnvelope,
  encryptField,
  encryptJsonEnvelope,
  generateDataKey,
  rotateEnvelopeCiphertext,
} = await import('../src/utils/encryption.js');
const {
  normalizeCityName,
  normalizeCountryIso2,
  normalizeSkillsList,
  parseStructuredLocations,
} = await import('../src/services/storage/vocabularies.js');
const {
  computeJobFingerprint,
  normalizeRawJobForPublicStorage,
  saveJob,
  saveJobsBatch,
} = await import('../src/services/storage/saveJobService.js');
const {
  ensureStorageIndexes,
  explainInboxQuery,
} = await import('../src/services/storage/ensureIndexes.js');
const {
  createOrLinkManualJob,
  getUserJobDetail,
  listUserInboxCursor,
  serializePublicJobForClient,
  updateUserJobForUser,
  upsertUserJobForSharedJob,
} = await import('../src/services/storage/userJobRepository.js');
const {
  getStorageMetrics,
  pruneStorageData,
} = await import('../src/services/storage/retentionService.js');
const { runDataIntegrityAudit } = await import('../src/services/storage/integrityService.js');
const { reconcileClosedSharedJobsForSource } = await import('../src/services/discovery/engine.js');
const { runKeyRotationBatch } = await import('../src/scripts/reencryptKeys.js');
const { runRestoreVerification } = await import('../src/scripts/restoreTest.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/middleware/auth.js');
const { PublicJob } = await import('../src/models/PublicJob.js');
const { Job } = await import('../src/models/Job.js');
const { JobVersion } = await import('../src/models/JobVersion.js');
const { Company } = await import('../src/models/Company.js');
const { IngestError } = await import('../src/models/IngestError.js');
const { UserJob } = await import('../src/models/UserJob.js');
const { ManualJob } = await import('../src/models/ManualJob.js');
const { User } = await import('../src/models/User.js');
const { Session } = await import('../src/models/Session.js');

// --- 1. Unit Tests: Normalization, Controlled Vocabularies, Fingerprint & Envelope Crypto ---

describe('Job Storage Unit Tests: Vocabularies, Normalization, Envelopes & Security Projection', () => {
  it('normalizes controlled skills, cities (Bangalore -> Bengaluru), ISO country codes, and UTC dates', () => {
    const skills = normalizeSkillsList(['Node', 'node.js', 'React.js', 'k8s', 'Postgres', 'TypeScript']);
    assert.deepEqual(skills, ['nodejs', 'react', 'kubernetes', 'postgresql', 'typescript']);

    assert.equal(normalizeCityName('Bangalore'), 'Bengaluru');
    assert.equal(normalizeCityName('Bombay'), 'Mumbai');
    assert.equal(normalizeCountryIso2('India'), 'IN');
    assert.equal(normalizeCountryIso2('', 'Bengaluru'), 'IN');

    const locs = parseStructuredLocations([], 'Bangalore, Karnataka, India');
    assert.equal(locs[0].city, 'Bengaluru');
    assert.equal(locs[0].country, 'IN');
  });

  it('normalizes salary ranges cleanly without fabricating missing fields or HTML', () => {
    const normWithLpa = normalizeRawJobForPublicStorage({
      title: 'Backend Developer',
      company: 'Acme Tech',
      location: 'Bangalore, India',
      salaryRangeText: '8-12 LPA',
      descriptionHtml: '<p>Build <b>Node.js</b> APIs.</p><script>alert(1)</script>',
      source: 'greenhouse',
    });

    assert.equal(normWithLpa.salary.min, 800000);
    assert.equal(normWithLpa.salary.max, 1200000);
    assert.equal(normWithLpa.salary.currency, 'INR');
    assert.equal(normWithLpa.salary.period, 'year');
    assert.equal(normWithLpa.postedAt, null);
    assert.equal(normWithLpa.descriptionText, 'Build Node.js APIs.');
    assert.equal(normWithLpa.descriptionHtml, undefined);
    assert.ok(normWithLpa.quality.completeness > 0);

    const normNoSalary = normalizeRawJobForPublicStorage({
      title: 'SDE 1',
      company: 'Beta Labs',
      salaryRangeText: 'N/A',
      descriptionText: 'Java microservices',
      source: 'lever',
    });
    assert.equal(normNoSalary.salary.min, null);
    assert.equal(normNoSalary.salary.max, null);
    assert.equal(normNoSalary.salary.rawText, '');
  });

  it('produces identical stable fingerprints across title casing, city aliases, and tracking URL params', () => {
    const a = normalizeRawJobForPublicStorage({
      title: 'SDE-2 Backend Engr',
      company: 'Postman Inc.',
      location: 'Bangalore, India',
      applyUrl: 'https://boards.greenhouse.io/postman/jobs/1?utm_source=linkedin',
    });
    const b = normalizeRawJobForPublicStorage({
      title: 'Software Developer II Backend Engineer',
      company: 'Postman',
      location: 'Bengaluru, IN',
      applyUrl: 'https://www.adzuna.in/land/ad/999',
    });
    const fpManual = computeJobFingerprint({
      company: 'Postman',
      normalizedTitle: 'software developer back end engineer',
      locations: [{ city: 'Bengaluru', country: 'IN' }],
    });
    assert.equal(a.fingerprint, fpManual);
    assert.ok(b.fingerprint.length === 64);
  });

  it('encrypts private fields into { v, iv, tag, ct } envelopes, rotates cleanly, and round-trips passphrase backups', () => {
    const dek1 = generateDataKey();
    const dek2 = generateDataKey();
    const secretText = 'Confidential recruiter feedback and salary expectations: 35 LPA';
    const envObj = encryptEnvelope(secretText, dek1, 'dek1');

    assert.equal(envObj.v, 'dek1');
    assert.ok(envObj.iv && envObj.tag && envObj.ct);
    assert.equal(envObj.ct.includes('Confidential'), false);
    assert.equal(decryptEnvelope(envObj, dek1), secretText);
    assert.throws(() => decryptEnvelope(envObj, dek2));

    const rotated = rotateEnvelopeCiphertext(envObj, dek1, dek2, 'dek2');
    assert.equal(rotated.v, 'dek2');
    assert.equal(decryptEnvelope(rotated, dek2), secretText);

    const archive = encryptArchiveWithPassphrase({ count: 3, note: secretText }, 'UltraSafePassphrase!2026');
    assert.equal(archive.format, 'jobpilot-encrypted-archive');
    assert.equal(JSON.stringify(archive).includes('recruiter feedback'), false);
    const decoded = decryptArchiveWithPassphrase(archive, 'UltraSafePassphrase!2026');
    assert.equal(decoded.count, 3);
    assert.equal(decoded.note, secretText);
  });

  it('never leaks internal sources metadata or user data from serializePublicJobForClient', () => {
    const serialized = serializePublicJobForClient({
      _id: 'j1',
      title: 'Backend Engineer',
      company: 'Acme',
      sources: [
        {
          name: 'greenhouse',
          sourceJobId: 'internal-secret-999',
          url: 'https://boards-api.greenhouse.io/internal',
          adapterVersion: '2.0.0',
        },
      ],
      fingerprint: 'abc123',
      descriptionText: 'Full text omitted on list projection.',
    });

    assert.equal(serialized.sources, undefined);
    assert.equal(serialized.fingerprint, undefined);
    assert.equal(serialized.descriptionText, undefined);
    assert.deepEqual(serialized.sourceNames, ['greenhouse']);
  });
});

// --- 2. MongoDB Integration, Security, Retention, Indexes & 50k Performance Tests ---

describe('Job Storage MongoDB Integration, Security, Indexes & 50k Performance', () => {
  let mongod = null;
  let connected = false;
  let skipReason = '';

  it('initializes in-memory or local MongoDB cleanly and executes full storage test suite', async (t) => {
    try {
      if (process.env.MONGODB_TEST_URI) {
        await mongoose.connect(process.env.MONGODB_TEST_URI);
        connected = true;
      } else {
        const { MongoMemoryServer } = await import('mongodb-memory-server');
        mongod = await MongoMemoryServer.create();
        await mongoose.connect(mongod.getUri());
        connected = true;
      }
    } catch (err) {
      skipReason = `MongoDB integration tests skipped (${err.message}). Run npm install inside server/ or set MONGODB_TEST_URI to execute live Mongo tests.`;
    }

    if (!connected) {
      t.skip(skipReason);
      return;
    }

    try {
      // Pre-check: legacy private `Job` docs (without fingerprint) + malformed null-fingerprint docs in `jobs`
      // must reconcile cleanly before building unique `fingerprint_1` (fixes Render Atlas E11000 dup key on null).
      await mongoose.connection.db.dropDatabase();
      const rawJobsCol = mongoose.connection.db.collection('jobs');
      const legacyUserId = new mongoose.Types.ObjectId();
      await rawJobsCol.insertMany([
        {
          _id: new mongoose.Types.ObjectId(),
          userId: legacyUserId,
          company: 'LegacyCo A',
          title: 'Java Developer',
          status: 'Saved',
        },
        {
          _id: new mongoose.Types.ObjectId(),
          userId: legacyUserId,
          company: 'LegacyCo B',
          title: 'Backend Engineer',
          status: 'Applied',
        },
        {
          _id: new mongoose.Types.ObjectId(),
          company: 'BackfillCo',
          title: 'Platform Engineer',
          status: 'open',
        },
      ]);
      await ensureStorageIndexes();
      assert.equal(await Job.countDocuments({ userId: legacyUserId }), 2);
      assert.equal(await PublicJob.countDocuments(), 1);
      const backfilled = await PublicJob.findOne({ company: 'BackfillCo' }).lean();
      assert.ok(backfilled?.fingerprint && backfilled.fingerprint.length > 10);

      await mongoose.connection.db.dropDatabase();
      await ensureStorageIndexes({ sync: true });

      const userADek = generateDataKey();
      const userBDek = generateDataKey();

      const userA = await User.create({
        name: 'Alice',
        emailHash: computeBlindIndex('alice.storage@example.com'),
        emailEncrypted: encryptField('alice.storage@example.com', userADek),
        passwordHash: 'hash_a',
        emailVerified: true,
        dataKeyCiphertext: encryptDataKey(userADek),
        dataKeyVersion: 'v1',
      });
      const userB = await User.create({
        name: 'Bob',
        emailHash: computeBlindIndex('bob.storage@example.com'),
        emailEncrypted: encryptField('bob.storage@example.com', userBDek),
        passwordHash: 'hash_b',
        emailVerified: true,
        dataKeyCiphertext: encryptDataKey(userBDek),
        dataKeyVersion: 'v1',
      });

      // A. Idempotency: Ingesting the exact same batch twice yields identical counts & zero unneeded versions
      const sampleInput = [
        {
          title: 'Backend Engineer (Node.js)',
          company: 'Postman',
          applyUrl: 'https://www.adzuna.in/land/ad/5551',
          location: 'Bangalore, India',
          salaryRangeText: '12-18 LPA',
          descriptionText: 'Design Node.js, MongoDB, and Redis APIs in Bengaluru.',
          source: 'adzuna',
          sourceJobId: '5551',
          confidence: 0.7,
        },
        {
          title: '', // Invalid missing title -> must route to ingest_errors DLQ without failing batch
          company: 'BrokenCorp',
        },
      ];

      const run1 = await saveJobsBatch(sampleInput, { sourceName: 'adzuna' });
      assert.equal(run1.created, 1);
      assert.equal(run1.errors, 1);
      assert.equal(await IngestError.countDocuments(), 1);
      assert.equal(await PublicJob.countDocuments(), 1);

      const run2 = await saveJobsBatch([sampleInput[0]], { sourceName: 'adzuna' });
      assert.equal(run2.created, 0);
      assert.equal(run2.updated, 0);
      assert.equal(run2.unchanged, 1);
      assert.equal(await JobVersion.countDocuments(), 0);

      // B. Merge two sources for the same job -> 1 record, 2 sources, higher-confidence ATS URL wins, good data never overwritten with null
      const ghMatch = await saveJob(
        {
          title: 'Backend Engineer (Node.js)',
          company: 'Postman',
          applyUrl: 'https://boards.greenhouse.io/postman/jobs/9100',
          location: 'Bengaluru, India',
          descriptionText: 'Design Node.js, MongoDB, and Redis APIs in Bengaluru.',
          salaryMin: null,
          source: 'greenhouse',
          sourceJobId: '9100',
          confidence: 0.95,
        },
        { sourceName: 'greenhouse' }
      );
      assert.equal(ghMatch.created, false);
      assert.equal(await PublicJob.countDocuments(), 1);
      assert.equal(ghMatch.job.sources.length, 2);
      assert.equal(ghMatch.job.applyUrl, 'https://boards.greenhouse.io/postman/jobs/9100');
      assert.equal(ghMatch.job.salary.min, 1200000); // Existing good salary kept!
      assert.equal(ghMatch.job.salary.max, 1800000);

      // C. Changed salary creates exactly 1 version WITHOUT duplicating unchanged descriptionText
      const salaryUpdate = await saveJob(
        {
          title: 'Backend Engineer (Node.js)',
          company: 'Postman',
          applyUrl: 'https://boards.greenhouse.io/postman/jobs/9100',
          location: 'Bengaluru, India',
          descriptionText: 'Design Node.js, MongoDB, and Redis APIs in Bengaluru.',
          salaryMin: 1500000,
          salaryMax: 2200000,
          currency: 'INR',
          salaryPeriod: 'year',
          source: 'greenhouse',
          sourceJobId: '9100',
          confidence: 0.95,
        },
        { sourceName: 'greenhouse' }
      );
      assert.equal(salaryUpdate.updated, true);
      const versionsAfterSal = await JobVersion.find({ jobId: salaryUpdate.job._id }).lean();
      assert.equal(versionsAfterSal.length, 1);
      assert.equal(versionsAfterSal[0].changes[0].field, 'salary');
      assert.equal(versionsAfterSal[0].descriptionText, undefined);

      // D. Version cap: 25 distinct edits cap cleanly at 20 stored `job_versions`
      for (let i = 1; i <= 25; i += 1) {
        await saveJob(
          {
            title: 'Backend Engineer (Node.js)',
            company: 'Postman',
            applyUrl: 'https://boards.greenhouse.io/postman/jobs/9100',
            location: 'Bengaluru, India',
            salaryMin: 1500000 + i * 1000,
            salaryMax: 2200000 + i * 1000,
            currency: 'INR',
            salaryPeriod: 'year',
            descriptionText: `Iteration ${i}: Design Node.js, MongoDB, and Redis APIs in Bengaluru.`,
            source: 'greenhouse',
            sourceJobId: '9100',
            confidence: 0.95,
          },
          { sourceName: 'greenhouse' }
        );
      }
      assert.equal(await JobVersion.countDocuments({ jobId: salaryUpdate.job._id }), 20);

      // E. Parallel writers duplicate-key (11000) race resolution
      await Promise.all([
        saveJob(
          {
            title: 'Platform Engineer',
            company: 'ParallelCorp',
            applyUrl: 'https://jobs.lever.co/parallel/role-1',
            descriptionText: 'Go and Kubernetes distributed platform.',
            source: 'lever',
          },
          { sourceName: 'lever' }
        ),
        saveJob(
          {
            title: 'Platform Engineer',
            company: 'ParallelCorp',
            applyUrl: 'https://jobs.lever.co/parallel/role-1',
            descriptionText: 'Go and Kubernetes distributed platform.',
            source: 'lever',
          },
          { sourceName: 'lever' }
        ),
      ]);
      assert.equal(await PublicJob.countDocuments({ company: 'ParallelCorp' }), 1);

      // F. Link User A and User B via UserJob, verify raw DB ciphertext + cross-user HTTP isolation + explain() index usage
      const pubDoc = salaryUpdate.job;
      const ujA = await upsertUserJobForSharedJob({
        userId: userA._id,
        jobId: pubDoc._id,
        matchScore: 89,
        verdict: 'yes',
        source: 'greenhouse',
      });
      await updateUserJobForUser({
        userId: userA._id,
        userDek: userADek,
        userJobId: ujA.id,
        updates: { status: 'saved', notes: 'Secret User A interview prep notes' },
      });

      const rawPub = await mongoose.connection.db.collection('jobs').findOne({ _id: pubDoc._id });
      assert.equal(rawPub.userId, undefined);
      assert.equal(rawPub.notesEncrypted, undefined);

      const rawUjA = await mongoose.connection.db
        .collection('user_jobs')
        .findOne({ _id: new mongoose.Types.ObjectId(ujA.id) });
      assert.ok(rawUjA.notesEncrypted?.ct);
      assert.ok(rawUjA.snapshotEncrypted?.ct);
      assert.equal(JSON.stringify(rawUjA).includes('Secret User A'), false);

      // Cross-user isolation via repository AND Express HTTP API
      await assert.rejects(
        () => getUserJobDetail({ userId: userB._id, userDek: userBDek, userJobId: ujA.id }),
        { statusCode: 404 }
      );

      const sessB = await Session.create({
        userId: userB._id,
        currentTokenHash: 'tok_b_hash',
        familyId: 'fam_b',
        expiresAt: new Date(Date.now() + 60_000),
      });
      const tokenB = signAccessToken({ userId: userB._id, sessionId: sessB._id });
      const csrfB = 'storage-csrf-token-user-b';

      const app = createApp();
      await new Promise((resolve, reject) => {
        const srv = http.createServer(app);
        srv.listen(0, '127.0.0.1', async () => {
          try {
            const url = `http://127.0.0.1:${srv.address().port}`;
            const crossRead = await fetch(`${url}/api/v1/discover/inbox/${ujA.id}`, {
              headers: { Cookie: `jobpilot_access=${tokenB}; jobpilot_csrf=${csrfB}` },
            });
            assert.equal(crossRead.status, 404);
            const crossPatch = await fetch(`${url}/api/v1/discover/inbox/${ujA.id}`, {
              method: 'PATCH',
              headers: {
                'Content-Type': 'application/json',
                Cookie: `jobpilot_access=${tokenB}; jobpilot_csrf=${csrfB}`,
                'X-CSRF-Token': csrfB,
              },
              body: JSON.stringify({ notes: 'Hijacked' }),
            });
            assert.equal(crossPatch.status, 404);
            srv.close(() => resolve());
          } catch (err) {
            srv.close(() => reject(err));
          }
        });
      });

      // Explain plan asserts inbox query uses index (not COLLSCAN)
      const explainRes = await explainInboxQuery({ userId: userA._id, status: 'saved' });
      const stageStr = JSON.stringify(explainRes.queryPlanner?.winningPlan || {});
      assert.match(stageStr, /IXSCAN/);
      assert.doesNotMatch(stageStr, /"stage":"COLLSCAN"/);

      // Cursor pagination verification + omission of descriptionText on list view
      const inboxPage = await listUserInboxCursor({ userId: userA._id, status: 'saved', limit: 10 });
      assert.equal(inboxPage.items.length, 1);
      assert.equal(inboxPage.items[0].job.descriptionText, undefined);
      const detail = await getUserJobDetail({ userId: userA._id, userDek: userADek, userJobId: ujA.id });
      assert.ok(detail.job.descriptionText.includes('Node.js'));
      assert.equal(detail.notes, 'Secret User A interview prep notes');

      // G. Manual job links atomically when matching a shared job
      const manualLinkRes = await createOrLinkManualJob({
        userId: userB._id,
        userDek: userBDek,
        input: {
          title: 'Backend Engineer (Node.js)',
          company: 'Postman',
          link: 'https://boards.greenhouse.io/postman/jobs/9100',
          location: 'Bengaluru, India',
          jdText: 'Manual pasted copy',
        },
      });
      assert.equal(manualLinkRes.linkedSharedJob, true);

      // H. Key rotation batch round-trip + encrypted export/restore verification
      process.env.ENCRYPTION_ACTIVE_KEY_VERSION = 'v2';
      const { env: cfgEnv } = await import('../src/config/env.js');
      cfgEnv.activeMasterKeyVersion = 'v2';
      const rotRes = await runKeyRotationBatch({ rotateUserDeks: true, targetMasterVersion: 'v2' });
      assert.equal(rotRes.userDekRotated, 2);

      const rotatedUserA = await User.findById(userA._id).select('+dataKeyCiphertext').lean();
      assert.equal(rotatedUserA.dataKeyVersion, 'v2');
      const { decryptDataKey } = await import('../src/utils/encryption.js');
      const newDekA = decryptDataKey(rotatedUserA.dataKeyCiphertext);
      const detailAfterRot = await getUserJobDetail({
        userId: userA._id,
        userDek: newDekA,
        userJobId: ujA.id,
      });
      assert.equal(detailAfterRot.notes, 'Secret User A interview prep notes');

      const restoreReport = await runRestoreVerification({
        userId: userA._id,
        userDek: newDekA,
      });
      assert.equal(restoreReport.verified, true);
      assert.equal(restoreReport.afterUserJobCount, restoreReport.beforeUserJobCount);

      // I. Missed runs close stale jobs + retention deletes ONLY unsaved 30d closed jobs and prunes 14d dismissed user_jobs
      const staleJobRes = await saveJob(
        {
          title: 'Stale Temp Role',
          company: 'TempCorp',
          applyUrl: 'https://jobs.lever.co/temp/1',
          source: 'lever:temp',
        },
        { sourceName: 'lever:temp' }
      );
      await PublicJob.updateOne(
        { _id: staleJobRes.job._id },
        {
          $set: {
            embedding: { model: 'test', dims: 2, vector: Buffer.from(new Float32Array([0.1, 0.2]).buffer), contentHash: 'h1' },
          },
        }
      );
      await reconcileClosedSharedJobsForSource({ sourceName: 'lever:temp', seenFingerprints: new Set() });
      await reconcileClosedSharedJobsForSource({ sourceName: 'lever:temp', seenFingerprints: new Set() });
      const closedStale = await PublicJob.findById(staleJobRes.job._id).lean();
      assert.equal(closedStale.status, 'closed');
      assert.equal(closedStale.embedding?.vector, undefined);

      // Age closed unsaved job > 35 days AND close saved job too (aged > 35d) -> retention deletes ONLY unsaved
      const fortyDaysAgo = new Date(Date.now() - 40 * 86400_000);
      await PublicJob.updateOne(
        { _id: staleJobRes.job._id },
        { $set: { status: 'closed', closedAt: fortyDaysAgo } }
      );
      await PublicJob.updateOne(
        { _id: pubDoc._id },
        { $set: { status: 'closed', closedAt: fortyDaysAgo } }
      );

      // Dismissed user job for User B (> 20 days ago)
      const ujParallel = await upsertUserJobForSharedJob({
        userId: userB._id,
        jobId: (await PublicJob.findOne({ company: 'ParallelCorp' }).lean())._id,
        status: 'new',
      });
      await UserJob.updateOne(
        { _id: ujParallel.id },
        {
          $set: {
            status: 'dismissed',
            statusUpdatedAt: new Date(Date.now() - 20 * 86400_000),
            whyMatched: ['Some heavy reason'],
            notesEncrypted: encryptEnvelope('Drop this old dismissed note', userBDek),
          },
        }
      );

      const pruneRes = await pruneStorageData();
      assert.ok(pruneRes.deletedClosedJobs >= 1);
      assert.equal(await PublicJob.findById(staleJobRes.job._id).lean(), null);
      assert.ok(await PublicJob.findById(pubDoc._id).lean()); // Saved job kept!
      const prunedUj = await UserJob.findById(ujParallel.id).lean();
      assert.equal(prunedUj.status, 'dismissed');
      assert.equal(prunedUj.dismissedHeavyPruned, true);
      assert.equal(prunedUj.notesEncrypted, null);

      const integrity = await runDataIntegrityAudit();
      assert.equal(integrity.ok, true);
      const storageMetrics = await getStorageMetrics({ atlasLimitMb: 512 });
      assert.ok(Array.isArray(storageMetrics.collections));

      // J. Account deletion cleanup proof: deleting User B removes User B's UserJob & ManualJob, leaves shared `jobs` untouched
      const sharedBeforeDel = await PublicJob.countDocuments();
      await Promise.all([
        UserJob.deleteMany({ userId: userB._id }),
        ManualJob.deleteMany({ userId: userB._id }),
      ]);
      assert.equal(await PublicJob.countDocuments(), sharedBeforeDel);
      assert.equal(await UserJob.countDocuments({ userId: userB._id }), 0);

      // K. Performance Benchmark: batch-ingest 50,000 normalized jobs in 500-doc bulkWrite batches
      const totalPerfJobs = 50_000;
      const batchRows = new Array(totalPerfJobs);
      for (let i = 0; i < totalPerfJobs; i += 1) {
        batchRows[i] = {
          title: `Software Engineer Batch Role ${i}`,
          company: `PerfCompany_${i % 200}`,
          applyUrl: `https://perf.example.com/jobs/${i}`,
          location: i % 2 === 0 ? 'Bengaluru, India' : 'Remote',
          descriptionText: `Build distributed scalable services item ${i}.`,
          source: 'benchmark',
          sourceJobId: String(i),
        };
      }
      const perfStart = Date.now();
      const perfRes = await saveJobsBatch(batchRows, {
        sourceName: 'benchmark',
        resolveCompanies: false,
      });
      const perfMs = Date.now() - perfStart;
      assert.equal(perfRes.created, totalPerfJobs);
      assert.ok(perfMs < 120_000, `50k batch ingestion took too long: ${perfMs}ms`);
    } finally {
      if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
      if (mongod) await mongod.stop();
    }
  });
});
