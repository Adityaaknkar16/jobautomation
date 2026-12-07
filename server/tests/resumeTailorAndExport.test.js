import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {
  DEFAULT_MODELS,
  callAiCompletion,
} from '../src/services/aiProvider.js';
import {
  compareResumeToJd,
  extractJdKeywords,
  suggestBestBaseVersion,
  tailorResumeWithAI,
} from '../src/services/resumeTailor.js';
import {
  buildAtsSafeDocx,
  buildAtsSafePdf,
  sanitizeForWinAnsi,
} from '../src/services/documentExport.js';
import { ApiKeySecret } from '../src/models/ApiKeySecret.js';
import { AISpendingConfig } from '../src/models/AISpendingConfig.js';
import { AIUsageLog } from '../src/models/AIUsageLog.js';
import { encryptField, generateDataKey } from '../src/utils/encryption.js';

function chain(result) {
  const obj = {
    lean: async () => result,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return obj;
}

describe('resume tailoring, base suggestion, privacy scrubbing, and ATS exports', () => {
  const originals = {};
  const userId = new mongoose.Types.ObjectId();
  const dek = generateDataKey();

  before(() => {
    originals.ApiKeyFind = ApiKeySecret.find;
    originals.ConfigFindOne = AISpendingConfig.findOne;
    originals.UsageFind = AIUsageLog.find;
    originals.UsageCreate = AIUsageLog.create;

    ApiKeySecret.find = () =>
      chain([
        {
          userId,
          provider: 'openrouter',
          apiKeyEncrypted: encryptField('test-provider-key-placeholder', dek),
          defaultModel: 'openai/gpt-4o-mini',
          isPreferred: true,
          revokedAt: null,
        },
      ]);
    AISpendingConfig.findOne = () =>
      chain({
        userId,
        monthlyCapUsd: 25,
        warningThresholdPercent: 80,
        perFeatureLimits: { tailor: 50 },
      });
    AIUsageLog.find = () => chain([]);
    AIUsageLog.create = async (doc) => ({ toObject: () => doc });
  });

  after(() => {
    ApiKeySecret.find = originals.ApiKeyFind;
    AISpendingConfig.findOne = originals.ConfigFindOne;
    AIUsageLog.find = originals.UsageFind;
    AIUsageLog.create = originals.UsageCreate;
  });

  it('extracts JD keywords and filters supportedMissingKeywords against master resume & profile only', () => {
    const jd = 'Looking for React, Node.js, MongoDB, Docker, Kubernetes, and Rust experience.';
    const extracted = extractJdKeywords(jd);
    assert.ok(extracted.includes('react'));
    assert.ok(extracted.includes('kubernetes'));

    const cmp = compareResumeToJd({
      resumeText: 'Built React and Node.js applications with MongoDB.',
      masterText: 'Also deployed services with Docker in side projects.',
      profileSkills: ['React', 'Node.js', 'MongoDB', 'Docker'],
      jdText: jd,
    });

    assert.ok(cmp.matchedKeywords.includes('react'));
    assert.ok(cmp.missingKeywords.includes('docker'));
    assert.ok(cmp.missingKeywords.includes('kubernetes'));
    assert.ok(cmp.supportedMissingKeywords.includes('docker'));
    assert.ok(!cmp.supportedMissingKeywords.includes('kubernetes'));
    assert.ok(!cmp.supportedMissingKeywords.includes('rust'));
  });

  it('suggests the best matching base resume version for a JD', () => {
    const result = suggestBestBaseVersion({
      jobTitle: 'Backend Node.js Engineer',
      jdText: 'Node.js, Express, MongoDB, Redis, Docker microservices.',
      baseResumes: [
        { _id: '1', title: 'Frontend Base', baseCategory: 'Frontend', rawText: 'React CSS HTML' },
        {
          _id: '2',
          title: 'Backend Base',
          baseCategory: 'Backend',
          rawText: 'Node.js Express MongoDB Redis Docker',
        },
      ],
    });
    assert.equal(result.suggested.resumeId, '2');
  });

  it('scrubs PII in Privacy Mode before sending tailoring request to AI provider', async () => {
    let sentPayload = '';
    const mockFetch = async (_url, opts) => {
      sentPayload = opts.body;
      return {
        ok: true,
        status: 200,
        text: JSON.stringify({
          usage: { prompt_tokens: 150, completion_tokens: 120 },
          choices: [
            {
              message: {
                content: JSON.stringify({
                  matchScore: 88,
                  tailoredText: 'SUMMARY\nBackend Engineer with Node.js and MongoDB.',
                  notes: 'Highlighted Node.js and MongoDB.',
                }),
              },
            },
          ],
        }),
      };
    };

    const res = await tailorResumeWithAI({
      userId,
      userDek: dek,
      privacyMode: true,
      profile: {
        email: 'private.user@example.com',
        phone: '+91 98765 43210',
        pin: '560001',
        skills: ['Node.js', 'MongoDB'],
      },
      masterResume: {
        _id: 'm1',
        rawText:
          'Aarav Sharma\nEmail: private.user@example.com | +91 98765 43210\nDOB: 1997-01-05\nSKILLS\nNode.js, MongoDB',
      },
      jdText: 'Seeking Node.js and MongoDB developer.',
      jobTitle: 'Backend Engineer',
      company: 'Acme',
      fetchImpl: mockFetch,
    });

    assert.ok(!sentPayload.includes('private.user@example.com'));
    assert.ok(!sentPayload.includes('98765'));
    assert.ok(!sentPayload.includes('1997-01-05'));
    assert.equal(res.privacyModeApplied, true);
    assert.ok(res.matchScore >= 70);
  });

  it('builds valid single-column ATS-safe PDF and DOCX buffers and sanitizes WinAnsi characters', async () => {
    assert.equal(sanitizeForWinAnsi('“Hello” — bullet • → ok'), '"Hello" - bullet - -> ok');

    const sampleResume = `Aarav Sharma
aarav@example.com | Bengaluru

SUMMARY
Full-Stack Engineer building “reliable” APIs — Node.js & React.

EXPERIENCE
- Built Node.js microservices • improved latency → 35% faster`;

    const pdfBuf = await buildAtsSafePdf({ rawText: sampleResume, templateStyle: 'modern-clean' });
    assert.ok(Buffer.isBuffer(pdfBuf));
    assert.equal(pdfBuf.subarray(0, 5).toString('utf8'), '%PDF-');

    const docxBuf = await buildAtsSafeDocx({ rawText: sampleResume, templateStyle: 'classic' });
    assert.ok(Buffer.isBuffer(docxBuf));
    assert.deepEqual(docxBuf.subarray(0, 4), Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  });

  it('defaults OpenRouter to google/gemma-4-26b-a4b-it and retries if response_format triggers 400', async () => {
    assert.equal(DEFAULT_MODELS.openrouter, 'google/gemma-4-26b-a4b-it');
    let calls = 0;
    const mockRetryFetch = async (_url, opts) => {
      calls += 1;
      const body = JSON.parse(opts.body);
      if (calls === 1) {
        assert.equal(body.model, 'google/gemma-4-26b-a4b-it');
        assert.ok(body.response_format);
        return {
          ok: false,
          status: 400,
          text: JSON.stringify({ error: { code: 400, message: 'Unsupported response_format' } }),
        };
      }
      assert.equal(body.response_format, undefined);
      return {
        ok: true,
        status: 200,
        text: JSON.stringify({
          choices: [{ message: { content: '{"ok":true}' } }],
          usage: { prompt_tokens: 20, completion_tokens: 10 },
        }),
      };
    };

    const prevFind = ApiKeySecret.find;
    ApiKeySecret.find = () =>
      chain([
        {
          userId,
          provider: 'openrouter',
          apiKeyEncrypted: encryptField('test-provider-key-placeholder', dek),
          defaultModel: '',
          isPreferred: true,
          revokedAt: null,
        },
      ]);

    try {
      const out = await callAiCompletion({
        userId,
        userDek: dek,
        privacyMode: true,
        feature: 'tailor',
        systemPrompt: 'sys',
        userPrompt: 'usr',
        expectJson: true,
        fetchImpl: mockRetryFetch,
      });
      assert.equal(calls, 2);
      assert.deepEqual(out.json, { ok: true });
      assert.equal(out.model, 'google/gemma-4-26b-a4b-it');
    } finally {
      ApiKeySecret.find = prevFind;
    }
  });
});
