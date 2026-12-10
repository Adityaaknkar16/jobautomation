import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test, { describe, it } from 'node:test';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://localhost:27017/jobpilot_test';
process.env.JWT_ACCESS_SECRET = 'test_access_secret_minimum_32_characters_long_123';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_minimum_32_characters_long_456';
process.env.EMAIL_HASH_SECRET = 'test_email_hash_secret_minimum_32_characters_789';
process.env.FILE_SIGNING_SECRET = 'test_file_signing_secret_minimum_32_characters_000';
process.env.ENCRYPTION_ACTIVE_KEY_VERSION = 'v1';
process.env.ENCRYPTION_MASTER_KEYS = `v1:${crypto.randomBytes(32).toString('hex')}`;
process.env.DISCOVERY_RATE_LIMIT_MS = '0';

const { connectDatabase } = await import('../src/config/db.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/middleware/auth.js');
const { computeBlindIndex, encryptDataKey, encryptField, generateDataKey } = await import(
  '../src/utils/encryption.js'
);
const { User } = await import('../src/models/User.js');
const { Session } = await import('../src/models/Session.js');
const { RoleProfile } = await import('../src/models/RoleProfile.js');
const { Source } = await import('../src/models/Source.js');
const { PublicJob } = await import('../src/models/PublicJob.js');
const { UserJob } = await import('../src/models/UserJob.js');
const { Job } = await import('../src/models/Job.js');
const { DiscoveryUserRun } = await import('../src/models/DiscoveryUserRun.js');
const { ensureStorageIndexes } = await import('../src/services/storage/ensureIndexes.js');
const {
  classifyJobLocationTier,
  extractJobEligibility,
  parseTimezoneRequirement,
} = await import('../src/services/discovery/locationEligibility.js');
const { BUNDLED_300_COMPANIES } = await import('../src/services/discovery/starterCompanies.js');
const { verifyCompanyBoardList } = await import('../src/scripts/verifyStarterCompanies.js');
const { quickSearchPublicJobs, startUserDiscoveryRun } = await import(
  '../src/services/jobDiscovery.js'
);

const textRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  text: async () => body,
});

const jsonRes = (obj, status = 200) => textRes(JSON.stringify(obj), status);

describe('Bug 3: India-First Location Eligibility & Priority Tiering', () => {
  const defaultProfile = {
    preferredCountries: ['IN'],
    preferredCities: ['Bengaluru', 'Pune', 'Hyderabad'],
    acceptedTimezoneOverlapHours: 3,
    showVisaRelocationJobs: false,
  };

  it('classifies required location fixtures into exact Tiers 1..4 with reasons', () => {
    const cases = [
      {
        name: 'Remote - India',
        job: {
          title: 'Backend Engineer',
          location: 'Remote - India',
          remoteType: 'remote',
          descriptionText: 'Hire engineers remotely across India (IST hours). Node.js & MongoDB.',
        },
        expectedTier: 1,
        expectedStatus: 'eligible',
      },
      {
        name: 'Bengaluru / Hybrid',
        job: {
          title: 'Java Developer',
          location: 'Bengaluru / Hybrid',
          remoteType: 'hybrid',
          descriptionText: 'Hybrid role in Bengaluru, Karnataka.',
        },
        expectedTier: 1,
        expectedStatus: 'eligible',
        assertFn: (res) => assert.equal(res.preferredCityRank, 0),
      },
      {
        name: 'Remote (Worldwide)',
        job: {
          title: 'Platform Engineer',
          location: 'Remote (Worldwide)',
          remoteType: 'remote',
          descriptionText: 'Work from anywhere globally.',
        },
        expectedTier: 2,
        expectedStatus: 'eligible',
      },
      {
        name: 'APAC',
        job: {
          title: 'Full Stack Developer',
          location: 'Remote - APAC',
          remoteType: 'remote',
          descriptionText: 'Open to candidates across Asia-Pacific.',
        },
        expectedTier: 2,
        expectedStatus: 'eligible',
      },
      {
        name: 'EMEA',
        job: {
          title: 'Cloud Engineer',
          location: 'Remote - EMEA',
          remoteType: 'remote',
          descriptionText: 'Hiring remotely within EMEA timezones.',
        },
        expectedTier: 3,
        expectedStatus: 'timezone_mismatch',
      },
      {
        name: 'Anywhere in GMT+/-3',
        job: {
          title: 'Backend Developer',
          location: 'Remote (Anywhere in GMT+/-3)',
          remoteType: 'remote',
          descriptionText: 'Must work core hours within GMT+/-3.',
        },
        expectedTier: 3,
        expectedStatus: 'timezone_mismatch',
        assertFn: (res) => assert.ok(res.timezoneRequirement.toLowerCase().includes('gmt')),
      },
      {
        name: 'Remote, US only',
        job: {
          title: 'Software Engineer',
          location: 'Remote, US only',
          remoteType: 'remote',
          descriptionText: 'Candidates must be authorized and located in the United States. US only.',
        },
        expectedTier: 4,
        expectedStatus: 'excluded',
        assertFn: (res) => assert.match(res.eligibilityReason, /US only/i),
      },
      {
        name: 'No visa sponsorship relocation role',
        job: {
          title: 'Backend Engineer',
          location: 'Berlin, Germany',
          remoteType: 'onsite',
          descriptionText: 'On-site in Berlin. Must reside in Germany; no visa sponsorship available.',
        },
        expectedTier: 4,
        expectedStatus: 'excluded',
      },
      {
        name: 'Ambiguous location text',
        job: {
          title: 'Software Engineer',
          location: '',
          remoteType: 'unknown',
          descriptionText: 'Join our distributed product team.',
        },
        expectedTier: 2,
        expectedStatus: 'eligible',
        assertFn: (res) => assert.equal(res.eligibility.confidence, 'low'),
      },
    ];

    for (const tc of cases) {
      const result = classifyJobLocationTier({ job: tc.job, roleProfile: defaultProfile });
      assert.equal(result.locationTier, tc.expectedTier, `${tc.name} tier mismatch`);
      assert.equal(result.eligibilityStatus, tc.expectedStatus, `${tc.name} status mismatch`);
      if (tc.assertFn) tc.assertFn(result);
    }

    const tz = parseTimezoneRequirement('Anywhere in GMT+/-3');
    assert.ok(tz && tz.minOffsetHours === -3 && tz.maxOffsetHours === 3);

    const elig = extractJobEligibility({ location: 'Remote, US only', descriptionText: '' });
    assert.ok(elig.hasExplicitExclusion);
    assert.match(elig.reasonPhrase, /US only/i);
  });
});

describe('Bug 2 & Bug 1 Unit Checks: 300+ Company Directory, Pruning, and DB Startup Guard', () => {
  it('bundles >= 300 deduplicated companies across multiple ATS boards and prunes failing slugs', async () => {
    assert.ok(BUNDLED_300_COMPANIES.length >= 300);
    const platforms = new Set(BUNDLED_300_COMPANIES.map((c) => c.platform));
    assert.ok(platforms.size >= 6);

    const mockFetch = async (url) => {
      if (url.includes('/goodco/')) {
        return jsonRes({ jobs: [{ id: 1, title: 'Backend Engineer', absolute_url: 'https://boards.greenhouse.io/goodco/jobs/1' }] });
      }
      if (url.includes('/deadco/')) {
        return textRes('Not Found', 404);
      }
      return jsonRes([]);
    };

    const verified = await verifyCompanyBoardList(
      [
        { company: 'GoodCo', platform: 'greenhouse', companyIdentifier: 'goodco', regionTag: 'india' },
        { company: 'DeadCo', platform: 'greenhouse', companyIdentifier: 'deadco', regionTag: 'india' },
      ],
      { fetchImpl: mockFetch, concurrency: 2 }
    );
    assert.equal(verified.valid.length, 1);
    assert.equal(verified.valid[0].companyIdentifier, 'goodco');
    assert.equal(verified.invalid.length, 1);
    assert.equal(verified.invalid[0].companyIdentifier, 'deadco');
  });

  it('throws immediately on startup if MONGODB_URI is missing', async () => {
    await assert.rejects(() => connectDatabase(''), /MONGODB_URI is required/);
  });
});

describe('Bug 1 & Bug 2 & Bug 3 Full-Stack MongoDB + Express Restart Integration', () => {
  it('persists discovery runs across server restarts, covers 6+ independent sources, and sorts India-first', async (t) => {
    let mongod = null;
    let connected = false;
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
      t.skip(`MongoDB integration test skipped (${err.message})`);
      return;
    }

    if (!connected) return;

    let server1;
    let server2;
    try {
      await mongoose.connection.db.dropDatabase();
      await ensureStorageIndexes({ sync: true });

      const dek = generateDataKey();
      const user = await User.create({
        name: 'Aditya Test',
        emailHash: computeBlindIndex('aditya.bugs@example.com'),
        emailEncrypted: encryptField('aditya.bugs@example.com', dek),
        passwordHash: 'hash_test',
        emailVerified: true,
        dataKeyCiphertext: encryptDataKey(dek),
        dataKeyVersion: 'v1',
      });
      const session = await Session.create({
        userId: user._id,
        expiresAt: new Date(Date.now() + 3600_000),
      });
      const accessToken = signAccessToken({ userId: user._id, sessionId: session._id });

      await RoleProfile.create({
        userId: user._id,
        targetTitles: [{ title: 'Backend Engineer', weight: 1 }],
        mustHaveSkills: ['nodejs', 'mongodb'],
        preferredCountries: ['IN'],
        preferredCities: ['Bengaluru', 'Pune', 'Hyderabad'],
        remotePreference: 'india_first',
        acceptedTimezoneOverlapHours: 3,
        showVisaRelocationJobs: false,
      });

      const nowIso = new Date().toISOString();
      const createdSources = await Source.insertMany([
        { userId: user._id, name: 'IndianCo GH', platform: 'greenhouse', companyIdentifier: 'indianco', enabled: true },
        { userId: user._id, name: 'RemoteCo Lever', platform: 'lever', companyIdentifier: 'remoteco', enabled: true },
        { userId: user._id, name: 'AshbyTZ', platform: 'ashby', companyIdentifier: 'ashbytz', enabled: true },
        { userId: user._id, name: 'Arbeitnow', platform: 'arbeitnow', enabled: true },
        { userId: user._id, name: 'RemoteOK', platform: 'remoteok', enabled: true },
        { userId: user._id, name: 'Remotive', platform: 'remotive', enabled: true },
        { userId: user._id, name: 'Broken Board 500', platform: 'workable', companyIdentifier: 'broken500', enabled: true },
      ]);
      assert.equal(createdSources.length, 7);

      const mockFetch = async (url) => {
        if (url.endsWith('/robots.txt')) return textRes('User-agent: *\nAllow: /\n');
        if (url.includes('boards-api.greenhouse.io/v1/boards/indianco/jobs')) {
          return jsonRes({
            jobs: [
              {
                id: 101,
                title: 'Backend Engineer',
                absolute_url: 'https://boards.greenhouse.io/indianco/jobs/101',
                location: { name: 'Bengaluru, India' },
                content: '<p>Build scalable Node.js and MongoDB services in Bengaluru.</p>',
                updated_at: nowIso,
              },
              {
                id: 102,
                title: 'Backend Engineer US',
                absolute_url: 'https://boards.greenhouse.io/indianco/jobs/102',
                location: { name: 'Remote, US only' },
                content: '<p>Backend Node.js role. US only, must reside in United States.</p>',
                updated_at: nowIso,
              },
            ],
          });
        }
        if (url.includes('api.lever.co/v0/postings/remoteco')) {
          return jsonRes([
            {
              id: 'lv-201',
              text: 'Backend Engineer (Worldwide)',
              hostedUrl: 'https://jobs.lever.co/remoteco/lv-201',
              categories: { location: 'Remote (Worldwide)', commitment: 'Full-time' },
              descriptionPlain: 'Node.js, MongoDB distributed systems anywhere worldwide.',
              createdAt: Date.now(),
            },
          ]);
        }
        if (url.includes('api.ashbyhq.com/posting-api/job-board/ashbytz')) {
          return jsonRes({
            jobs: [
              {
                id: 'ash-301',
                title: 'Backend Engineer GMT',
                jobUrl: 'https://jobs.ashbyhq.com/ashbytz/ash-301',
                location: 'Anywhere in GMT+/-3',
                isRemote: true,
                descriptionPlain: 'Node.js & MongoDB role requiring GMT+/-3 overlap.',
                publishedDate: nowIso,
              },
            ],
          });
        }
        if (url.includes('arbeitnow.com')) {
          return jsonRes({
            data: [
              {
                slug: 'arb-401',
                title: 'Backend Engineer APAC',
                company_name: 'ArbeitCo',
                url: 'https://www.arbeitnow.com/jobs/arb-401',
                location: 'Remote - APAC',
                remote: true,
                description: 'Node.js and MongoDB backend engineer in APAC.',
                created_at: Math.floor(Date.now() / 1000),
              },
            ],
          });
        }
        if (url.includes('remoteok.com')) {
          return jsonRes([
            { legal: 'notice' },
            {
              id: 'rok-501',
              position: 'Node.js Backend Engineer',
              company: 'RokCo',
              url: 'https://remoteok.com/remote-jobs/501',
              location: 'Remote - India',
              description: 'Node.js MongoDB engineer open to India remote.',
              date: nowIso,
            },
          ]);
        }
        if (url.includes('remotive.com/api/remote-jobs')) {
          return jsonRes({
            jobs: [
              {
                id: 601,
                title: 'Platform Backend Engineer',
                company_name: 'RemotiveCo',
                url: 'https://remotive.com/remote-jobs/601',
                candidate_required_location: 'Worldwide',
                description: 'Node.js and MongoDB backend role.',
                publication_date: nowIso,
              },
            ],
          });
        }
        if (url.includes('apply.workable.com/api/v1/widget/accounts/broken500')) {
          return textRes('Upstream failure', 500);
        }
        return textRes('Not found', 404);
      };

      // Run tracked background-style discovery synchronously so we inspect full run completion
      const runResult = await startUserDiscoveryRun({
        userId: user._id,
        includeStarterPresets: false,
        trigger: 'manual',
        background: false,
        fetchImpl: mockFetch,
        delayMs: 0,
      });

      assert.equal(runResult.run.status, 'partial');
      assert.equal(runResult.run.failedCount, 1);
      const contributingSources = new Set(
        runResult.run.sourceResults.filter((r) => r.status === 'success' && r.fetched > 0).map((r) => r.platform)
      );
      assert.ok(contributingSources.size >= 6, `Expected >= 6 contributing sources, got ${contributingSources.size}`);

      // Quick search must ALSO persist to MongoDB before returning
      const qsRes = await quickSearchPublicJobs({
        userId: user._id,
        userDek: dek,
        keywords: ['Backend'],
        platforms: ['remotive'],
        matchProfile: false,
        fetchImpl: mockFetch,
      });
      assert.equal(qsRes.persisted, true);
      assert.ok(qsRes.jobs.length >= 1);

      // Boot HTTP Server #1 (simulating initial Render process)
      const app1 = createApp();
      server1 = http.createServer(app1);
      await new Promise((resolve) => server1.listen(0, '127.0.0.1', resolve));
      const baseUrl1 = `http://127.0.0.1:${server1.address().port}/api/v1`;
      const headers = {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      };

      const inboxRes1 = await fetch(`${baseUrl1}/jobs?view=inbox&status=new`, { headers });
      assert.equal(inboxRes1.status, 200);
      const inboxBody1 = await inboxRes1.json();
      assert.ok(inboxBody1.data.jobs.length >= 6);
      // Verify Tier 1 (India) appears before Tier 2 / Tier 3 and US-only (Tier 4) is excluded by default
      const returnedTitles1 = inboxBody1.data.jobs.map((j) => j.title);
      assert.ok(!returnedTitles1.includes('Backend Engineer US'), 'US-only job should be excluded by default');
      assert.equal(inboxBody1.data.jobs[0].locationTier, 1);
      assert.ok(inboxBody1.data.tierCounts.excluded >= 1);

      // Verify show excluded toggle surfaces Tier 4 with phrase explanation
      const exclRes = await fetch(`${baseUrl1}/jobs?view=inbox&status=new&includeExcluded=true&tier=4`, { headers });
      const exclBody = await exclRes.json();
      assert.equal(exclBody.data.jobs.length, 1);
      assert.equal(exclBody.data.jobs[0].title, 'Backend Engineer US');
      assert.match(exclBody.data.jobs[0].eligibilityReason, /US only/i);

      // Verify DiscoveryRun polling endpoint works
      const runPollRes = await fetch(`${baseUrl1}/discovery/runs/${runResult.run._id}`, { headers });
      assert.equal(runPollRes.status, 200);
      const runPollBody = await runPollRes.json();
      assert.equal(runPollBody.data.run.status, 'partial');

      // Exercise seen + saved + applied + dismissed state transitions
      const [jobA, jobB, jobC, jobD] = inboxBody1.data.jobs;
      await fetch(`${baseUrl1}/discover/inbox/${jobA._id}/seen`, { method: 'POST', headers, body: '{}' });
      await fetch(`${baseUrl1}/discover/inbox/${jobB._id}/status`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ status: 'saved' }),
      });
      await fetch(`${baseUrl1}/discover/inbox/${jobC._id}/status`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ status: 'applied' }),
      });
      await fetch(`${baseUrl1}/discover/inbox/${jobD._id}/status`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ status: 'dismissed' }),
      });

      // Kill Server #1 completely (simulate Render instance restart / page close & reopen)
      await new Promise((resolve) => server1.close(resolve));
      server1 = null;

      // Boot fresh Express instance Server #2 against same MongoDB
      const app2 = createApp();
      server2 = http.createServer(app2);
      await new Promise((resolve) => server2.listen(0, '127.0.0.1', resolve));
      const baseUrl2 = `http://127.0.0.1:${server2.address().port}/api/v1`;

      const [newAfterRestart, savedAfterRestart, appliedAfterRestart, dismissedAfterRestart, trackerAfterRestart] =
        await Promise.all([
          fetch(`${baseUrl2}/jobs?view=inbox&status=new`, { headers }).then((r) => r.json()),
          fetch(`${baseUrl2}/jobs?view=inbox&status=saved`, { headers }).then((r) => r.json()),
          fetch(`${baseUrl2}/jobs?view=inbox&status=applied`, { headers }).then((r) => r.json()),
          fetch(`${baseUrl2}/jobs?view=inbox&status=dismissed`, { headers }).then((r) => r.json()),
          fetch(`${baseUrl2}/jobs`, { headers }).then((r) => r.json()),
        ]);

      const seenJob = newAfterRestart.data.jobs.find((j) => String(j._id) === String(jobA._id));
      assert.ok(seenJob, 'Jobs in inbox must survive server restart');
      assert.equal(seenJob.isNewUnseen, false);
      assert.ok(savedAfterRestart.data.jobs.some((j) => String(j._id) === String(jobB._id)));
      assert.ok(appliedAfterRestart.data.jobs.some((j) => String(j._id) === String(jobC._id)));
      assert.ok(dismissedAfterRestart.data.jobs.some((j) => String(j._id) === String(jobD._id)));
      assert.ok(trackerAfterRestart.data.jobs.length >= 2, 'Saved & Applied jobs must persist in Tracker too');

      // Verify idempotency: running the exact same discovery twice creates 0 duplicates
      const countBeforeSecondRun = await PublicJob.countDocuments();
      const userCountBeforeSecondRun = await UserJob.countDocuments({ userId: user._id });
      await startUserDiscoveryRun({
        userId: user._id,
        includeStarterPresets: false,
        trigger: 'manual',
        background: false,
        fetchImpl: mockFetch,
        delayMs: 0,
      });
      assert.equal(await PublicJob.countDocuments(), countBeforeSecondRun);
      assert.equal(await UserJob.countDocuments({ userId: user._id }), userCountBeforeSecondRun);
      assert.ok((await DiscoveryUserRun.countDocuments({ userId: user._id })) >= 2);
      assert.ok((await Job.countDocuments({ userId: user._id })) >= 2);
    } finally {
      if (server1) await new Promise((resolve) => server1.close(resolve));
      if (server2) await new Promise((resolve) => server2.close(resolve));
      await mongoose.disconnect().catch(() => {});
      if (mongod) await mongod.stop().catch(() => {});
    }
  });
});
