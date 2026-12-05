import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectResumeFileType,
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
});
