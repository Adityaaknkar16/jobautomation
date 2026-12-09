import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Ensure required config/encryption env vars are populated before dynamic service imports
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://localhost:27017/jobpilot_test';
process.env.JWT_ACCESS_SECRET = 'test_access_secret_minimum_32_characters_long_123';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_minimum_32_characters_long_456';
process.env.EMAIL_HASH_SECRET = 'test_email_hash_secret_minimum_32_characters_789';
process.env.FILE_SIGNING_SECRET = 'test_file_signing_secret_minimum_32_characters_000';
process.env.ENCRYPTION_ACTIVE_KEY_VERSION = 'v1';
process.env.ENCRYPTION_MASTER_KEYS = `v1:${crypto.randomBytes(32).toString('hex')}`;
process.env.DISCOVERY_RATE_LIMIT_MS = '0';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, 'fixtures', 'discovery');

function loadFixture(name) {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

const { ApiError } = await import('../src/utils/apiError.js');
const { isForbiddenJobHost, safeFetch, validateOutboundUrl } = await import('../src/utils/ssrf.js');
const { generateDataKey } = await import('../src/utils/encryption.js');
const { Company } = await import('../src/models/Company.js');
const { DiscoveredJob } = await import('../src/models/DiscoveredJob.js');
const { DiscoveryEvent } = await import('../src/models/DiscoveryEvent.js');
const { IngestError } = await import('../src/models/IngestError.js');
const { JobVersion } = await import('../src/models/JobVersion.js');
const { PublicJob } = await import('../src/models/PublicJob.js');
const { Source } = await import('../src/models/Source.js');
const { User } = await import('../src/models/User.js');
const { UserJob } = await import('../src/models/UserJob.js');
const {
  clearHttpCaches,
  isPathAllowedByRobots,
  parseRobotsTxt,
  politeFetch,
} = await import('../src/services/discovery/httpClient.js');
const {
  buildDescriptionShingles,
  normalizeRawJob,
  normalizeTitleAndSeniority,
  shingleSimilarity,
} = await import('../src/services/discovery/normalizer.js');
const {
  detectAtsFromHtml,
  extractJsonLdJobPostings,
  extractMicrodataJobPostings,
  parseRssOrAtomFeed,
  parseSitemapXml,
} = await import('../src/services/discovery/extractors.js');
const {
  parseAdzunaResponse,
  parseAshbyResponse,
  parseGreenhouseResponse,
  parseJoobleResponse,
  parseLeverResponse,
  parsePersonioXml,
  parseRecruiteeResponse,
  parseSmartRecruitersResponse,
  parseWorkableResponse,
} = await import('../src/services/discovery/adapters.js');
const {
  expandDeterministicTitleSynonyms,
} = await import('../src/services/discovery/roleProfileService.js');
const {
  computeTfIdfCosineSimilarity,
  evaluateHardFilters,
  scoreJobAgainstRoleProfile,
} = await import('../src/services/discovery/matchingEngine.js');
const {
  chooseBestApplyUrl,
  runSingleSourceDiscovery,
  upsertNormalizedDiscoveredJob,
} = await import('../src/services/discovery/engine.js');

// --- 1. ATS & Aggregator Adapter Fixture Tests ---

test('ATS and aggregator parsers decode live fixture shapes accurately', () => {
  const ghJobs = parseGreenhouseResponse(JSON.parse(loadFixture('greenhouse.json')), 'postman');
  assert.equal(ghJobs.length, 2);
  assert.equal(ghJobs[0].platform, 'greenhouse');
  assert.equal(ghJobs[0].company, 'Postman');
  assert.match(ghJobs[0].descriptionText, /distributed API platform microservices/i);

  const leverJobs = parseLeverResponse(JSON.parse(loadFixture('lever.json')), 'acme');
  assert.equal(leverJobs.length, 1);
  assert.equal(leverJobs[0].workplaceType, 'hybrid');
  assert.equal(leverJobs[0].salaryMin, 1800000);
  assert.equal(leverJobs[0].currency, 'INR');

  const ashbyJobs = parseAshbyResponse(JSON.parse(loadFixture('ashby.json')), 'linear');
  assert.equal(ashbyJobs.length, 1);
  assert.equal(ashbyJobs[0].company, 'Linear');
  assert.equal(ashbyJobs[0].location, 'Remote');

  const workableJobs = parseWorkableResponse(JSON.parse(loadFixture('workable.json')), 'examplecorp');
  assert.equal(workableJobs.length, 1);
  assert.match(workableJobs[0].location, /Bengaluru, Karnataka, India/);

  const srJobs = parseSmartRecruitersResponse(
    JSON.parse(loadFixture('smartrecruiters.json')),
    'boschglobal'
  );
  assert.equal(srJobs.length, 1);
  assert.equal(srJobs[0].company, 'Bosch Global Software');
  assert.match(srJobs[0].applyUrl, /^https:\/\/jobs\.smartrecruiters\.com\/boschglobal\/74399000123$/);

  const recJobs = parseRecruiteeResponse(JSON.parse(loadFixture('recruitee.json')), 'recruiteesample');
  assert.equal(recJobs.length, 1);
  assert.equal(recJobs[0].workplaceType, 'remote');
  assert.equal(recJobs[0].locations[0], 'Remote (India)');

  const ttJobs = parseRssOrAtomFeed(loadFixture('teamtailor.xml'), {
    platform: 'teamtailor',
    companyFallback: 'acme',
  });
  assert.equal(ttJobs.length, 1);
  assert.equal(ttJobs[0].title, 'Product Backend Engineer');
  assert.equal(ttJobs[0].company, 'Acme Tech');

  const personioJobs = parsePersonioXml(loadFixture('personio.xml'), 'samplecorp');
  assert.equal(personioJobs.length, 1);
  assert.equal(personioJobs[0].sourceJobId, '99812');
  assert.match(personioJobs[0].descriptionText, /Spring Boot/);

  const adzunaJobs = parseAdzunaResponse(JSON.parse(loadFixture('adzuna.json')));
  assert.equal(adzunaJobs.length, 1);
  assert.equal(adzunaJobs[0].salaryMin, 1800000);
  assert.equal(adzunaJobs[0].attribution, 'Data powered by Adzuna');

  const joobleJobs = parseJoobleResponse(JSON.parse(loadFixture('jooble.json')));
  assert.equal(joobleJobs.length, 1);
  assert.equal(joobleJobs[0].salaryRangeText, '20-26 LPA');
  assert.equal(joobleJobs[0].attribution, 'Jobs aggregated by Jooble');
});

test('Parsers throw clear SHAPE_CHANGED error when upstream payloads change structure', () => {
  assert.throws(() => parseGreenhouseResponse({}, 'x'), { code: 'SHAPE_CHANGED' });
  assert.throws(() => parseLeverResponse({}, 'x'), { code: 'SHAPE_CHANGED' });
  assert.throws(() => parseAshbyResponse({}, 'x'), { code: 'SHAPE_CHANGED' });
  assert.throws(() => parseSmartRecruitersResponse({}, 'x'), { code: 'SHAPE_CHANGED' });
  assert.throws(() => parseRecruiteeResponse({}, 'x'), { code: 'SHAPE_CHANGED' });
  assert.throws(() => parsePersonioXml('<html>not xml</html>', 'x'), { code: 'SHAPE_CHANGED' });
  assert.throws(() => parseAdzunaResponse({}), { code: 'SHAPE_CHANGED' });
  assert.throws(() => parseJoobleResponse({}), { code: 'SHAPE_CHANGED' });
});

// --- 2. Structured Data, ATS Detection, Sitemap & Feed Extractors ---

test('Layer C extractors parse JSON-LD, Microdata, Atom, Sitemaps, and detect ATS boards', () => {
  const jsonLdHtml = loadFixture('jsonld-job.html');
  const jsonLdJobs = extractJsonLdJobPostings(jsonLdHtml, 'https://zenithlabs.example.com/careers');
  assert.equal(jsonLdJobs.length, 1);
  assert.equal(jsonLdJobs[0].title, 'Software Engineer - Backend');
  assert.equal(jsonLdJobs[0].remoteType, 'remote');
  assert.equal(jsonLdJobs[0].salaryMin, 2000000);
  assert.equal(jsonLdJobs[0].currency, 'INR');

  const detectedAts = detectAtsFromHtml(jsonLdHtml, 'https://zenithlabs.example.com/careers');
  assert.deepEqual(detectedAts, [{ platform: 'greenhouse', companyIdentifier: 'zenithlabs' }]);

  const microJobs = extractMicrodataJobPostings(
    loadFixture('microdata-job.html'),
    'https://microdata.example.com'
  );
  assert.equal(microJobs.length, 1);
  assert.equal(microJobs[0].company, 'MicroData Tech');
  assert.equal(microJobs[0].location, 'Pune, India');

  const atomJobs = parseRssOrAtomFeed(loadFixture('atom-feed.xml'), { platform: 'rss' });
  assert.equal(atomJobs.length, 1);
  assert.equal(atomJobs[0].title, 'Senior Backend Developer (Node.js)');
  assert.equal(atomJobs[0].company, 'Apex Cloud');

  const sitemapParsed = parseSitemapXml(loadFixture('sitemap.xml'));
  assert.equal(sitemapParsed.isIndex, false);
  assert.equal(sitemapParsed.jobUrls.length, 2);
  assert.ok(sitemapParsed.jobUrls.every((u) => !u.loc.endsWith('/about')));

  const indexParsed = parseSitemapXml(loadFixture('sitemap-index.xml'));
  assert.equal(indexParsed.isIndex, true);
  assert.equal(indexParsed.childSitemaps.length, 2);
});

// --- 3. Normalization & Title Alias Map ---

test('normalizeTitleAndSeniority separates seniority and expands maintained aliases', () => {
  const a = normalizeTitleAndSeniority('SDE-2 Backend Engr');
  assert.equal(a.seniority, 'mid');
  assert.equal(a.normalizedTitle, 'software developer back end engineer');

  const b = normalizeTitleAndSeniority('Sr. Java SWE');
  assert.equal(b.seniority, 'senior');
  assert.equal(b.normalizedTitle, 'java software engineer');

  const synonyms = expandDeterministicTitleSynonyms([{ title: 'Java Developer', weight: 1 }]);
  assert.ok(synonyms.some((s) => /Spring Boot Developer/i.test(s.title)));

  // Ensures missing fields stay null rather than fabricated
  const norm = normalizeRawJob({
    title: 'Backend Developer (Node.js)',
    company: 'Postman',
    location: 'Bengaluru, India',
    applyUrl: 'https://boards.greenhouse.io/postman/jobs/910421?utm_source=linkedin&gh_src=abc',
    descriptionText: 'Build APIs with Node.js, Java, MongoDB and Redis in Bengaluru.',
  });
  assert.equal(norm.salaryMin, null);
  assert.equal(norm.salaryMax, null);
  assert.equal(norm.region, 'india');
  assert.ok(!norm.canonicalUrl.includes('utm_source'));
  assert.ok(norm.skills.some((s) => s.toLowerCase() === 'node.js'));
  assert.ok(norm.skills.some((s) => s.toLowerCase() === 'java'));
});

// --- 4. Dedupe, Shingle Similarity & Apply URL Precedence ---

test('Dedupe merges canonical URLs, fingerprints, high-overlap shingles, and prefers direct ATS links', () => {
  const pick1 = chooseBestApplyUrl(
    'adzuna',
    'https://www.adzuna.in/land/ad/123',
    'greenhouse',
    'https://boards.greenhouse.io/postman/jobs/910421'
  );
  assert.equal(pick1.url, 'https://boards.greenhouse.io/postman/jobs/910421');

  const text1 =
    'Design distributed backend APIs in Node.js TypeScript PostgreSQL Redis Docker Kubernetes microservices on AWS with observability testing and code reviews.';
  const text2 =
    'Design distributed backend APIs in Node.js TypeScript PostgreSQL Redis Docker Kubernetes microservices on AWS with observability testing and code reviews today.';
  const textDifferent =
    'Lead enterprise healthcare sales pipeline manage hospital accounts quarterly quotas CRM reporting.';

  const s1 = buildDescriptionShingles(text1).shingles;
  const s2 = buildDescriptionShingles(text2).shingles;
  const s3 = buildDescriptionShingles(textDifferent).shingles;

  assert.ok(shingleSimilarity(s1, s2) >= 0.85);
  assert.ok(shingleSimilarity(s1, s3) < 0.25);
});

// --- 5. Explainable Scoring & Hard Filters ---

test('RoleProfile scoring computes weighted 6-factor breakdown, explains match, and enforces hard filters', () => {
  const roleProfile = {
    targetTitles: [{ title: 'Backend Engineer', weight: 1.0 }],
    titleSynonyms: [{ title: 'Software Engineer', weight: 0.9 }],
    mustHaveSkills: ['node.js', 'mongodb', 'javascript'],
    niceToHaveSkills: ['redis', 'docker'],
    avoidSkills: ['php', 'wordpress'],
    experienceMin: 0,
    experienceMax: 3,
    locations: ['Bengaluru', 'Remote'],
    remoteFromIndia: true,
    allowWorldwideRemote: true,
    excludedCompanies: ['BadOutsourcingCo'],
    excludedKeywords: ['unpaid internship'],
  };

  const blockedByCompany = evaluateHardFilters({
    job: { company: 'BadOutsourcingCo India', title: 'Backend Engineer', location: 'Bengaluru' },
    roleProfile,
  });
  assert.equal(blockedByCompany.passed, false);
  assert.equal(blockedByCompany.stage, 'excluded_company');

  const blockedByKeyword = evaluateHardFilters({
    job: {
      company: 'GoodCo',
      title: 'Backend Engineer',
      descriptionText: 'This is an unpaid internship for 6 months.',
    },
    roleProfile,
  });
  assert.equal(blockedByKeyword.passed, false);
  assert.equal(blockedByKeyword.stage, 'excluded_keyword');

  const matchingJob = normalizeRawJob({
    title: 'Backend Engineer (Node.js)',
    company: 'GoodTech',
    location: 'Bengaluru, India',
    applyUrl: 'https://boards.greenhouse.io/goodtech/jobs/1',
    postedAt: new Date().toISOString(),
    descriptionText:
      '1-3 years experience building APIs using Node.js, JavaScript, MongoDB, Redis, and Docker.',
  });

  const hardPass = evaluateHardFilters({ job: matchingJob, roleProfile: { ...roleProfile, minSalary: 1500000 } });
  assert.equal(hardPass.passed, true);

  const scored = scoreJobAgainstRoleProfile({
    job: matchingJob,
    roleProfile: { ...roleProfile, minSalary: 1500000 },
    masterResumeText: 'Backend Engineer experienced with Node.js, MongoDB, Express, JavaScript, Redis.',
  });

  const sb = scored.scoreBreakdown;
  assert.equal(
    sb.titleScore +
      sb.skillsScore +
      sb.experienceScore +
      sb.locationScore +
      sb.salaryScore +
      sb.freshnessScore,
    scored.matchScore
  );
  // Missing salary in posting must stay neutral (full 5 points)
  assert.equal(sb.salaryScore, 5);
  assert.ok(scored.matchScore >= 75);
  assert.ok(scored.whyMatched.length >= 2);
  assert.ok(computeTfIdfCosineSimilarity('Node.js Backend Engineer', 'Node.js API Developer') > 0.2);
});

// --- 6. Security: SSRF, Forbidden Sites, robots.txt & HTTP Cache ---

test('SSRF guard blocks forbidden boards, HTTP, private IPs, oversized responses, and excessive redirects', async () => {
  assert.equal(isForbiddenJobHost('https://www.linkedin.com/jobs/view/123'), true);
  assert.equal(isForbiddenJobHost('https://www.naukri.com/java-jobs'), true);
  assert.equal(isForbiddenJobHost('https://boards-api.greenhouse.io/v1/boards/stripe/jobs'), false);

  await assert.rejects(
    () => validateOutboundUrl('https://www.linkedin.com/jobs/view/123'),
    { code: 'FORBIDDEN_SOURCE_DOMAIN' }
  );
  await assert.rejects(
    () => validateOutboundUrl('http://example.com/jobs'),
    { code: 'SSRF_PROTOCOL_BLOCKED' }
  );
  await assert.rejects(
    () => validateOutboundUrl('https://127.0.0.1/secret'),
    (err) => err instanceof ApiError
  );
  await assert.rejects(
    () =>
      validateOutboundUrl('https://internal.example.com/jobs', {
        dnsLookupImpl: async () => [{ address: '169.254.169.254', family: 4 }],
      }),
    { code: 'SSRF_DNS_PRIVATE_IP' }
  );

  // Too many redirects
  let redirectHops = 0;
  await assert.rejects(
    () =>
      safeFetch('https://boards.example.com/start', {
        dnsLookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
        maxRedirects: 3,
        fetchImpl: async () => {
          redirectHops += 1;
          return new Response(null, {
            status: 302,
            headers: { location: `https://boards.example.com/hop-${redirectHops}` },
          });
        },
      }),
    (err) => err instanceof ApiError && /redirect/i.test(err.message)
  );

  // Response exceeds maxBytes (3 MB limit verified with small custom cap in test)
  const hugePayload = 'x'.repeat(2048);
  await assert.rejects(
    () =>
      safeFetch('https://boards.example.com/huge', {
        dnsLookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
        maxBytes: 1024,
        fetchImpl: async () => new Response(hugePayload, { status: 200 }),
      }),
    (err) => err instanceof ApiError
  );
});

test('politeFetch respects robots.txt Disallow and supports ETag 304 caching and 429 retries', async () => {
  clearHttpCaches();
  const robots = 'User-agent: *\nDisallow: /private/\nCrawl-delay: 2\nAllow: /careers/\n';
  assert.equal(isPathAllowedByRobots(robots, '/private/jobs'), false);
  assert.equal(isPathAllowedByRobots(robots, '/careers/backend'), true);
  assert.equal(parseRobotsTxt(robots).crawlDelayMs, 2000);

  let targetHits = 0;
  let sawIfNoneMatch = '';
  const fakeFetch = async (url, opts = {}) => {
    if (url.endsWith('/robots.txt')) {
      return {
        ok: true,
        status: 200,
        text: 'User-agent: *\nDisallow: /blocked/\nAllow: /\n',
        headers: new Headers(),
      };
    }
    if (url.includes('/flaky')) {
      targetHits += 1;
      if (targetHits === 1) {
        return { ok: false, status: 429, text: 'Rate limited', headers: new Headers() };
      }
      return { ok: true, status: 200, text: '{"ok":true}', headers: new Headers() };
    }
    if (opts.headers?.['If-None-Match'] === '"etag-v1"') {
      sawIfNoneMatch = opts.headers['If-None-Match'];
      return { ok: false, status: 304, text: '', headers: new Headers({ etag: '"etag-v1"' }) };
    }
    return {
      ok: true,
      status: 200,
      text: '{"jobs":[]}',
      headers: new Headers({ etag: '"etag-v1"' }),
    };
  };

  await assert.rejects(
    () =>
      politeFetch('https://example.org/blocked/jobs', {
        fetchImpl: fakeFetch,
        rateLimitMs: 0,
        sleepImpl: async () => {},
      }),
    { code: 'ROBOTS_DISALLOWED' }
  );

  const first = await politeFetch('https://example.org/jobs.json', {
    fetchImpl: fakeFetch,
    rateLimitMs: 0,
    sleepImpl: async () => {},
  });
  assert.equal(first.status, 200);

  const second = await politeFetch('https://example.org/jobs.json', {
    fetchImpl: fakeFetch,
    rateLimitMs: 0,
    sleepImpl: async () => {},
  });
  assert.equal(second.notModified, true);
  assert.equal(sawIfNoneMatch, '"etag-v1"');

  targetHits = 0;
  const recovered = await politeFetch('https://example.org/flaky', {
    fetchImpl: fakeFetch,
    rateLimitMs: 0,
    baseBackoffMs: 1,
    sleepImpl: async () => {},
  });
  assert.equal(recovered.status, 200);
  assert.equal(targetHits, 2);
});

// --- 7. Full Integration Test Across 3+ Sources (Dedupe, Fault Isolation, Auto-Disable & Lifecycle Close) ---

test('End-to-end discovery engine runs 3+ sources, dedupes, explains matches, auto-disables 5x failures, and closes missing jobs after 2 runs', async (t) => {
  clearHttpCaches();
  const userId = '507f1f77bcf86cd799439011';
  const dek = generateDataKey();

  const publicJobs = [];
  const jobVersions = [];
  const companies = [];
  const userJobs = [];
  const ingestErrors = [];
  const eventsCreated = [];

  const origPubFind = PublicJob.find;
  const origPubFindOne = PublicJob.findOne;
  const origPubBulk = PublicJob.bulkWrite;
  const origPubUpdateOne = PublicJob.updateOne;
  const origVerCount = JobVersion.countDocuments;
  const origVerInsert = JobVersion.insertMany;
  const origVerCreate = JobVersion.create;
  const origCompFind = Company.find;
  const origCompBulk = Company.bulkWrite;
  const origUjFindOne = UserJob.findOne;
  const origUjCreate = UserJob.create;
  const origUjUpdateOne = UserJob.updateOne;
  const origErrInsert = IngestError.insertMany;
  const origEventCreate = DiscoveryEvent.create;
  const origUserFindById = User.findById;

  const wrapMutable = (doc) => ({
    ...doc,
    async save() {
      return this;
    },
  });

  t.after(() => {
    PublicJob.find = origPubFind;
    PublicJob.findOne = origPubFindOne;
    PublicJob.bulkWrite = origPubBulk;
    PublicJob.updateOne = origPubUpdateOne;
    JobVersion.countDocuments = origVerCount;
    JobVersion.insertMany = origVerInsert;
    JobVersion.create = origVerCreate;
    Company.find = origCompFind;
    Company.bulkWrite = origCompBulk;
    UserJob.findOne = origUjFindOne;
    UserJob.create = origUjCreate;
    UserJob.updateOne = origUjUpdateOne;
    IngestError.insertMany = origErrInsert;
    DiscoveryEvent.create = origEventCreate;
    User.findById = origUserFindById;
  });

  const filterPublicDocs = (query = {}) => {
    let list = [...publicJobs];
    if (query.$or) {
      const fpSet = new Set();
      const urlSet = new Set();
      for (const clause of query.$or) {
        if (clause.fingerprint?.$in) clause.fingerprint.$in.forEach((f) => fpSet.add(f));
        if (clause.canonicalUrl?.$in) clause.canonicalUrl.$in.forEach((u) => urlSet.add(u));
        if (typeof clause.fingerprint === 'string') fpSet.add(clause.fingerprint);
        if (typeof clause.canonicalUrl === 'string') urlSet.add(clause.canonicalUrl);
      }
      list = list.filter((d) => fpSet.has(d.fingerprint) || (d.canonicalUrl && urlSet.has(d.canonicalUrl)));
    }
    if (query.status) list = list.filter((d) => d.status === query.status);
    if (query['sources.name']) {
      list = list.filter((d) => (d.sources || []).some((s) => s.name === query['sources.name']));
    }
    if (query.fingerprint?.$nin) {
      const nin = new Set(query.fingerprint.$nin);
      list = list.filter((d) => !nin.has(d.fingerprint));
    }
    return list;
  };

  PublicJob.find = (query = {}) => {
    const matches = filterPublicDocs(query);
    const chain = Promise.resolve(matches);
    chain.select = () => chain;
    chain.lean = async () => matches;
    chain.limit = () => chain;
    chain.exec = async () => matches;
    return chain;
  };

  PublicJob.findOne = (query = {}) => {
    const first = filterPublicDocs(query)[0] || null;
    const chain = Promise.resolve(first);
    chain.lean = async () => first;
    return chain;
  };

  PublicJob.bulkWrite = async (ops = []) => {
    for (const op of ops) {
      const { filter, update, upsert } = op.updateOne;
      let doc = publicJobs.find((p) => (filter._id && p._id === filter._id) || (filter.fingerprint && p.fingerprint === filter.fingerprint));
      if (!doc && upsert) {
        doc = wrapMutable({
          _id: `507f1f77bcf86cd7994300${String(publicJobs.length + 10).slice(-2)}`,
          ...(update.$setOnInsert || {}),
        });
        publicJobs.push(doc);
      }
      if (doc && update.$set) Object.assign(doc, update.$set);
      if (doc && update.$max?.lastSeenAt) doc.lastSeenAt = update.$max.lastSeenAt;
    }
    return { ok: 1 };
  };

  PublicJob.updateOne = async (filter, update) => {
    const doc = publicJobs.find((p) => String(p._id) === String(filter._id));
    if (doc && update.$set) Object.assign(doc, update.$set);
    return { modifiedCount: doc ? 1 : 0 };
  };

  JobVersion.countDocuments = async ({ jobId }) =>
    jobVersions.filter((v) => String(v.jobId) === String(jobId)).length;
  JobVersion.insertMany = async (arr) => {
    arr.forEach((v) => jobVersions.push({ _id: `jv_${jobVersions.length + 1}`, ...v }));
  };
  JobVersion.create = async (v) => {
    const row = { _id: `jv_${jobVersions.length + 1}`, ...v };
    jobVersions.push(row);
    return row;
  };

  Company.find = () => ({
    select: () => ({
      lean: async () => companies,
    }),
  });
  Company.bulkWrite = async (ops = []) => {
    for (const op of ops) {
      const ins = op.updateOne?.update?.$setOnInsert;
      if (ins && !companies.some((c) => c.normalizedName === ins.normalizedName)) {
        companies.push({ _id: `comp_${companies.length + 1}`, ...ins });
      }
    }
  };

  UserJob.findOne = (q) => {
    const hit =
      userJobs.find(
        (u) => String(u.userId) === String(q.userId) && String(u.jobId) === String(q.jobId)
      ) || null;
    const chain = Promise.resolve(hit);
    chain.lean = async () => hit;
    return chain;
  };
  UserJob.create = async (payload) => {
    const doc = { _id: `uj_${userJobs.length + 1}`, ...payload };
    userJobs.push(doc);
    return doc;
  };
  UserJob.updateOne = async (filter, update) => {
    const doc = userJobs.find((u) => String(u._id) === String(filter._id));
    if (doc && update.$set) Object.assign(doc, update.$set);
  };

  IngestError.insertMany = async (arr) => {
    ingestErrors.push(...arr);
  };

  DiscoveryEvent.create = async (evt) => {
    eventsCreated.push(evt);
    return evt;
  };

  User.findById = () => ({ lean: async () => null });

  const makeSource = (props) => ({
    enabled: true,
    keywords: [],
    consecutiveFailures: 0,
    ...props,
    async save() {
      return this;
    },
  });

  const ghSource = makeSource({
    _id: 'src_gh',
    name: 'Postman Greenhouse',
    platform: 'greenhouse',
    companyIdentifier: 'postman',
  });
  const adzunaOverlapSource = makeSource({
    _id: 'src_career_jsonld',
    name: 'Zenith Labs Career Page',
    platform: 'career_page',
    companyIdentifier: 'https://zenithlabs.example.com/careers',
  });
  const rssSource = makeSource({
    _id: 'src_atom_rss',
    name: 'Apex Cloud Atom Feed',
    platform: 'rss',
    companyIdentifier: 'https://apexcloud.example.com/jobs.atom',
  });
  const brokenSource = makeSource({
    _id: 'src_broken',
    name: 'Broken ATS Board',
    platform: 'lever',
    companyIdentifier: 'down-corp',
  });

  const roleProfile = {
    targetTitles: [
      { title: 'Software Engineer Backend', weight: 1.0 },
      { title: 'Java Developer', weight: 0.9 },
    ],
    titleSynonyms: [{ title: 'Backend Engineer', weight: 0.9 }],
    mustHaveSkills: ['node.js', 'typescript', 'java', 'postgresql'],
    niceToHaveSkills: ['redis', 'docker'],
    avoidSkills: [],
    experienceMin: 0,
    experienceMax: 4,
    locations: ['Bengaluru', 'Remote'],
    remoteFromIndia: true,
    allowWorldwideRemote: true,
    excludedCompanies: [],
    excludedKeywords: [],
  };

  const ghFixture = loadFixture('greenhouse.json');
  const jsonLdCleanHtml = loadFixture('jsonld-job.html').replace(
    /https:\/\/boards\.greenhouse\.io\/zenithlabs/g,
    'https://zenithlabs.example.com/apply'
  );
  const atomFixture = loadFixture('atom-feed.xml');
  let hideSecondGhRunJobs = false;

  const mockFetch = async (url) => {
    if (url.endsWith('/robots.txt')) {
      return { ok: true, status: 200, text: 'User-agent: *\nAllow: /\n', headers: new Headers() };
    }
    if (url.includes('boards-api.greenhouse.io/v1/boards/postman/jobs')) {
      const payload = JSON.parse(ghFixture);
      if (hideSecondGhRunJobs) payload.jobs = [];
      return { ok: true, status: 200, text: JSON.stringify(payload), headers: new Headers() };
    }
    if (url.includes('zenithlabs.example.com/careers')) {
      return { ok: true, status: 200, text: jsonLdCleanHtml, headers: new Headers() };
    }
    if (url.includes('apexcloud.example.com/jobs.atom')) {
      return { ok: true, status: 200, text: atomFixture, headers: new Headers() };
    }
    if (url.includes('api.lever.co/v0/postings/down-corp')) {
      throw new ApiError(502, 'Upstream 502 Bad Gateway', undefined, 'FETCH_FAILED');
    }
    throw new Error(`Unexpected URL in test mockFetch: ${url}`);
  };

  // Run Source 1 (Greenhouse) + Source 2 (Career Page JSON-LD) + Source 3 (Broken)
  const r1 = await runSingleSourceDiscovery({
    userId,
    userDek: dek,
    source: ghSource,
    roleProfile,
    profile: { skills: ['Node.js', 'Java'], isFresher: false },
    masterText: 'Backend engineer skilled in Node.js TypeScript Java PostgreSQL Redis Docker.',
    fetchImpl: mockFetch,
    rateLimitMs: 0,
    sleepImpl: async () => {},
  });
  assert.equal(r1.status, 'success');
  assert.equal(r1.fetched, 2);
  assert.equal(r1.storedNew, 1);
  assert.equal(r1.droppedCount, 1);

  // Run overlapping posting from another source (`jooble`) via centralized saveJob -> merged into `sources[]`!
  const { saveJob } = await import('../src/services/storage/saveJobService.js');
  const dupSave = await saveJob(
    {
      platform: 'jooble',
      source: 'jooble',
      sourceJobId: 'j-999',
      company: 'Postman',
      title: 'Software Engineer II - Backend (Node.js & Java)',
      applyUrl: 'https://boards.greenhouse.io/postman/jobs/910421',
      location: 'Bengaluru, India',
      descriptionText: 'Build distributed API platform microservices using Node.js TypeScript Java.',
    },
    { sourceName: 'jooble' }
  );
  assert.equal(dupSave.created, false);
  assert.equal(publicJobs[0].sources.length, 2);
  assert.equal(userJobs.length, 1);

  const r2 = await runSingleSourceDiscovery({
    userId,
    userDek: dek,
    source: adzunaOverlapSource,
    roleProfile,
    profile: { skills: ['Node.js', 'PostgreSQL'] },
    masterText: 'Backend engineer skilled in Node.js TypeScript PostgreSQL.',
    fetchImpl: mockFetch,
    rateLimitMs: 0,
    sleepImpl: async () => {},
  });
  assert.equal(r2.status, 'success');
  assert.ok(r2.storedNew >= 1);

  const rRss = await runSingleSourceDiscovery({
    userId,
    userDek: dek,
    source: rssSource,
    roleProfile,
    profile: { skills: ['Node.js', 'TypeScript', 'Redis'] },
    masterText: 'Backend engineer skilled in Node.js TypeScript Redis.',
    fetchImpl: mockFetch,
    rateLimitMs: 0,
    sleepImpl: async () => {},
  });
  assert.equal(rRss.status, 'success');
  assert.ok(rRss.storedNew >= 1);
  assert.equal(userJobs.length, 3);
  assert.ok(eventsCreated.some((e) => e.sourceId === 'src_gh' && e.status === 'ok'));
  assert.ok(eventsCreated.some((e) => e.sourceId === 'src_atom_rss' && e.status === 'ok'));

  // Fail broken source 5 consecutive times -> isolated failure, auto-disabled on #5
  for (let i = 1; i <= 5; i += 1) {
    const br = await runSingleSourceDiscovery({
      userId,
      userDek: dek,
      source: brokenSource,
      roleProfile,
      profile: {},
      masterText: '',
      fetchImpl: mockFetch,
      rateLimitMs: 0,
      sleepImpl: async () => {},
    });
    assert.equal(br.status, 'error');
    assert.equal(brokenSource.consecutiveFailures, i);
  }
  assert.equal(brokenSource.enabled, false);
  assert.equal(brokenSource.lastRunStatus, 'disabled');
  assert.match(brokenSource.disabledReason, /5 consecutive failures/i);

  // Lifecycle close: remove jobs from Greenhouse feed and run twice -> missedRunCount === 2 -> closed
  hideSecondGhRunJobs = true;
  await runSingleSourceDiscovery({
    userId,
    userDek: dek,
    source: ghSource,
    roleProfile,
    profile: {},
    masterText: '',
    fetchImpl: mockFetch,
    rateLimitMs: 0,
    sleepImpl: async () => {},
  });
  assert.equal(publicJobs[0].missedRunCount, 1);
  assert.equal(publicJobs[0].status, 'open');

  await runSingleSourceDiscovery({
    userId,
    userDek: dek,
    source: ghSource,
    roleProfile,
    profile: {},
    masterText: '',
    fetchImpl: mockFetch,
    rateLimitMs: 0,
    sleepImpl: async () => {},
  });
  assert.equal(publicJobs[0].missedRunCount, 2);
  assert.equal(publicJobs[0].status, 'closed');
});
