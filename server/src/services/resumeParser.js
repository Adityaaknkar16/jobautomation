import { createRequire } from 'node:module';
import path from 'node:path';
import AdmZip from 'adm-zip';
import mammoth from 'mammoth';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { ApiError } from '../utils/apiError.js';

const require = createRequire(import.meta.url);
const pdfParse = require('pdf-parse/lib/pdf-parse.js');

const PDF_MIME_TYPES = new Set(['application/pdf', 'application/x-pdf']);
const DOCX_MIME_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/octet-stream',
]);

// Magic byte signatures
const PDF_MAGIC = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // PK\x03\x04 (OOXML DOCX)

const CANONICAL_SKILLS = [
  'Java',
  'JavaScript',
  'TypeScript',
  'Python',
  'C++',
  'C#',
  'Go',
  'Rust',
  'SQL',
  'HTML5',
  'CSS3',
  'React.js',
  'Next.js',
  'React Native',
  'Redux Toolkit',
  'Vue.js',
  'Angular',
  'Tailwind CSS',
  'Vite',
  'Node.js',
  'Express.js',
  'FastAPI',
  'Django',
  'Flask',
  'Spring Boot',
  'REST APIs',
  'GraphQL',
  'Microservices',
  'Socket.io',
  'WebRTC',
  'JWT',
  'OAuth',
  'MongoDB',
  'MySQL',
  'PostgreSQL',
  'Redis',
  'Qdrant',
  'Docker',
  'Kubernetes',
  'AWS',
  'Microsoft Azure',
  'GCP',
  'Vercel',
  'Git',
  'GitHub',
  'Postman',
  'Linux',
  'CI/CD',
  'GitHub Actions',
  'Jest',
  'Vitest',
  'Playwright',
  'PyTorch',
  'TensorFlow',
  'Pandas',
  'NumPy',
  'Agile/Scrum',
];

const KNOWN_COUNTRIES = new Set([
  'india',
  'united states',
  'usa',
  'u.s.a.',
  'uk',
  'united kingdom',
  'canada',
  'germany',
  'singapore',
  'australia',
  'netherlands',
  'ireland',
  'france',
  'uae',
  'united arab emirates',
]);

const INDIAN_STATES = new Set([
  'andhra pradesh',
  'arunachal pradesh',
  'assam',
  'bihar',
  'chhattisgarh',
  'goa',
  'gujarat',
  'haryana',
  'himachal pradesh',
  'jharkhand',
  'karnataka',
  'kerala',
  'madhya pradesh',
  'maharashtra',
  'manipur',
  'meghalaya',
  'mizoram',
  'nagaland',
  'odisha',
  'punjab',
  'rajasthan',
  'sikkim',
  'tamil nadu',
  'telangana',
  'tripura',
  'uttar pradesh',
  'uttarakhand',
  'west bengal',
  'delhi',
  'new delhi',
  'chandigarh',
  'puducherry',
]);

/**
 * Extract embedded URI hyperlinks from PDF link annotations or DOCX relationship XML.
 */
export async function extractHyperlinksFromResumeBuffer(buffer, fileType) {
  const urls = new Set();
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return [];

  if (fileType === 'pdf') {
    try {
      const pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
      for (const page of pdfDoc.getPages()) {
        const annots = page.node.Annots();
        if (!(annots instanceof PDFArray)) continue;
        for (let i = 0; i < annots.size(); i += 1) {
          const annot = pdfDoc.context.lookupMaybe(annots.get(i), PDFDict);
          if (!annot) continue;
          const action = annot.lookupMaybe(PDFName.of('A'), PDFDict);
          if (!action) continue;
          const uriObj = action.lookup(PDFName.of('URI'));
          let uri = '';
          if (uriObj instanceof PDFString || uriObj instanceof PDFHexString) {
            uri = uriObj.decodeText();
          } else if (uriObj && typeof uriObj.asString === 'function') {
            uri = uriObj.asString();
          }
          if (/^https?:\/\//i.test(uri)) {
            urls.add(uri.trim());
          }
        }
      }
    } catch {
      // Malformed/custom PDF annotations should not abort resume text parsing
    }
  } else if (fileType === 'docx') {
    try {
      const zip = new AdmZip(buffer);
      const rels = zip.getEntry('word/_rels/document.xml.rels');
      if (rels) {
        const xml = rels.getData().toString('utf8');
        const matches = xml.matchAll(/Target="(https?:\/\/[^"]+)"/gi);
        for (const m of matches) {
          urls.add(m[1].trim());
        }
      }
    } catch {
      // Ignore DOCX relationship read errors gracefully
    }
  }

  return Array.from(urls);
}

/**
 * Normalize extracted resume text without altering factual content.
 */
export function normalizeResumeText(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  return rawText
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Allow ONLY PDF and DOCX resume uploads based on extension and MIME type.
 */
export function detectResumeFileType(originalName = '', mimeType = '') {
  const ext = path.extname(originalName).toLowerCase();
  const mime = mimeType.toLowerCase();

  if (ext === '.pdf' && (PDF_MIME_TYPES.has(mime) || mime === '')) {
    return 'pdf';
  }
  if (ext === '.docx' && (DOCX_MIME_TYPES.has(mime) || mime === '')) {
    return 'docx';
  }
  return null;
}

/**
 * Verify file magic bytes match the declared file type (PDF or DOCX).
 */
export function verifyResumeMagicBytes(buffer, fileType) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) return false;
  if (fileType === 'pdf') {
    return buffer.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC);
  }
  if (fileType === 'docx') {
    return buffer.subarray(0, ZIP_MAGIC.length).equals(ZIP_MAGIC);
  }
  return false;
}

/**
 * Optional antivirus scan hook (scans via custom scanner callback if configured).
 */
export async function runOptionalAntivirusScan(buffer, scannerFn = null) {
  if (typeof scannerFn === 'function') {
    const result = await scannerFn(buffer);
    if (!result?.clean) {
      throw ApiError.badRequest(
        'Uploaded file failed security scanning.',
        undefined,
        'ANTIVIRUS_REJECTED'
      );
    }
  }
  return { clean: true, skipped: typeof scannerFn !== 'function' };
}

/**
 * Validate magic bytes and extract plain text + embedded hyperlinks from PDF or DOCX buffer.
 */
export async function extractTextFromResumeBuffer({
  buffer,
  originalName,
  mimeType,
  antivirusScanner = null,
}) {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw ApiError.badRequest('Uploaded resume file is empty.', undefined, 'EMPTY_FILE');
  }

  const fileType = detectResumeFileType(originalName, mimeType);
  if (!fileType) {
    throw ApiError.badRequest(
      'Unsupported file type. Only PDF and DOCX resumes are allowed.',
      undefined,
      'UNSUPPORTED_FILE_TYPE'
    );
  }

  if (!verifyResumeMagicBytes(buffer, fileType)) {
    throw ApiError.badRequest(
      `File contents do not match valid ${fileType.toUpperCase()} magic bytes.`,
      undefined,
      'INVALID_MAGIC_BYTES'
    );
  }

  await runOptionalAntivirusScan(buffer, antivirusScanner);

  let extracted = '';
  try {
    if (fileType === 'pdf') {
      const result = await pdfParse(buffer);
      extracted = result?.text || '';
    } else {
      const result = await mammoth.extractRawText({ buffer });
      extracted = result?.value || '';
    }
  } catch (err) {
    throw ApiError.badRequest(
      `Failed to parse ${fileType.toUpperCase()} resume: ${err.message}`,
      undefined,
      'RESUME_PARSE_FAILED'
    );
  }

  const normalized = normalizeResumeText(extracted);
  if (!normalized) {
    throw ApiError.badRequest(
      'No readable text could be extracted from this file. If it is a scanned PDF image, please paste your resume text manually.',
      undefined,
      'NO_TEXT_EXTRACTED'
    );
  }

  const hyperlinks = await extractHyperlinksFromResumeBuffer(buffer, fileType);
  return { text: normalized, fileType, hyperlinks };
}

const HEADING_PATTERNS = [
  { key: 'summary', regex: /^(summary|professional summary|profile|about me|career objective|objective)$/i },
  {
    key: 'skills',
    regex: /^(skills|technical skills|core competencies|technologies|tech stack|skills\s*(?:&|and)\s*tools|technical skills\s*(?:&|and)\s*tools)$/i,
  },
  {
    key: 'experience',
    regex:
      /^(experience|work experience|professional experience|employment|employment history|career history|internships?|experience\s*(?:&|and)\s*internships?)$/i,
  },
  { key: 'projects', regex: /^(projects|key projects|selected projects|personal projects|academic projects)$/i },
  { key: 'education', regex: /^(education|academic background|qualifications|academic qualifications)$/i },
  {
    key: 'certifications',
    regex: /^(certifications|certificates|licenses|awards|achievements)$/i,
  },
];

function matchHeading(line) {
  const cleaned = line.replace(/[:\-–—_]+$/g, '').trim();
  if (!cleaned || cleaned.length > 50) return null;
  for (const { key, regex } of HEADING_PATTERNS) {
    if (regex.test(cleaned)) return key;
  }
  return null;
}

function splitSkillText(rawSkillsBlock = '') {
  if (!rawSkillsBlock) return [];
  const results = [];
  for (const rawLine of rawSkillsBlock.split('\n')) {
    const line = rawLine
      .replace(/^[●•\-*]+\s*/, '')
      .replace(/^[^:]{1,45}:\s*/, '')
      .trim();
    if (!line) continue;

    // Split on commas / bullets / semicolons / slashes outside parentheses
    let current = '';
    let depth = 0;
    for (const ch of line) {
      if (ch === '(') depth += 1;
      if (ch === ')' && depth > 0) depth -= 1;
      if (depth === 0 && (ch === ',' || ch === ';' || ch === '|' || ch === '•' || ch === '·')) {
        if (current.trim()) results.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) results.push(current.trim());
  }

  return results
    .map((token) =>
      token
        .replace(/^[●•\-*\s]+/, '')
        .replace(/\s*\([^)]{10,}\)/g, '')
        .replace(/\((?:ES6\+|React\s*\d+|Vector Database)\)/gi, '')
        .replace(/[.\s]+$/, '')
        .trim()
    )
    .filter((token) => token.length > 0 && token.length <= 42);
}

/**
 * Deterministically split resume text into standard sections and contact tokens.
 */
export function parseResumeSections(rawText, { hyperlinks = [] } = {}) {
  const text = normalizeResumeText(rawText);
  if (!text) {
    return {
      email: '',
      phone: '',
      links: [],
      skills: [],
      sections: {
        header: '',
        summary: '',
        skills: '',
        experience: '',
        projects: '',
        education: '',
        certifications: '',
      },
    };
  }

  const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);

  let phone = '';
  const phoneCandidates = text.match(/(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?){1,3}\d{4,10}/g) || [];
  for (const candidate of phoneCandidates) {
    const digitsOnly = candidate.replace(/\D/g, '');
    if (digitsOnly.length >= 10 && digitsOnly.length <= 15 && !/\b(?:19|20)\d{2}\b/.test(candidate.trim())) {
      phone = candidate.trim();
      break;
    }
  }

  const rawUrls = [
    ...(text.match(/https?:\/\/[^\s)>,]+/gi) || []),
    ...(text.match(/(?<![:/\w])(?:www\.)?(?:linkedin\.com\/in\/|github\.com\/)[a-zA-Z0-9._-]+/gi) || []).map(
      (u) => `https://${u.replace(/^www\./i, '')}`
    ),
    ...(Array.isArray(hyperlinks) ? hyperlinks : []),
  ]
    .map((u) => String(u || '').replace(/[.,;)]+$/, '').trim())
    .filter((u) => {
      try {
        const parsedUrl = new URL(u);
        return parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';
      } catch {
        return false;
      }
    });

  const buckets = {
    header: [],
    summary: [],
    skills: [],
    experience: [],
    projects: [],
    education: [],
    certifications: [],
  };

  let currentSection = 'header';
  for (const line of text.split('\n')) {
    const heading = matchHeading(line);
    if (heading) {
      currentSection = heading;
      continue;
    }
    buckets[currentSection].push(line);
  }

  const sections = {};
  for (const [key, lines] of Object.entries(buckets)) {
    sections[key] = lines.join('\n').trim();
  }

  const skills = splitSkillText(sections.skills);

  return {
    email: emailMatch ? emailMatch[0].toLowerCase() : '',
    phone,
    links: Array.from(new Set(rawUrls)),
    skills: Array.from(new Set(skills)),
    sections,
  };
}

function toTitleCaseIfAllCaps(text = '') {
  const trimmed = String(text || '').trim();
  if (!trimmed) return '';
  if (trimmed === trimmed.toUpperCase() && /[A-Z]/.test(trimmed)) {
    return trimmed
      .toLowerCase()
      .replace(/\b[a-z]/g, (c) => c.toUpperCase());
  }
  return trimmed;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsSkillTerm(haystackLower, termLower) {
  if (/[^a-z0-9]/.test(termLower)) {
    return haystackLower.includes(termLower);
  }
  return new RegExp(`\\b${escapeRegex(termLower)}\\b`, 'i').test(haystackLower);
}

function extractLocationPartsFromHeader(headerText = '') {
  const result = { city: '', state: '', country: '', pin: '' };
  const chunks = headerText
    .split(/[\n|]+/)
    .map((c) => c.trim())
    .filter(Boolean);

  for (const chunk of chunks) {
    if (chunk.includes('@') || /^https?:\/\//i.test(chunk)) continue;
    const pinMatch = chunk.match(/\b([1-9]\d{5})\b/);
    if (pinMatch && !result.pin) {
      result.pin = pinMatch[1];
    }

    const cleanedChunk = chunk
      .replace(/\([^)]*\)/g, '')
      .replace(/\b[1-9]\d{5}\b/, '')
      .trim();
    if (!cleanedChunk.includes(',')) continue;

    const parts = cleanedChunk
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 0 || parts.length > 4) continue;

    const lastLower = parts[parts.length - 1].toLowerCase();
    const isKnownGeo =
      KNOWN_COUNTRIES.has(lastLower) ||
      parts.some((p) => INDIAN_STATES.has(p.toLowerCase()));

    if (!isKnownGeo && parts.length < 3) continue;

    if (KNOWN_COUNTRIES.has(lastLower)) {
      result.country = parts.pop();
    }
    if (parts.length > 0 && INDIAN_STATES.has(parts[parts.length - 1].toLowerCase())) {
      result.state = parts.pop();
    } else if (parts.length >= 2) {
      result.state = parts.pop();
    }
    if (parts.length > 0 && !INDIAN_STATES.has(parts[parts.length - 1].toLowerCase())) {
      result.city = parts.pop();
    }
    break;
  }

  return result;
}

function parseExperienceSummary({ expText = '', summaryText = '', headerText = '', graduationYear = null }) {
  const combined = `${headerText}\n${summaryText}\n${expText}`.trim();
  const expLines = expText
    .split('\n')
    .map((l) => l.replace(/^[●•\-*]+\s*/, '').trim())
    .filter(Boolean);

  let currentTitle = '';
  let currentCompany = '';

  for (const line of expLines) {
    if (/^[●•]/.test(line) || line.length > 130) continue;
    const withoutDates = line
      .replace(
        /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(?:\d{1,2},?\s+)?(?:19|20)\d{2}\s*[–—-]\s*(?:Present|Current|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(?:\d{1,2},?\s+)?(?:19|20)\d{2})\b/gi,
        ''
      )
      .replace(/\b(?:19|20)\d{2}\s*[–—-]\s*(?:Present|Current|(?:19|20)\d{2})\b/gi, '')
      .trim();

    const sepMatch = withoutDates.match(/^(.+?)\s+(?:—|–|-|at|\|)\s+(.+)$/i);
    if (sepMatch) {
      currentTitle = sepMatch[1].trim();
      currentCompany = sepMatch[2].trim();
      break;
    }
  }

  if (!currentTitle) {
    const headerLines = headerText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (headerLines[1] && !headerLines[1].includes('@') && headerLines[1].length <= 120) {
      const firstSegment = headerLines[1].split('|')[0]?.trim() || '';
      if (firstSegment && firstSegment.length <= 70) {
        currentTitle = firstSegment;
      }
    }
  }

  const hasFresherKeyword =
    /\b(?:fresher|new\s+grad|graduate|entry[\s-]?level|final[\s-]?year|seeking\s+(?:entry|full[\s-]?time|sde|software))\b/i.test(
      combined
    );
  const internMention = /\bintern(?:ship)?\b|\btrainee\b/i.test(combined);
  const roleLines = expLines.filter((l) => l.length <= 130 && /(?:—|–|\b(?:19|20)\d{2}\b|\bPresent\b)/i.test(l));
  const allRolesAreInternships =
    roleLines.length > 0 && roleLines.every((l) => /\bintern(?:ship)?\b|\btrainee\b|\bapprentice\b/i.test(l));

  const currentYear = new Date().getFullYear();
  const isRecentGrad = graduationYear != null && graduationYear >= currentYear - 1;

  let isFresher = false;
  let totalExperience = 0;

  if (allRolesAreInternships || roleLines.length === 0 || (hasFresherKeyword && isRecentGrad)) {
    isFresher = true;
    totalExperience = 0;
  } else {
    const explicitYears = combined.match(/\b(\d+(?:\.\d+)?)\+?\s*(?:years?|yrs?)\s+(?:of\s+)?experience\b/i);
    if (explicitYears) {
      totalExperience = Math.min(60, Number(explicitYears[1]) || 0);
      isFresher = totalExperience <= 1;
    } else if (internMention) {
      isFresher = true;
    }
  }

  return {
    currentTitle,
    currentCompany,
    totalExperience,
    isFresher,
    noticePeriod: isFresher ? 'Immediate' : '',
  };
}

function extractEducationDetails(educationText = '', summaryText = '') {
  const eduLines = educationText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const combined = `${educationText}\n${summaryText}`;

  let education = '';
  let college = '';
  let graduationYear = null;

  const yearMatches = combined.match(/\b(19\d{2}|20[0-3]\d)\b/g) || [];
  if (yearMatches.length > 0) {
    const years = yearMatches.map(Number).filter((y) => y >= 1950 && y <= 2040);
    if (years.length > 0) {
      graduationYear = Math.max(...years);
    }
  }

  const degreeRegex =
    /\b(B\.?Tech|M\.?Tech|B\.?E\.?|M\.?E\.?|B\.?Sc|M\.?Sc|BCA|MCA|MBA|Ph\.?D|Bachelor(?:'s)?(?:\s+of\s+[A-Za-z &]+)?|Master(?:'s)?(?:\s+of\s+[A-Za-z &]+)?)[^|\n]*/i;

  for (const line of eduLines) {
    if (!education) {
      const m = line.match(degreeRegex);
      if (m) {
        education = m[0]
          .replace(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(?:19|20)\d{2}\b.*$/i, '')
          .replace(/\b(?:19|20)\d{2}\b.*$/, '')
          .replace(/[—–\-|,\s]+$/, '')
          .trim();
      }
    }
    if (!college && /\b(?:University|Institute|Institutions|College|School|Academy|IIT|NIT|IIIT|BITS)\b/i.test(line)) {
      college = line
        .split(/\s+(?:—|–|\|)\s+/)[0]
        .replace(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(?:19|20)\d{2}\b.*$/i, '')
        .trim();
    }
  }

  return { education, college, graduationYear };
}

/**
 * Extract candidate profile fields deterministically from normalized resume text + hyperlinks.
 */
export function extractProfileFromResume({ rawText = '', hyperlinks = [] } = {}) {
  const text = normalizeResumeText(rawText);
  if (!text) return {};

  const parsed = parseResumeSections(text, { hyperlinks });
  const headerText = parsed.sections.header || '';
  const headerLines = headerText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  let name = '';
  for (const line of headerLines.slice(0, 3)) {
    if (
      line.includes('@') ||
      /\d{6,}/.test(line) ||
      /^https?:\/\//i.test(line) ||
      /^(resume|curriculum vitae|cv)$/i.test(line)
    ) {
      continue;
    }
    if (line.split('|').length > 2) continue;
    name = toTitleCaseIfAllCaps(line.slice(0, 120));
    break;
  }

  let linkedin = '';
  let github = '';
  let portfolio = '';

  const skipAsPortfolio = [
    'linkedin.com',
    'github.com',
    'leetcode.com',
    'hackerrank.com',
    'codechef.com',
    'codeforces.com',
    'udemy.com',
    'coursera.org',
    'kaggle.com',
  ];

  for (const url of parsed.links) {
    const lower = url.toLowerCase();
    if (!linkedin && lower.includes('linkedin.com/')) {
      linkedin = url;
    } else if (!github && lower.includes('github.com/')) {
      github = url;
    } else if (
      !portfolio &&
      !skipAsPortfolio.some((host) => lower.includes(host)) &&
      /^https?:\/\/[^/]+(?:\/[^/]*)?\/?$/i.test(url)
    ) {
      portfolio = url;
    }
  }

  if (!portfolio) {
    const fallbackSite = parsed.links.find((u) => {
      const lower = u.toLowerCase();
      return !skipAsPortfolio.some((host) => lower.includes(host));
    });
    if (fallbackSite) portfolio = fallbackSite;
  }

  const location = extractLocationPartsFromHeader(headerText);
  const willingToRelocate = /\b(?:open\s+to\s+relocate|willing\s+to\s+relocate|open\s+to\s+relocation)\b/i.test(
    text
  );

  const edu = extractEducationDetails(parsed.sections.education, parsed.sections.summary);
  const exp = parseExperienceSummary({
    expText: parsed.sections.experience,
    summaryText: parsed.sections.summary,
    headerText,
    graduationYear: edu.graduationYear,
  });

  // Combine parsed Skills section tokens + canonical tech terms matched in full resume
  const textLower = text.toLowerCase();
  const seenSkills = new Map();
  for (const s of parsed.skills) {
    seenSkills.set(s.toLowerCase(), s);
  }
  for (const canonical of CANONICAL_SKILLS) {
    if (containsSkillTerm(textLower, canonical.toLowerCase()) && !seenSkills.has(canonical.toLowerCase())) {
      seenSkills.set(canonical.toLowerCase(), canonical);
    }
  }

  const extracted = {
    ...(name ? { name } : {}),
    ...(parsed.email ? { email: parsed.email } : {}),
    ...(parsed.phone ? { phone: parsed.phone } : {}),
    ...(location.city ? { city: location.city } : {}),
    ...(location.state ? { state: location.state } : {}),
    ...(location.country ? { country: location.country } : {}),
    ...(location.pin ? { pin: location.pin } : {}),
    ...(linkedin ? { linkedin } : {}),
    ...(github ? { github } : {}),
    ...(portfolio ? { portfolio } : {}),
    ...(exp.currentCompany ? { currentCompany: exp.currentCompany } : {}),
    ...(exp.currentTitle ? { currentTitle: exp.currentTitle } : {}),
    totalExperience: exp.totalExperience,
    isFresher: exp.isFresher,
    ...(exp.noticePeriod ? { noticePeriod: exp.noticePeriod } : {}),
    ...(edu.education ? { education: edu.education } : {}),
    ...(edu.college ? { college: edu.college } : {}),
    ...(edu.graduationYear ? { graduationYear: edu.graduationYear } : {}),
    skills: Array.from(seenSkills.values()).slice(0, 60),
    ...(willingToRelocate ? { willingToRelocate: true } : {}),
  };

  return extracted;
}
