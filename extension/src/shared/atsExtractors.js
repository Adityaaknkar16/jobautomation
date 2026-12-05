/**
 * Normalize and validate an API base URL configured in Extension Options.
 * Allows HTTPS anywhere or HTTP strictly for loopback hosts in local development.
 */
export function normalizeApiBaseUrl(rawUrl = 'http://localhost:5000') {
  const input = String(rawUrl || '').trim();
  if (!input) {
    throw new Error('API Base URL is required.');
  }
  const parsed = new URL(input);
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';

  if (parsed.protocol === 'https:') {
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  }
  if (parsed.protocol === 'http:' && isLoopback) {
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  }
  throw new Error('API Base URL must use https:// (or http://localhost in development).');
}

/**
 * Infer a clean human-readable source name from the active tab URL.
 */
export function inferSourcePlatformFromUrl(urlString = '') {
  try {
    const host = new URL(urlString).hostname.toLowerCase();
    if (host.includes('greenhouse.io')) return 'Greenhouse';
    if (host.includes('lever.co')) return 'Lever';
    if (host.includes('ashbyhq.com')) return 'Ashby';
    if (host.includes('workable.com')) return 'Workable';
    if (host.includes('myworkdayjobs.com')) return 'Workday';
    if (host.includes('smartrecruiters.com')) return 'SmartRecruiters';
    if (host.includes('linkedin.com')) return 'LinkedIn';
    if (host.includes('naukri.com')) return 'Naukri';
    if (host.includes('indeed.')) return 'Indeed';
    if (host.includes('wellfound.com')) return 'Wellfound';
    return host.replace(/^www\./, '');
  } catch {
    return 'Chrome Extension';
  }
}

/**
 * Extract structured job metadata from schema.org JSON-LD blocks if present on a job page.
 */
export function extractJobFromJsonLdStrings(jsonStrings = []) {
  for (const raw of jsonStrings) {
    try {
      const parsed = JSON.parse(raw);
      const candidates = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.['@graph'])
          ? parsed['@graph']
          : [parsed];

      for (const item of candidates) {
        if (!item || typeof item !== 'object') continue;
        const types = Array.isArray(item['@type']) ? item['@type'] : [item['@type']];
        if (!types.some((t) => String(t).toLowerCase() === 'jobposting')) continue;

        const org = item.hiringOrganization;
        const company = typeof org === 'string' ? org : org?.name || '';
        const jobLoc = item.jobLocation;
        const firstLoc = Array.isArray(jobLoc) ? jobLoc[0] : jobLoc;
        const addr = firstLoc?.address;
        const location =
          typeof addr === 'string'
            ? addr
            : [addr?.addressLocality, addr?.addressRegion, addr?.addressCountry]
                .filter(Boolean)
                .join(', ') || (item.jobLocationType === 'TELECOMMUTE' ? 'Remote' : '');

        const salary = item.baseSalary?.value;
        let salaryRangeText = '';
        if (salary) {
          const cur = item.baseSalary?.currency || '';
          if (salary.minValue || salary.maxValue) {
            salaryRangeText = `${cur} ${salary.minValue || '?'} - ${salary.maxValue || '?'}`.trim();
          } else if (salary.value) {
            salaryRangeText = `${cur} ${salary.value}`.trim();
          }
        }

        const plainDescription = String(item.description || '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

        return {
          title: String(item.title || '').trim(),
          company: String(company || '').trim(),
          location: String(location || '').trim(),
          salaryRangeText,
          postedDate: item.datePosted || '',
          jdText: plainDescription,
        };
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }
  return null;
}

/**
 * Clamp and clean scraped page data so payloads stay bounded and plain-text safe.
 */
export function sanitizeExtractedJob(raw = {}) {
  return {
    url: String(raw.url || '').trim().slice(0, 1000),
    company: String(raw.company || '').trim().slice(0, 160),
    title: String(raw.title || '').trim().slice(0, 200),
    location: String(raw.location || '').trim().slice(0, 160),
    salaryRangeText: String(raw.salaryRangeText || '').trim().slice(0, 160),
    postedDate: raw.postedDate ? String(raw.postedDate).trim().slice(0, 40) : '',
    jdText: String(raw.jdText || '').replace(/\s+/g, ' ').trim().slice(0, 80000),
    source: String(raw.source || inferSourcePlatformFromUrl(raw.url)).trim().slice(0, 100),
  };
}
