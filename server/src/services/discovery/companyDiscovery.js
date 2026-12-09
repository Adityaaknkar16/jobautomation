import { env } from '../../config/env.js';
import { DiscoveryEvent } from '../../models/DiscoveryEvent.js';
import { Source } from '../../models/Source.js';
import { ApiError } from '../../utils/apiError.js';
import { isForbiddenJobHost, safeFetch } from '../../utils/ssrf.js';
import { discoverFromAdapter, normalizeCompanySlug } from './adapters.js';
import { detectAtsFromHtml } from './extractors.js';
import { politeFetch } from './httpClient.js';

export const BUNDLED_COMPANY_SEEDS = [
  { name: 'Postman (India & Remote)', platform: 'greenhouse', companyIdentifier: 'postman', origin: 'seed' },
  { name: 'BrowserStack (India & Global)', platform: 'greenhouse', companyIdentifier: 'browserstack', origin: 'seed' },
  { name: 'Razorpay (India)', platform: 'greenhouse', companyIdentifier: 'razorpay', origin: 'seed' },
  { name: 'Meesho (India)', platform: 'lever', companyIdentifier: 'meesho', origin: 'seed' },
  { name: 'Atlassian (India & Global)', platform: 'lever', companyIdentifier: 'atlassian', origin: 'seed' },
  { name: 'Stripe (Global & India)', platform: 'greenhouse', companyIdentifier: 'stripe', origin: 'seed' },
  { name: 'Cloudflare (Global)', platform: 'greenhouse', companyIdentifier: 'cloudflare', origin: 'seed' },
  { name: 'Databricks (Global)', platform: 'greenhouse', companyIdentifier: 'databricks', origin: 'seed' },
  { name: 'Linear (Remote)', platform: 'ashby', companyIdentifier: 'linear', origin: 'seed' },
  { name: 'Vercel (Remote)', platform: 'greenhouse', companyIdentifier: 'vercel', origin: 'seed' },
];

export const BUNDLED_AGGREGATOR_SEEDS = [
  { name: 'Arbeitnow Public Job Board', platform: 'arbeitnow', companyIdentifier: '', origin: 'seed' },
  { name: 'Himalayas Remote Jobs', platform: 'himalayas', companyIdentifier: '', origin: 'seed' },
  { name: 'Jobicy Remote Jobs', platform: 'jobicy', companyIdentifier: '', origin: 'seed' },
  { name: 'The Muse Engineering Jobs', platform: 'themuse', companyIdentifier: '', origin: 'seed' },
  { name: 'The Muse Global Internships', platform: 'themuse', companyIdentifier: 'internships', origin: 'seed' },
  { name: 'The Muse India / Bengaluru', platform: 'themuse', companyIdentifier: 'india', origin: 'seed' },
  { name: 'Remotive Remote Tech Feed', platform: 'remotive', companyIdentifier: '', origin: 'seed' },
  { name: 'RemoteOK Public Feed', platform: 'remoteok', companyIdentifier: '', origin: 'seed' },
  { name: 'We Work Remotely RSS', platform: 'weworkremotely', companyIdentifier: '', origin: 'seed' },
  { name: "HN Who's Hiring (Algolia)", platform: 'hn_hiring', companyIdentifier: '', origin: 'seed' },
  { name: 'Adzuna India Jobs API', platform: 'adzuna', companyIdentifier: '', origin: 'seed' },
  { name: 'Jooble Jobs API', platform: 'jooble', companyIdentifier: '', origin: 'seed' },
];

export function parseAtsBoardFromUrl(rawUrl = '') {
  const input = String(rawUrl || '').trim();
  if (!input) return null;
  const htmlHit = detectAtsFromHtml(`<a href="${input}"></a>`, input);
  if (htmlHit.length > 0) return htmlHit[0];

  try {
    const parsed = new URL(input);
    const host = parsed.hostname.toLowerCase();
    if (/\.rss$/i.test(parsed.pathname) || /\/feed\/?$/i.test(parsed.pathname)) {
      return { platform: 'rss', companyIdentifier: input };
    }
    if (/sitemap.*\.xml$/i.test(parsed.pathname)) {
      return { platform: 'sitemap', companyIdentifier: input };
    }
    if (host.endsWith('.recruitee.com')) {
      return { platform: 'recruitee', companyIdentifier: host.split('.')[0] };
    }
    if (host.endsWith('.jobs.personio.com') || host.endsWith('.jobs.personio.de')) {
      return { platform: 'personio', companyIdentifier: host.split('.')[0] };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Resolve input (URL or slug) into a validated Source configuration, auto-detecting ATS on career pages.
 */
export async function resolveSourceInput({
  name = '',
  platform = '',
  companyIdentifier = '',
  fetchImpl = safeFetch,
  rateLimitMs = 0,
} = {}) {
  const trimmedId = String(companyIdentifier || '').trim();
  if (isForbiddenJobHost(trimmedId)) {
    throw ApiError.forbidden(
      'This domain does not allow automated crawling. Use Safe Search Links or Paste JD instead.',
      'FORBIDDEN_SOURCE_DOMAIN'
    );
  }

  let finalPlatform = platform;
  let finalIdentifier = trimmedId;

  if (/^https?:\/\//i.test(trimmedId)) {
    const atsHit = parseAtsBoardFromUrl(trimmedId);
    if (atsHit && (!finalPlatform || finalPlatform === 'career_page' || finalPlatform === atsHit.platform)) {
      finalPlatform = atsHit.platform;
      finalIdentifier = atsHit.companyIdentifier;
    } else if (!finalPlatform || finalPlatform === 'career_page') {
      // Inspect permitted career page to detect embedded ATS
      const res = await politeFetch(trimmedId, {
        fetchImpl,
        allowedHosts: [],
        rateLimitMs,
      }).catch(() => null);
      if (res?.text) {
        const htmlHits = detectAtsFromHtml(res.text, trimmedId);
        if (htmlHits.length > 0) {
          finalPlatform = htmlHits[0].platform;
          finalIdentifier = htmlHits[0].companyIdentifier;
        } else {
          finalPlatform = 'career_page';
        }
      } else {
        finalPlatform = 'career_page';
      }
    }
  } else if (finalPlatform) {
    finalIdentifier = normalizeCompanySlug(trimmedId, finalPlatform);
  }

  const finalName =
    String(name || '').trim() ||
    (finalIdentifier && !/^https?:\/\//i.test(finalIdentifier)
      ? `${finalIdentifier} (${finalPlatform})`
      : `${finalPlatform} source`);

  return {
    name: finalName,
    platform: finalPlatform || 'career_page',
    companyIdentifier: finalIdentifier,
  };
}

/**
 * Query configured official search API (Brave, Google CSE, or SerpAPI) without scraping search engines.
 */
export async function queryOfficialSearchApi(query, { fetchImpl = safeFetch } = {}) {
  if (env.braveSearchApiKey) {
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=10`;
    const res = await fetchImpl(url, {
      allowedHosts: ['api.search.brave.com'],
      headers: {
        Accept: 'application/json',
        'X-Subscription-Token': env.braveSearchApiKey,
      },
    });
    const json = JSON.parse(res.text || '{}');
    return {
      provider: 'brave',
      urls: (json?.web?.results || []).map((r) => r.url).filter(Boolean),
    };
  }

  if (env.googleSearchApiKey && env.googleSearchCx) {
    const url = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(
      env.googleSearchApiKey
    )}&cx=${encodeURIComponent(env.googleSearchCx)}&q=${encodeURIComponent(query)}`;
    const res = await fetchImpl(url, { allowedHosts: ['www.googleapis.com'] });
    const json = JSON.parse(res.text || '{}');
    return {
      provider: 'google_cse',
      urls: (json?.items || []).map((i) => i.link).filter(Boolean),
    };
  }

  if (env.serpApiKey) {
    const url = `https://serpapi.com/search.json?engine=google&q=${encodeURIComponent(
      query
    )}&api_key=${encodeURIComponent(env.serpApiKey)}`;
    const res = await fetchImpl(url, { allowedHosts: ['serpapi.com'] });
    const json = JSON.parse(res.text || '{}');
    return {
      provider: 'serpapi',
      urls: (json?.organic_results || []).map((r) => r.link).filter(Boolean),
    };
  }

  return { provider: 'none', urls: [] };
}

/**
 * Search-based Layer B company discovery:
 * searches public ATS host domains via official Search APIs, verifies boards via adapters,
 * and adds valid boards with origin: 'discovered'.
 */
export async function discoverCompanyBoardsViaSearch({
  userId,
  targetTitles = ['Software Engineer'],
  locations = ['India'],
  fetchImpl = safeFetch,
  rateLimitMs = 200,
} = {}) {
  const searchTargets = [
    'site:boards.greenhouse.io',
    'site:jobs.lever.co',
    'site:jobs.ashbyhq.com',
  ];

  const existing = await Source.find({ userId }).lean();
  const existingKeys = new Set(existing.map((s) => `${s.platform}:${s.companyIdentifier || ''}`));

  const queries = [];
  for (const title of targetTitles.slice(0, 3)) {
    const loc = locations[0] || '';
    for (const siteFilter of searchTargets) {
      queries.push(`${siteFilter} "${title}" ${loc}`.trim());
    }
  }

  const discoveredBoards = [];
  const errors = [];
  let providerUsed = 'none';

  for (const q of queries.slice(0, 6)) {
    try {
      const searchRes = await queryOfficialSearchApi(q, { fetchImpl });
      providerUsed = searchRes.provider;
      if (providerUsed === 'none') break;

      for (const resultUrl of searchRes.urls) {
        const candidate = parseAtsBoardFromUrl(resultUrl);
        if (!candidate) continue;
        const key = `${candidate.platform}:${candidate.companyIdentifier}`;
        if (existingKeys.has(key)) continue;

        try {
          const check = await discoverFromAdapter(candidate, {
            fetchImpl,
            rateLimitMs,
            useCache: false,
          });
          if (check.rawCount > 0) {
            const companyLabel =
              check.jobs[0]?.company && check.jobs[0].company !== 'Unknown Company'
                ? check.jobs[0].company
                : candidate.companyIdentifier;
            const created = await Source.create({
              userId,
              name: `${companyLabel} (${candidate.platform})`,
              platform: candidate.platform,
              companyIdentifier: candidate.companyIdentifier,
              origin: 'discovered',
              discoveryQuery: q,
              schedule: 'daily',
              enabled: true,
              lastFetchedCount: check.rawCount,
            });
            existingKeys.add(key);
            discoveredBoards.push(created.toObject());
            await DiscoveryEvent.create({
              userId,
              sourceId: created._id,
              platform: candidate.platform,
              sourceName: created.name,
              eventType: 'company_discovered',
              status: 'ok',
              jobsFound: check.rawCount,
              message: `Discovered via ${providerUsed}: ${q}`,
            }).catch(() => {});
          }
        } catch {
          // Ignore boards that fail adapter verification
        }
      }
    } catch (err) {
      errors.push(err.message);
    }
  }

  return {
    providerUsed,
    configured: providerUsed !== 'none',
    discoveredCount: discoveredBoards.length,
    discoveredBoards,
    errors,
  };
}
