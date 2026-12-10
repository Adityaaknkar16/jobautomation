import { parseIndianExperience, parseIndianSalary } from './indiaNormalizer.js';

export const STANDING_SCAM_NOTE = 'A genuine employer never charges a fee for a job.';

const FEE_SCAM_REGEX =
  /\b(?:registration|training|security|refundable|deposit|laptop|kit|onboarding|processing|interview|verification|documentation)\s+(?:fee|fees|charges?|deposit)\b|\bpay\s+(?:rs\.?|₹|inr)?\s*\d{3,6}\s*(?:before|for|towards)\s+(?:joining|training|laptop|registration|kit|id\s*card)/i;

const WHATSAPP_TELEGRAM_ONLY_REGEX =
  /\b(?:whatsapp\s+(?:only|on|us|now|me|at)|contact\s+(?:only\s+)?(?:via|on)\s+(?:whatsapp|telegram)|ping\s+(?:me\s+)?on\s+whatsapp|chat\.whatsapp\.com|t\.me\/[a-z0-9_]+)/i;

const FREE_EMAIL_DOMAIN_REGEX =
  /[a-z0-9._%+-]+@(?:gmail\.com|yahoo\.com|yahoo\.co\.in|hotmail\.com|outlook\.com|rediffmail\.com|ymail\.com)\b/i;

const LARGE_EMPLOYER_CLAIMS_REGEX =
  /\b(tcs|tata\s+consultancy|infosys|wipro|hcl|cognizant|accenture|capgemini|ibm|amazon|google|microsoft|flipkart|hdfc|icici|sbi|reliance|jio|deloitte|pwc|ey|kpmg|mnc|psu|ltd|pvt\.?\s*ltd)\b/i;

const WFH_TYPE_EARN_REGEX =
  /\b(?:work\s+from\s+home[,\s]+type\s+and\s+earn|type\s+and\s+earn|typing\s+job\s+daily\s+payout|copy[\s-]?paste\s+(?:job|work|earn)|form[\s-]?filling\s+job|earn\s+(?:rs\.?|₹)?\s*\d[\d,]*\s*(?:per\s+day|daily|weekly)\s+from\s+home|no\s+interview\s+direct\s+joining\s+earn)\b/i;

const KNOWN_COMPANY_DOMAINS = [
  { nameRx: /\binfosys\b/i, allowedDomains: ['infosys.com'] },
  { nameRx: /\btcs\b|\btata\s+consultancy/i, allowedDomains: ['tcs.com'] },
  { nameRx: /\bwipro\b/i, allowedDomains: ['wipro.com'] },
  { nameRx: /\bamazon\b/i, allowedDomains: ['amazon.com', 'amazon.jobs', 'amazon.in'] },
  { nameRx: /\bgoogle\b/i, allowedDomains: ['google.com', 'careers.google.com', 'abc.xyz'] },
  { nameRx: /\bmicrosoft\b/i, allowedDomains: ['microsoft.com', 'careers.microsoft.com'] },
  { nameRx: /\bflipkart\b/i, allowedDomains: ['flipkart.com', 'flipkartcareers.com'] },
  { nameRx: /\bhdfc\b/i, allowedDomains: ['hdfcbank.com', 'hdfc.com'] },
  { nameRx: /\bsbi\b|\bstate\s+bank\s+of\s+india\b/i, allowedDomains: ['sbi.co.in'] },
];

const TRUSTED_ATS_AND_AGGREGATOR_HOSTS = [
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'workable.com',
  'smartrecruiters.com',
  'recruitee.com',
  'teamtailor.com',
  'personio.com',
  'personio.de',
  'adzuna.in',
  'adzuna.com',
  'jooble.org',
  'themuse.com',
  'arbeitnow.com',
  'remotive.com',
  'remoteok.com',
  'weworkremotely.com',
  'ycombinator.com',
];

function isTrustedRelayHost(hostname = '') {
  const clean = String(hostname || '').toLowerCase().replace(/^www\./, '');
  if (!clean) return false;
  return TRUSTED_ATS_AND_AGGREGATOR_HOSTS.some((d) => clean === d || clean.endsWith(`.${d}`));
}

/**
 * Detect Indian job scam patterns and suspicious quality red flags.
 * Flagged jobs are hidden by default in UI/Inbox while allowing explicit unhiding & user reporting.
 */
export function detectScamSignals(job = {}) {
  const title = String(job.title || '').trim();
  const company = String(job.company || '').trim();
  const applyUrl = String(job.applyUrl || job.link || '').trim();
  const desc = String(job.descriptionText || job.description || '').trim();
  const blob = `${title}\n${company}\n${job.salaryRangeText || ''}\n${desc}`;

  const reasons = [];
  let riskScore = 0;

  // 1. Asks for registration, training, security, or laptop fee
  if (FEE_SCAM_REGEX.test(blob)) {
    reasons.push('Asks for registration, training, security, or laptop fee');
    riskScore += 0.55;
  }

  // 2. Contact only through WhatsApp or Telegram without a corporate/ATS apply portal
  let urlHost = '';
  try {
    urlHost = new URL(applyUrl).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    urlHost = '';
  }
  const isChatUrl = /wa\.me|chat\.whatsapp\.com|t\.me|telegram\.me/i.test(applyUrl);
  if (isChatUrl || (WHATSAPP_TELEGRAM_ONLY_REGEX.test(blob) && !isTrustedRelayHost(urlHost))) {
    reasons.push('Recruiter contact limited to WhatsApp or Telegram without verified corporate portal');
    riskScore += 0.35;
  }

  // 3. Free email domain (gmail/yahoo/outlook/rediff) claiming to be an established employer
  if (FREE_EMAIL_DOMAIN_REGEX.test(blob) && LARGE_EMPLOYER_CLAIMS_REGEX.test(`${company} ${title} ${desc.slice(0, 600)}`)) {
    reasons.push('Uses free webmail contact address (Gmail/Yahoo/Hotmail) while claiming large employer');
    riskScore += 0.35;
  }

  // 4. Work-from-home "type and earn" / form-filling / daily payout scheme
  if (WFH_TYPE_EARN_REGEX.test(blob)) {
    reasons.push('Shows "type and earn" / form-filling daily payout scam keywords');
    riskScore += 0.5;
  }

  // 5. Unrealistic salary for a fresher / entry-level role
  const exp = parseIndianExperience(`${title} ${desc.slice(0, 1200)}`);
  const sal = parseIndianSalary({
    salaryText: job.salaryRangeText || '',
    salaryMin: job.salaryMin ?? null,
    salaryMax: job.salaryMax ?? null,
    currency: job.currency ?? null,
    salaryPeriod: job.salaryPeriod ?? null,
  });
  const annualInr =
    sal.currency === 'INR'
      ? sal.salaryPeriod === 'month'
        ? (sal.salaryMax || sal.salaryMin || 0) * 12
        : sal.salaryMax || sal.salaryMin || 0
      : 0;
  if (
    exp.fresherFriendly &&
    ((annualInr >= 4_500_000) || (sal.currency === 'INR' && sal.salaryPeriod === 'month' && (sal.salaryMax || sal.salaryMin || 0) >= 400_000))
  ) {
    reasons.push('Unrealistic salary claimed for a fresher / entry-level role');
    riskScore += 0.35;
  }

  // 6. Copied famous company name with mismatched untrusted domain
  if (urlHost && !isTrustedRelayHost(urlHost)) {
    for (const brand of KNOWN_COMPANY_DOMAINS) {
      if (brand.nameRx.test(company)) {
        const matchesOfficial = brand.allowedDomains.some(
          (d) => urlHost === d || urlHost.endsWith(`.${d}`)
        );
        if (!matchesOfficial) {
          reasons.push(`Company name claims "${company}" but apply link goes to mismatched domain "${urlHost}"`);
          riskScore += 0.45;
          break;
        }
      }
    }
  }

  const clampedScore = Math.min(1, Number(riskScore.toFixed(2)));
  return {
    isFlagged: reasons.length > 0,
    riskScore: clampedScore,
    reasons,
    standingNote: STANDING_SCAM_NOTE,
  };
}
