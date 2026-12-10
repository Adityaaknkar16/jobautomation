import { ApiError } from '../../utils/apiError.js';
import { isOfficialIndianGovtHost, isThirdPartySarkariBlog, safeFetch } from '../../utils/ssrf.js';
import { parseIstRelativeDate } from './indiaNormalizer.js';
import { politeFetch } from './httpClient.js';
import { extractJsonLdJobPostings, parseRssOrAtomFeed } from './extractors.js';
import { stripHtmlTags } from './normalizer.js';

export const GOVERNMENT_VERIFY_NOTE = 'Verify on the official site before applying.';

export const ALLOWED_OFFICIAL_GOVT_SUFFIXES = [
  '.gov.in',
  '.nic.in',
  '.ac.in',
  'ibps.in',
  '.ibps.in',
  'employmentnews.gov.in',
];

function parseIndianDateString(raw = '', now = new Date()) {
  const s = String(raw || '').trim();
  if (!s) return null;
  // DD/MM/YYYY or DD-MM-YYYY common on Indian govt notifications
  const dmy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](20\d{2})$/);
  if (dmy) {
    const dd = Number(dmy[1]);
    const mm = Number(dmy[2]);
    const yyyy = Number(dmy[3]);
    if (dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12) {
      // End of day in IST (18:29 UTC) or start of IST day
      return new Date(Date.UTC(yyyy, mm - 1, dd) - 5.5 * 3600 * 1000);
    }
  }
  return parseIstRelativeDate(s, now);
}

function extractGovtFieldsFromText(text = '', pageUrl = '', linkUrl = '', orgName = '') {
  const cleanText = String(text || '').replace(/\s+/g, ' ').trim();
  const vacMatch =
    cleanText.match(/\b(\d{1,6})\s*(?:vacancies|posts?|seats?|openings?)\b/i) ||
    cleanText.match(/\bvacancies\s*[:\-]\s*(\d{1,6})\b/i);
  const qualMatch = cleanText.match(
    /\b(?:qualification|eligibility)\s*[:\-]\s*([^.;|\n]{4,140})/i
  ) ||
    cleanText.match(/\b(B\.?E\.?\/B\.?Tech|B\.?Tech|MCA|MBA|Graduate|Any\s+Degree|12th\s+Pass|10th\s+Pass|Diploma|ITI|M\.?Sc)\b/i);
  const ageMatch =
    cleanText.match(/\bage\s*limit\s*[:\-]\s*([^.;|\n]{3,60})/i) ||
    cleanText.match(/\b(\d{2}\s*(?:-|to)\s*\d{2}\s*years?|up\s*to\s*\d{2}\s*years?|max(?:imum)?\s*\d{2}\s*years?)\b/i);
  const startMatch = cleanText.match(
    /\b(?:apply\s*start|start\s*date|opening\s*date)\s*[:\-]\s*(\d{1,2}[/.-]\d{1,2}[/.-]20\d{2}|\d{4}-\d{2}-\d{2}|[A-Za-z]{3,9}\s+\d{1,2},?\s+20\d{2})/i
  );
  const lastMatch = cleanText.match(
    /\b(?:last\s*date|closing\s*date|apply\s*before|due\s*date)\s*[:\-]?\s*(\d{1,2}[/.-]\d{1,2}[/.-]20\d{2}|\d{4}-\d{2}-\d{2}|[A-Za-z]{3,9}\s+\d{1,2},?\s+20\d{2})/i
  );
  const feeMatch =
    cleanText.match(/\b(?:application\s*fee|fee)\s*[:\-]\s*([^.;|\n]{2,80})/i) ||
    cleanText.match(/(?:₹|Rs\.?\s*)(\d[\d,]*)/i);

  const rawStart = startMatch ? startMatch[1].trim() : '';
  const rawLast = lastMatch ? lastMatch[1].trim() : '';
  const feeStr = feeMatch ? (feeMatch[1] ? feeMatch[1].trim() : feeMatch[0].trim()) : '';

  return {
    isGovernment: true,
    organization: orgName || 'Government Recruitment Portal',
    vacancies: vacMatch ? vacMatch[1] : '',
    qualification: qualMatch ? (qualMatch[1] || qualMatch[0]).trim().slice(0, 200) : '',
    ageLimit: ageMatch ? (ageMatch[1] || ageMatch[0]).trim().slice(0, 100) : '',
    applicationStartDate: rawStart ? parseIndianDateString(rawStart) : null,
    lastDate: rawLast ? parseIndianDateString(rawLast) : null,
    fee: feeStr.slice(0, 120),
    officialNotificationUrl: linkUrl || pageUrl,
    officialApplyUrl: linkUrl || pageUrl,
  };
}

/**
 * Parse official Indian government recruitment feeds, JSON-LD pages, or HTML notification tables.
 */
export function parseOfficialGovernmentNotifications(bodyText = '', pageUrl = '', sourceName = '') {
  const raw = String(bodyText || '');
  if (!raw.trim()) return [];

  let hostOrg = sourceName;
  try {
    const h = new URL(pageUrl).hostname.toLowerCase().replace(/^www\./, '');
    if (!hostOrg) {
      hostOrg = h.includes('upsc')
        ? 'UPSC'
        : h.includes('ssc')
          ? 'SSC'
          : h.includes('ibps')
            ? 'IBPS'
            : h.includes('rrb')
              ? 'Railway Recruitment Board'
              : h.includes('employmentnews')
                ? 'Employment News (Govt of India)'
                : h.toUpperCase();
    }
  } catch {
    hostOrg = sourceName || 'Official Government Portal';
  }

  // 1. Official RSS / Atom feed
  if (/<rss\b|<feed\b|<channel\b/i.test(raw)) {
    const feedItems = parseRssOrAtomFeed(raw, {
      platform: 'government',
      companyFallback: hostOrg,
    });
    return feedItems.map((item) => {
      const meta = extractGovtFieldsFromText(
        `${item.title} ${item.descriptionText}`,
        pageUrl,
        item.applyUrl,
        hostOrg
      );
      return {
        ...item,
        platform: 'government',
        source: 'government',
        location: item.location || 'India',
        govtDetails: { ...meta, postName: item.title },
        attribution: GOVERNMENT_VERIFY_NOTE,
        descriptionText: `${item.descriptionText}\n\n${GOVERNMENT_VERIFY_NOTE}`.trim(),
        confidence: 'high',
      };
    });
  }

  // 2. Schema.org JobPosting JSON-LD if published
  const jsonLd = extractJsonLdJobPostings(raw, pageUrl, 'government');
  if (jsonLd.length > 0) {
    return jsonLd.map((item) => {
      const meta = extractGovtFieldsFromText(
        `${item.title} ${item.descriptionText}`,
        pageUrl,
        item.applyUrl,
        item.company || hostOrg
      );
      return {
        ...item,
        platform: 'government',
        source: 'government',
        location: item.location || 'India',
        govtDetails: { ...meta, postName: item.title },
        attribution: GOVERNMENT_VERIFY_NOTE,
        confidence: 'high',
      };
    });
  }

  // 3. Structured HTML notification rows / list items / cards
  const results = [];
  const seenUrls = new Set();

  const rowBlocks = [
    ...Array.from(raw.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)).map((m) => m[1]),
    ...Array.from(raw.matchAll(/<(?:article|li|div[^>]*class=["'][^"']*(?:notice|notification|recruit|job|vacancy)[^"']*["'])[^>]*>([\s\S]*?)<\/(?:article|li|div)>/gi)).map((m) => m[1]),
  ];

  const recruitmentKeywordRx =
    /\b(recruit(?:ment)?|notification|advt|vacancy|vacancies|post|engineer|officer|scientist|assistant|apprentice|exam(?:ination)?|fellowship)\b/i;

  for (const block of rowBlocks) {
    const linkMatches = Array.from(
      block.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)
    );
    if (linkMatches.length === 0) continue;

    const plainBlock = stripHtmlTags(block);
    if (plainBlock.length < 12) continue;

    // Pick primary title link or official notification PDF link
    let primaryTitle = '';
    let notifUrl = '';
    let applyUrl = '';

    for (const lm of linkMatches) {
      const hrefRaw = lm[1].trim();
      if (!hrefRaw || hrefRaw.startsWith('#') || /^javascript:/i.test(hrefRaw)) continue;
      let resolvedHref = '';
      try {
        resolvedHref = new URL(hrefRaw, pageUrl).toString();
      } catch {
        continue;
      }
      const linkLabel = stripHtmlTags(lm[2]);
      if (/apply/i.test(linkLabel) && !applyUrl) applyUrl = resolvedHref;
      if (!notifUrl && (/\.pdf$/i.test(resolvedHref) || /notif|advt|notice/i.test(linkLabel))) {
        notifUrl = resolvedHref;
      }
      if (!primaryTitle && linkLabel.length >= 6 && !/^(click\s+here|apply|download|pdf|view)$/i.test(linkLabel)) {
        primaryTitle = linkLabel;
      }
      if (!notifUrl) notifUrl = resolvedHref;
    }

    if (!notifUrl || isThirdPartySarkariBlog(notifUrl)) continue;
    const candidateTitle = primaryTitle || plainBlock.slice(0, 140);
    if (!recruitmentKeywordRx.test(`${candidateTitle} ${plainBlock}`)) continue;
    if (seenUrls.has(notifUrl)) continue;
    seenUrls.add(notifUrl);

    const meta = extractGovtFieldsFromText(
      plainBlock,
      pageUrl,
      notifUrl,
      hostOrg
    );
    meta.officialNotificationUrl = notifUrl;
    meta.officialApplyUrl = applyUrl || notifUrl;
    meta.postName = candidateTitle.slice(0, 240);

    const summaryLines = [
      `Organization: ${meta.organization}`,
      `Post: ${meta.postName}`,
      meta.vacancies ? `Vacancies: ${meta.vacancies}` : '',
      meta.qualification ? `Qualification: ${meta.qualification}` : '',
      meta.ageLimit ? `Age Limit: ${meta.ageLimit}` : '',
      meta.lastDate ? `Last Date: ${meta.lastDate.toISOString().slice(0, 10)}` : '',
      meta.fee ? `Fee: ${meta.fee}` : '',
      `Official Notification: ${meta.officialNotificationUrl}`,
      GOVERNMENT_VERIFY_NOTE,
    ]
      .filter(Boolean)
      .join('\n');

    results.push({
      platform: 'government',
      source: 'government',
      company: meta.organization,
      title: meta.postName,
      location: 'India',
      descriptionText: `${plainBlock}\n\n${summaryLines}`,
      applyUrl: meta.officialApplyUrl,
      link: meta.officialNotificationUrl,
      postedAt: meta.applicationStartDate || null,
      validThrough: meta.lastDate || null,
      govtDetails: meta,
      attribution: GOVERNMENT_VERIFY_NOTE,
      confidence: 'high',
    });

    if (results.length >= 40) break;
  }

  return results;
}

export async function fetchOfficialGovernmentSource(source, ctx = {}) {
  const pageUrl = String(source.companyIdentifier || source.url || '').trim();
  if (!/^https?:\/\//i.test(pageUrl)) {
    throw ApiError.badRequest('Official HTTPS government URL is required.');
  }
  if (isThirdPartySarkariBlog(pageUrl) || !isOfficialIndianGovtHost(pageUrl)) {
    throw ApiError.forbidden(
      'Government crawler only permits official Indian recruitment portals (.gov.in, .nic.in, .ac.in, ibps.in). Third-party sarkari blogs are blocked.',
      'FORBIDDEN_SOURCE_DOMAIN'
    );
  }

  const res = await politeFetch(pageUrl, {
    ...ctx,
    allowedHosts: [],
  });
  if (res.notModified) {
    return { jobs: [], rawStatus: 304, notModified: true, attribution: GOVERNMENT_VERIFY_NOTE };
  }

  const jobs = parseOfficialGovernmentNotifications(res.text || '', pageUrl, source.name || '');
  return {
    jobs,
    attribution: GOVERNMENT_VERIFY_NOTE,
    rawStatus: res.status || 200,
    notModified: false,
  };
}
