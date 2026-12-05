import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  TextRun,
} from 'docx';
import { normalizeResumeText } from './resumeParser.js';

const STANDARD_HEADINGS = new Set([
  'SUMMARY',
  'PROFESSIONAL SUMMARY',
  'PROFILE',
  'SKILLS',
  'TECHNICAL SKILLS',
  'EXPERIENCE',
  'WORK EXPERIENCE',
  'PROFESSIONAL EXPERIENCE',
  'PROJECTS',
  'KEY PROJECTS',
  'EDUCATION',
  'CERTIFICATIONS',
  'ACHIEVEMENTS',
  'AWARDS',
]);

const TEMPLATE_PRESETS = {
  classic: {
    pdfFontSize: 10.5,
    pdfHeadingSize: 12,
    pdfLineHeight: 14,
    pdfMargin: 48,
    docxFont: 'Calibri',
    docxBodyHalfPts: 21,
    docxHeadingHalfPts: 24,
    accentHex: '1E293B',
  },
  'modern-clean': {
    pdfFontSize: 10.5,
    pdfHeadingSize: 12.5,
    pdfLineHeight: 14.5,
    pdfMargin: 48,
    docxFont: 'Arial',
    docxBodyHalfPts: 21,
    docxHeadingHalfPts: 25,
    accentHex: '312E81',
  },
  compact: {
    pdfFontSize: 9.5,
    pdfHeadingSize: 11,
    pdfLineHeight: 12.5,
    pdfMargin: 36,
    docxFont: 'Calibri',
    docxBodyHalfPts: 19,
    docxHeadingHalfPts: 22,
    accentHex: '0F172A',
  },
};

function isHeadingLine(line) {
  const cleaned = line.replace(/[:\-–—_]+$/g, '').trim().toUpperCase();
  return STANDARD_HEADINGS.has(cleaned);
}

/**
 * Replace non-WinAnsi Unicode characters so pdf-lib standard fonts never throw encoding errors.
 */
export function sanitizeForWinAnsi(str = '') {
  return String(str || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2022\u25CF\u25AA\u25E6]/g, '-')
    .replace(/\u2192/g, '->')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
}

function wrapText(text, font, fontSize, maxWidth) {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];
  const lines = [];
  let current = words[0];

  for (let i = 1; i < words.length; i += 1) {
    const candidate = `${current} ${words[i]}`;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);
  return lines;
}

/**
 * Generate a single-column, ATS-safe PDF buffer (no tables, no images, standard Helvetica font).
 */
export async function buildAtsSafePdf({
  rawText,
  templateStyle = 'classic',
}) {
  const preset = TEMPLATE_PRESETS[templateStyle] || TEMPLATE_PRESETS.classic;
  const text = sanitizeForWinAnsi(normalizeResumeText(rawText));

  const pdfDoc = await PDFDocument.create();
  const regularFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28; // A4
  const pageHeight = 841.89;
  const margin = preset.pdfMargin;
  const maxWidth = pageWidth - margin * 2;

  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;

  const ensureSpace = (neededHeight) => {
    if (y - neededHeight < margin) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      y = pageHeight - margin;
    }
  };

  const lines = text.split('\n');
  let seenFirstNonEmpty = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      y -= preset.pdfLineHeight * 0.5;
      continue;
    }

    if (!seenFirstNonEmpty) {
      seenFirstNonEmpty = true;
      const wrappedName = wrapText(trimmed, boldFont, 16, maxWidth);
      for (const line of wrappedName) {
        ensureSpace(22);
        page.drawText(line, {
          x: margin,
          y,
          size: 16,
          font: boldFont,
          color: rgb(0.08, 0.11, 0.18),
        });
        y -= 20;
      }
      continue;
    }

    if (isHeadingLine(trimmed)) {
      y -= 6;
      ensureSpace(preset.pdfLineHeight + 12);
      const headingText = trimmed.replace(/[:\-]+$/g, '').toUpperCase();
      page.drawText(headingText, {
        x: margin,
        y,
        size: preset.pdfHeadingSize,
        font: boldFont,
        color: rgb(0.12, 0.16, 0.25),
      });
      y -= 4;
      page.drawLine({
        start: { x: margin, y },
        end: { x: pageWidth - margin, y },
        thickness: 0.7,
        color: rgb(0.75, 0.78, 0.84),
      });
      y -= preset.pdfLineHeight;
      continue;
    }

    const isBullet = /^[-*]\s+/.test(trimmed);
    const indent = isBullet ? 12 : 0;
    const wrapped = wrapText(trimmed, regularFont, preset.pdfFontSize, maxWidth - indent);

    for (let idx = 0; idx < wrapped.length; idx += 1) {
      ensureSpace(preset.pdfLineHeight);
      page.drawText(wrapped[idx], {
        x: margin + indent,
        y,
        size: preset.pdfFontSize,
        font: regularFont,
        color: rgb(0.15, 0.18, 0.23),
      });
      y -= preset.pdfLineHeight;
    }
  }

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}

/**
 * Generate a single-column, ATS-safe DOCX buffer (no tables, no images, standard headings).
 */
export async function buildAtsSafeDocx({
  rawText,
  templateStyle = 'classic',
}) {
  const preset = TEMPLATE_PRESETS[templateStyle] || TEMPLATE_PRESETS.classic;
  const text = normalizeResumeText(rawText);
  const lines = text.split('\n');

  const paragraphs = [];
  let seenFirstNonEmpty = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }

    if (!seenFirstNonEmpty) {
      seenFirstNonEmpty = true;
      paragraphs.push(
        new Paragraph({
          spacing: { after: 80 },
          children: [
            new TextRun({
              text: trimmed,
              bold: true,
              size: 32,
              font: preset.docxFont,
              color: preset.accentHex,
            }),
          ],
        })
      );
      continue;
    }

    if (isHeadingLine(trimmed)) {
      paragraphs.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 180, after: 80 },
          border: {
            bottom: {
              style: BorderStyle.SINGLE,
              size: 6,
              color: 'CBD5E1',
            },
          },
          children: [
            new TextRun({
              text: trimmed.replace(/[:\-]+$/g, '').toUpperCase(),
              bold: true,
              size: preset.docxHeadingHalfPts,
              font: preset.docxFont,
              color: preset.accentHex,
            }),
          ],
        })
      );
      continue;
    }

    const isBullet = /^[-*•]\s+/.test(trimmed);
    const cleanLine = isBullet ? trimmed.replace(/^[-*•]\s+/, '') : trimmed;

    paragraphs.push(
      new Paragraph({
        spacing: { after: 60 },
        ...(isBullet ? { bullet: { level: 0 } } : {}),
        children: [
          new TextRun({
            text: cleanLine,
            size: preset.docxBodyHalfPts,
            font: preset.docxFont,
            color: '1E293B',
          }),
        ],
      })
    );
  }

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: 720,
              right: 720,
              bottom: 720,
              left: 720,
            },
          },
        },
        children: paragraphs,
      },
    ],
  });

  return Packer.toBuffer(doc);
}
