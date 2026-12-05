import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalizeJobUrl,
  computeCanonicalUrlHash,
  computeJdFingerprint,
  findDuplicateJobs,
} from '../src/services/duplicateDetector.js';
import { computeLineDiff } from '../src/services/postingSnapshot.js';
import { evaluateShouldIApply } from '../src/services/applyVerdict.js';
import { detectAnswerConflicts } from '../src/services/answerHistoryService.js';

describe('Phase 2 addendum core applying features', () => {
  it('canonicalizes URLs by stripping tracking params and detects duplicate jobs', () => {
    const urlA =
      'https://www.boards.greenhouse.io/acme/jobs/12345/?utm_source=linkedin&gh_src=abc&b=2&a=1';
    const urlB = 'https://boards.greenhouse.io/acme/jobs/12345?a=1&b=2&fbclid=xyz';
    assert.equal(canonicalizeJobUrl(urlA), canonicalizeJobUrl(urlB));
    assert.equal(computeCanonicalUrlHash(urlA), computeCanonicalUrlHash(urlB));

    const jdText =
      'We are looking for a Senior Full-Stack Engineer proficient in React, TypeScript, Node.js, Express, and MongoDB to build scalable web applications.';

    const existingJobs = [
      {
        _id: 'job-1',
        company: 'Acme Corp',
        title: 'Senior Full-Stack Engineer',
        status: 'Applied',
        link: urlA,
        canonicalUrlHash: computeCanonicalUrlHash(urlA),
        jdText,
        jdFingerprint: computeJdFingerprint(jdText),
        createdAt: '2026-12-01T00:00:00Z',
      },
    ];

    const dupByUrl = findDuplicateJobs({
      existingJobs,
      company: 'Acme',
      title: 'Software Engineer',
      link: urlB,
    });
    assert.equal(dupByUrl.length, 1);
    assert.ok(dupByUrl[0].reasons.includes('Same canonical job URL'));

    const dupByCompanyTitle = findDuplicateJobs({
      existingJobs,
      company: 'Acme',
      title: 'Senior Full Stack Engineer',
      link: 'https://other-site.com/role',
    });
    assert.equal(dupByCompanyTitle.length, 1);
    assert.ok(dupByCompanyTitle[0].reasons.some((r) => r.includes('Same company')));
  });

  it('computes clean line diffs between posting snapshots', () => {
    const diff = computeLineDiff('Line 1\nOld requirement\nLine 3', 'Line 1\nNew requirement\nLine 3');
    assert.equal(diff.addedCount, 1);
    assert.equal(diff.removedCount, 1);
    assert.ok(diff.lines.some((l) => l.type === 'removed' && l.line === 'Old requirement'));
    assert.ok(diff.lines.some((l) => l.type === 'added' && l.line === 'New requirement'));
  });

  it('evaluates deterministic Should I Apply verdict with dealbreakers and top 3 reasons', () => {
    const profile = {
      totalExperience: 4,
      skills: ['React', 'Node.js', 'TypeScript', 'MongoDB'],
      willingToRelocate: true,
    };
    const masterResumeText = 'React, Node.js, TypeScript, MongoDB, Express, Docker';

    const blocked = evaluateShouldIApply({
      job: { company: 'BadCorp', title: 'Engineer', jdText: 'Node.js' },
      profile,
      masterResumeText,
      dealbreakers: { excludedCompanies: ['BadCorp'] },
    });
    assert.equal(blocked.verdict, 'No');
    assert.equal(blocked.topReasons.length, 3);

    const good = evaluateShouldIApply({
      job: {
        company: 'GreatCorp',
        title: 'Full-Stack Engineer',
        location: 'Remote',
        salaryRangeText: '30 LPA',
        jdText: 'Seeking 3+ years experience in React, Node.js, TypeScript, MongoDB.',
      },
      profile,
      masterResumeText,
      dealbreakers: { minSalaryAnnual: 2500000, allowedLocations: ['Bengaluru'] },
    });
    assert.equal(good.verdict, 'Yes');
    assert.equal(good.topReasons.length, 3);
  });

  it('flags conflicting answers across Saved Q&A and Answer History', () => {
    const conflicts = detectAnswerConflicts({
      savedAnswers: [
        { keyword: 'notice period', aliases: [], answer: '30 days' },
        { keyword: 'expected ctc', aliases: [], answer: '32 LPA' },
      ],
      history: [
        {
          question: 'What is your notice period?',
          answer: '60 days',
          company: 'BetaCo',
          answeredAt: '2026-12-03T00:00:00Z',
        },
        {
          question: 'Expected salary?',
          answer: '32 LPA',
          company: 'GammaCo',
          answeredAt: '2026-12-04T00:00:00Z',
        },
      ],
    });

    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].conceptKey, 'notice_period');
    assert.equal(conflicts[0].values.length, 2);
  });
});
