import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import {
  detectResumeFileType,
  extractHyperlinksFromResumeBuffer,
  extractProfileFromResume,
  extractTextFromResumeBuffer,
  normalizeResumeText,
  parseResumeSections,
  runOptionalAntivirusScan,
  verifyResumeMagicBytes,
} from '../src/services/resumeParser.js';

describe('resumeParser with magic-byte enforcement', () => {
  it('normalizes CRLF, trailing spaces, null bytes, and excessive blank lines', () => {
    const dirty = 'John Doe  \r\n\u0000\r\n\r\n\r\nSoftware Engineer\t \r\n';
    assert.equal(normalizeResumeText(dirty), 'John Doe\n\nSoftware Engineer');
  });

  it('allows ONLY PDF and DOCX extensions/MIME types', () => {
    assert.equal(detectResumeFileType('resume.pdf', 'application/pdf'), 'pdf');
    assert.equal(
      detectResumeFileType(
        'cv.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      ),
      'docx'
    );
    assert.equal(detectResumeFileType('notes.txt', 'text/plain'), null);
    assert.equal(detectResumeFileType('legacy.doc', 'application/msword'), null);
    assert.equal(detectResumeFileType('malware.exe', 'application/octet-stream'), null);
  });

  it('verifies PDF and DOCX magic bytes and rejects spoofed files', async () => {
    const validPdfHeader = Buffer.from('%PDF-1.7\n1 0 obj', 'utf8');
    const validDocxHeader = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);
    const spoofedPdf = Buffer.from('MZ\x90\x00This is an exe disguised as pdf', 'utf8');

    assert.equal(verifyResumeMagicBytes(validPdfHeader, 'pdf'), true);
    assert.equal(verifyResumeMagicBytes(validDocxHeader, 'docx'), true);
    assert.equal(verifyResumeMagicBytes(spoofedPdf, 'pdf'), false);

    await assert.rejects(
      () =>
        extractTextFromResumeBuffer({
          buffer: spoofedPdf,
          originalName: 'resume.pdf',
          mimeType: 'application/pdf',
        }),
      (err) => err.code === 'INVALID_MAGIC_BYTES'
    );
  });

  it('invokes optional antivirus scanner hook and rejects flagged buffers', async () => {
    const sample = Buffer.from('%PDF-1.4 safe content');
    const ok = await runOptionalAntivirusScan(sample, async () => ({ clean: true }));
    assert.equal(ok.clean, true);

    await assert.rejects(
      () => runOptionalAntivirusScan(sample, async () => ({ clean: false })),
      (err) => err.code === 'ANTIVIRUS_REJECTED'
    );
  });

  it('parses contact tokens, skills, and sections without inventing data', () => {
    const sample = `
Jane Developer
jane.dev@example.com | +1 (415) 555-0199
https://github.com/janedev https://linkedin.com/in/janedev

Summary
Full-stack engineer focused on TypeScript and Node.js.

Skills
React, Node.js, MongoDB, Express, TypeScript

Experience
Senior Engineer at Acme (2022 - Present)
- Built REST APIs with Express and Mongoose.

Education
B.S. Computer Science, State University (2019)
`;

    const parsed = parseResumeSections(sample);
    assert.equal(parsed.email, 'jane.dev@example.com');
    assert.match(parsed.phone, /415.*555.*0199/);
    assert.deepEqual(parsed.links, [
      'https://github.com/janedev',
      'https://linkedin.com/in/janedev',
    ]);
    assert.deepEqual(parsed.skills, ['React', 'Node.js', 'MongoDB', 'Express', 'TypeScript']);
    assert.match(parsed.sections.experience, /Senior Engineer at Acme/);
    assert.match(parsed.sections.education, /State University/);
    assert.equal(parsed.sections.certifications, '');
  });

  it('extracts full candidate profile, fresher status, categorized skills, and embedded PDF/DOCX hyperlinks', async () => {
    const fresherResumeText = `
ALEX VERMA
Software Developer | Full Stack (MERN) & Java
Pune, Maharashtra, India (Open to Relocate) | +91-9876543210 | alex.verma@example.com | LinkedIn | GitHub

PROFESSIONAL SUMMARY
Software Developer (2026 B.E. IT Graduate) with 7+ months of internship experience building web applications.

TECHNICAL SKILLS
● Languages & Core CS: Java (Data Structures & Algorithms, OOP), JavaScript (ES6+), TypeScript, SQL
● Backend & APIs: Node.js, Express.js, Python (FastAPI), REST APIs

EXPERIENCE
Software Developer Intern (Full Stack) — Anethix Labs   Oct 2026 – Present
● Built backend REST API endpoints with Node.js and Express.js.

EDUCATION
Sample Institute of Technology — B.E., Information Technology   Jun 2026
Pune, Maharashtra | CGPA: 8.2 / 10.0
`;

    const extracted = extractProfileFromResume({
      rawText: fresherResumeText,
      hyperlinks: [
        'https://linkedin.com/in/alexverma',
        'https://github.com/alexverma',
        'https://alexverma.dev',
      ],
    });

    assert.equal(extracted.name, 'Alex Verma');
    assert.equal(extracted.email, 'alex.verma@example.com');
    assert.equal(extracted.phone, '+91-9876543210');
    assert.equal(extracted.city, 'Pune');
    assert.equal(extracted.state, 'Maharashtra');
    assert.equal(extracted.country, 'India');
    assert.equal(extracted.linkedin, 'https://linkedin.com/in/alexverma');
    assert.equal(extracted.github, 'https://github.com/alexverma');
    assert.equal(extracted.portfolio, 'https://alexverma.dev');
    assert.equal(extracted.currentCompany, 'Anethix Labs');
    assert.equal(extracted.currentTitle, 'Software Developer Intern (Full Stack)');
    assert.equal(extracted.totalExperience, 0);
    assert.equal(extracted.isFresher, true);
    assert.equal(extracted.noticePeriod, 'Immediate');
    assert.equal(extracted.willingToRelocate, true);
    assert.equal(extracted.graduationYear, 2026);
    assert.match(extracted.education, /Information Technology/);
    assert.match(extracted.college, /Sample Institute of Technology/);
    assert.ok(extracted.skills.includes('Java'));
    assert.ok(extracted.skills.includes('TypeScript'));
    assert.ok(extracted.skills.includes('Node.js'));
    assert.ok(extracted.skills.includes('FastAPI'));

    // Verify embedded PDF link annotation extraction
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage([400, 400]);
    const linkAnnot = pdfDoc.context.obj({
      Type: PDFName.of('Annot'),
      Subtype: PDFName.of('Link'),
      Rect: [50, 350, 150, 370],
      A: {
        Type: PDFName.of('Action'),
        S: PDFName.of('URI'),
        URI: PDFString.of('https://linkedin.com/in/pdf-link-user'),
      },
    });
    const linkRef = pdfDoc.context.register(linkAnnot);
    page.node.set(PDFName.of('Annots'), pdfDoc.context.obj([linkRef]));
    const pdfBuf = Buffer.from(await pdfDoc.save());
    const pdfLinks = await extractHyperlinksFromResumeBuffer(pdfBuf, 'pdf');
    assert.ok(pdfLinks.includes('https://linkedin.com/in/pdf-link-user'));

    // Verify embedded DOCX relationship hyperlink extraction
    const docxZip = new AdmZip();
    docxZip.addFile(
      'word/_rels/document.xml.rels',
      Buffer.from(
        '<Relationships><Relationship Id="rId1" Target="https://github.com/docx-link-user" /></Relationships>',
        'utf8'
      )
    );
    const docxLinks = await extractHyperlinksFromResumeBuffer(docxZip.toBuffer(), 'docx');
    assert.ok(docxLinks.includes('https://github.com/docx-link-user'));
  });
});
