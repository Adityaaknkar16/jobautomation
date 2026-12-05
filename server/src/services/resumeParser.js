import { createRequire } from 'node:module';
import path from 'node:path';
import mammoth from 'mammoth';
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
 * Validate magic bytes and extract plain text from an uploaded PDF or DOCX buffer.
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

  return { text: normalized, fileType };
}

const HEADING_PATTERNS = [
  { key: 'summary', regex: /^(summary|professional summary|profile|about me|objective)$/i },
  {
    key: 'skills',
    regex: /^(skills|technical skills|core competencies|technologies|tech stack)$/i,
  },
  {
    key: 'experience',
    regex:
      /^(experience|work experience|professional experience|employment|employment history|career history)$/i,
  },
  { key: 'projects', regex: /^(projects|key projects|selected projects|personal projects)$/i },
  { key: 'education', regex: /^(education|academic background|qualifications)$/i },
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

/**
 * Deterministically split resume text into standard sections and contact tokens.
 */
export function parseResumeSections(rawText) {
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
  const phoneMatch = text.match(/(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)?\d{3,5}[\s.-]?\d{4}/);
  const urlMatches = text.match(/https?:\/\/[^\s)>,]+/gi) || [];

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

  const skills = sections.skills
    ? sections.skills
        .split(/[\n,|•·;/]+/)
        .map((s) => s.replace(/^[\-*•\s]+/, '').trim())
        .filter((s) => s.length > 0 && s.length <= 50)
    : [];

  return {
    email: emailMatch ? emailMatch[0] : '',
    phone: phoneMatch ? phoneMatch[0].trim() : '',
    links: Array.from(new Set(urlMatches)),
    skills: Array.from(new Set(skills)),
    sections,
  };
}
