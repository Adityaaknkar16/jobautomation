/**
 * Controlled vocabularies and normalization helpers for skills, locations, titles, and currency/salary.
 */

export const SKILL_ALIASES = new Map([
  ['node', 'nodejs'],
  ['node.js', 'nodejs'],
  ['nodejs', 'nodejs'],
  ['react', 'react'],
  ['react.js', 'react'],
  ['reactjs', 'react'],
  ['next', 'nextjs'],
  ['next.js', 'nextjs'],
  ['nextjs', 'nextjs'],
  ['vue', 'vue'],
  ['vue.js', 'vue'],
  ['vuejs', 'vue'],
  ['angular', 'angular'],
  ['angularjs', 'angular'],
  ['ts', 'typescript'],
  ['typescript', 'typescript'],
  ['js', 'javascript'],
  ['javascript', 'javascript'],
  ['ecmascript', 'javascript'],
  ['py', 'python'],
  ['python3', 'python'],
  ['python', 'python'],
  ['golang', 'go'],
  ['go', 'go'],
  ['java', 'java'],
  ['jdk', 'java'],
  ['spring', 'spring boot'],
  ['springboot', 'spring boot'],
  ['spring-boot', 'spring boot'],
  ['spring boot', 'spring boot'],
  ['express', 'express'],
  ['expressjs', 'express'],
  ['express.js', 'express'],
  ['fastapi', 'fastapi'],
  ['django', 'django'],
  ['flask', 'flask'],
  ['postgres', 'postgresql'],
  ['postgresql', 'postgresql'],
  ['psql', 'postgresql'],
  ['mongo', 'mongodb'],
  ['mongodb', 'mongodb'],
  ['mysql', 'mysql'],
  ['redis', 'redis'],
  ['kafka', 'kafka'],
  ['rabbitmq', 'rabbitmq'],
  ['graphql', 'graphql'],
  ['rest', 'rest api'],
  ['restful', 'rest api'],
  ['rest api', 'rest api'],
  ['k8s', 'kubernetes'],
  ['kubernetes', 'kubernetes'],
  ['docker', 'docker'],
  ['aws', 'aws'],
  ['amazon web services', 'aws'],
  ['gcp', 'gcp'],
  ['google cloud', 'gcp'],
  ['azure', 'azure'],
  ['terraform', 'terraform'],
  ['tailwind', 'tailwindcss'],
  ['tailwind css', 'tailwindcss'],
  ['tailwindcss', 'tailwindcss'],
  ['c++', 'cpp'],
  ['cpp', 'cpp'],
  ['c#', 'csharp'],
  ['csharp', 'csharp'],
  ['.net', 'dotnet'],
  ['dotnet', 'dotnet'],
  ['ci/cd', 'cicd'],
  ['cicd', 'cicd'],
  ['git', 'git'],
  ['github actions', 'github actions'],
  ['linux', 'linux'],
  ['sql', 'sql'],
  ['nosql', 'nosql'],
  ['microservices', 'microservices'],
  ['llm', 'llm'],
  ['ai', 'ai'],
  ['machine learning', 'machine learning'],
  ['ml', 'machine learning'],
]);

export const CITY_ALIASES = new Map([
  ['bangalore', 'Bengaluru'],
  ['bengaluru', 'Bengaluru'],
  ['blr', 'Bengaluru'],
  ['bombay', 'Mumbai'],
  ['mumbai', 'Mumbai'],
  ['navi mumbai', 'Mumbai Region'],
  ['thane', 'Mumbai Region'],
  ['mumbai region', 'Mumbai Region'],
  ['gurgaon', 'Gurugram'],
  ['gurugram', 'Gurugram'],
  ['new delhi', 'New Delhi'],
  ['delhi', 'Delhi'],
  ['delhi ncr', 'Delhi NCR'],
  ['ncr', 'Delhi NCR'],
  ['noida', 'Noida'],
  ['pune', 'Pune'],
  ['poona', 'Pune'],
  ['hyderabad', 'Hyderabad'],
  ['hyd', 'Hyderabad'],
  ['chennai', 'Chennai'],
  ['madras', 'Chennai'],
  ['kolkata', 'Kolkata'],
  ['calcutta', 'Kolkata'],
  ['ahmedabad', 'Ahmedabad'],
  ['satara', 'Satara'],
  ['kolhapur', 'Kolhapur'],
  ['nashik', 'Nashik'],
  ['nagpur', 'Nagpur'],
  ['coimbatore', 'Coimbatore'],
  ['surat', 'Surat'],
  ['vadodara', 'Vadodara'],
  ['bhubaneswar', 'Bhubaneswar'],
  ['trivandrum', 'Thiruvananthapuram'],
  ['thiruvananthapuram', 'Thiruvananthapuram'],
  ['kochi', 'Kochi'],
  ['cochin', 'Kochi'],
  ['jaipur', 'Jaipur'],
  ['indore', 'Indore'],
  ['chandigarh', 'Chandigarh'],
  ['san francisco', 'San Francisco'],
  ['sf', 'San Francisco'],
  ['new york', 'New York'],
  ['nyc', 'New York'],
  ['seattle', 'Seattle'],
  ['austin', 'Austin'],
  ['london', 'London'],
  ['berlin', 'Berlin'],
  ['munich', 'Munich'],
  ['amsterdam', 'Amsterdam'],
  ['singapore', 'Singapore'],
  ['toronto', 'Toronto'],
  ['sydney', 'Sydney'],
]);

export const COUNTRY_TO_ISO2 = new Map([
  ['india', 'IN'],
  ['in', 'IN'],
  ['ind', 'IN'],
  ['united states', 'US'],
  ['united states of america', 'US'],
  ['usa', 'US'],
  ['u.s.', 'US'],
  ['u.s.a.', 'US'],
  ['us', 'US'],
  ['united kingdom', 'GB'],
  ['uk', 'GB'],
  ['gb', 'GB'],
  ['england', 'GB'],
  ['germany', 'DE'],
  ['deutschland', 'DE'],
  ['de', 'DE'],
  ['canada', 'CA'],
  ['ca', 'CA'],
  ['singapore', 'SG'],
  ['sg', 'SG'],
  ['australia', 'AU'],
  ['au', 'AU'],
  ['netherlands', 'NL'],
  ['nl', 'NL'],
  ['france', 'FR'],
  ['fr', 'FR'],
  ['ireland', 'IE'],
  ['ie', 'IE'],
  ['worldwide', 'WW'],
  ['global', 'WW'],
]);

const INDIAN_CITIES = new Set([
  'Bengaluru',
  'Mumbai',
  'Mumbai Region',
  'Gurugram',
  'New Delhi',
  'Delhi',
  'Delhi NCR',
  'Noida',
  'Pune',
  'Hyderabad',
  'Chennai',
  'Kolkata',
  'Ahmedabad',
  'Satara',
  'Kolhapur',
  'Nashik',
  'Nagpur',
  'Coimbatore',
  'Surat',
  'Vadodara',
  'Bhubaneswar',
  'Thiruvananthapuram',
  'Kochi',
  'Jaipur',
  'Indore',
  'Chandigarh',
]);

const CITY_STATE_LOOKUP = new Map([
  ['Bengaluru', { state: 'Karnataka', metroRegion: 'Bengaluru' }],
  ['Mumbai', { state: 'Maharashtra', metroRegion: 'Mumbai Region' }],
  ['Mumbai Region', { state: 'Maharashtra', metroRegion: 'Mumbai Region' }],
  ['Pune', { state: 'Maharashtra', metroRegion: 'Pune' }],
  ['Satara', { state: 'Maharashtra', metroRegion: 'Satara' }],
  ['Kolhapur', { state: 'Maharashtra', metroRegion: 'Kolhapur' }],
  ['Nashik', { state: 'Maharashtra', metroRegion: 'Nashik' }],
  ['Nagpur', { state: 'Maharashtra', metroRegion: 'Nagpur' }],
  ['Gurugram', { state: 'Haryana', metroRegion: 'Delhi NCR' }],
  ['New Delhi', { state: 'Delhi', metroRegion: 'Delhi NCR' }],
  ['Delhi', { state: 'Delhi', metroRegion: 'Delhi NCR' }],
  ['Delhi NCR', { state: 'Delhi', metroRegion: 'Delhi NCR' }],
  ['Noida', { state: 'Uttar Pradesh', metroRegion: 'Delhi NCR' }],
  ['Hyderabad', { state: 'Telangana', metroRegion: 'Hyderabad' }],
  ['Chennai', { state: 'Tamil Nadu', metroRegion: 'Chennai' }],
  ['Coimbatore', { state: 'Tamil Nadu', metroRegion: 'Coimbatore' }],
  ['Kolkata', { state: 'West Bengal', metroRegion: 'Kolkata' }],
  ['Ahmedabad', { state: 'Gujarat', metroRegion: 'Ahmedabad' }],
  ['Surat', { state: 'Gujarat', metroRegion: 'Surat' }],
  ['Vadodara', { state: 'Gujarat', metroRegion: 'Vadodara' }],
  ['Jaipur', { state: 'Rajasthan', metroRegion: 'Jaipur' }],
  ['Indore', { state: 'Madhya Pradesh', metroRegion: 'Indore' }],
  ['Kochi', { state: 'Kerala', metroRegion: 'Kochi' }],
  ['Thiruvananthapuram', { state: 'Kerala', metroRegion: 'Thiruvananthapuram' }],
  ['Bhubaneswar', { state: 'Odisha', metroRegion: 'Bhubaneswar' }],
  ['Chandigarh', { state: 'Chandigarh', metroRegion: 'Chandigarh' }],
]);

const US_CITIES = new Set(['San Francisco', 'New York', 'Seattle', 'Austin']);
const UK_CITIES = new Set(['London']);
const DE_CITIES = new Set(['Berlin', 'Munich']);

export const CURRENCY_CODES = new Set(['INR', 'USD', 'EUR', 'GBP', 'CAD', 'AUD', 'SGD', 'JPY', 'CHF']);

export function normalizeSkillToken(raw = '') {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (!cleaned) return '';
  return SKILL_ALIASES.get(cleaned) || cleaned;
}

export function normalizeSkillsList(rawList = []) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(rawList) ? rawList : []) {
    const norm = normalizeSkillToken(item);
    if (!norm || norm.length > 60) continue;
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

export function normalizeCityName(rawCity = '') {
  const trimmed = String(rawCity || '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!trimmed) return '';
  const alias = CITY_ALIASES.get(trimmed.toLowerCase());
  return alias || trimmed;
}

export function normalizeCountryIso2(rawCountry = '', cityName = '') {
  const trimmed = String(rawCountry || '').trim();
  if (trimmed) {
    const mapped = COUNTRY_TO_ISO2.get(trimmed.toLowerCase());
    if (mapped) return mapped;
    if (/^[a-zA-Z]{2}$/.test(trimmed)) return trimmed.toUpperCase();
  }
  if (cityName) {
    const c = normalizeCityName(cityName);
    if (INDIAN_CITIES.has(c)) return 'IN';
    if (US_CITIES.has(c)) return 'US';
    if (UK_CITIES.has(c)) return 'GB';
    if (DE_CITIES.has(c)) return 'DE';
    if (c === 'Singapore') return 'SG';
    if (c === 'Toronto') return 'CA';
    if (c === 'Amsterdam') return 'NL';
    if (c === 'Sydney') return 'AU';
  }
  return '';
}

export function normalizeCompanyNameKey(name = '') {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|limited|corp|corporation|pvt|private|technologies|tech|solutions|systems)\.?\b/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-');
}

export function parseStructuredLocations(rawLocations = [], rawLocationString = '', remoteType = 'unknown') {
  const entries = [];
  const rawList = Array.isArray(rawLocations) && rawLocations.length > 0
    ? rawLocations
    : rawLocationString
      ? String(rawLocationString)
          .split(/\s*[;|]\s*/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  for (const item of rawList) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const city = normalizeCityName(item.city || '');
      const state = String(item.state || '').trim();
      const country = normalizeCountryIso2(item.country || '', city);
      const remote = Boolean(item.remote || remoteType === 'remote');
      entries.push({ city, state, country, remote });
      continue;
    }

    const str = String(item || '').trim();
    if (!str) continue;
    const isRemoteItem = /\bremote\b/i.test(str) || remoteType === 'remote';
    const parts = str
      .replace(/\(remote\)/gi, '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);

    let city = '';
    let state = '';
    let country = '';

    if (parts.length === 1) {
      const iso = normalizeCountryIso2(parts[0]);
      if (iso) country = iso;
      else if (!/^remote$/i.test(parts[0])) {
        city = normalizeCityName(parts[0]);
        country = normalizeCountryIso2('', city);
      }
    } else if (parts.length === 2) {
      city = /^remote$/i.test(parts[0]) ? '' : normalizeCityName(parts[0]);
      const secondIso = normalizeCountryIso2(parts[1], city);
      if (secondIso && COUNTRY_TO_ISO2.has(parts[1].toLowerCase())) {
        country = secondIso;
      } else {
        state = parts[1];
        country = normalizeCountryIso2('', city);
      }
    } else if (parts.length >= 3) {
      city = /^remote$/i.test(parts[0]) ? '' : normalizeCityName(parts[0]);
      state = parts[1];
      country = normalizeCountryIso2(parts[parts.length - 1], city);
    }

    const meta = city ? CITY_STATE_LOOKUP.get(city) : null;
    entries.push({
      city,
      state: state || meta?.state || '',
      country,
      metroRegion: meta?.metroRegion || '',
      remote: isRemoteItem,
    });
  }

  return entries;
}
