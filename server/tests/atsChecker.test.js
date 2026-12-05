import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import { analyzeResumeForAts, buildAtsFixedResumeText } from '../src/services/atsChecker.js';

describe('ATS resume checker and fixer', () => {
  it('scores a clean single-column resume highly with an estimate disclaimer', () => {
    const cleanText = `Aarav Sharma
aarav@example.com | +91 98765 43210

SUMMARY
Backend engineer specializing in Node.js and MongoDB.

SKILLS
Node.js, Express, MongoDB, Docker, TypeScript

EXPERIENCE
Software Engineer, Acme (Jan 2022 - Present)
- Built REST APIs with Node.js and MongoDB.

EDUCATION
B.Tech Computer Science, NIT (May 2021)`;

    const report = analyzeResumeForAts({
      rawText: cleanText,
      jdText: 'Looking for Node.js, MongoDB, and Docker skills.',
    });

    assert.match(report.scoreLabel, /Estimate/i);
    assert.ok(report.estimatedScore >= 90);
    assert.equal(report.problems.length, 0);
  });

  it('detects DOCX XML hazards (tables, multi-columns, text boxes, images, header contact, unusual fonts) and text issues', () => {
    const zip = new AdmZip();
    zip.addFile(
      'word/document.xml',
      Buffer.from(
        `<w:document>
          <w:body>
            <w:p><w:r><w:rPr><w:rFonts w:ascii="Comic Sans MS"/></w:rPr><w:t>Hello</w:t></w:r></w:p>
            <w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>
            <w:txbxContent><w:p/></w:txbxContent>
            <w:drawing/>
            <w:sectPr><w:cols w:num="2"/></w:sectPr>
          </w:body>
        </w:document>`,
        'utf8'
      )
    );
    zip.addFile(
      'word/header1.xml',
      Buffer.from('<w:hdr><w:p><w:r><w:t>contact@example.com</w:t></w:r></w:p></w:hdr>', 'utf8')
    );

    const messyText = `Jane Doe
Summary
Worked 05/2021 to 2023-06 on Python.`;

    const report = analyzeResumeForAts({
      rawText: messyText,
      buffer: zip.toBuffer(),
      fileType: 'docx',
      jdText: 'Requires Kubernetes and GraphQL.',
    });

    const ids = new Set(report.problems.map((p) => p.id));
    assert.ok(ids.has('tables'));
    assert.ok(ids.has('multiple_columns'));
    assert.ok(ids.has('text_boxes'));
    assert.ok(ids.has('images'));
    assert.ok(ids.has('header_footer_info'));
    assert.ok(ids.has('unusual_fonts'));
    assert.ok(ids.has('missing_standard_headings'));
    assert.ok(ids.has('inconsistent_dates'));
    assert.ok(ids.has('missing_contact_details'));
    assert.ok(ids.has('keyword_gaps'));
    assert.ok(report.problems.every((p) => Boolean(p.fix)));
  });

  it('normalizes headings and inconsistent dates without changing factual content', () => {
    const raw = `Aarav
Employment History
Engineer (05/2021 - 2023-11)
Tech Stack
Node.js    React    MongoDB`;

    const fixed = buildAtsFixedResumeText(raw);
    assert.ok(fixed.includes('EXPERIENCE'));
    assert.ok(fixed.includes('SKILLS'));
    assert.ok(fixed.includes('May 2021'));
    assert.ok(fixed.includes('Nov 2023'));
  });
});
