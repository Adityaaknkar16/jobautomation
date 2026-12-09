import { z } from 'zod';
import { callAiCompletion } from '../aiProvider.js';
import { decodeNumericEntity, stripHtmlTags } from './normalizer.js';

/**
 * Inspect career page HTML for embedded ATS links/scripts and extract provider + board slug.
 */
export function detectAtsFromHtml(html = '', pageUrl = '') {
  const raw = String(html || '');
  const detections = [];
  const patterns = [
    {
      platform: 'greenhouse',
      regex: /https?:\/\/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/([a-zA-Z0-9_-]+)/gi,
    },
    {
      platform: 'greenhouse',
      regex: /https?:\/\/boards-api\.greenhouse\.io\/v1\/boards\/([a-zA-Z0-9_-]+)/gi,
    },
    {
      platform: 'lever',
      regex: /https?:\/\/jobs\.(?:eu\.)?lever\.co\/([a-zA-Z0-9_-]+)/gi,
    },
    {
      platform: 'ashby',
      regex: /https?:\/\/jobs\.ashbyhq\.com\/([a-zA-Z0-9_-]+)/gi,
    },
    {
      platform: 'workable',
      regex: /https?:\/\/apply\.workable\.com\/([a-zA-Z0-9_-]+)/gi,
    },
    {
      platform: 'smartrecruiters',
      regex: /https?:\/\/(?:jobs|careers)\.smartrecruiters\.com\/([a-zA-Z0-9_-]+)/gi,
    },
    {
      platform: 'recruitee',
      regex: /https?:\/\/([a-zA-Z0-9_-]+)\.recruitee\.com/gi,
    },
    {
      platform: 'personio',
      regex: /https?:\/\/([a-zA-Z0-9_-]+)\.jobs\.personio\.(?:com|de)/gi,
    },
  ];

  const ignoredSlugs = new Set(['embed', 'assets', 'static', 'api', 'v1', 'v0', 'js', 'css']);
  const seen = new Set();

  for (const { platform, regex } of patterns) {
    let m;
    while ((m = regex.exec(raw)) !== null) {
      const slug = String(m[1] || '').trim();
      if (!slug || ignoredSlugs.has(slug.toLowerCase())) continue;
      const key = `${platform}:${slug.toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        detections.push({ platform, companyIdentifier: slug });
      }
    }
  }

  // Teamtailor detection (career.teamtailor.com or custom domain containing teamtailor scripts + /jobs.rss)
  if (/teamtailor/i.test(raw) && pageUrl) {
    try {
      const parsed = new URL(pageUrl);
      const baseOrigin = `${parsed.protocol}//${parsed.host}`;
      const key = `teamtailor:${baseOrigin}`;
      if (!seen.has(key)) {
        seen.add(key);
        detections.push({ platform: 'teamtailor', companyIdentifier: `${baseOrigin}/jobs.rss` });
      }
    } catch {
      // Ignore malformed pageUrl
    }
  }

  return detections;
}

function unescapeJsonText(s) {
  return String(s || '').trim();
}

function collectJsonLdNodes(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdNodes(item, out);
    return out;
  }
  const typeVal = node['@type'];
  const isJob = Array.isArray(typeVal)
    ? typeVal.some((t) => String(t).toLowerCase().includes('jobposting'))
    : String(typeVal || '').toLowerCase().includes('jobposting');

  if (isJob) {
    out.push(node);
  }
  if (Array.isArray(node['@graph'])) {
    collectJsonLdNodes(node['@graph'], out);
  }
  return out;
}

function extractLocationStringsFromJsonLd(node) {
  const locs = [];
  const rawLocs = Array.isArray(node.jobLocation)
    ? node.jobLocation
    : node.jobLocation
      ? [node.jobLocation]
      : [];

  for (const loc of rawLocs) {
    if (typeof loc === 'string') {
      locs.push(loc);
      continue;
    }
    const addr = loc?.address || loc;
    if (typeof addr === 'string') {
      locs.push(addr);
      continue;
    }
    const parts = [
      addr?.addressLocality,
      addr?.addressRegion,
      addr?.addressCountry?.name || addr?.addressCountry,
    ].filter(Boolean);
    if (parts.length > 0) locs.push(parts.join(', '));
  }

  if (String(node.jobLocationType || '').toUpperCase() === 'TELECOMMUTE') {
    const req = node.applicantLocationRequirements;
    const reqNames = Array.isArray(req)
      ? req.map((r) => r?.name).filter(Boolean)
      : req?.name
        ? [req.name]
        : [];
    locs.push(reqNames.length > 0 ? `Remote (${reqNames.join(', ')})` : 'Remote');
  }

  return Array.from(new Set(locs));
}

function mapSchemaSalaryPeriod(unitText = '') {
  const u = String(unitText || '').toUpperCase();
  if (u === 'HOUR' || u === 'HR') return 'hour';
  if (u === 'MONTH' || u === 'MO') return 'month';
  if (u === 'YEAR' || u === 'YR' || u === 'ANNUM') return 'year';
  return null;
}

/**
 * Extract Schema.org JobPosting objects from JSON-LD `<script type="application/ld+json">` tags.
 */
export function extractJsonLdJobPostings(html = '', pageUrl = '', sourceName = 'schema_jsonld') {
  const results = [];
  const scriptRegex =
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

  let match;
  while ((match = scriptRegex.exec(String(html || ''))) !== null) {
    const rawJson = match[1]
      .replace(/^\s*<!--/, '')
      .replace(/-->\s*$/, '')
      .trim();
    if (!rawJson) continue;

    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      continue;
    }

    const jobNodes = collectJsonLdNodes(parsed);
    for (const node of jobNodes) {
      const title = unescapeJsonText(node.title || node.name);
      const urlCandidate = node.url || node.sameAs || pageUrl;
      let applyUrl = '';
      try {
        applyUrl = urlCandidate ? new URL(urlCandidate, pageUrl || undefined).toString() : '';
      } catch {
        applyUrl = pageUrl || '';
      }
      if (!title || !applyUrl) continue;

      const orgName =
        typeof node.hiringOrganization === 'string'
          ? node.hiringOrganization
          : node.hiringOrganization?.name || '';
      const orgUrl =
        typeof node.hiringOrganization === 'object' ? node.hiringOrganization?.sameAs || '' : '';

      const locs = extractLocationStringsFromJsonLd(node);
      const salaryObj = node.baseSalary || {};
      const valObj = salaryObj.value || {};
      const salaryMin =
        valObj.minValue ?? (typeof valObj.value === 'number' ? valObj.value : null);
      const salaryMax =
        valObj.maxValue ?? (typeof valObj.value === 'number' ? valObj.value : null);
      const currency = salaryObj.currency || null;
      const salaryPeriod = mapSchemaSalaryPeriod(valObj.unitText);

      const empType = Array.isArray(node.employmentType)
        ? node.employmentType.join(', ')
        : node.employmentType || '';

      results.push({
        platform: sourceName,
        source: sourceName,
        sourceJobId: String(node.identifier?.value || node.identifier || ''),
        title,
        company: unescapeJsonText(orgName) || 'Company',
        companyDomain: orgUrl ? orgUrl.replace(/^https?:\/\/(?:www\.)?/i, '').split('/')[0] : '',
        locations: locs,
        location: locs.join(', '),
        remoteType:
          String(node.jobLocationType || '').toUpperCase() === 'TELECOMMUTE'
            ? 'remote'
            : undefined,
        descriptionHtml: node.description || '',
        descriptionText: stripHtmlTags(node.description || ''),
        applyUrl,
        link: applyUrl,
        salaryMin: salaryMin !== null && Number.isFinite(Number(salaryMin)) ? Number(salaryMin) : null,
        salaryMax: salaryMax !== null && Number.isFinite(Number(salaryMax)) ? Number(salaryMax) : null,
        currency,
        salaryPeriod,
        employmentType: empType,
        postedAt: node.datePosted || null,
        validThrough: node.validThrough || null,
        confidence: 'high',
      });
    }
  }

  return results;
}

/**
 * Extract Schema.org JobPosting from HTML Microdata (`itemtype="https://schema.org/JobPosting"`).
 */
export function extractMicrodataJobPostings(html = '', pageUrl = '', sourceName = 'schema_microdata') {
  const raw = String(html || '');
  const results = [];
  const blockRegex =
    /<([a-z0-9]+)[^>]*itemtype=["']https?:\/\/schema\.org\/JobPosting["'][^>]*>([\s\S]*?)<\/\1>/gi;

  let m;
  while ((m = blockRegex.exec(raw)) !== null) {
    const block = m[2];
    const readProp = (prop) => {
      const contentMeta = block.match(
        new RegExp(`itemprop=["']${prop}["'][^>]*content=["']([^"']+)["']`, 'i')
      );
      if (contentMeta) return contentMeta[1].trim();
      const hrefAttr = block.match(
        new RegExp(`itemprop=["']${prop}["'][^>]*href=["']([^"']+)["']`, 'i')
      );
      if (hrefAttr) return hrefAttr[1].trim();
      const inner = block.match(
        new RegExp(`itemprop=["']${prop}["'][^>]*>([\\s\\S]*?)<\\/[a-z0-9]+>`, 'i')
      );
      return inner ? stripHtmlTags(inner[1]) : '';
    };

    const title = readProp('title') || readProp('name');
    const urlRaw = readProp('url') || pageUrl;
    let applyUrl = '';
    try {
      applyUrl = urlRaw ? new URL(urlRaw, pageUrl || undefined).toString() : '';
    } catch {
      applyUrl = pageUrl || '';
    }
    if (!title || !applyUrl) continue;

    results.push({
      platform: sourceName,
      source: sourceName,
      title,
      company: readProp('hiringOrganization') || 'Company',
      location: readProp('jobLocation') || '',
      descriptionText: readProp('description'),
      applyUrl,
      link: applyUrl,
      employmentType: readProp('employmentType') || '',
      postedAt: readProp('datePosted') || null,
      validThrough: readProp('validThrough') || null,
      confidence: 'medium',
    });
  }

  return results;
}

/**
 * Parse XML sitemap / sitemapindex for job/career URLs and child sitemaps.
 */
export function parseSitemapXml(xml = '') {
  const text = String(xml || '');
  const isSitemapIndex = /<sitemapindex\b/i.test(text);
  const entries = [];
  const tag = isSitemapIndex ? 'sitemap' : 'url';
  const blockRegex = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'gi');

  let match;
  while ((match = blockRegex.exec(text)) !== null) {
    const block = match[1];
    const locMatch = block.match(/<loc>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/loc>/i);
    const modMatch = block.match(/<lastmod>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/lastmod>/i);
    const loc = locMatch ? locMatch[1].trim() : '';
    const lastmod = modMatch ? modMatch[1].trim() : null;
    if (!loc) continue;
    entries.push({ loc, lastmod });
  }

  if (isSitemapIndex) {
    return {
      isIndex: true,
      childSitemaps: entries,
      jobUrls: [],
    };
  }

  const jobPathRegex = /\/(?:jobs?|careers?|positions?|openings?|vacancies|role)\b/i;
  return {
    isIndex: false,
    childSitemaps: [],
    jobUrls: entries.filter((e) => jobPathRegex.test(e.loc)),
  };
}

function readXmlTag(block, tagNames) {
  for (const tag of tagNames) {
    const m = block.match(
      new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i')
    );
    if (m && m[1]) return m[1].trim();
  }
  return '';
}

/**
 * Parse RSS 2.0 `<item>` or Atom `<entry>` feeds into RawJob[].
 */
export function parseRssOrAtomFeed(
  xml = '',
  { platform = 'rss', companyFallback = 'Company' } = {}
) {
  const text = String(xml || '');
  const isAtom = /<entry[\s>]/i.test(text);
  const results = [];

  if (isAtom) {
    const entryMatches = text.matchAll(/<entry[\s>]([\s\S]*?)<\/entry>/gi);
    for (const m of entryMatches) {
      const block = m[1];
      const title = stripHtmlTags(readXmlTag(block, ['title']));
      const linkHrefMatch = block.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
      const link = (linkHrefMatch ? linkHrefMatch[1] : readXmlTag(block, ['id'])).trim();
      const rawContent = readXmlTag(block, ['content', 'summary']);
      const published = readXmlTag(block, ['published', 'updated']);
      const author = stripHtmlTags(readXmlTag(block, ['name', 'author']));
      if (!title || !link || !/^https?:\/\//i.test(link)) continue;

      results.push({
        platform,
        source: platform,
        sourceJobId: stripHtmlTags(readXmlTag(block, ['id'])),
        title,
        company: author || companyFallback,
        location: stripHtmlTags(readXmlTag(block, ['location', 'region'])),
        descriptionHtml: rawContent,
        descriptionText: stripHtmlTags(rawContent),
        applyUrl: link,
        link,
        postedAt: published || null,
        confidence: 'medium',
      });
    }
    return results;
  }

  const itemMatches = text.matchAll(/<item[\s>]([\s\S]*?)<\/item>/gi);
  for (const m of itemMatches) {
    const block = m[1];
    const title = stripHtmlTags(readXmlTag(block, ['title']));
    const link = stripHtmlTags(readXmlTag(block, ['link', 'guid']));
    const rawDesc = readXmlTag(block, ['content:encoded', 'description']);
    const pubDate = readXmlTag(block, ['pubDate', 'dc:date', 'published']);
    const company = stripHtmlTags(
      readXmlTag(block, ['company', 'tt:company', 'dc:creator'])
    );
    const location = stripHtmlTags(readXmlTag(block, ['location', 'tt:location', 'region']));
    if (!title || !link || !/^https?:\/\//i.test(link)) continue;

    results.push({
      platform,
      source: platform,
      sourceJobId: stripHtmlTags(readXmlTag(block, ['guid'])),
      title,
      company: company || companyFallback,
      location,
      descriptionHtml: rawDesc,
      descriptionText: stripHtmlTags(rawDesc),
      applyUrl: link,
      link,
      postedAt: pubDate || null,
      confidence: 'medium',
    });
  }

  return results;
}

/**
 * Simple readability-style HTML-to-text reducer stripping boilerplate chrome.
 */
export function extractReadableTextFromHtml(html = '') {
  const withoutChrome = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<header[\s\S]*?<\/header>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<\/?(?:p|div|li|br|h[1-6]|tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => decodeNumericEntity(hex, 16))
    .replace(/&#(\d+);/gi, (_, dec) => decodeNumericEntity(dec, 10))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"');

  return withoutChrome
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0)
    .join('\n')
    .slice(0, 12000);
}

const aiExtractedJobSchema = z.object({
  title: z.string().trim().min(2).max(200),
  company: z.string().trim().min(1).max(160).optional().default('Company'),
  location: z.string().trim().max(200).optional().default(''),
  remoteType: z.enum(['onsite', 'hybrid', 'remote', 'unknown']).optional().default('unknown'),
  employmentType: z.string().trim().max(60).optional().default(''),
  salaryRangeText: z.string().trim().max(160).optional().default(''),
  descriptionText: z.string().trim().min(20).max(50000),
  applyUrl: z.string().trim().url(),
});

/**
 * Last-resort HTML fallback: reduce page cleanly, extract via AI JSON schema, validate with Zod,
 * and mark result low-confidence. Rejects missing title or URL.
 */
export async function extractJobWithAiFallback({
  html = '',
  url = '',
  userId = null,
  userDek = null,
  privacyMode = true,
  profile = {},
  fetchImpl,
} = {}) {
  const readable = extractReadableTextFromHtml(html);
  if (!readable || readable.length < 40 || !url) return [];
  if (!userId || !userDek) return [];

  try {
    const aiRes = await callAiCompletion({
      userId,
      userDek,
      privacyMode,
      profile,
      feature: 'tailor',
      expectJson: true,
      temperature: 0.1,
      fetchImpl,
      systemPrompt: `Extract a job posting from the readable webpage text into valid JSON ONLY.
NEVER invent salary, company, or requirements not present in the page. Return null or empty string if missing.
Required JSON shape:
{
  "title": string,
  "company": string,
  "location": string,
  "remoteType": "onsite" | "hybrid" | "remote" | "unknown",
  "employmentType": string,
  "salaryRangeText": string,
  "descriptionText": string,
  "applyUrl": string
}`,
      userPrompt: `Page URL: ${url}\n\nReadable Page Text:\n${readable}`,
    });

    const candidate = { ...(aiRes.json || {}), applyUrl: aiRes.json?.applyUrl || url };
    const validated = aiExtractedJobSchema.safeParse(candidate);
    if (!validated.success) return [];

    return [
      {
        platform: 'career_page',
        source: 'career_page_ai',
        ...validated.data,
        link: validated.data.applyUrl,
        confidence: 'low',
      },
    ];
  } catch {
    return [];
  }
}
