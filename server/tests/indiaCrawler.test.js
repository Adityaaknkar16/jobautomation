import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { describe, it } from 'node:test';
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

const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/middleware/auth.js');
const { computeBlindIndex, encryptDataKey, encryptField, generateDataKey } = await import(
  '../src/utils/encryption.js'
);
const { User } = await import('../src/models/User.js');
const { Session } = await import('../src/models/Session.js');
const { RoleProfile } = await import('../src/models/RoleProfile.js');
const { Source } = await import('../src/models/Source.js');
const { SourceRegistry } = await import('../src/models/SourceRegistry.js');
const { PublicJob } = await import('../src/models/PublicJob.js');
const { ensureStorageIndexes } = await import('../src/services/storage/ensureIndexes.js');
const {
  detectWorkModeAndRelocation,
  normalizeIndianLocation,
  normalizeMultilingualTitle,
  parseIndianExperience,
  parseIndianSalary,
  parseIstRelativeDate,
  parseNoticePreference,
} = await import('../src/services/discovery/indiaNormalizer.js');
const { detectScamSignals, STANDING_SCAM_NOTE } = await import(
  '../src/services/discovery/scamDetector.js'
);
const {
  fetchOfficialGovernmentSource,
  GOVERNMENT_VERIFY_NOTE,
  parseOfficialGovernmentNotifications,
} = await import('../src/services/discovery/governmentAdapter.js');
const { auditAndRegisterIndiaSource } = await import(
  '../src/services/discovery/complianceGate.js'
);
const { clearHttpCaches, politeFetch } = await import('../src/services/discovery/httpClient.js');
const { runSingleSourceDiscovery } = await import('../src/services/discovery/engine.js');
const { startUserDiscoveryRun } = await import('../src/services/jobDiscovery.js');

const textRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  text: async () => body,
});

const jsonRes = (obj, status = 200) => textRes(JSON.stringify(obj), status);

describe('India Normalizer Fixtures: Salary, Experience, Cities, Dates & Hindi/Marathi UTF-8', () => {
  it('parses Indian salary strings accurately without inventing missing salaries', () => {
    const lpa = parseIndianSalary({ salaryText: '6-10 LPA' });
    assert.equal(lpa.salaryMin, 600_000);
    assert.equal(lpa.salaryMax, 1_000_000);
    assert.equal(lpa.currency, 'INR');
    assert.equal(lpa.salaryPeriod, 'year');

    const inrPa = parseIndianSalary({ salaryText: '₹8,00,000 per annum' });
    assert.equal(inrPa.salaryMin, 800_000);
    assert.equal(inrPa.salaryMax, 800_000);
    assert.equal(inrPa.currency, 'INR');
    assert.equal(inrPa.salaryPeriod, 'year');

    const monthly = parseIndianSalary({ salaryText: '50k/month' });
    assert.equal(monthly.salaryMin, 50_000);
    assert.equal(monthly.salaryMax, 50_000);
    assert.equal(monthly.currency, 'INR');
    assert.equal(monthly.salaryPeriod, 'month');

    const ctc = parseIndianSalary({ salaryText: 'CTC 12L' });
    assert.equal(ctc.salaryMin, 1_200_000);
    assert.equal(ctc.salaryMax, 1_200_000);
    assert.equal(ctc.currency, 'INR');
    assert.equal(ctc.salaryPeriod, 'year');

    const undisclosed = parseIndianSalary({ salaryText: 'Not disclosed' });
    assert.equal(undisclosed.salaryMin, null);
    assert.equal(undisclosed.salaryMax, null);
    assert.equal(undisclosed.rawText, 'Not disclosed');
  });

  it('parses experience strings, notice periods, relocation, and work mode', () => {
    assert.deepEqual(parseIndianExperience('0-2 years'), {
      experienceMin: 0,
      experienceMax: 2,
      fresherFriendly: true,
    });
    assert.deepEqual(parseIndianExperience('Fresher welcome'), {
      experienceMin: 0,
      experienceMax: 1,
      fresherFriendly: true,
    });
    assert.deepEqual(parseIndianExperience('2+ yrs'), {
      experienceMin: 2,
      experienceMax: null,
      fresherFriendly: false,
    });
    assert.deepEqual(parseIndianExperience('1 to 3 years'), {
      experienceMin: 1,
      experienceMax: 3,
      fresherFriendly: false,
    });

    assert.match(parseNoticePreference('Looking for immediate joiners only'), /immediate joiners/i);
    assert.match(parseNoticePreference('Notice period: 30 days max'), /30 days max/i);

    const wfh = detectWorkModeAndRelocation('WFH / Remote (India). Relocation required for quarterly meet.');
    assert.equal(wfh.remoteType, 'remote');
    assert.equal(wfh.relocationRequired, true);
  });

  it('normalizes city aliases, states, Mumbai region, PAN India, Multiple locations, UTF-8 Devanagari, and IST relative dates', () => {
    const bang = normalizeIndianLocation('Bangalore');
    assert.equal(bang.cities[0], 'Bengaluru');
    assert.equal(bang.states[0], 'Karnataka');
    assert.equal(bang.country, 'IN');

    const ggn = normalizeIndianLocation('Gurgaon');
    assert.equal(ggn.cities[0], 'Gurugram');
    assert.equal(ggn.states[0], 'Haryana');

    const pune = normalizeIndianLocation('Poona');
    assert.equal(pune.cities[0], 'Pune');
    assert.equal(pune.states[0], 'Maharashtra');

    const bombay = normalizeIndianLocation('Bombay');
    assert.equal(bombay.cities[0], 'Mumbai');

    const navi = normalizeIndianLocation('Navi Mumbai / Thane');
    assert.equal(navi.cities[0], 'Mumbai Region');
    assert.equal(navi.metroRegion, 'Mumbai Region');
    assert.equal(navi.states[0], 'Maharashtra');

    const pan = normalizeIndianLocation('PAN India · Multiple locations');
    assert.equal(pan.panIndia, true);
    assert.equal(pan.multipleLocations, true);

    const hindi = normalizeMultilingualTitle('सॉफ्टवेयर इंजीनियर - पुणे');
    assert.equal(hindi.originalTitle, 'सॉफ्टवेयर इंजीनियर - पुणे');
    assert.equal(hindi.containsIndicScript, true);
    assert.ok(hindi.englishTitle.toLowerCase().includes('software'));
    assert.ok(hindi.englishTitle.toLowerCase().includes('pune'));

    // Retrieval time: 2026-12-10T20:00:00Z = 2026-12-11T01:30:00+05:30 IST
    // "2 days ago" in IST = start of 2026-12-09 IST = 2026-12-08T18:30:00Z
    const utcFromIst = parseIstRelativeDate('2 days ago', new Date('2026-12-10T20:00:00.000Z'));
    assert.equal(utcFromIst.toISOString(), '2026-12-08T18:30:00.000Z');
  });
});

describe('India Scam Filtering & Government Portal Adapter', () => {
  it('flags Indian scam patterns while leaving legitimate jobs clean', () => {
    assert.equal(STANDING_SCAM_NOTE, 'A genuine employer never charges a fee for a job.');

    const feeScam = detectScamSignals({
      title: 'Backend Trainee',
      company: 'FakeCorp',
      applyUrl: 'https://fakecorp.example.com/apply',
      descriptionText: 'Selected candidates must pay Rs. 2500 registration fee for laptop kit.',
    });
    assert.equal(feeScam.isFlagged, true);
    assert.ok(feeScam.reasons.some((r) => /fee/i.test(r)));

    const waScam = detectScamSignals({
      title: 'Java Developer',
      company: 'QuickHire',
      applyUrl: 'https://wa.me/919999999999',
      descriptionText: 'Contact on WhatsApp only for immediate offer.',
    });
    assert.equal(waScam.isFlagged, true);

    const gmailScam = detectScamSignals({
      title: 'Software Engineer',
      company: 'Infosys Ltd',
      applyUrl: 'https://random-vendor.example.com/form',
      descriptionText: 'Send CV to hr.infosys.jobs@gmail.com to apply directly.',
    });
    assert.equal(gmailScam.isFlagged, true);
    assert.ok(gmailScam.reasons.length >= 2);

    const wfhScam = detectScamSignals({
      title: 'Data Entry',
      company: 'HomeEarn',
      applyUrl: 'https://homeearn.example.com/join',
      descriptionText: 'Work from home, type and earn ₹5000 per day with weekly payout.',
    });
    assert.equal(wfhScam.isFlagged, true);

    const fresherHighSal = detectScamSignals({
      title: 'Fresher Trainee',
      company: 'UnicornScam',
      applyUrl: 'https://unicornscam.example.com/job',
      salaryRangeText: '60 LPA',
      descriptionText: 'Fresher 0 years experience needed.',
    });
    assert.equal(fresherHighSal.isFlagged, true);

    const legit = detectScamSignals({
      title: 'Backend Engineer',
      company: 'Postman',
      applyUrl: 'https://boards.greenhouse.io/postman/jobs/123',
      salaryRangeText: '18-24 LPA',
      descriptionText: 'Build APIs with Node.js and PostgreSQL in Bengaluru.',
    });
    assert.equal(legit.isFlagged, false);
  });

  it('parses official .gov.in recruitment notifications and rejects sarkari blogs', async () => {
    const html = `
      <html><body><table>
        <tr>
          <td>UPSC Engineering Services Examination Recruitment 2026 - 245 Vacancies. Qualification: B.E./B.Tech. Age limit: 21-30 years. Fee: ₹200. Last Date: 31/12/2026</td>
          <td><a href="/sites/default/files/ese-2026-notif.pdf">Official Notification PDF</a></td>
          <td><a href="/apply/ese-2026">Apply Online</a></td>
        </tr>
      </table></body></html>
    `;
    const parsed = parseOfficialGovernmentNotifications(html, 'https://upsc.gov.in/whats-new', 'UPSC');
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].govtDetails.organization, 'UPSC');
    assert.equal(parsed[0].govtDetails.vacancies, '245');
    assert.match(parsed[0].govtDetails.qualification, /B\.E\./i);
    assert.match(parsed[0].govtDetails.ageLimit, /21-30/);
    assert.match(parsed[0].govtDetails.fee, /200/);
    assert.equal(parsed[0].govtDetails.officialNotificationUrl, 'https://upsc.gov.in/sites/default/files/ese-2026-notif.pdf');
    assert.equal(parsed[0].attribution, GOVERNMENT_VERIFY_NOTE);

    await assert.rejects(
      () =>
        fetchOfficialGovernmentSource(
          { companyIdentifier: 'https://www.sarkariresult.com/latest-jobs' },
          { fetchImpl: async () => textRes('', 200) }
        ),
      /sarkari blogs are blocked/i
    );
  });
});

describe('Compliance Gate: robots.txt, Hard Denylist Enforcement & 403 Fast-Disable', () => {
  it('never fetches a robots.txt-disallowed path and marks JS-only SPAs manual_links_only', async () => {
    clearHttpCaches();
    const fetchedUrls = [];
    const mockFetch = async (url) => {
      fetchedUrls.push(url);
      if (url.endsWith('/robots.txt')) {
        return textRes('User-agent: *\nDisallow: /private-jobs/\n');
      }
      if (url.includes('spa-employer.example.in/careers')) {
        return textRes('<html><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
      }
      return textRes('OK');
    };

    await assert.rejects(
      () =>
        politeFetch('https://allowed-co.example.in/private-jobs/1', {
          fetchImpl: mockFetch,
          rateLimitMs: 0,
        }),
      /Blocked by robots\.txt/i
    );
    assert.ok(!fetchedUrls.some((u) => u.includes('/private-jobs/')));

    const spaAudit = await auditAndRegisterIndiaSource({
      name: 'SPA Corp',
      url: 'https://spa-employer.example.in/careers',
      fetchImpl: mockFetch,
    });
    assert.equal(spaAudit.manualLinksOnly, true);
    assert.equal(spaAudit.status, 'manual_links_only');

    const deniedAudit = await auditAndRegisterIndiaSource({
      url: 'https://www.linkedin.com/jobs/',
      fetchImpl: mockFetch,
    });
    assert.equal(deniedAudit.hardDenied, true);
    assert.equal(deniedAudit.manualLinksOnly, true);
    assert.match(deniedAudit.searchLink, /linkedin\.com\/jobs/i);
  });

  it('auto-disables source after 403 threshold without aggressive retries and blocks denylist bypass over HTTP', async (t) => {
    let mongod = null;
    let connected = false;
    try {
      const { MongoMemoryServer } = await import('mongodb-memory-server');
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
      connected = true;
    } catch (err) {
      t.skip(`MongoDB tests skipped (${err.message})`);
      return;
    }
    if (!connected) return;

    let server;
    try {
      await mongoose.connection.db.dropDatabase();
      await ensureStorageIndexes({ sync: true });

      const dek = generateDataKey();
      const user = await User.create({
        name: 'Compliance User',
        emailHash: computeBlindIndex('compliance@example.com'),
        emailEncrypted: encryptField('compliance@example.com', dek),
        passwordHash: 'hash',
        emailVerified: true,
        dataKeyCiphertext: encryptDataKey(dek),
        dataKeyVersion: 'v1',
      });
      const session = await Session.create({ userId: user._id, expiresAt: new Date(Date.now() + 3600_000) });
      const token = signAccessToken({ userId: user._id, sessionId: session._id });

      const app = createApp();
      server = http.createServer(app);
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

      // 1. Verify hard denylist cannot be bypassed through API or SourceRegistry audit
      for (const blockedUrl of [
        'https://www.linkedin.com/jobs/',
        'https://www.naukri.com/software-jobs',
        'https://www.sarkariresult.com/latest',
      ]) {
        const resSrc = await fetch(`${baseUrl}/sources`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ platform: 'auto', companyIdentifier: blockedUrl }),
        });
        assert.equal(resSrc.status, 403);

        const resAudit = await fetch(`${baseUrl}/source-registry/audit`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ url: blockedUrl }),
        });
        assert.equal(resAudit.status, 403);
      }

      // 2. Verify repeated 403 response disables source cleanly at threshold (2 runs) without aggressive retries
      clearHttpCaches();
      let endpointHitCount = 0;
      const src403 = await Source.create({
        userId: user._id,
        name: 'Strict 403 Co',
        platform: 'greenhouse',
        companyIdentifier: 'strict403co',
        enabled: true,
      });
      const roleProfile = await RoleProfile.create({ userId: user._id });

      const fetch403 = async (url) => {
        if (url.endsWith('/robots.txt')) return textRes('User-agent: *\nAllow: /\n');
        endpointHitCount += 1;
        return textRes('Forbidden', 403);
      };

      const run1 = await runSingleSourceDiscovery({
        userId: user._id,
        userDek: dek,
        source: src403,
        roleProfile,
        profile: {},
        masterText: '',
        dealbreakers: {},
        fetchImpl: fetch403,
        rateLimitMs: 0,
      });
      assert.equal(run1.status, 'error');
      assert.equal(run1.errorCode, 'http_403');
      assert.equal(run1.autoDisabled, false);

      const run2 = await runSingleSourceDiscovery({
        userId: user._id,
        userDek: dek,
        source: src403,
        roleProfile,
        profile: {},
        masterText: '',
        dealbreakers: {},
        fetchImpl: fetch403,
        rateLimitMs: 0,
      });
      assert.equal(run2.status, 'error');
      assert.equal(run2.autoDisabled, true);
      // 1 request per run (never retried aggressively on 403)
      assert.equal(endpointHitCount, 2);

      const reloadedSrc = await Source.findById(src403._id).lean();
      assert.equal(reloadedSrc.enabled, false);
      assert.equal(reloadedSrc.lastRunStatus, 'disabled');
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      await mongoose.disconnect().catch(() => {});
      if (mongod) await mongod.stop().catch(() => {});
    }
  });

  it('discovers India jobs across 5+ permitted source types, filters scam by default, and persists across server restart', async (t) => {
    let mongod = null;
    let connected = false;
    try {
      const { MongoMemoryServer } = await import('mongodb-memory-server');
      mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
      connected = true;
    } catch (err) {
      t.skip(`MongoDB integration test skipped (${err.message})`);
      return;
    }
    if (!connected) return;

    let s1;
    let s2;
    try {
      await mongoose.connection.db.dropDatabase();
      await ensureStorageIndexes({ sync: true });

      const dek = generateDataKey();
      const user = await User.create({
        name: 'India Seeker',
        emailHash: computeBlindIndex('india.seeker@example.com'),
        emailEncrypted: encryptField('india.seeker@example.com', dek),
        passwordHash: 'hash',
        emailVerified: true,
        dataKeyCiphertext: encryptDataKey(dek),
        dataKeyVersion: 'v1',
      });
      const session = await Session.create({ userId: user._id, expiresAt: new Date(Date.now() + 3600_000) });
      const token = signAccessToken({ userId: user._id, sessionId: session._id });

      await RoleProfile.create({
        userId: user._id,
        targetTitles: [{ title: 'Backend Engineer', weight: 1 }],
        mustHaveSkills: ['nodejs', 'java'],
        preferredCountries: ['IN'],
        preferredCities: ['Bengaluru', 'Pune', 'Mumbai'],
        remotePreference: 'india_first',
      });

      await Source.insertMany([
        { userId: user._id, name: 'Greenhouse India Co', platform: 'greenhouse', companyIdentifier: 'indiagh', enabled: true },
        { userId: user._id, name: 'Arbeitnow Board', platform: 'arbeitnow', enabled: true },
        { userId: user._id, name: 'Remotive Feed', platform: 'remotive', enabled: true },
        { userId: user._id, name: 'Indian Employer JSON-LD', platform: 'career_page', companyIdentifier: 'https://careers.indianemployer.in/jobs', enabled: true },
        { userId: user._id, name: 'UPSC Official', platform: 'government', companyIdentifier: 'https://upsc.gov.in/whats-new', enabled: true, schedule: 'daily' },
      ]);

      const nowIso = new Date().toISOString();
      const mockFetch = async (url) => {
        if (url.endsWith('/robots.txt')) return textRes('User-agent: *\nAllow: /\n');
        if (url.includes('boards-api.greenhouse.io/v1/boards/indiagh/jobs')) {
          return jsonRes({
            jobs: [
              {
                id: 1,
                title: 'Backend Engineer',
                absolute_url: 'https://boards.greenhouse.io/indiagh/jobs/1',
                location: { name: 'Bangalore, India' },
                content: '<p>0-2 years experience. Node.js backend. Salary: 8-12 LPA. Immediate joiners preferred.</p>',
                updated_at: nowIso,
              },
            ],
          });
        }
        if (url.includes('arbeitnow.com')) {
          return jsonRes({
            data: [
              {
                slug: 'arb-in-1',
                title: 'Java Developer',
                company_name: 'ArbeitIndia',
                url: 'https://www.arbeitnow.com/jobs/arb-in-1',
                location: 'Pune, India',
                description: 'Java Spring Boot backend role.',
                created_at: Math.floor(Date.now() / 1000),
              },
              {
                slug: 'arb-scam-1',
                title: 'Work From Home Data Entry',
                company_name: 'QuickMoney',
                url: 'https://chat.whatsapp.com/fake123',
                location: 'India',
                description: 'Work from home, type and earn ₹5000 per day. Pay ₹1500 registration fee.',
                created_at: Math.floor(Date.now() / 1000),
              },
            ],
          });
        }
        if (url.includes('remotive.com')) {
          return jsonRes({
            jobs: [
              {
                id: 300,
                title: 'Node.js Developer',
                company_name: 'GlobalCo',
                url: 'https://remotive.com/remote-jobs/300',
                candidate_required_location: 'Remote - India',
                salary: '50k/month',
                description: 'Node.js remote India engineer.',
                publication_date: nowIso,
              },
            ],
          });
        }
        if (url.includes('careers.indianemployer.in/jobs')) {
          return textRes(`
            <html><head>
              <script type="application/ld+json">${JSON.stringify({
                '@context': 'https://schema.org',
                '@type': 'JobPosting',
                title: 'Software Engineer',
                hiringOrganization: { '@type': 'Organization', name: 'BharatTech' },
                jobLocation: { '@type': 'Place', address: { addressLocality: 'Navi Mumbai', addressRegion: 'Maharashtra', addressCountry: 'IN' } },
                description: 'Build backend Node.js services. Salary 10-14 LPA.',
                datePosted: nowIso,
                url: 'https://careers.indianemployer.in/jobs/se-1',
              })}</script>
            </head><body>Careers</body></html>
          `);
        }
        if (url.includes('upsc.gov.in')) {
          return textRes(`
            <table><tr>
              <td>UPSC Scientist-B Computer Science Recruitment 2026 - 40 Vacancies. Qualification: B.E./B.Tech. Age limit: 21-35 years. Fee: ₹100. Last Date: 31/12/2026</td>
              <td><a href="/notif-2026.pdf">Notification</a></td>
            </tr></table>
          `);
        }
        return textRes('Not found', 404);
      };

      const run = await startUserDiscoveryRun({
        userId: user._id,
        includeStarterPresets: false,
        background: false,
        fetchImpl: mockFetch,
        delayMs: 0,
      });
      assert.equal(run.run.status, 'completed');
      const sourcePlatforms = new Set(run.results.filter((r) => r.fetched > 0).map((r) => r.platform));
      assert.equal(sourcePlatforms.size, 5, 'Expected 5 distinct source types contributing India jobs');

      // Server 1
      s1 = http.createServer(createApp());
      await new Promise((resolve) => s1.listen(0, '127.0.0.1', resolve));
      const url1 = `http://127.0.0.1:${s1.address().port}/api/v1`;
      const headers = { Authorization: `Bearer ${token}` };

      const defaultInbox = await fetch(`${url1}/jobs?view=inbox`, { headers }).then((r) => r.json());
      assert.equal(defaultInbox.data.jobs.length, 5, '5 clean jobs visible, 1 scam hidden by default');
      assert.ok(defaultInbox.data.scamCount >= 1);
      assert.ok(defaultInbox.data.jobs.every((j) => !j.scamFlagged));

      const govtOnly = await fetch(`${url1}/jobs?view=inbox&sector=government`, { headers }).then((r) => r.json());
      assert.equal(govtOnly.data.jobs.length, 1);
      assert.equal(govtOnly.data.jobs[0].isGovernment, true);

      const scamIncluded = await fetch(`${url1}/jobs?view=inbox&includeScam=true`, { headers }).then((r) => r.json());
      assert.equal(scamIncluded.data.jobs.length, 6);
      assert.ok(scamIncluded.data.jobs.some((j) => j.scamFlagged));

      const regRes = await fetch(`${url1}/source-registry`, { headers }).then((r) => r.json());
      assert.ok((await SourceRegistry.countDocuments()) > 0);
      assert.ok(regRes.data.grouped.government.length >= 5);
      assert.ok(regRes.data.grouped.manual_only.length >= 9);

      // Restart HTTP Server
      await new Promise((resolve) => s1.close(resolve));
      s1 = null;

      s2 = http.createServer(createApp());
      await new Promise((resolve) => s2.listen(0, '127.0.0.1', resolve));
      const url2 = `http://127.0.0.1:${s2.address().port}/api/v1`;

      const afterRestart = await fetch(`${url2}/jobs?view=inbox&includeScam=false`, { headers }).then((r) => r.json());
      assert.equal(afterRestart.data.jobs.length, 5);
      assert.ok((await PublicJob.countDocuments()) >= 6);
    } finally {
      if (s1) await new Promise((resolve) => s1.close(resolve));
      if (s2) await new Promise((resolve) => s2.close(resolve));
      await mongoose.disconnect().catch(() => {});
      if (mongod) await mongod.stop().catch(() => {});
    }
  });
});
