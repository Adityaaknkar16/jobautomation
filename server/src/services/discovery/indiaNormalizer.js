/**
 * India-specific job field normalization:
 * - City aliases -> canonical city + Indian state + Mumbai region + PAN India / Multiple locations flags
 * - Salary strings (LPA, ₹ per annum, k/month, CTC, Not disclosed) -> structured INR without guessing
 * - Experience strings + fresherFriendly flag
 * - Work mode (WFH / WFO / Hybrid / Remote India) & relocation detection
 * - Notice period preference hints
 * - Hindi / Marathi UTF-8 preservation + normalized English title mapping
 * - UTC date parsing with IST (UTC+05:30) relative date anchor
 */

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export const INDIA_CITY_REGISTRY = new Map([
  ['bengaluru', { city: 'Bengaluru', state: 'Karnataka', country: 'IN', metroRegion: 'Bengaluru' }],
  ['bangalore', { city: 'Bengaluru', state: 'Karnataka', country: 'IN', metroRegion: 'Bengaluru' }],
  ['blr', { city: 'Bengaluru', state: 'Karnataka', country: 'IN', metroRegion: 'Bengaluru' }],
  ['gurugram', { city: 'Gurugram', state: 'Haryana', country: 'IN', metroRegion: 'Delhi NCR' }],
  ['gurgaon', { city: 'Gurugram', state: 'Haryana', country: 'IN', metroRegion: 'Delhi NCR' }],
  ['pune', { city: 'Pune', state: 'Maharashtra', country: 'IN', metroRegion: 'Pune' }],
  ['poona', { city: 'Pune', state: 'Maharashtra', country: 'IN', metroRegion: 'Pune' }],
  ['mumbai', { city: 'Mumbai', state: 'Maharashtra', country: 'IN', metroRegion: 'Mumbai Region' }],
  ['bombay', { city: 'Mumbai', state: 'Maharashtra', country: 'IN', metroRegion: 'Mumbai Region' }],
  ['navi mumbai', { city: 'Mumbai Region', state: 'Maharashtra', country: 'IN', metroRegion: 'Mumbai Region' }],
  ['thane', { city: 'Mumbai Region', state: 'Maharashtra', country: 'IN', metroRegion: 'Mumbai Region' }],
  ['mumbai region', { city: 'Mumbai Region', state: 'Maharashtra', country: 'IN', metroRegion: 'Mumbai Region' }],
  ['hyderabad', { city: 'Hyderabad', state: 'Telangana', country: 'IN', metroRegion: 'Hyderabad' }],
  ['hyd', { city: 'Hyderabad', state: 'Telangana', country: 'IN', metroRegion: 'Hyderabad' }],
  ['chennai', { city: 'Chennai', state: 'Tamil Nadu', country: 'IN', metroRegion: 'Chennai' }],
  ['madras', { city: 'Chennai', state: 'Tamil Nadu', country: 'IN', metroRegion: 'Chennai' }],
  ['kolkata', { city: 'Kolkata', state: 'West Bengal', country: 'IN', metroRegion: 'Kolkata' }],
  ['calcutta', { city: 'Kolkata', state: 'West Bengal', country: 'IN', metroRegion: 'Kolkata' }],
  ['ahmedabad', { city: 'Ahmedabad', state: 'Gujarat', country: 'IN', metroRegion: 'Ahmedabad' }],
  ['noida', { city: 'Noida', state: 'Uttar Pradesh', country: 'IN', metroRegion: 'Delhi NCR' }],
  ['greater noida', { city: 'Greater Noida', state: 'Uttar Pradesh', country: 'IN', metroRegion: 'Delhi NCR' }],
  ['new delhi', { city: 'New Delhi', state: 'Delhi', country: 'IN', metroRegion: 'Delhi NCR' }],
  ['delhi', { city: 'Delhi', state: 'Delhi', country: 'IN', metroRegion: 'Delhi NCR' }],
  ['delhi ncr', { city: 'Delhi NCR', state: 'Delhi', country: 'IN', metroRegion: 'Delhi NCR' }],
  ['satara', { city: 'Satara', state: 'Maharashtra', country: 'IN', metroRegion: 'Satara' }],
  ['kolhapur', { city: 'Kolhapur', state: 'Maharashtra', country: 'IN', metroRegion: 'Kolhapur' }],
  ['nashik', { city: 'Nashik', state: 'Maharashtra', country: 'IN', metroRegion: 'Nashik' }],
  ['nagpur', { city: 'Nagpur', state: 'Maharashtra', country: 'IN', metroRegion: 'Nagpur' }],
  ['jaipur', { city: 'Jaipur', state: 'Rajasthan', country: 'IN', metroRegion: 'Jaipur' }],
  ['indore', { city: 'Indore', state: 'Madhya Pradesh', country: 'IN', metroRegion: 'Indore' }],
  ['kochi', { city: 'Kochi', state: 'Kerala', country: 'IN', metroRegion: 'Kochi' }],
  ['cochin', { city: 'Kochi', state: 'Kerala', country: 'IN', metroRegion: 'Kochi' }],
  ['thiruvananthapuram', { city: 'Thiruvananthapuram', state: 'Kerala', country: 'IN', metroRegion: 'Thiruvananthapuram' }],
  ['trivandrum', { city: 'Thiruvananthapuram', state: 'Kerala', country: 'IN', metroRegion: 'Thiruvananthapuram' }],
  ['chandigarh', { city: 'Chandigarh', state: 'Chandigarh', country: 'IN', metroRegion: 'Chandigarh' }],
  ['coimbatore', { city: 'Coimbatore', state: 'Tamil Nadu', country: 'IN', metroRegion: 'Coimbatore' }],
  ['surat', { city: 'Surat', state: 'Gujarat', country: 'IN', metroRegion: 'Surat' }],
  ['vadodara', { city: 'Vadodara', state: 'Gujarat', country: 'IN', metroRegion: 'Vadodara' }],
  ['bhubaneswar', { city: 'Bhubaneswar', state: 'Odisha', country: 'IN', metroRegion: 'Bhubaneswar' }],
]);

const INDIAN_STATES_LIST = [
  'Maharashtra',
  'Karnataka',
  'Telangana',
  'Tamil Nadu',
  'Haryana',
  'Uttar Pradesh',
  'Delhi',
  'West Bengal',
  'Gujarat',
  'Rajasthan',
  'Madhya Pradesh',
  'Kerala',
  'Odisha',
  'Punjab',
  'Bihar',
  'Assam',
  'Chandigarh',
  'Goa',
];

export function normalizeIndianLocation(locationText = '', fallbackText = '') {
  const combined = `${locationText || ''} ${fallbackText || ''}`.trim();
  const panIndia = /\b(?:pan[\s-]?india|across\s+india|anywhere\s+in\s+india)\b/i.test(combined);
  const multipleLocations = /\bmultiple\s+locations?\b/i.test(combined);

  const foundEntries = [];
  const seenKey = new Set();

  // Extract cities ordered by appearance in locationText first, then fallbackText
  const scanSource = `${locationText || ''}\n${fallbackText ? fallbackText.slice(0, 800) : ''}`;
  for (const [alias, meta] of INDIA_CITY_REGISTRY.entries()) {
    const rx = new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}\\b`, 'i');
    if (rx.test(scanSource)) {
      const k = `${meta.city}:${meta.state}`;
      if (!seenKey.has(k)) {
        seenKey.add(k);
        foundEntries.push({
          city: meta.city,
          state: meta.state,
          country: 'IN',
          metroRegion: meta.metroRegion,
          remote: /\b(?:remote|wfh|work\s+from\s+home)\b/i.test(combined),
        });
      }
    }
  }

  const states = new Set(foundEntries.map((e) => e.state).filter(Boolean));
  for (const st of INDIAN_STATES_LIST) {
    const rx = new RegExp(`\\b${st}\\b`, 'i');
    if (rx.test(scanSource)) states.add(st);
  }

  return {
    locations: foundEntries,
    cities: Array.from(new Set(foundEntries.map((e) => e.city))),
    states: Array.from(states),
    metroRegion: foundEntries.find((e) => e.metroRegion)?.metroRegion || '',
    country: foundEntries.length > 0 || panIndia || /\bindia\b/i.test(combined) ? 'IN' : '',
    panIndia,
    multipleLocations,
  };
}

/**
 * Parse Indian & global salary strings cleanly without ever guessing missing numbers.
 * Examples: "6-10 LPA", "₹8,00,000 per annum", "50k/month", "CTC 12L", "Not disclosed"
 */
export function parseIndianSalary({
  salaryText = '',
  salaryMin = null,
  salaryMax = null,
  currency = null,
  salaryPeriod = null,
} = {}) {
  const normalizeNum = (n) => {
    if (n === null || n === undefined || n === '') return null;
    const num = Number(n);
    return Number.isFinite(num) && num >= 0 ? num : null;
  };

  let minVal = normalizeNum(salaryMin);
  let maxVal = normalizeNum(salaryMax);
  let cur = currency ? String(currency).trim().toUpperCase() : null;
  let period = ['year', 'month', 'hour'].includes(salaryPeriod) ? salaryPeriod : null;
  const rawText = String(salaryText || '').trim();

  if (minVal === null && maxVal === null && rawText) {
    if (/\b(?:not\s+disclosed|confidential|undisclosed|as\s+per\s+(?:company|industry)|best\s+in\s+industry|n\/a|na)\b/i.test(rawText)) {
      return {
        salaryMin: null,
        salaryMax: null,
        currency: null,
        salaryPeriod: null,
        rawText,
      };
    }

    if (/₹|\bINR\b|\bRs\.?\b|\bLPA\b|\blakhs?\b|\blacs?\b|\bCTC\b/i.test(rawText)) {
      cur = cur || 'INR';
    } else if (/\$|\bUSD\b/i.test(rawText)) {
      cur = cur || 'USD';
    } else if (/€|\bEUR\b/i.test(rawText)) {
      cur = cur || 'EUR';
    } else if (/£|\bGBP\b/i.test(rawText)) {
      cur = cur || 'GBP';
    }

    if (/\/\s*h(?:ou)?r\b|\bper\s+hour\b|\bhourly\b/i.test(rawText)) period = 'hour';
    else if (/\/\s*mo(?:nth)?\b|\bper\s+month\b|\bmonthly\b|\bp\.?m\.?\b/i.test(rawText)) period = 'month';
    else if (/\/\s*y(?:ea)?r\b|\bper\s+annum\b|\bp\.?a\.?\b|\bannual(?:ly)?\b|\bLPA\b|\bCTC\b/i.test(rawText)) {
      period = 'year';
    }

    // 1. Lakh / LPA / "CTC 12L" / "6-10 LPA" / "6L - 10L"
    const lakhMatch = rawText.match(
      /(?:CTC\s*[-:]?\s*)?(?:₹|INR|Rs\.?\s*)?(\d+(?:\.\d+)?)\s*(?:L|LPA|Lakhs?|Lacs?)?\s*(?:[-–to]+\s*(?:₹|INR|Rs\.?\s*)?(\d+(?:\.\d+)?))?\s*(?:LPA|Lakhs?(?:\s*p\.?a\.?)?|Lacs?(?:\s*p\.?a\.?)?|L(?=\b|\s|$))/i
    );
    if (lakhMatch && (/\bLPA\b|\blakhs?\b|\blacs?\b|\bCTC\b|\d\s*L\b/i.test(rawText))) {
      minVal = Math.round(Number(lakhMatch[1]) * 100_000);
      maxVal = lakhMatch[2] ? Math.round(Number(lakhMatch[2]) * 100_000) : minVal;
      cur = 'INR';
      period = 'year';
    } else {
      // 2. "k/month" or "50k - 80k" (e.g. "50k/month", "$120k - $150k")
      const kMatch = rawText.match(
        /(?:₹|\$|€|£|INR|USD|EUR|GBP|Rs\.?)?\s*(\d{1,4}(?:\.\d+)?)\s*k\s*(?:[-–to]+\s*(?:₹|\$|€|£|INR|USD|EUR|GBP|Rs\.?)?\s*(\d{1,4}(?:\.\d+)?)\s*k)?/i
      );
      if (kMatch) {
        minVal = Math.round(Number(kMatch[1]) * 1000);
        maxVal = kMatch[2] ? Math.round(Number(kMatch[2]) * 1000) : minVal;
        if (!cur) cur = period === 'month' ? 'INR' : 'INR';
        period = period || 'year';
      } else {
        // 3. Explicit comma/raw numbers: "₹8,00,000 per annum", "50,000 per month"
        const numMatches = (rawText.replace(/,/g, '').match(/\b\d{4,9}\b/g) || [])
          .map(Number)
          .filter((n) => Number.isFinite(n) && n >= 1000);
        if (numMatches.length >= 2) {
          minVal = Math.min(numMatches[0], numMatches[1]);
          maxVal = Math.max(numMatches[0], numMatches[1]);
        } else if (numMatches.length === 1) {
          minVal = numMatches[0];
          maxVal = numMatches[0];
        }
      }
    }
  }

  if (minVal !== null && maxVal !== null && minVal > maxVal) {
    const tmp = minVal;
    minVal = maxVal;
    maxVal = tmp;
  }

  return {
    salaryMin: minVal,
    salaryMax: maxVal,
    currency: minVal !== null || maxVal !== null ? cur || null : null,
    salaryPeriod: minVal !== null || maxVal !== null ? period || 'year' : null,
    rawText,
  };
}

/**
 * Parse Indian & general experience ranges + fresherFriendly flag.
 */
export function parseIndianExperience(text = '') {
  const str = String(text || '');
  const rangeMatch = str.match(/(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/i);
  if (rangeMatch) {
    const a = Math.min(Number(rangeMatch[1]), Number(rangeMatch[2]));
    const b = Math.max(Number(rangeMatch[1]), Number(rangeMatch[2]));
    return {
      experienceMin: a,
      experienceMax: b,
      fresherFriendly: a === 0 || (a <= 1 && b <= 2),
    };
  }

  const plusMatch = str.match(
    /(?:minimum|at\s+least|min\.?)?\s*(\d{1,2})\s*\+\s*(?:years?|yrs?)\s*(?:of\s+)?(?:experience|exp)?/i
  );
  if (plusMatch) {
    const min = Number(plusMatch[1]);
    return {
      experienceMin: min,
      experienceMax: null,
      fresherFriendly: min === 0,
    };
  }

  const singleYearsMatch = str.match(/(?:minimum|at\s+least|min\.?)?\s*(\d{1,2})\s*(?:years?|yrs?)\s+(?:of\s+)?(?:experience|exp)/i);
  if (singleYearsMatch) {
    const min = Number(singleYearsMatch[1]);
    return {
      experienceMin: min,
      experienceMax: null,
      fresherFriendly: min <= 1,
    };
  }

  if (/\b(freshers?|entry[\s-]?level|new\s+grad|graduate\s+trainee|trainee|intern(?:ship)?|0\s*(?:yrs?|years?))\b/i.test(str)) {
    return {
      experienceMin: 0,
      experienceMax: 1,
      fresherFriendly: true,
    };
  }

  return { experienceMin: null, experienceMax: null, fresherFriendly: false };
}

export function parseNoticePreference(text = '') {
  const str = String(text || '');
  const immediate = str.match(/\b(immediate\s+joiners?(?:\s*preferred)?|join\s+immediately|immediate\s+to\s+\d{1,2}\s+days?)\b/i);
  if (immediate) return immediate[1].trim();
  const maxDays = str.match(/\b(?:notice\s+period\s*[:\-]?\s*)?((?:up\s*to|max(?:imum)?\s*)?\d{1,2}\s*days?(?:\s*max)?)\b/i);
  if (maxDays) return maxDays[1].trim();
  if (/\bserving\s+notice\b/i.test(str)) return 'Serving notice period';
  return '';
}

export function detectWorkModeAndRelocation(text = '', rawRemoteType = 'unknown') {
  const str = String(text || '');
  let remoteType = ['onsite', 'hybrid', 'remote', 'unknown'].includes(rawRemoteType)
    ? rawRemoteType
    : 'unknown';

  if (/\b(hybrid|remote\/onsite|flexible\s+in[\s-]?office)\b/i.test(str)) {
    remoteType = 'hybrid';
  } else if (/\b(remote\s*\(?\s*india\s*\)?|wfh|work\s+from\s+home|remote)\b/i.test(str)) {
    remoteType = 'remote';
  } else if (/\b(wfo|work\s+from\s+office|on[\s-]?site|onsite|in[\s-]?office)\b/i.test(str)) {
    remoteType = 'onsite';
  }

  const relocationRequired =
    /\b(?:relocation\s+(?:required|mandatory|needed)|must\s+relocate|willing\s+to\s+relocate)\b/i.test(
      str
    );

  return { remoteType, relocationRequired };
}

/**
 * Parse absolute or relative dates anchored to IST (UTC+05:30), returning a UTC Date object.
 */
export function parseIstRelativeDate(rawInput, now = new Date()) {
  if (!rawInput) return null;
  if (rawInput instanceof Date) {
    return Number.isNaN(rawInput.getTime()) ? null : new Date(rawInput.toISOString());
  }
  const str = String(rawInput).trim();
  if (!str) return null;

  const refNow = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const lower = str.toLowerCase();

  if (/\b(just\s+now|few\s+minutes?\s+ago|posted\s+today|today)\b/i.test(lower)) {
    return new Date(refNow.toISOString());
  }

  const minsMatch = lower.match(/(\d+)\s*\+?\s*(?:min|minute)s?\s+ago\b/);
  if (minsMatch) {
    return new Date(refNow.getTime() - Number(minsMatch[1]) * 60_000);
  }

  const hrsMatch = lower.match(/(\d+)\s*\+?\s*(?:hr|hour)s?\s+ago\b/);
  if (hrsMatch) {
    return new Date(refNow.getTime() - Number(hrsMatch[1]) * 3600_000);
  }

  const istStartOfDayUtc = (daysAgo) => {
    const istWallMs = refNow.getTime() + IST_OFFSET_MS;
    const istDate = new Date(istWallMs);
    const istMidnightMs =
      Date.UTC(istDate.getUTCFullYear(), istDate.getUTCMonth(), istDate.getUTCDate() - daysAgo) -
      IST_OFFSET_MS;
    return new Date(istMidnightMs);
  };

  if (/\byesterday\b/.test(lower)) {
    return istStartOfDayUtc(1);
  }

  const daysMatch = lower.match(/(\d+)\s*\+?\s*days?\s+ago\b/);
  if (daysMatch) {
    return istStartOfDayUtc(Number(daysMatch[1]));
  }

  const weeksMatch = lower.match(/(\d+)\s*\+?\s*weeks?\s+ago\b/);
  if (weeksMatch) {
    return istStartOfDayUtc(Number(weeksMatch[1]) * 7);
  }

  const monthsMatch = lower.match(/(\d+)\s*\+?\s*months?\s+ago\b/);
  if (monthsMatch) {
    return istStartOfDayUtc(Number(monthsMatch[1]) * 30);
  }

  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? null : new Date(parsed.toISOString());
}

const DEVANAGARI_ROLE_MAP = [
  [/सॉफ़्टवेयर|सॉफ्टवेयर/gu, 'software'],
  [/इंजीनियर|अभियंता/gu, 'engineer'],
  [/डेवलपर/gu, 'developer'],
  [/प्रोग्रामर/gu, 'programmer'],
  [/इंटर्नशिप|प्रशिक्षु/gu, 'internship'],
  [/नोकरी|भर्ती|पद/gu, 'job'],
  [/बेंगलुरु|बंगलौर/gu, 'bengaluru'],
  [/पुणे/gu, 'pune'],
  [/मुंबई/gu, 'mumbai'],
  [/हैदराबाद/gu, 'hyderabad'],
  [/दिल्ली/gu, 'delhi'],
];

/**
 * Preserve Hindi / Marathi Devanagari UTF-8 cleanly while generating a normalized English companion title.
 */
export function normalizeMultilingualTitle(rawTitle = '') {
  const originalTitle = String(rawTitle || '').trim();
  const containsIndicScript = /[\u0900-\u097F]/.test(originalTitle);
  if (!containsIndicScript) {
    return {
      originalTitle,
      englishTitle: originalTitle,
      containsIndicScript: false,
    };
  }

  let mapped = originalTitle;
  for (const [rx, replacement] of DEVANAGARI_ROLE_MAP) {
    mapped = mapped.replace(rx, ` ${replacement} `);
  }
  const englishTitle = mapped.replace(/\s+/g, ' ').trim();
  return {
    originalTitle,
    englishTitle,
    containsIndicScript: true,
  };
}
