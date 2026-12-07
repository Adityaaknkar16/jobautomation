import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { safeFetch } from '../src/utils/ssrf.js';
import { evaluateShouldIApply } from '../src/services/applyVerdict.js';
import { analyzeJobQualityFlags } from '../src/services/jobQualityFlags.js';
import { Profile } from '../src/models/Profile.js';
import { Resume } from '../src/models/Resume.js';
import { DealbreakerConfig } from '../src/models/DealbreakerConfig.js';
import { DiscoveredJob } from '../src/models/DiscoveredJob.js';
import { encryptField, generateDataKey } from '../src/utils/encryption.js';
import { encryptDiscoveredJobFields, encryptResumeFields } from '../src/services/fieldCrypto.js';
import {
  balanceJobsAcrossPlatforms,
  buildJobBoardSearchLinks,
  fetchJobsForSource,
  filterDedupeAndScoreJobs,
  inferDiscoveredJobTaxonomy,
  isFresherFriendlyJob,
  isPathAllowedByRobots,
  normalizeCompanySlug,
  parseArbeitnowJobs,
  parseAshbyJobs,
  parseGreenhouseJobs,
  parseHimalayasJobs,
  parseHnHiringComments,
  parseJobicyJobs,
  parseLeverJobs,
  parseRemoteOkJobs,
  parseRemotiveJobs,
  parseRemotiveRss,
  parseTheMuseJobs,
  parseWeWorkRemotelyRss,
  parseWorkableJobs,
  parseWorkingNomadsJobs,
  rescoreInboxForUser,
} from '../src/services/jobDiscovery.js';

describe('Phase 3 job quality flags & public discovery service', () => {
  it('flags stale postings (>60d), reposts, missing salary, vague descriptions, and unrealistic tech years with reasons', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const staleDate = new Date('2026-08-01T00:00:00Z'); // ~122 days old

    const flags = analyzeJobQualityFlags({
      description: 'Need 12+ years of FastAPI experience. Quick apply.',
      postedDate: staleDate,
      salaryRangeText: '',
      repostCount: 3,
      now,
    });

    const codes = flags.map((f) => f.code);
    assert.ok(codes.includes('stale_posting'));
    assert.ok(codes.includes('repeated_repost'));
    assert.ok(codes.includes('missing_salary'));
    assert.ok(codes.includes('vague_description'));
    assert.ok(codes.includes('unrealistic_requirements'));
    for (const f of flags) {
      assert.ok(typeof f.reason === 'string' && f.reason.length > 10);
    }

    const cleanJd =
      'We are hiring a Senior Backend Engineer to design distributed Node.js and PostgreSQL services, maintain high-throughput REST APIs, lead code reviews, write comprehensive automated tests, and collaborate across product and infrastructure teams with clear ownership and mentoring responsibilities.';

    const cleanFlags = analyzeJobQualityFlags({
      description: cleanJd,
      postedDate: new Date('2026-11-25T00:00:00Z'),
      salaryRangeText: '$150,000 - $180,000',
      repostCount: 1,
      now,
    });
    assert.equal(cleanFlags.length, 0);
  });

  it('normalizes all 8 public ATS boards & developer feeds cleanly and strips HTML tags', () => {
    const gh = parseGreenhouseJobs(
      {
        meta: { name: 'Acme Corp' },
        jobs: [
          {
            title: 'Backend Engineer',
            absolute_url: 'https://boards.greenhouse.io/acme/jobs/1',
            location: { name: 'Remote' },
            content: '<p>Build <strong>APIs</strong><script>alert(1)</script></p>',
            updated_at: '2026-11-20T00:00:00Z',
          },
        ],
      },
      'acme'
    );
    assert.equal(gh[0].platform, 'greenhouse');
    assert.equal(gh[0].company, 'Acme Corp');
    assert.equal(gh[0].description, 'Build APIs');

    const lv = parseLeverJobs(
      [
        {
          text: 'Platform Engineer',
          hostedUrl: 'https://jobs.lever.co/acme/2',
          categories: { location: 'Bengaluru' },
          descriptionPlain: 'Maintain Kubernetes clusters',
          createdAt: 1795000000000,
          salaryRange: { min: 100000, max: 140000, currency: 'USD' },
        },
      ],
      'acme'
    );
    assert.equal(lv[0].platform, 'lever');
    assert.match(lv[0].salaryRangeText, /100000-140000 USD/);

    const ashby = parseAshbyJobs(
      {
        jobs: [
          {
            title: 'Product Engineer',
            organizationName: 'Linear',
            jobUrl: 'https://jobs.ashbyhq.com/linear/3',
            isRemote: true,
            descriptionPlain: 'TypeScript and GraphQL',
            publishedAt: '2026-11-15T00:00:00Z',
          },
        ],
      },
      'linear'
    );
    assert.equal(ashby[0].platform, 'ashby');
    assert.equal(ashby[0].location, 'Remote');

    const workable = parseWorkableJobs(
      {
        name: 'BetaCo',
        jobs: [
          {
            title: 'Data Engineer',
            url: 'https://apply.workable.com/betaco/j/4',
            city: 'Austin',
            country: 'USA',
            description: 'Python ETL pipelines',
          },
        ],
      },
      'betaco'
    );
    assert.equal(workable[0].platform, 'workable');
    assert.equal(workable[0].location, 'Austin, USA');

    const remoteOk = parseRemoteOkJobs([
      { legal: 'notice' },
      {
        id: '99',
        position: 'Full Stack Developer',
        company: 'RemoteShop',
        slug: 'fullstack-99',
        description: '<div>React &amp; Node</div>',
        salary_min: 90000,
        salary_max: 120000,
      },
    ]);
    assert.equal(remoteOk.length, 1);
    assert.equal(remoteOk[0].description, 'React & Node');

    const remotive = parseRemotiveJobs({
      jobs: [
        {
          company_name: 'CloudInc',
          title: 'SRE',
          url: 'https://remotive.com/remote-jobs/5',
          candidate_required_location: 'Anywhere',
          description: '<p>Reliability engineering</p>',
        },
      ],
    });
    assert.equal(remotive[0].platform, 'remotive');

    const wwr = parseWeWorkRemotelyRss(`
      <rss><channel>
        <item>
          <title><![CDATA[Widgets Co: Senior React Developer]]></title>
          <link>https://weworkremotely.com/remote-jobs/widgets-react</link>
          <description><![CDATA[<p>Build UI widgets</p>]]></description>
          <pubDate>Tue, 24 Nov 2026 10:00:00 GMT</pubDate>
        </item>
      </channel></rss>
    `);
    assert.equal(wwr.length, 1);
    assert.equal(wwr[0].company, 'Widgets Co');
    assert.equal(wwr[0].title, 'Senior React Developer');

    const hn = parseHnHiringComments({
      children: [
        {
          id: 424242,
          text: 'NovaAI | Senior Node Engineer | Remote<p>Apply at https://nova.example.com/jobs/node</p>',
          created_at: '2026-11-02T12:00:00Z',
        },
      ],
    });
    assert.equal(hn.length, 1);
    assert.equal(hn[0].location, 'Remote');
    assert.equal(hn[0].link, 'https://nova.example.com/jobs/node');
  });

  it('evaluates robots.txt Allow and Disallow rules properly', () => {
    const robots = `
User-agent: *
Disallow: /v1/
Allow: /v1/boards/

User-agent: OtherBot
Disallow: /
`;
    assert.equal(isPathAllowedByRobots(robots, '/v1/boards/acme/jobs'), true);
    assert.equal(isPathAllowedByRobots(robots, '/v1/internal/secret'), false);

    const strictForJobPilot = `
User-agent: JobPilot
Disallow: /private/
`;
    assert.equal(isPathAllowedByRobots(strictForJobPilot, '/private/feed'), false);
    assert.equal(isPathAllowedByRobots(strictForJobPilot, '/public/feed'), true);
  });

  it('dedupes canonical URLs, filters keywords/locations, detects reposts, and sorts by matchScore', () => {
    const sharedJd =
      'We need a Backend Node.js and Express developer experienced with MongoDB, TypeScript, REST APIs, automated testing, and Redis queues to ship reliable web services for our engineering team.';

    const results = filterDedupeAndScoreJobs({
      rawJobs: [
        {
          platform: 'greenhouse',
          company: 'Acme',
          title: 'Senior Node Backend Engineer',
          link: 'https://boards.greenhouse.io/acme/jobs/101?utm_source=feed',
          location: 'Remote',
          description: sharedJd,
          postedDate: new Date('2026-11-28T00:00:00Z'),
          salaryRangeText: '$140k - $170k',
        },
        {
          // Same canonical URL -> must dedupe
          platform: 'greenhouse',
          company: 'Acme',
          title: 'Senior Node Backend Engineer',
          link: 'https://boards.greenhouse.io/acme/jobs/101?gh_src=xyz',
          location: 'Remote',
          description: sharedJd,
          postedDate: new Date('2026-11-28T00:00:00Z'),
          salaryRangeText: '$140k - $170k',
        },
        {
          // Same JD posted under distinct URL -> bumps repostCount to 3 (raw count of matching fingerprints)
          platform: 'lever',
          company: 'Acme',
          title: 'Node Developer',
          link: 'https://jobs.lever.co/acme/202',
          location: 'Remote',
          description: sharedJd,
          postedDate: new Date('2026-11-29T00:00:00Z'),
          salaryRangeText: '$140k - $170k',
        },
        {
          // Excluded by location filter
          platform: 'lever',
          company: 'OtherCo',
          title: 'Node Developer',
          link: 'https://jobs.lever.co/other/303',
          location: 'Berlin Onsite Only',
          description: sharedJd,
        },
      ],
      keywords: ['node'],
      locations: ['remote'],
      masterResumeText: 'Senior Backend Engineer with Node.js, Express, MongoDB, TypeScript, Redis',
      profile: { skills: ['Node.js', 'MongoDB', 'TypeScript'] },
      now: new Date('2026-12-01T00:00:00Z'),
    });

    assert.equal(results.length, 2);
    assert.ok(results[0].matchScore >= results[1].matchScore);
    assert.ok(results[0].qualityFlags.some((f) => f.code === 'repeated_repost'));
    assert.ok(['Yes', 'Maybe', 'No'].includes(results[0].verdict));
  });

  it('generates safe search links without scraping for LinkedIn, Naukri, Indeed, Wellfound, and X', () => {
    const links = buildJobBoardSearchLinks({ role: 'Backend Engineer', city: 'Bengaluru' });
    assert.equal(links.length, 5);
    const platforms = links.map((l) => l.platform);
    assert.deepEqual(platforms, ['LinkedIn', 'Naukri', 'Indeed', 'Wellfound', 'X / Twitter']);
    for (const item of links) {
      assert.ok(item.url.startsWith('https://'));
      assert.match(item.url, /Backend%20Engineer/);
    }
  });

  it('follows allow-listed HTTPS redirects only when maxRedirects > 0 and blocks off-allowlist redirects', async () => {
    const origFetch = globalThis.fetch;
    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
    try {
      globalThis.fetch = async (url) => {
        if (url === 'https://remotive.com/api/remote-jobs') {
          return new Response('', {
            status: 301,
            headers: { location: 'https://www.remotive.com/api/remote-jobs/' },
          });
        }
        if (url === 'https://www.remotive.com/api/remote-jobs/') {
          return new Response('{"jobs":[]}', { status: 200 });
        }
        if (url === 'https://remoteok.com/api') {
          return new Response('', {
            status: 302,
            headers: { location: 'https://evil-ssrf.example.com/internal' },
          });
        }
        return new Response('', { status: 404 });
      };

      await assert.rejects(
        () =>
          safeFetch('https://remotive.com/api/remote-jobs', {
            allowedHosts: ['remotive.com', 'www.remotive.com'],
            dnsLookup: publicDns,
          }),
        (err) => err.code === 'SSRF_REDIRECT_BLOCKED'
      );

      const okRes = await safeFetch('https://remotive.com/api/remote-jobs', {
        allowedHosts: ['remotive.com', 'www.remotive.com'],
        maxRedirects: 2,
        dnsLookup: publicDns,
      });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.text, '{"jobs":[]}');

      await assert.rejects(
        () =>
          safeFetch('https://remoteok.com/api', {
            allowedHosts: ['remoteok.com'],
            maxRedirects: 2,
            dnsLookup: publicDns,
          }),
        (err) => err.code === 'SSRF_HOST_NOT_ALLOWED'
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('normalizes Arbeitnow, Jobicy, and The Muse feeds and extracts ATS slugs from full URLs', () => {
    assert.equal(normalizeCompanySlug('https://boards.greenhouse.io/stripe'), 'stripe');
    assert.equal(normalizeCompanySlug('https://jobs.lever.co/netflix'), 'netflix');
    assert.equal(normalizeCompanySlug('linear'), 'linear');

    const arb = parseArbeitnowJobs({
      data: [
        {
          company_name: 'EuroTech',
          title: 'Full Stack Engineer',
          url: 'https://www.arbeitnow.com/jobs/1',
          location: 'Berlin',
          remote: true,
          description: '<p>TypeScript & Node.js</p>',
          created_at: 1795000000,
        },
      ],
    });
    assert.equal(arb[0].platform, 'arbeitnow');
    assert.equal(arb[0].company, 'EuroTech');

    const jcy = parseJobicyJobs({
      jobs: [
        {
          companyName: 'RemoteHub',
          jobTitle: 'Backend API Dev',
          url: 'https://jobicy.com/jobs/2',
          jobGeo: 'Anywhere',
          jobExcerpt: '<p>Go & Postgres</p>',
          annualSalaryMin: '90000',
          annualSalaryMax: '120000',
          salaryCurrency: 'USD',
        },
      ],
    });
    assert.equal(jcy[0].platform, 'jobicy');
    assert.match(jcy[0].salaryRangeText, /USD 90000 - 120000/);

    const muse = parseTheMuseJobs({
      results: [
        {
          name: 'Platform Engineer',
          company: { name: 'MuseCorp' },
          refs: { landing_page: 'https://www.themuse.com/jobs/musecorp/platform' },
          locations: [{ name: 'Flexible / Remote' }],
          contents: '<p>Kubernetes and Python</p>',
          publication_date: '2026-11-28T00:00:00Z',
        },
      ],
    });
    assert.equal(muse[0].platform, 'themuse');
    assert.equal(muse[0].company, 'MuseCorp');
  });

  it('decodes hex/decimal HTML entities in HN Hiring comments and extracts clean job URLs', () => {
    const parsed = parseHnHiringComments({
      children: [
        {
          id: 499001,
          created_at: '2026-12-03T18:00:00Z',
          text: '<p>Topcalls (<a href="https://www.topcalls.ai" rel="nofollow">https:&#x2F;&#x2F;www.topcalls.ai</a>) | Security Eng&#x27;s &amp; Founder &#47; Remote</p>',
        },
      ],
    });
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].link, 'https://www.topcalls.ai');
    assert.match(parsed[0].title, /https:\/\/www\.topcalls\.ai/);
    assert.match(parsed[0].title, /Security Eng's & Founder \/ Remote/);
    assert.doesNotMatch(parsed[0].title, /&#x2F;|&#x27;|&#47;/i);
  });

  it('normalizes Himalayas, Working Nomads, and Remotive RSS feeds and respects Remotive robots.txt RSS fallback', async () => {
    const himalayas = parseHimalayasJobs({
      jobs: [
        {
          title: 'Fullstack Engineer',
          companyName: 'CloudPeak',
          applicationLink: 'https://himalayas.app/jobs/cloudpeak/fullstack',
          locationRestrictions: [{ name: 'United States' }],
          description: '<p>TypeScript &amp; React</p>',
          minSalary: 110000,
          maxSalary: 145000,
          currency: 'USD',
          salaryPeriod: 'annual',
          pubDate: 1795000000,
        },
      ],
    });
    assert.equal(himalayas[0].platform, 'himalayas');
    assert.equal(himalayas[0].company, 'CloudPeak');
    assert.match(himalayas[0].salaryRangeText, /USD 110000 - 145000/);

    const wn = parseWorkingNomadsJobs([
      {
        title: 'Backend Node Engineer',
        company_name: 'NomadLab',
        url: 'https://www.workingnomads.com/jobs/node-1',
        location: 'Anywhere',
        description: '<p>Node.js & PostgreSQL</p>',
        pub_date: '2026-12-01T00:00:00Z',
      },
    ]);
    assert.equal(wn[0].platform, 'workingnomads');
    assert.equal(wn[0].company, 'NomadLab');

    const rss = parseRemotiveRss(`
      <rss><channel>
        <item>
          <title><![CDATA[Senior React Dev at RemoteCraft]]></title>
          <link>https://remotive.com/remote-jobs/react-dev</link>
          <description><![CDATA[<p>Build React apps</p>]]></description>
          <pubDate>Thu, 04 Dec 2026 12:00:00 GMT</pubDate>
        </item>
      </channel></rss>
    `);
    assert.equal(rss.length, 1);
    assert.equal(rss[0].platform, 'remotive');
    assert.equal(rss[0].company, 'RemoteCraft');
    assert.equal(rss[0].title, 'Senior React Dev');

    const seenUrls = [];
    const mockFetch = async (url) => {
      seenUrls.push(url);
      if (url === 'https://remotive.com/robots.txt') {
        return { ok: true, status: 200, text: 'User-agent: *\nDisallow: /api/\n' };
      }
      if (url === 'https://remotive.com/remote-jobs/feed') {
        return {
          ok: true,
          status: 200,
          text: '<rss><channel><item><title>Platform Eng at StreamCo</title><link>https://remotive.com/remote-jobs/streamco</link><description>Go and K8s</description></item></channel></rss>',
        };
      }
      throw new Error(`Unexpected URL ${url}`);
    };

    const viaRss = await fetchJobsForSource(
      { platform: 'remotive', companyIdentifier: '', keywords: [] },
      { fetchImpl: mockFetch }
    );
    assert.equal(viaRss.length, 1);
    assert.equal(viaRss[0].company, 'StreamCo');
    assert.ok(!seenUrls.includes('https://remotive.com/api/remote-jobs'));
  });

  it('balances discovered jobs across websites within score tiers without letting one feed monopolize the inbox', () => {
    const hnBucket = Array.from({ length: 10 }, (_, i) => ({
      platform: 'hn_hiring',
      title: `HN Job ${i}`,
      matchScore: 0,
    }));
    const arbeitBucket = [
      { platform: 'arbeitnow', title: 'High Match Arbeit', matchScore: 75 },
      { platform: 'arbeitnow', title: 'Arbeit 0', matchScore: 0 },
    ];
    const himalayasBucket = [
      { platform: 'himalayas', title: 'Hima 0', matchScore: 0 },
      { platform: 'himalayas', title: 'Hima 1', matchScore: 0 },
    ];

    const balanced = balanceJobsAcrossPlatforms([hnBucket, arbeitBucket, himalayasBucket], 5);
    assert.equal(balanced[0].title, 'High Match Arbeit');
    const tier0Platforms = balanced.slice(1).map((j) => j.platform);
    assert.ok(tier0Platforms.includes('hn_hiring'));
    assert.ok(tier0Platforms.includes('arbeitnow'));
    assert.ok(tier0Platforms.includes('himalayas'));
  });

  it('supports Fresher / Entry-Level job filtering, fresher search links, and fresher apply verdicts', () => {
    assert.equal(
      isFresherFriendlyJob({
        title: 'Software Developer Intern / Fresher (Full Stack)',
        description: '0-1 years experience in React and Node.js.',
      }),
      true
    );
    assert.equal(
      isFresherFriendlyJob({
        title: 'Senior Staff Backend Engineer',
        description: 'Requires 6+ years of distributed systems experience.',
      }),
      false
    );

    const fresherLinks = buildJobBoardSearchLinks({
      role: 'Software Developer',
      city: 'Pune',
      fresher: true,
    });
    const linkedin = fresherLinks.find((l) => l.platform === 'LinkedIn');
    const naukri = fresherLinks.find((l) => l.platform === 'Naukri');
    assert.match(linkedin.url, /f_E=1%2C2/);
    assert.match(naukri.url, /experience=0/);

    const entryVerdict = evaluateShouldIApply({
      job: {
        company: 'StartupLabs',
        title: 'Junior Software Developer (Fresher)',
        location: 'Remote',
        jdText: 'Entry-level developer using Java, React, and Node.js.',
        matchScore: 80,
      },
      profile: { totalExperience: 0, isFresher: true, skills: ['Java', 'React', 'Node.js'] },
      masterResumeText: 'Java React Node.js',
    });
    assert.equal(entryVerdict.verdict, 'Yes');

    const seniorVerdict = evaluateShouldIApply({
      job: {
        company: 'MegaCorp',
        title: 'Senior Principal Architect',
        location: 'Remote',
        jdText: 'Architecture leadership in Java.',
        matchScore: 70,
      },
      profile: { totalExperience: 0, isFresher: true, skills: ['Java'] },
      masterResumeText: 'Java',
    });
    assert.ok(seniorVerdict.checks.expScore <= 30);
    assert.ok(seniorVerdict.topReasons.some((r) => /Fresher Mode/i.test(r)));
  });

  it('classifies India WFO, India remote, other-country WFO, worldwide remote, and internships accurately', async () => {
    const indiaWfo = inferDiscoveredJobTaxonomy({
      title: 'Software Development Engineer Intern',
      location: 'Bengaluru, India',
      workplaceType: 'on-site',
      commitment: 'Intern',
      description: 'Join our Bengaluru office to build APIs.',
    });
    assert.equal(indiaWfo.jobType, 'internship');
    assert.equal(indiaWfo.workMode, 'wfo');
    assert.equal(indiaWfo.region, 'india');

    const worldwideRemote = inferDiscoveredJobTaxonomy({
      title: 'Full Stack Engineer',
      location: 'Worldwide',
      description: 'Work from anywhere globally.',
    });
    assert.equal(worldwideRemote.jobType, 'full_time');
    assert.equal(worldwideRemote.workMode, 'remote');
    assert.equal(worldwideRemote.region, 'worldwide');

    const europeWfo = inferDiscoveredJobTaxonomy({
      title: 'Backend Engineer',
      location: 'Berlin, Germany',
      description: 'On-site engineering team in Berlin.',
    });
    assert.equal(europeWfo.workMode, 'wfo');
    assert.equal(europeWfo.region, 'other_countries');

    const requestedUrls = [];
    const mockFetch = async (url) => {
      requestedUrls.push(url);
      if (url.endsWith('/robots.txt')) {
        return { ok: true, status: 200, text: '' };
      }
      return { ok: true, status: 200, text: JSON.stringify({ results: [] }) };
    };

    await fetchJobsForSource(
      { platform: 'themuse', companyIdentifier: 'internships' },
      { fetchImpl: mockFetch }
    );
    await fetchJobsForSource(
      { platform: 'themuse', companyIdentifier: 'india' },
      { fetchImpl: mockFetch }
    );

    assert.ok(requestedUrls.some((u) => u.includes('level=Internship')));
    assert.ok(requestedUrls.some((u) => u.includes('Bengaluru')));

    const indiaVerdict = evaluateShouldIApply({
      job: {
        company: 'Postman',
        title: 'Software Engineer',
        location: 'Bengaluru, India',
        jdText: 'Java and Node.js backend service.',
        matchScore: 80,
      },
      profile: { country: 'India', city: 'Pune', willingToRelocate: true, totalExperience: 0, isFresher: true, skills: ['Java', 'Node.js'] },
      masterResumeText: 'Java Node.js',
    });
    assert.equal(indiaVerdict.checks.locationScore, 100);

    const globalRelocVerdict = evaluateShouldIApply({
      job: {
        company: 'EuroCorp',
        title: 'Junior Software Developer',
        location: 'Berlin, Germany',
        jdText: 'TypeScript React role with relocation.',
        matchScore: 78,
      },
      profile: { country: 'India', willingToRelocate: true, totalExperience: 0, isFresher: true, skills: ['TypeScript', 'React'] },
      masterResumeText: 'TypeScript React',
    });
    assert.equal(globalRelocVerdict.checks.locationScore, 85);
  });

  it('re-scores existing 0% inbox jobs once a Master Resume and Profile are updated', async () => {
    const userId = new mongoose.Types.ObjectId();
    const dek = generateDataKey();
    const jobId = new mongoose.Types.ObjectId();

    const origProfileFindOne = Profile.findOne;
    const origResumeFindOne = Resume.findOne;
    const origDealFindOne = DealbreakerConfig.findOne;
    const origDiscFind = DiscoveredJob.find;
    const origDiscBulkWrite = DiscoveredJob.bulkWrite;

    let capturedOps = [];
    const wrapChain = (val) => ({ lean: async () => val });

    try {
      Profile.findOne = () =>
        wrapChain({
          userId,
          name: 'Alex',
          countryEncrypted: encryptField('India', dek),
          skills: ['Java', 'Node.js', 'React', 'MongoDB'],
          isFresher: true,
          totalExperience: 0,
        });
      Resume.findOne = () =>
        wrapChain({
          userId,
          isMaster: true,
          ...encryptResumeFields(
            {
              rawText: 'Software Developer with Java, Node.js, React, MongoDB, Express.',
              structured: {},
            },
            dek
          ),
        });
      DealbreakerConfig.findOne = () => wrapChain(null);
      DiscoveredJob.find = () =>
        wrapChain([
          {
            _id: jobId,
            userId,
            platform: 'greenhouse',
            company: 'Postman',
            title: 'Software Engineer Intern',
            matchScore: 0,
            verdict: 'No',
            qualityFlags: [],
            ...encryptDiscoveredJobFields(
              {
                link: 'https://boards.greenhouse.io/postman/jobs/999',
                location: 'Bengaluru, India',
                description: 'Looking for Java, Node.js, React, and MongoDB.',
              },
              dek
            ),
          },
        ]);
      DiscoveredJob.bulkWrite = async (ops) => {
        capturedOps = ops;
        return { modifiedCount: ops.length };
      };

      const res = await rescoreInboxForUser({ userId, userDek: dek });
      assert.equal(res.totalChecked, 1);
      assert.equal(res.updatedCount, 1);
      const setPayload = capturedOps[0].updateOne.update.$set;
      assert.ok(setPayload.matchScore >= 75);
      assert.equal(setPayload.verdict, 'Yes');
      assert.equal(setPayload.workMode, 'wfo');
      assert.equal(setPayload.jobType, 'internship');
      assert.equal(setPayload.region, 'india');
    } finally {
      Profile.findOne = origProfileFindOne;
      Resume.findOne = origResumeFindOne;
      DealbreakerConfig.findOne = origDealFindOne;
      DiscoveredJob.find = origDiscFind;
      DiscoveredJob.bulkWrite = origDiscBulkWrite;
    }
  });
});
