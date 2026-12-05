export const TECH_RELEASE_YEARS = {
  react: 2013,
  typescript: 2012,
  kubernetes: 2014,
  k8s: 2014,
  docker: 2013,
  rust: 2015,
  'next.js': 2016,
  nextjs: 2016,
  fastapi: 2018,
  'tailwind css': 2017,
  tailwindcss: 2017,
  graphql: 2015,
  pytorch: 2016,
  tensorflow: 2015,
  svelte: 2016,
  flutter: 2017,
  swiftui: 2019,
  deno: 2018,
  bun: 2022,
  langchain: 2022,
  mojo: 2023,
  htmx: 2020,
  astro: 2021,
  vue: 2014,
  'vue.js': 2014,
  go: 2009,
  golang: 2009,
};

function hasSalaryMention(text = '') {
  return (
    /(?:\$|₹|€|£|USD|INR|LPA|CTC)\s*\d/i.test(text) ||
    /\d+\s*(?:LPA|lakhs?|k\b)/i.test(text) ||
    /\bcompensation\s*[:\-]?\s*\$?\d/i.test(text)
  );
}

/**
 * Deterministically analyze job quality hazards and always provide human-readable reasons.
 */
export function analyzeJobQualityFlags({
  description = '',
  postedDate = null,
  salaryRangeText = '',
  repostCount = 1,
  now = new Date(),
}) {
  const flags = [];
  const cleanText = String(description || '').trim();
  const nowDate = new Date(now);
  const currentYear = nowDate.getUTCFullYear();

  // 1. Stale posting (>60 days)
  if (postedDate) {
    const posted = new Date(postedDate);
    if (!Number.isNaN(posted.getTime())) {
      const ageDays = Math.floor((nowDate.getTime() - posted.getTime()) / (24 * 60 * 60 * 1000));
      if (ageDays > 60) {
        flags.push({
          code: 'stale_posting',
          severity: 'high',
          label: 'Likely ghost / stale job',
          reason: `Posting is ${ageDays} days old (older than 60 days; role may already be filled or forgotten).`,
        });
      }
    }
  }

  // 2. Repeated reposting
  if (repostCount >= 2) {
    flags.push({
      code: 'repeated_repost',
      severity: 'medium',
      label: 'Reposted listing',
      reason: `Seen ${repostCount} times with the same job description or URL, which can indicate an evergreen pipeline or ghost posting.`,
    });
  }

  // 3. Missing salary
  if (!String(salaryRangeText || '').trim() && !hasSalaryMention(cleanText)) {
    flags.push({
      code: 'missing_salary',
      severity: 'low',
      label: 'Missing salary',
      reason: 'No salary or compensation range is listed in the posting.',
    });
  }

  // 4. Vague or very short description
  const wordCount = cleanText ? cleanText.split(/\s+/).filter(Boolean).length : 0;
  if (cleanText.length < 220 || wordCount < 35) {
    flags.push({
      code: 'vague_description',
      severity: 'medium',
      label: 'Vague or very short description',
      reason: `Description only has ${wordCount} words (${cleanText.length} chars) and lacks concrete scope or technical details.`,
    });
  }

  // 5. Unrealistic requirements (years required exceeds technology age)
  for (const [tech, releaseYear] of Object.entries(TECH_RELEASE_YEARS)) {
    const techAge = currentYear - releaseYear;
    const escaped = tech.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const patterns = [
      new RegExp(`(\\d{1,2})\\s*\\+?\\s*(?:years?|yrs?)\\s+(?:of\\s+)?(?:experience\\s+(?:in|with)\\s+)?${escaped}\\b`, 'i'),
      new RegExp(`\\b${escaped}\\b[^.\\n]{0,30}?(\\d{1,2})\\s*\\+?\\s*(?:years?|yrs?)`, 'i'),
    ];

    for (const re of patterns) {
      const match = cleanText.match(re);
      if (match) {
        const requiredYears = Number(match[1]);
        if (requiredYears > techAge) {
          flags.push({
            code: 'unrealistic_requirements',
            severity: 'medium',
            label: 'Unrealistic requirement',
            reason: `Asks for ${requiredYears}+ years in ${tech}, which was released in ${releaseYear} (~${techAge} years ago).`,
          });
          break;
        }
      }
    }
  }

  return flags;
}
