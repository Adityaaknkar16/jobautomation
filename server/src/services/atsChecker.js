import AdmZip from 'adm-zip';
import { compareResumeToJd } from './resumeTailor.js';
import { normalizeResumeText } from './resumeParser.js';

const ATS_SAFE_FONTS = new Set([
  'calibri',
  'arial',
  'helvetica',
  'georgia',
  'times new roman',
  'cambria',
  'garamond',
  'verdana',
  'tahoma',
  'trebuchet ms',
  'inter',
  'lato',
  'roboto',
  'segoe ui',
  'liberation sans',
]);

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function inspectDocxBuffer(buffer) {
  const findings = {
    hasTables: false,
    hasMultipleColumns: false,
    hasTextBoxes: false,
    hasImages: false,
    headerFooterHasContactInfo: false,
    unusualFonts: [],
  };

  try {
    const zip = new AdmZip(buffer);
    const entries = zip.getEntries();

    const docEntry = entries.find((e) => e.entryName === 'word/document.xml');
    if (docEntry) {
      const xml = docEntry.getData().toString('utf8');
      if (/<w:tbl\b/i.test(xml)) findings.hasTables = true;
      if (/<w:cols\b[^>]*w:num=["']([2-9]|\d{2,})["']/i.test(xml)) {
        findings.hasMultipleColumns = true;
      }
      if (/<w:txbxContent\b|<v:textbox\b/i.test(xml)) findings.hasTextBoxes = true;
      if (/<w:drawing\b|<pic:pic\b|<w:pict\b/i.test(xml)) findings.hasImages = true;

      const fontMatches = xml.matchAll(/w:(?:ascii|hAnsi|cs)=["']([^"']+)["']/gi);
      for (const m of fontMatches) {
        const font = m[1].trim();
        if (font && !ATS_SAFE_FONTS.has(font.toLowerCase()) && !font.startsWith('+')) {
          findings.unusualFonts.push(font);
        }
      }
    }

    const headerFooterEntries = entries.filter((e) =>
      /^word\/(?:header|footer)\d*\.xml$/i.test(e.entryName)
    );
    for (const hf of headerFooterEntries) {
      const xml = hf.getData().toString('utf8');
      const plain = xml.replace(/<[^>]+>/g, ' ');
      if (
        /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(plain) ||
        /\d{3}[\s.-]?\d{4}/.test(plain) ||
        /linkedin\.com|github\.com/i.test(plain)
      ) {
        findings.headerFooterHasContactInfo = true;
      }
    }
  } catch {
    // Ignore malformed zip structures gracefully; plain-text checks still run
  }

  findings.unusualFonts = Array.from(new Set(findings.unusualFonts));
  return findings;
}

function inspectPdfBuffer(buffer) {
  const raw = buffer.toString('latin1');
  return {
    hasImages: /\/Subtype\s*\/Image\b/.test(raw),
  };
}

/**
 * Analyze a resume (plain text + optional raw PDF/DOCX buffer) and optional JD
 * for ATS compatibility issues. Score is strictly labeled as an estimate.
 */
export function analyzeResumeForAts({
  rawText = '',
  buffer = null,
  fileType = null,
  jdText = '',
}) {
  const text = normalizeResumeText(rawText);
  const problems = [];

  let docInspect = {
    hasTables: false,
    hasMultipleColumns: false,
    hasTextBoxes: false,
    hasImages: false,
    headerFooterHasContactInfo: false,
    unusualFonts: [],
  };

  if (buffer && fileType === 'docx') {
    docInspect = inspectDocxBuffer(buffer);
  } else if (buffer && fileType === 'pdf') {
    const pdfInspect = inspectPdfBuffer(buffer);
    docInspect.hasImages = pdfInspect.hasImages;
  }

  const lines = text.split('\n');
  const pipeTableLines = lines.filter((l) => (l.match(/\|/g) || []).length >= 2 && /---|\S\s*\|\s*\S/.test(l));
  const multiColLines = lines.filter((l) => /\S+\s{4,}\S+\s{4,}\S+/.test(l));

  if (docInspect.hasTables || pipeTableLines.length >= 2) {
    problems.push({
      id: 'tables',
      severity: 'high',
      title: 'Tables detected',
      detail: 'Layout or content tables can scramble reading order in older ATS parsers.',
      fix: 'Convert tables into single-column bullet points and standard headings.',
    });
  }

  if (docInspect.hasMultipleColumns || multiColLines.length >= 3) {
    problems.push({
      id: 'multiple_columns',
      severity: 'high',
      title: 'Multiple columns detected',
      detail: 'Multi-column layouts frequently merge left and right text across lines.',
      fix: 'Use a strict single-column top-to-bottom layout.',
    });
  }

  if (docInspect.hasTextBoxes) {
    problems.push({
      id: 'text_boxes',
      severity: 'high',
      title: 'Text boxes detected',
      detail: 'Floating Word/DOCX text boxes are often skipped completely during parsing.',
      fix: 'Move all content out of text boxes into regular body paragraphs.',
    });
  }

  if (docInspect.hasImages) {
    problems.push({
      id: 'images',
      severity: 'medium',
      title: 'Embedded images or graphics detected',
      detail: 'Logos, skill bars, and profile photos add zero parseable text and bloat file size.',
      fix: 'Remove photos, icons, and skill rating graphics.',
    });
  }

  if (docInspect.headerFooterHasContactInfo) {
    problems.push({
      id: 'header_footer_info',
      severity: 'high',
      title: 'Contact info inside document header/footer',
      detail: 'Many ATS parsers ignore Word header and footer regions, losing your email or phone.',
      fix: 'Place your name, email, phone, and links in the main body top section.',
    });
  }

  if (docInspect.unusualFonts.length > 0) {
    problems.push({
      id: 'unusual_fonts',
      severity: 'low',
      title: `Non-standard font(s): ${docInspect.unusualFonts.slice(0, 3).join(', ')}`,
      detail: 'Custom or decorative fonts can trigger character-encoding garbling.',
      fix: 'Switch to standard fonts like Calibri, Arial, Helvetica, or Georgia.',
    });
  }

  // Standard headings check
  const missingHeadings = [];
  if (!/^(?:work\s+|professional\s+)?experience\b/im.test(text)) missingHeadings.push('Experience');
  if (!/^education\b/im.test(text)) missingHeadings.push('Education');
  if (!/^(?:technical\s+)?skills\b/im.test(text)) missingHeadings.push('Skills');

  if (missingHeadings.length > 0) {
    problems.push({
      id: 'missing_standard_headings',
      severity: 'medium',
      title: `Missing standard heading(s): ${missingHeadings.join(', ')}`,
      detail: 'ATS section classifiers look for exact headings like Experience, Skills, and Education.',
      fix: `Add clear standalone headings for: ${missingHeadings.join(', ')}.`,
    });
  }

  // Date consistency check
  const hasSlashDates = /\b(?:0?[1-9]|1[0-2])\/(?:19|20)\d{2}\b/.test(text);
  const hasIsoDates = /\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])\b/.test(text);
  const hasMonthWordDates =
    /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+(?:19|20)\d{2}\b/i.test(text);

  const dateStylesCount = [hasSlashDates, hasIsoDates, hasMonthWordDates].filter(Boolean).length;
  if (dateStylesCount > 1) {
    problems.push({
      id: 'inconsistent_dates',
      severity: 'medium',
      title: 'Inconsistent date formats',
      detail: 'Detected mixed date formats (e.g., MM/YYYY, YYYY-MM, and Month YYYY).',
      fix: 'Standardize all employment and education dates to "MMM YYYY" (e.g., Jan 2023).',
    });
  }

  // Contact details check
  const hasEmail = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(text);
  const hasPhone = /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)\d{3,5}[\s.-]?\d{4}/.test(text);
  if (!hasEmail || !hasPhone) {
    const missingContact = [!hasEmail ? 'email' : '', !hasPhone ? 'phone' : ''].filter(Boolean);
    problems.push({
      id: 'missing_contact_details',
      severity: 'high',
      title: `Missing contact detail(s): ${missingContact.join(', ')}`,
      detail: 'Recruiters and ATS profiles require email and phone in the top body section.',
      fix: 'Include your email address and phone number cleanly near the top of the resume.',
    });
  }

  // Keyword gaps vs JD
  let jdMatch = null;
  if (jdText && jdText.trim()) {
    jdMatch = compareResumeToJd({ resumeText: text, jdText });
    if (jdMatch.missingKeywords.length > 0) {
      problems.push({
        id: 'keyword_gaps',
        severity: jdMatch.matchScore < 50 ? 'medium' : 'low',
        title: `JD keyword gaps (${jdMatch.missingKeywords.length} missing)`,
        detail: `Missing from resume: ${jdMatch.missingKeywords.slice(0, 10).join(', ')}`,
        fix: 'Add only the missing keywords that genuinely reflect your real experience.',
      });
    }
  }

  // Score calculation (100 minus weighted deductions)
  let formattingScore = 30;
  let structureScore = 25;
  let contactScore = 15;
  let datesScore = 10;
  let keywordsScore = 20;

  for (const p of problems) {
    if (['tables', 'multiple_columns', 'text_boxes', 'images', 'header_footer_info', 'unusual_fonts'].includes(p.id)) {
      formattingScore -= p.severity === 'high' ? 8 : p.severity === 'medium' ? 5 : 2;
    } else if (p.id === 'missing_standard_headings') {
      structureScore -= missingHeadings.length * 7;
    } else if (p.id === 'missing_contact_details') {
      contactScore -= 10;
    } else if (p.id === 'inconsistent_dates') {
      datesScore -= 6;
    }
  }

  if (jdMatch) {
    keywordsScore = Math.round((jdMatch.matchScore / 100) * 20);
  }

  const clamp = (v, max) => Math.max(0, Math.min(max, v));
  const breakdown = {
    formatting: clamp(formattingScore, 30),
    structure: clamp(structureScore, 25),
    contact: clamp(contactScore, 15),
    dates: clamp(datesScore, 10),
    keywords: clamp(keywordsScore, 20),
  };

  const estimatedScore = Object.values(breakdown).reduce((sum, n) => sum + n, 0);

  return {
    estimatedScore,
    scoreLabel: 'Estimate — does not simulate any specific vendor ATS',
    breakdown,
    problems,
    jdMatch,
  };
}

/**
 * Deterministically normalize headings, dates, and multi-column spacing into an ATS-safe text layout
 * without changing or fabricating any factual content.
 */
export function buildAtsFixedResumeText(rawText = '') {
  let text = normalizeResumeText(rawText);

  // Normalize non-standard heading synonyms to standard ATS headings
  const headingAliases = [
    [/^(?:professional\s+profile|about\s+me|career\s+objective)$/gim, 'SUMMARY'],
    [/^(?:core\s+competencies|tech\s+stack|technologies)$/gim, 'SKILLS'],
    [/^(?:employment\s+history|career\s+history|work\s+history)$/gim, 'EXPERIENCE'],
    [/^(?:academic\s+background|qualifications)$/gim, 'EDUCATION'],
  ];
  for (const [regex, replacement] of headingAliases) {
    text = text.replace(regex, replacement);
  }

  // Standardize MM/YYYY -> MMM YYYY
  text = text.replace(/\b(0?[1-9]|1[0-2])\/((?:19|20)\d{2})\b/g, (_m, mm, yyyy) => {
    const idx = Number(mm) - 1;
    return `${MONTH_NAMES[idx]} ${yyyy}`;
  });

  // Standardize YYYY-MM -> MMM YYYY
  text = text.replace(/\b((?:19|20)\d{2})-(0[1-9]|1[0-2])\b/g, (_m, yyyy, mm) => {
    const idx = Number(mm) - 1;
    return `${MONTH_NAMES[idx]} ${yyyy}`;
  });

  // Flatten wide multi-column gaps into clean single-column separators
  text = text
    .split('\n')
    .map((line) => line.replace(/\s{4,}/g, ' | ').replace(/\t+/g, ' '))
    .join('\n');

  return normalizeResumeText(text);
}
