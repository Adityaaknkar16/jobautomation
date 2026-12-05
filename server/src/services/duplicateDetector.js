import crypto from 'node:crypto';

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'ref',
  'ref_src',
  'referrer',
  'source',
  'src',
  'gh_src',
  'gh_jid',
  'lever-source',
  'lever-origin',
  'ashby_jid',
  'trk',
  'trkinfo',
  'igshid',
  'yclid',
]);

/**
 * Strip tracking parameters and normalize host/path so identical postings share one canonical URL.
 */
export function canonicalizeJobUrl(rawUrl = '') {
  const input = String(rawUrl || '').trim();
  if (!input) return '';

  try {
    const parsed = new URL(input);
    parsed.hash = '';
    parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');

    const keptParams = [];
    for (const [key, value] of parsed.searchParams.entries()) {
      const lowerKey = key.toLowerCase();
      if (lowerKey.startsWith('utm_') || TRACKING_PARAMS.has(lowerKey)) {
        continue;
      }
      keptParams.push([key, value]);
    }
    keptParams.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));

    parsed.search = '';
    for (const [k, v] of keptParams) {
      parsed.searchParams.append(k, v);
    }

    let pathname = parsed.pathname.replace(/\/+$/, '');
    if (!pathname) pathname = '/';
    parsed.pathname = pathname;

    return parsed.toString();
  } catch {
    return input.toLowerCase();
  }
}

export function computeCanonicalUrlHash(rawUrl = '') {
  const canonical = canonicalizeJobUrl(rawUrl);
  if (!canonical) return '';
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function normalizeJdForFingerprint(jdText = '') {
  return String(jdText || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeJdFingerprint(jdText = '') {
  const normalized = normalizeJdForFingerprint(jdText);
  if (normalized.length < 40) return '';
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

function tokenize(text = '') {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2)
  );
}

export function jaccardSimilarity(setA, setB) {
  if (!setA.size || !setB.size) return 0;
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function normalizeCompany(name = '') {
  return String(name || '')
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|corp|corporation|pvt|technologies|labs)\b/g, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

/**
 * Detect likely duplicate applications across existing user jobs by:
 * 1. Canonical URL match
 * 2. Same company + similar title
 * 3. Identical or near-identical JD fingerprint
 */
export function findDuplicateJobs({
  existingJobs = [],
  company = '',
  title = '',
  link = '',
  jdText = '',
}) {
  const targetUrlHash = computeCanonicalUrlHash(link);
  const targetCompany = normalizeCompany(company);
  const targetTitleTokens = tokenize(title);
  const targetJdFp = computeJdFingerprint(jdText);
  const targetJdTokens = jdText && jdText.trim().length >= 80 ? tokenize(jdText) : new Set();

  const matches = [];

  for (const job of existingJobs) {
    const reasons = [];

    const existingUrlHash = job.canonicalUrlHash || computeCanonicalUrlHash(job.link || '');
    if (targetUrlHash && existingUrlHash && targetUrlHash === existingUrlHash) {
      reasons.push('Same canonical job URL');
    }

    const existingCompany = normalizeCompany(job.company);
    if (targetCompany && existingCompany && targetCompany === existingCompany) {
      const titleSim = jaccardSimilarity(targetTitleTokens, tokenize(job.title));
      if (titleSim >= 0.7) {
        reasons.push('Same company and similar role title');
      }
    }

    const existingJdFp = job.jdFingerprint || computeJdFingerprint(job.jdText || '');
    if (targetJdFp && existingJdFp && targetJdFp === existingJdFp) {
      reasons.push('Identical job description text');
    } else if (targetJdTokens.size >= 15 && job.jdText && job.jdText.trim().length >= 80) {
      const jdSim = jaccardSimilarity(targetJdTokens, tokenize(job.jdText));
      if (jdSim >= 0.85) {
        reasons.push(`Highly similar job description (${Math.round(jdSim * 100)}%)`);
      }
    }

    if (reasons.length > 0) {
      matches.push({
        jobId: String(job._id),
        company: job.company,
        title: job.title,
        status: job.status,
        createdAt: job.createdAt,
        appliedAt: job.appliedAt || null,
        reasons,
      });
    }
  }

  return matches;
}
