import { env } from '../../config/env.js';
import { ApiError } from '../../utils/apiError.js';
import { safeFetch } from '../../utils/ssrf.js';
import { classifyDiscoveryError, DEFAULT_HOST_RATE_LIMIT_MS, politeFetch } from './httpClient.js';
import {
  detectAtsFromHtml,
  extractJobWithAiFallback,
  extractJsonLdJobPostings,
  extractMicrodataJobPostings,
  parseRssOrAtomFeed,
  parseSitemapXml,
} from './extractors.js';
import { isJsOnlySpaWithoutStructuredData } from './complianceGate.js';
import { fetchOfficialGovernmentSource } from './governmentAdapter.js';
import { normalizeRawJob, stripHtmlTags } from './normalizer.js';

export const ALLOWED_ATS_AND_FEED_HOSTS = [
  'boards-api.greenhouse.io',
  'api.lever.co',
  'api.ashbyhq.com',
  'apply.workable.com',
  'api.smartrecruiters.com',
  '.recruitee.com',
  '.teamtailor.com',
  '.jobs.personio.com',
  '.jobs.personio.de',
  'api.adzuna.com',
  'jooble.org',
  'remoteok.com',
  'www.remoteok.com',
  'remotive.com',
  'www.remotive.com',
  'weworkremotely.com',
  'www.weworkremotely.com',
  'hn.algolia.com',
  'www.arbeitnow.com',
  'arbeitnow.com',
  'jobicy.com',
  'www.jobicy.com',
  'www.themuse.com',
  'themuse.com',
  'himalayas.app',
  'www.himalayas.app',
  'www.workingnomads.com',
  'workingnomads.com',
  '.gov.in',
  '.nic.in',
  '.ac.in',
  'ibps.in',
  'www.ibps.in',
];

export const AGGREGATOR_ATTRIBUTIONS = {
  government: {
    name: 'Official India Govt Portal',
    attributionText: 'Official Government Source — Verify on the official site before applying',
    attributionUrl: 'https://employmentnews.gov.in',
  },
  adzuna: {
    name: 'Adzuna',
    attributionText: 'Data powered by Adzuna',
    attributionUrl: 'https://www.adzuna.in',
  },
  jooble: {
    name: 'Jooble',
    attributionText: 'Jobs aggregated by Jooble',
    attributionUrl: 'https://jooble.org',
  },
  themuse: {
    name: 'The Muse',
    attributionText: 'Public jobs API by The Muse',
    attributionUrl: 'https://www.themuse.com',
  },
  remotive: {
    name: 'Remotive',
    attributionText: 'Remote feed by Remotive',
    attributionUrl: 'https://remotive.com',
  },
  remoteok: {
    name: 'RemoteOK',
    attributionText: 'Jobs via RemoteOK',
    attributionUrl: 'https://remoteok.com',
  },
  arbeitnow: {
    name: 'Arbeitnow',
    attributionText: 'Jobs via Arbeitnow',
    attributionUrl: 'https://www.arbeitnow.com',
  },
  weworkremotely: {
    name: 'We Work Remotely',
    attributionText: 'Jobs via We Work Remotely',
    attributionUrl: 'https://weworkremotely.com',
  },
  hn_hiring: {
    name: "HN Who's Hiring",
    attributionText: 'Hacker News via Algolia API',
    attributionUrl: 'https://hn.algolia.com',
  },
};

function shapeError(platform, details) {
  const err = ApiError.badRequest(
    `${platform} response shape changed or is unexpected: ${details}`,
    undefined,
    'SHAPE_CHANGED'
  );
  return err;
}

export function normalizeCompanySlug(rawInput = '', platform = '') {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const hostLower = parsed.hostname.toLowerCase();
      if (platform === 'recruitee' || hostLower.endsWith('.recruitee.com')) {
        return hostLower.split('.')[0];
      }
      if (
        platform === 'personio' ||
        hostLower.endsWith('.jobs.personio.com') ||
        hostLower.endsWith('.jobs.personio.de')
      ) {
        return hostLower.split('.')[0];
      }
      if (platform === 'teamtailor' && parsed.pathname.includes('.rss')) {
        return trimmed;
      }
      if (platform === 'teamtailor' && hostLower.endsWith('.teamtailor.com')) {
        return `${parsed.protocol}//${hostLower}/jobs.rss`;
      }
      if (['career_page', 'sitemap', 'rss'].includes(platform)) {
        return trimmed;
      }
      const segments = parsed.pathname.split('/').filter(Boolean);
      const ignore = new Set([
        'v1',
        'v0',
        'boards',
        'postings',
        'posting-api',
        'job-board',
        'api',
        'widget',
        'accounts',
        'companies',
        'jobs',
        'o',
      ]);
      const meaningful = segments.find((s) => !ignore.has(s.toLowerCase()));
      return (meaningful || segments[0] || '').trim();
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function parseJsonSafe(text, platform) {
  try {
    return JSON.parse(text);
  } catch {
    const err = ApiError.badRequest(`${platform} returned invalid JSON.`, undefined, 'PARSE_FAILURE');
    throw err;
  }
}

// --- Pure Response Parsers (tested directly against fixtures) ---

export function parseGreenhouseResponse(json, slug) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.jobs)) {
    throw shapeError('Greenhouse', 'missing jobs[] array');
  }
  return json.jobs.map((j) => ({
    platform: 'greenhouse',
    source: 'greenhouse',
    sourceJobId: String(j.id || ''),
    company: json?.meta?.name || slug,
    title: j.title || 'Untitled Role',
    applyUrl: j.absolute_url || '',
    link: j.absolute_url || '',
    location: j.location?.name || '',
    descriptionHtml: j.content || '',
    descriptionText: stripHtmlTags(j.content || ''),
    postedAt: j.updated_at || j.first_published || null,
    confidence: 'high',
  }));
}

export function parseLeverResponse(json, slug) {
  if (!Array.isArray(json)) {
    throw shapeError('Lever', 'expected root array');
  }
  return json.map((j) => {
    const rawLoc = j.categories?.location || '';
    const wp = String(j.workplaceType || '').toLowerCase();
    const wpLabel =
      wp === 'on-site' || wp === 'onsite'
        ? 'Onsite'
        : wp === 'hybrid'
          ? 'Hybrid'
          : wp === 'remote'
            ? 'Remote'
            : '';
    const location =
      wpLabel && !rawLoc.toLowerCase().includes(wpLabel.toLowerCase())
        ? [rawLoc, wpLabel].filter(Boolean).join(' · ')
        : rawLoc || wpLabel;

    return {
      platform: 'lever',
      source: 'lever',
      sourceJobId: String(j.id || ''),
      company: slug,
      title: j.text || 'Untitled Role',
      applyUrl: j.hostedUrl || j.applyUrl || '',
      link: j.hostedUrl || j.applyUrl || '',
      location,
      workplaceType: j.workplaceType || '',
      commitment: j.categories?.commitment || '',
      descriptionHtml: j.description || '',
      descriptionText: stripHtmlTags(j.descriptionPlain || j.description || ''),
      postedAt: j.createdAt ? new Date(j.createdAt) : null,
      salaryMin: j.salaryRange?.min ?? null,
      salaryMax: j.salaryRange?.max ?? null,
      currency: j.salaryRange?.currency || null,
      salaryPeriod: j.salaryRange?.interval === 'per-hour-wage' ? 'hour' : j.salaryRange ? 'year' : null,
      salaryRangeText: j.salaryRange
        ? `${j.salaryRange.min || ''}-${j.salaryRange.max || ''} ${j.salaryRange.currency || ''}`.trim()
        : '',
      confidence: 'high',
    };
  });
}

export function parseAshbyResponse(json, slug) {
  const list = Array.isArray(json?.jobs)
    ? json.jobs
    : Array.isArray(json?.jobPostings)
      ? json.jobPostings
      : null;
  if (!list) {
    throw shapeError('Ashby', 'missing jobs[] or jobPostings[] array');
  }
  return list.map((j) => ({
    platform: 'ashby',
    source: 'ashby',
    sourceJobId: String(j.id || ''),
    company: j.organizationName || slug,
    title: j.title || 'Untitled Role',
    applyUrl: j.applyUrl || j.jobUrl || '',
    link: j.jobUrl || j.applyUrl || '',
    location: j.location || j.locationName || (j.isRemote ? 'Remote' : ''),
    workplaceType: j.workplaceType || (j.isRemote ? 'remote' : ''),
    employmentType: j.employmentType || '',
    descriptionHtml: j.descriptionHtml || '',
    descriptionText: stripHtmlTags(j.descriptionPlain || j.descriptionHtml || ''),
    postedAt: j.publishedAt || null,
    salaryRangeText: j.compensation?.compensationTierSummary || '',
    confidence: 'high',
  }));
}

export function parseWorkableResponse(json, slug) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.jobs)) {
    throw shapeError('Workable', 'missing jobs[] array');
  }
  return json.jobs.map((j) => ({
    platform: 'workable',
    source: 'workable',
    sourceJobId: String(j.shortcode || j.id || ''),
    company: json?.name || slug,
    title: j.title || 'Untitled Role',
    applyUrl: j.url || j.shortlink || '',
    link: j.url || j.shortlink || '',
    location:
      [j.city, j.state, j.country].filter(Boolean).join(', ') ||
      (j.telecommuting ? 'Remote' : ''),
    workplaceType: j.telecommuting ? 'remote' : '',
    employmentType: j.employment_type || '',
    descriptionHtml: j.description || '',
    descriptionText: stripHtmlTags(j.description || j.requirements || ''),
    postedAt: j.published_on || null,
    confidence: 'high',
  }));
}

export function parseSmartRecruitersResponse(json, slug) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.content)) {
    throw shapeError('SmartRecruiters', 'missing content[] array');
  }
  return json.content.map((j) => {
    const companyIdentifier = j.company?.identifier || slug;
    const companyName = j.company?.name || slug;
    const loc = j.location || {};
    const locParts = [loc.city, loc.region, loc.country?.toUpperCase()].filter(Boolean);
    const location =
      loc.remote && !locParts.some((p) => /remote/i.test(p))
        ? [...locParts, 'Remote'].join(', ')
        : locParts.join(', ');
    const applyUrl =
      j.applyUrl ||
      (companyIdentifier && j.id
        ? `https://jobs.smartrecruiters.com/${encodeURIComponent(companyIdentifier)}/${encodeURIComponent(j.id)}`
        : '');

    return {
      platform: 'smartrecruiters',
      source: 'smartrecruiters',
      sourceJobId: String(j.id || j.uuid || ''),
      company: companyName,
      title: j.name || j.title || 'Untitled Role',
      applyUrl,
      link: applyUrl,
      location,
      workplaceType: loc.remote ? 'remote' : '',
      employmentType: j.typeOfEmployment?.label || '',
      seniority: j.experienceLevel?.label?.toLowerCase() || null,
      descriptionText: stripHtmlTags(
        j.jobAd?.sections?.jobDescription?.text ||
          j.jobAd?.sections?.qualifications?.text ||
          j.department?.label ||
          ''
      ),
      postedAt: j.releasedDate || null,
      confidence: 'high',
    };
  });
}

export function parseRecruiteeResponse(json, slug) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.offers)) {
    throw shapeError('Recruitee', 'missing offers[] array');
  }
  return json.offers.map((o) => {
    const locations = Array.isArray(o.locations)
      ? o.locations.map((l) => l?.name || [l?.city, l?.country].filter(Boolean).join(', ')).filter(Boolean)
      : o.location
        ? [o.location]
        : [];
    const wp = o.remote_code === 'hybrid' ? 'hybrid' : o.remote ? 'remote' : '';
    const desc = [o.description, o.requirements].filter(Boolean).join('\n');

    return {
      platform: 'recruitee',
      source: 'recruitee',
      sourceJobId: String(o.id || o.slug || ''),
      company: o.company_name || slug,
      title: o.title || 'Untitled Role',
      applyUrl: o.careers_apply_url || o.careers_url || '',
      link: o.careers_url || o.careers_apply_url || '',
      locations,
      location: locations.join(' | '),
      workplaceType: wp,
      employmentType: o.employment_type_code || '',
      descriptionHtml: desc,
      descriptionText: stripHtmlTags(desc),
      postedAt: o.published_at || o.created_at || null,
      confidence: 'high',
    };
  });
}

export function parsePersonioXml(xml = '', slug = '') {
  const text = String(xml || '');
  if (!/<workzag-jobs\b/i.test(text) && !/<position\b/i.test(text)) {
    throw shapeError('Personio', 'expected <workzag-jobs> root XML element');
  }

  const readNode = (block, tag) => {
    const m = block.match(
      new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i')
    );
    return m ? m[1].trim() : '';
  };

  const results = [];
  for (const posMatch of text.matchAll(/<position>([\s\S]*?)<\/position>/gi)) {
    const block = posMatch[1];
    const id = stripHtmlTags(readNode(block, 'id'));
    const title = stripHtmlTags(readNode(block, 'name'));
    if (!title) continue;

    const office = stripHtmlTags(readNode(block, 'office'));
    const empType = stripHtmlTags(readNode(block, 'employmentType'));
    const seniority = stripHtmlTags(readNode(block, 'seniority'));
    const createdAt = readNode(block, 'createdAt') || null;
    const url = readNode(block, 'url') || `https://${encodeURIComponent(slug)}.jobs.personio.com/job/${encodeURIComponent(id)}`;

    const descBlocks = [];
    for (const dm of block.matchAll(/<jobDescription>([\s\S]*?)<\/jobDescription>/gi)) {
      const h = stripHtmlTags(readNode(dm[1], 'name'));
      const v = readNode(dm[1], 'value');
      if (v) descBlocks.push(h ? `<h3>${h}</h3>${v}` : v);
    }
    const rawHtml = descBlocks.join('\n');

    results.push({
      platform: 'personio',
      source: 'personio',
      sourceJobId: id,
      company: slug,
      title,
      applyUrl: url,
      link: url,
      location: office,
      employmentType: empType,
      seniority: seniority ? seniority.toLowerCase() : null,
      descriptionHtml: rawHtml,
      descriptionText: stripHtmlTags(rawHtml),
      postedAt: createdAt,
      confidence: 'high',
    });
  }

  return results;
}

export function parseAdzunaResponse(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.results)) {
    throw shapeError('Adzuna', 'missing results[] array');
  }
  return json.results.map((r) => ({
    platform: 'adzuna',
    source: 'adzuna',
    sourceJobId: String(r.id || ''),
    company: r.company?.display_name || 'Company',
    title: r.title || 'Untitled Role',
    applyUrl: r.redirect_url || '',
    link: r.redirect_url || '',
    location: r.location?.display_name || (r.location?.area || []).join(', '),
    country: r.location?.area?.[0] || 'India',
    salaryMin: r.salary_is_predicted ? null : (r.salary_min ?? null),
    salaryMax: r.salary_is_predicted ? null : (r.salary_max ?? null),
    currency: r.salary_min || r.salary_max ? 'INR' : null,
    salaryPeriod: r.salary_min || r.salary_max ? 'year' : null,
    employmentType: r.contract_time || r.contract_type || '',
    descriptionText: stripHtmlTags(r.description || ''),
    postedAt: r.created || null,
    confidence: 'medium',
    attribution: AGGREGATOR_ATTRIBUTIONS.adzuna.attributionText,
  }));
}

export function parseJoobleResponse(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.jobs)) {
    throw shapeError('Jooble', 'missing jobs[] array');
  }
  return json.jobs.map((j) => ({
    platform: 'jooble',
    source: j.source ? `jooble:${j.source}` : 'jooble',
    sourceJobId: String(j.id || ''),
    company: j.company || j.source || 'Employer via Jooble',
    title: j.title || 'Untitled Role',
    applyUrl: j.link || '',
    link: j.link || '',
    location: j.location || '',
    salaryRangeText: j.salary || '',
    employmentType: j.type || '',
    descriptionText: stripHtmlTags(j.snippet || ''),
    postedAt: j.updated || null,
    confidence: 'medium',
    attribution: AGGREGATOR_ATTRIBUTIONS.jooble.attributionText,
  }));
}

export function parseRemoteOkResponse(json) {
  if (!Array.isArray(json)) throw shapeError('RemoteOK', 'expected JSON array');
  return json
    .filter((item) => item && item.id && item.position)
    .map((j) => ({
      platform: 'remoteok',
      source: 'remoteok',
      sourceJobId: String(j.id),
      company: j.company || 'RemoteOK Company',
      title: j.position,
      applyUrl: j.url || (j.slug ? `https://remoteok.com/remote-jobs/${j.slug}` : ''),
      link: j.url || (j.slug ? `https://remoteok.com/remote-jobs/${j.slug}` : ''),
      location: j.location || 'Remote',
      remoteType: 'remote',
      descriptionHtml: j.description || '',
      descriptionText: stripHtmlTags(j.description || ''),
      postedAt: j.date || null,
      salaryMin: j.salary_min ?? null,
      salaryMax: j.salary_max ?? null,
      currency: j.salary_min || j.salary_max ? 'USD' : null,
      salaryPeriod: j.salary_min || j.salary_max ? 'year' : null,
      salaryRangeText:
        j.salary_min || j.salary_max ? `$${j.salary_min || '?'} - $${j.salary_max || '?'}` : '',
      confidence: 'high',
      attribution: AGGREGATOR_ATTRIBUTIONS.remoteok.attributionText,
    }));
}

export function parseRemotiveResponse(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.jobs)) {
    throw shapeError('Remotive', 'missing jobs[] array');
  }
  return json.jobs.map((j) => ({
    platform: 'remotive',
    source: 'remotive',
    sourceJobId: String(j.id || ''),
    company: j.company_name || 'Remotive Company',
    title: j.title || 'Untitled Role',
    applyUrl: j.url || '',
    link: j.url || '',
    location: j.candidate_required_location || 'Remote',
    remoteType: 'remote',
    employmentType: j.job_type || '',
    descriptionHtml: j.description || '',
    descriptionText: stripHtmlTags(j.description || ''),
    postedAt: j.publication_date || null,
    salaryRangeText: j.salary || '',
    confidence: 'high',
    attribution: AGGREGATOR_ATTRIBUTIONS.remotive.attributionText,
  }));
}

export function parseArbeitnowResponse(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.data)) {
    throw shapeError('Arbeitnow', 'missing data[] array');
  }
  return json.data.map((j) => ({
    platform: 'arbeitnow',
    source: 'arbeitnow',
    sourceJobId: String(j.slug || ''),
    company: j.company_name || 'Arbeitnow Company',
    title: j.title || 'Untitled Role',
    applyUrl: j.url || '',
    link: j.url || '',
    location: j.location || (j.remote ? 'Remote' : ''),
    remoteType: j.remote ? 'remote' : 'onsite',
    employmentType: Array.isArray(j.job_types) ? j.job_types.join(', ') : '',
    descriptionHtml: j.description || '',
    descriptionText: stripHtmlTags(j.description || ''),
    postedAt: j.created_at ? new Date(Number(j.created_at) * 1000) : null,
    skills: Array.isArray(j.tags) ? j.tags : [],
    confidence: 'high',
    attribution: AGGREGATOR_ATTRIBUTIONS.arbeitnow.attributionText,
  }));
}

export function parseTheMuseResponse(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.results)) {
    throw shapeError('The Muse', 'missing results[] array');
  }
  return json.results.map((j) => ({
    platform: 'themuse',
    source: 'themuse',
    sourceJobId: String(j.id || ''),
    company: j.company?.name || 'The Muse Company',
    title: j.name || 'Untitled Role',
    applyUrl: j.refs?.landing_page || '',
    link: j.refs?.landing_page || '',
    locations: Array.isArray(j.locations)
      ? j.locations.map((l) => l.name).filter(Boolean)
      : [],
    location:
      Array.isArray(j.locations) && j.locations.length > 0
        ? j.locations.map((l) => l.name).filter(Boolean).join(', ')
        : 'Remote / Flexible',
    seniority: Array.isArray(j.levels) && j.levels[0]?.short_name ? j.levels[0].short_name : null,
    descriptionHtml: j.contents || '',
    descriptionText: stripHtmlTags(j.contents || ''),
    postedAt: j.publication_date || null,
    confidence: 'high',
    attribution: AGGREGATOR_ATTRIBUTIONS.themuse.attributionText,
  }));
}

export function parseJobicyResponse(json) {
  const list = Array.isArray(json?.jobs) ? json.jobs : [];
  return list.map((j) => ({
    platform: 'jobicy',
    source: 'jobicy',
    sourceJobId: String(j.id || ''),
    company: j.companyName || 'Jobicy Company',
    title: j.jobTitle || 'Untitled Role',
    applyUrl: j.url || '',
    link: j.url || '',
    location: j.jobGeo || 'Remote',
    remoteType: 'remote',
    employmentType: Array.isArray(j.jobType) ? j.jobType.join(', ') : j.jobType || '',
    descriptionHtml: j.jobDescription || '',
    descriptionText: stripHtmlTags(j.jobDescription || j.jobExcerpt || ''),
    postedAt: j.pubDate || null,
    salaryMin: j.annualSalaryMin ?? null,
    salaryMax: j.annualSalaryMax ?? null,
    currency: j.salaryCurrency || null,
    salaryPeriod: j.annualSalaryMin || j.annualSalaryMax ? 'year' : null,
    salaryRangeText:
      j.annualSalaryMin || j.annualSalaryMax
        ? `${j.salaryCurrency || 'USD'} ${j.annualSalaryMin || '?'} - ${j.annualSalaryMax || '?'}`
        : '',
    confidence: 'high',
  }));
}

export function parseHimalayasResponse(json) {
  const list = Array.isArray(json) ? json : Array.isArray(json?.jobs) ? json.jobs : [];
  return list.map((j) => {
    const locs = Array.isArray(j.locationRestrictions)
      ? j.locationRestrictions
          .map((loc) => (typeof loc === 'string' ? loc : loc?.name || loc?.alpha2 || ''))
          .filter(Boolean)
      : [];
    const pubRaw = Number(j.pubDate);
    const pubMs = Number.isFinite(pubRaw) && pubRaw > 0 ? (pubRaw < 1e12 ? pubRaw * 1000 : pubRaw) : 0;
    const hasSalary = j.minSalary != null || j.maxSalary != null;
    return {
      platform: 'himalayas',
      source: 'himalayas',
      sourceJobId: String(j.guid || j.id || ''),
      company: j.companyName || 'Himalayas Company',
      title: j.title || 'Untitled Role',
      applyUrl: j.applicationLink || j.guid || '',
      link: j.applicationLink || j.guid || '',
      locations: locs,
      location: locs.length > 0 ? locs.join(', ') : 'Worldwide Remote',
      remoteType: 'remote',
      descriptionHtml: j.description || '',
      descriptionText: stripHtmlTags(j.description || j.excerpt || ''),
      postedAt: pubMs > 0 ? new Date(pubMs) : null,
      salaryMin: j.minSalary ?? null,
      salaryMax: j.maxSalary ?? null,
      currency: hasSalary ? j.currency || 'USD' : null,
      salaryPeriod: hasSalary ? (j.salaryPeriod?.toLowerCase() || 'year') : null,
      salaryRangeText: hasSalary
        ? `${j.currency || 'USD'} ${j.minSalary ?? '?'} - ${j.maxSalary ?? '?'}`
        : '',
      confidence: 'high',
    };
  });
}

export function parseWorkingNomadsResponse(json) {
  const list = Array.isArray(json) ? json : Array.isArray(json?.jobs) ? json.jobs : [];
  return list.map((j) => ({
    platform: 'workingnomads',
    source: 'workingnomads',
    company: j.company_name || j.company || 'Working Nomads Company',
    title: j.title || j.job_title || 'Untitled Role',
    applyUrl: j.apply_url || j.application_url || j.url || j.job_url || '',
    link: j.apply_url || j.application_url || j.url || j.job_url || '',
    location: j.location || j.region || 'Remote',
    remoteType: 'remote',
    descriptionHtml: j.description || '',
    descriptionText: stripHtmlTags(j.description || ''),
    postedAt: j.pub_date || j.date_posted || null,
    confidence: 'high',
  }));
}

export function parseHnHiringResponse(storyJson) {
  const children = Array.isArray(storyJson?.children) ? storyJson.children : [];
  const results = [];
  for (const comment of children) {
    if (!comment?.text) continue;
    const plain = stripHtmlTags(comment.text);
    const firstLine = plain.split(/\s+\|\s+|\n/)[0] || '';
    const company = firstLine.slice(0, 80).trim() || 'HN Who Is Hiring';
    const urlMatch = plain.match(/https?:\/\/[^\s)>,]+/i);
    const link = urlMatch ? urlMatch[0] : `https://news.ycombinator.com/item?id=${comment.id}`;
    results.push({
      platform: 'hn_hiring',
      source: 'hn_hiring',
      sourceJobId: String(comment.id || ''),
      company,
      title: plain.slice(0, 110),
      applyUrl: link,
      link,
      location: /\bremote\b/i.test(plain) ? 'Remote' : '',
      descriptionText: plain,
      postedAt: comment.created_at || null,
      confidence: 'medium',
      attribution: AGGREGATOR_ATTRIBUTIONS.hn_hiring.attributionText,
    });
  }
  return results;
}

/**
 * Pluggable adapter registry implementing `discover(source, ctx) -> { jobs, attribution, rawStatus, notModified }`.
 */
export const DISCOVERY_ADAPTERS = {
  async greenhouse(source, ctx) {
    const slug = normalizeCompanySlug(source.companyIdentifier, 'greenhouse');
    if (!slug) throw ApiError.badRequest('Greenhouse board slug is required.');
    const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`;
    const res = await politeFetch(url, { ...ctx, allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseGreenhouseResponse(parseJsonSafe(res.text, 'Greenhouse'), slug),
      rawStatus: res.status,
      notModified: false,
    };
  },

  async lever(source, ctx) {
    const slug = normalizeCompanySlug(source.companyIdentifier, 'lever');
    if (!slug) throw ApiError.badRequest('Lever company slug is required.');
    const url = `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`;
    const res = await politeFetch(url, { ...ctx, allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseLeverResponse(parseJsonSafe(res.text, 'Lever'), slug),
      rawStatus: res.status,
      notModified: false,
    };
  },

  async ashby(source, ctx) {
    const slug = normalizeCompanySlug(source.companyIdentifier, 'ashby');
    if (!slug) throw ApiError.badRequest('Ashby board slug is required.');
    const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`;
    const res = await politeFetch(url, { ...ctx, allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseAshbyResponse(parseJsonSafe(res.text, 'Ashby'), slug),
      rawStatus: res.status,
      notModified: false,
    };
  },

  async workable(source, ctx) {
    const slug = normalizeCompanySlug(source.companyIdentifier, 'workable');
    if (!slug) throw ApiError.badRequest('Workable company slug is required.');
    const url = `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(slug)}`;
    const res = await politeFetch(url, { ...ctx, allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseWorkableResponse(parseJsonSafe(res.text, 'Workable'), slug),
      rawStatus: res.status,
      notModified: false,
    };
  },

  async smartrecruiters(source, ctx) {
    const slug = normalizeCompanySlug(source.companyIdentifier, 'smartrecruiters');
    if (!slug) throw ApiError.badRequest('SmartRecruiters company identifier is required.');
    const url = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings?limit=50`;
    const res = await politeFetch(url, { ...ctx, allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseSmartRecruitersResponse(parseJsonSafe(res.text, 'SmartRecruiters'), slug),
      rawStatus: res.status,
      notModified: false,
    };
  },

  async recruitee(source, ctx) {
    const slug = normalizeCompanySlug(source.companyIdentifier, 'recruitee');
    if (!slug) throw ApiError.badRequest('Recruitee company slug is required.');
    const url = `https://${encodeURIComponent(slug)}.recruitee.com/api/offers/`;
    const res = await politeFetch(url, { ...ctx, allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseRecruiteeResponse(parseJsonSafe(res.text, 'Recruitee'), slug),
      rawStatus: res.status,
      notModified: false,
    };
  },

  async teamtailor(source, ctx) {
    const rawId = normalizeCompanySlug(source.companyIdentifier, 'teamtailor');
    if (!rawId) throw ApiError.badRequest('Teamtailor subdomain or RSS URL is required.');
    const feedUrl = /^https?:\/\//i.test(rawId)
      ? rawId
      : `https://${encodeURIComponent(rawId)}.teamtailor.com/jobs.rss`;
    const res = await politeFetch(feedUrl, { ...ctx, allowedHosts: [] });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseRssOrAtomFeed(res.text, { platform: 'teamtailor', companyFallback: rawId }),
      rawStatus: res.status,
      notModified: false,
    };
  },

  async personio(source, ctx) {
    const slug = normalizeCompanySlug(source.companyIdentifier, 'personio');
    if (!slug) throw ApiError.badRequest('Personio company slug is required.');
    const url = `https://${encodeURIComponent(slug)}.jobs.personio.com/xml?language=en`;
    const res = await politeFetch(url, { ...ctx, allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parsePersonioXml(res.text, slug),
      rawStatus: res.status,
      notModified: false,
    };
  },

  async rss(source, ctx) {
    const url = String(source.companyIdentifier || '').trim();
    if (!/^https?:\/\//i.test(url)) throw ApiError.badRequest('Valid HTTPS RSS/Atom feed URL is required.');
    const res = await politeFetch(url, { ...ctx, allowedHosts: [] });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseRssOrAtomFeed(res.text, { platform: 'rss', companyFallback: source.name || 'Feed' }),
      rawStatus: res.status,
      notModified: false,
    };
  },

  async sitemap(source, ctx) {
    const url = String(source.companyIdentifier || '').trim();
    if (!/^https?:\/\//i.test(url)) throw ApiError.badRequest('Valid HTTPS sitemap URL is required.');
    const res = await politeFetch(url, { ...ctx, allowedHosts: [] });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };

    let parsed = parseSitemapXml(res.text);
    const urls = [...parsed.jobUrls];

    if (parsed.isIndex && parsed.childSitemaps.length > 0) {
      for (const child of parsed.childSitemaps.slice(0, 2)) {
        const childRes = await politeFetch(child.loc, { ...ctx, allowedHosts: [] }).catch(() => null);
        if (childRes?.text) {
          const sub = parseSitemapXml(childRes.text);
          urls.push(...sub.jobUrls);
        }
      }
    }

    const lastRunMs = source?.lastRunAt ? new Date(source.lastRunAt).getTime() : 0;
    const changedUrls = urls.filter((entry) => {
      if (!lastRunMs || !entry.lastmod) return true;
      const modMs = new Date(entry.lastmod).getTime();
      return !Number.isFinite(modMs) || modMs >= lastRunMs;
    });

    const jobs = [];
    for (const entry of changedUrls.slice(0, 12)) {
      try {
        const pageRes = await politeFetch(entry.loc, { ...ctx, allowedHosts: [] });
        if (!pageRes?.text) continue;
        const jsonLd = extractJsonLdJobPostings(pageRes.text, entry.loc, 'sitemap');
        if (jsonLd.length > 0) {
          jobs.push(...jsonLd);
          continue;
        }
        const micro = extractMicrodataJobPostings(pageRes.text, entry.loc, 'sitemap');
        if (micro.length > 0) jobs.push(...micro);
      } catch {
        // Skip single failing detail page cleanly
      }
    }

    return { jobs, rawStatus: res.status, notModified: false };
  },

  async career_page(source, ctx) {
    const pageUrl = String(source.companyIdentifier || '').trim();
    if (!/^https?:\/\//i.test(pageUrl)) {
      throw ApiError.badRequest('Valid HTTPS career page URL is required.');
    }
    const res = await politeFetch(pageUrl, { ...ctx, allowedHosts: [] });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };

    const html = res.text || '';
    const detectedAts = detectAtsFromHtml(html, pageUrl);
    if (detectedAts.length > 0) {
      const target = detectedAts[0];
      const adapterFn = DISCOVERY_ADAPTERS[target.platform];
      if (adapterFn) {
        return adapterFn({ ...source, platform: target.platform, companyIdentifier: target.companyIdentifier }, ctx);
      }
    }

    const jsonLd = extractJsonLdJobPostings(html, pageUrl, 'career_page');
    if (jsonLd.length > 0) return { jobs: jsonLd, rawStatus: res.status, notModified: false };

    const micro = extractMicrodataJobPostings(html, pageUrl, 'career_page');
    if (micro.length > 0) return { jobs: micro, rawStatus: res.status, notModified: false };

    const altFeedMatch = html.match(
      /<link[^>]+type=["']application\/(?:rss|atom)\+xml["'][^>]+href=["']([^"']+)["']/i
    );
    if (altFeedMatch) {
      const feedUrl = new URL(altFeedMatch[1], pageUrl).toString();
      const feedRes = await politeFetch(feedUrl, { ...ctx, allowedHosts: [] }).catch(() => null);
      if (feedRes?.text) {
        const rssJobs = parseRssOrAtomFeed(feedRes.text, {
          platform: 'career_page',
          companyFallback: source.name || 'Company',
        });
        if (rssJobs.length > 0) return { jobs: rssJobs, rawStatus: feedRes.status, notModified: false };
      }
    }

    if (isJsOnlySpaWithoutStructuredData(html, pageUrl)) {
      return {
        jobs: [],
        rawStatus: res.status,
        notModified: false,
        manualLinksOnly: true,
        skippedReason:
          'JavaScript SPA without structured JSON-LD, ATS API, RSS feed, or sitemap; marked manual links only',
      };
    }

    if (ctx.userId && ctx.userDek) {
      const aiJobs = await extractJobWithAiFallback({
        html,
        url: pageUrl,
        userId: ctx.userId,
        userDek: ctx.userDek,
        privacyMode: ctx.privacyMode ?? true,
        profile: ctx.profile || {},
        fetchImpl: ctx.fetchImpl || safeFetch,
      });
      if (aiJobs.length > 0) return { jobs: aiJobs, rawStatus: res.status, notModified: false };
    }

    return { jobs: [], rawStatus: res.status, notModified: false };
  },

  async adzuna(source, ctx) {
    if (!env.adzunaAppId || !env.adzunaAppKey) {
      return {
        jobs: [],
        attribution: AGGREGATOR_ATTRIBUTIONS.adzuna.attributionText,
        skippedReason: 'ADZUNA_APP_ID / ADZUNA_APP_KEY not configured',
      };
    }
    const params = new URLSearchParams({
      app_id: env.adzunaAppId,
      app_key: env.adzunaAppKey,
      results_per_page: '50',
    });
    if (source.keywords?.length > 0) params.set('what', source.keywords.slice(0, 3).join(' '));
    if (source.locations?.length > 0) params.set('where', source.locations[0]);
    const url = `https://api.adzuna.com/v1/api/jobs/in/search/1?${params.toString()}`;
    const res = await politeFetch(url, { ...ctx, allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseAdzunaResponse(parseJsonSafe(res.text, 'Adzuna')),
      attribution: AGGREGATOR_ATTRIBUTIONS.adzuna.attributionText,
      rawStatus: res.status,
      notModified: false,
    };
  },

  async jooble(source, ctx) {
    if (!env.joobleApiKey) {
      return {
        jobs: [],
        attribution: AGGREGATOR_ATTRIBUTIONS.jooble.attributionText,
        skippedReason: 'JOOBLE_API_KEY not configured',
      };
    }
    const url = `https://jooble.org/api/${encodeURIComponent(env.joobleApiKey)}`;
    const body = JSON.stringify({
      keywords: source.keywords?.slice(0, 4).join(' ') || 'software developer',
      location: source.locations?.[0] || 'India',
      page: 1,
      ResultOnPage: 30,
    });
    const res = await politeFetch(url, {
      ...ctx,
      method: 'POST',
      useCache: false,
      headers: { 'Content-Type': 'application/json' },
      body,
      allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS,
    });
    return {
      jobs: parseJoobleResponse(parseJsonSafe(res.text, 'Jooble')),
      attribution: AGGREGATOR_ATTRIBUTIONS.jooble.attributionText,
      rawStatus: res.status,
      notModified: false,
    };
  },

  async remoteok(_source, ctx) {
    const res = await politeFetch('https://remoteok.com/api', {
      ...ctx,
      allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS,
    });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseRemoteOkResponse(parseJsonSafe(res.text, 'RemoteOK')),
      attribution: AGGREGATOR_ATTRIBUTIONS.remoteok.attributionText,
      rawStatus: res.status,
      notModified: false,
    };
  },

  async remotive(source, ctx) {
    const kw = source.keywords?.[0] ? `?search=${encodeURIComponent(source.keywords[0])}` : '';
    const apiUrl = `https://remotive.com/api/remote-jobs${kw}`;
    try {
      const res = await politeFetch(apiUrl, { ...ctx, allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS });
      if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
      return {
        jobs: parseRemotiveResponse(parseJsonSafe(res.text, 'Remotive')),
        attribution: AGGREGATOR_ATTRIBUTIONS.remotive.attributionText,
        rawStatus: res.status,
        notModified: false,
      };
    } catch (err) {
      if (err?.code === 'SSRF_PRIVATE_IP_BLOCKED' || err?.code === 'ROBOTS_DISALLOWED') throw err;
      const rssRes = await politeFetch('https://remotive.com/remote-jobs/feed', {
        ...ctx,
        allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS,
      });
      return {
        jobs: parseRssOrAtomFeed(rssRes.text, { platform: 'remotive', companyFallback: 'Remotive' }),
        attribution: AGGREGATOR_ATTRIBUTIONS.remotive.attributionText,
        rawStatus: rssRes.status,
        notModified: false,
      };
    }
  },

  async weworkremotely(_source, ctx) {
    const res = await politeFetch('https://weworkremotely.com/remote-jobs.rss', {
      ...ctx,
      allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS,
    });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    const raw = parseRssOrAtomFeed(res.text, {
      platform: 'weworkremotely',
      companyFallback: 'WeWorkRemotely',
    });
    const jobs = raw.map((item) => {
      const colonIdx = item.title.indexOf(':');
      if (colonIdx > 0) {
        return {
          ...item,
          company: item.title.slice(0, colonIdx).trim(),
          title: item.title.slice(colonIdx + 1).trim(),
          attribution: AGGREGATOR_ATTRIBUTIONS.weworkremotely.attributionText,
        };
      }
      return { ...item, attribution: AGGREGATOR_ATTRIBUTIONS.weworkremotely.attributionText };
    });
    return {
      jobs,
      attribution: AGGREGATOR_ATTRIBUTIONS.weworkremotely.attributionText,
      rawStatus: res.status,
      notModified: false,
    };
  },

  async hn_hiring(_source, ctx) {
    const searchRes = await politeFetch(
      'https://hn.algolia.com/api/v1/search_by_date?tags=ask_hn&query=who%20is%20hiring&hitsPerPage=5',
      { ...ctx, allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS }
    );
    const searchJson = parseJsonSafe(searchRes.text, 'HN Algolia');
    const latest = (searchJson?.hits || []).find((h) => /who\s+is\s+hiring/i.test(h.title || ''));
    if (!latest?.objectID) return { jobs: [], rawStatus: searchRes.status, notModified: false };

    const itemRes = await politeFetch(`https://hn.algolia.com/api/v1/items/${latest.objectID}`, {
      ...ctx,
      allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS,
    });
    return {
      jobs: parseHnHiringResponse(parseJsonSafe(itemRes.text, 'HN Algolia Item')),
      attribution: AGGREGATOR_ATTRIBUTIONS.hn_hiring.attributionText,
      rawStatus: itemRes.status,
      notModified: false,
    };
  },

  async arbeitnow(_source, ctx) {
    const res = await politeFetch('https://www.arbeitnow.com/api/job-board-api', {
      ...ctx,
      allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS,
    });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseArbeitnowResponse(parseJsonSafe(res.text, 'Arbeitnow')),
      attribution: AGGREGATOR_ATTRIBUTIONS.arbeitnow.attributionText,
      rawStatus: res.status,
      notModified: false,
    };
  },

  async jobicy(_source, ctx) {
    const res = await politeFetch('https://jobicy.com/api/v2/remote-jobs?count=50', {
      ...ctx,
      allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS,
    });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseJobicyResponse(parseJsonSafe(res.text, 'Jobicy')),
      rawStatus: res.status,
      notModified: false,
    };
  },

  async themuse(source, ctx) {
    const hint = String(source.companyIdentifier || '').trim();
    const params = new URLSearchParams({ page: '1' });
    if (/^internships?$/i.test(hint)) {
      params.set('category', 'Software Engineering');
      params.set('level', 'Internship');
    } else if (/^india$/i.test(hint)) {
      params.set('location', 'Bengaluru, India');
    } else if (hint.includes('=')) {
      const extra = new URLSearchParams(hint);
      for (const [k, v] of extra.entries()) {
        if (k && v) params.set(k, v);
      }
    } else {
      params.set('category', 'Software Engineering');
    }
    const url = `https://www.themuse.com/api/public/jobs?${params.toString()}`;
    const res = await politeFetch(url, { ...ctx, allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseTheMuseResponse(parseJsonSafe(res.text, 'The Muse')),
      attribution: AGGREGATOR_ATTRIBUTIONS.themuse.attributionText,
      rawStatus: res.status,
      notModified: false,
    };
  },

  async himalayas(_source, ctx) {
    const res = await politeFetch('https://himalayas.app/jobs/api?limit=50', {
      ...ctx,
      allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS,
    });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseHimalayasResponse(parseJsonSafe(res.text, 'Himalayas')),
      rawStatus: res.status,
      notModified: false,
    };
  },

  async workingnomads(_source, ctx) {
    const res = await politeFetch('https://www.workingnomads.com/api/exposed_jobs/', {
      ...ctx,
      allowedHosts: ALLOWED_ATS_AND_FEED_HOSTS,
    });
    if (res.notModified) return { jobs: [], rawStatus: 304, notModified: true };
    return {
      jobs: parseWorkingNomadsResponse(parseJsonSafe(res.text, 'WorkingNomads')),
      rawStatus: res.status,
      notModified: false,
    };
  },

  async government(source, ctx) {
    return fetchOfficialGovernmentSource(source, ctx);
  },
};

export async function discoverFromAdapter(
  source,
  {
    fetchImpl = safeFetch,
    skipRobots = false,
    useCache = true,
    rateLimitMs = DEFAULT_HOST_RATE_LIMIT_MS,
    sleepImpl,
    userId = null,
    userDek = null,
    privacyMode = true,
    profile = {},
  } = {}
) {
  const fn = DISCOVERY_ADAPTERS[source.platform];
  if (!fn) {
    throw ApiError.badRequest(`Unsupported discovery platform: ${source.platform}`);
  }
  const result = await fn(source, {
    fetchImpl,
    skipRobots,
    useCache,
    rateLimitMs,
    sleepImpl,
    userId,
    userDek,
    privacyMode,
    profile,
  });

  const normalized = (result.jobs || [])
    .filter((j) => j.title && (j.applyUrl || j.link))
    .map((j) => normalizeRawJob(j));

  return {
    jobs: normalized,
    rawJobs: result.jobs || [],
    rawCount: result.jobs?.length || 0,
    attribution: result.attribution || '',
    rawStatus: result.rawStatus || 200,
    notModified: Boolean(result.notModified),
    skippedReason: result.skippedReason || '',
  };
}

/**
 * Live-test a single Source without mutating user inbox state.
 */
export async function testDiscoverySource(source, ctx = {}) {
  const startedAt = Date.now();
  try {
    const res = await discoverFromAdapter(source, { ...ctx, useCache: false, rateLimitMs: 0 });
    return {
      ok: true,
      rawStatus: res.rawStatus,
      notModified: res.notModified,
      parsedCount: res.jobs.length,
      attribution: res.attribution,
      skippedReason: res.skippedReason || '',
      sampleJobs: res.jobs.slice(0, 3).map((j) => ({
        title: j.title,
        normalizedTitle: j.normalizedTitle,
        company: j.company,
        location: j.location,
        remoteType: j.remoteType,
        seniority: j.seniority,
        applyUrl: j.applyUrl,
        confidence: j.confidence,
        postedAt: j.postedAt,
      })),
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    const classified = classifyDiscoveryError(err);
    return {
      ok: false,
      rawStatus: err?.httpStatus || err?.statusCode || 0,
      errorCode: classified.code,
      error: classified.message,
      parsedCount: 0,
      sampleJobs: [],
      durationMs: Date.now() - startedAt,
    };
  }
}
