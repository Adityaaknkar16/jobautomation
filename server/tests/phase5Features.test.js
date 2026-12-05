import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { AISpendingConfig } from '../src/models/AISpendingConfig.js';
import { AIUsageLog } from '../src/models/AIUsageLog.js';
import { ApiKeySecret } from '../src/models/ApiKeySecret.js';
import { encryptField, generateDataKey } from '../src/utils/encryption.js';
import {
  decryptDebriefDoc,
  decryptInterviewPrepDoc,
  decryptMockSessionDoc,
  decryptOfferDoc,
  encryptDebriefFields,
  encryptInterviewPrepFields,
  encryptMockSessionFields,
  encryptOfferFields,
} from '../src/services/fieldCrypto.js';
import {
  buildBaselinePrepKit,
  generateInterviewPrepKitWithAI,
} from '../src/services/interviewPrepService.js';
import {
  respondOrEvaluateMockWithAI,
  startMockInterviewWithAI,
} from '../src/services/mockInterviewService.js';
import {
  compareOffersNormalized,
  normalizeOfferCompensation,
} from '../src/services/offerComparisonService.js';

describe('Phase 5 Offer Comparison, Prep Kits, Mock Interview & Envelope Encryption', () => {
  it('normalizes Year-1 vs 4-year comp across vesting cliffs, bonus %, tax, and COL index', () => {
    const offerStd = normalizeOfferCompensation({
      baseSalary: 2_000_000,
      annualBonusPct: 15, // -> 300,000
      signingBonus: 200_000,
      relocationBonus: 100_000,
      equityTotal: 1_600_000,
      equityVestYears: 4, // -> 400,000 / yr
      equityCliffYears: 1, // -> year1Equity = 400,000
      benefitsValueAnnual: 100_000,
      taxRateEstimatePct: 30,
      costOfLivingIndex: 100,
    });

    assert.equal(offerStd.annualBonusValue, 300_000);
    assert.equal(offerStd.annualEquityAvg, 400_000);
    assert.equal(offerStd.year1Equity, 400_000);
    assert.equal(offerStd.recurringAnnualComp, 2_800_000);
    assert.equal(offerStd.year1TotalComp, 3_100_000);
    assert.equal(offerStd.fourYearTotalComp, 2_400_000 * 4 + 1_600_000 + 300_000);
    assert.equal(offerStd.fourYearAvgAnnualComp, Math.round((2_400_000 * 4 + 1_900_000) / 4));
    assert.equal(offerStd.estimatedNetAnnualComp, 1_960_000);

    // 2-year cliff withholds Year-1 vested equity
    const twoYrCliff = normalizeOfferCompensation({
      baseSalary: 150_000,
      equityTotal: 200_000,
      equityVestYears: 4,
      equityCliffYears: 2,
      costOfLivingIndex: 125,
    });
    assert.equal(twoYrCliff.year1Equity, 0);
    assert.equal(twoYrCliff.year1TotalComp, 150_000);
    assert.equal(twoYrCliff.colAdjustedRecurringComp, 160_000); // (150k + 50k) * 100 / 125
  });

  it('compares multiple offers per currency and flags mixed currencies without cross-conversion errors', () => {
    const comp = compareOffersNormalized([
      {
        _id: 'off-1',
        company: 'Alpha',
        role: 'Backend',
        currency: 'INR',
        compensation: { baseSalary: 3_000_000, equityTotal: 800_000, equityVestYears: 4 },
      },
      {
        _id: 'off-2',
        company: 'Beta',
        role: 'Senior Backend',
        currency: 'INR',
        compensation: { baseSalary: 2_800_000, signingBonus: 500_000, equityTotal: 2_000_000, equityVestYears: 4 },
      },
      {
        _id: 'off-3',
        company: 'USCo',
        role: 'Staff Remote',
        currency: 'USD',
        compensation: { baseSalary: 180_000, equityTotal: 160_000, equityVestYears: 4 },
      },
    ]);

    assert.equal(comp.hasMixedCurrencies, true);
    assert.deepEqual(comp.currencies, ['INR', 'USD']);
    assert.equal(comp.bestByCurrency.INR.highestBaseId, 'off-1');
    assert.equal(comp.bestByCurrency.INR.highestYear1Id, 'off-2');
    assert.equal(comp.bestByCurrency.INR.highest4YrAvgId, 'off-2');
    assert.equal(comp.bestByCurrency.USD.highest4YrAvgId, 'off-3');
  });

  it('round-trips AES-256-GCM envelope encryption for Prep, Mock, Debrief, and Offer models', () => {
    const dek = generateDataKey();

    const prepEnc = encryptInterviewPrepFields(
      { companySnapshot: 'Snapshot', focusGaps: ['Redis'], likelyQuestions: [{ question: 'Q1' }] },
      dek
    );
    assert.ok(prepEnc.prepKitEncrypted.startsWith('enc:v1:dek1:'));
    const prepDec = decryptInterviewPrepDoc({ _id: '1', company: 'Acme', role: 'SWE', ...prepEnc }, dek);
    assert.deepEqual(prepDec.prepKit.focusGaps, ['Redis']);

    const mockEnc = encryptMockSessionFields(
      {
        transcript: [{ role: 'interviewer', content: 'Tell me about scaling MongoDB.' }],
        feedback: { overallScore: 84, strengths: ['Clear trade-offs'] },
      },
      dek
    );
    const mockDec = decryptMockSessionDoc({ _id: '2', company: 'Acme', role: 'SWE', ...mockEnc }, dek);
    assert.equal(mockDec.feedback.overallScore, 84);
    assert.equal(mockDec.transcript[0].role, 'interviewer');

    const debEnc = encryptDebriefFields(
      {
        interviewers: ['Priya (Staff)'],
        questionsAsked: ['Design a job queue'],
        wentWell: 'Strong PostgreSQL indexing explanation',
        toImprove: 'Tighten time estimation',
      },
      dek
    );
    const debDec = decryptDebriefDoc({ _id: '3', company: 'Acme', role: 'SWE', ...debEnc }, dek);
    assert.deepEqual(debDec.questionsAsked, ['Design a job queue']);
    assert.match(debDec.wentWell, /PostgreSQL/);

    const offEnc = encryptOfferFields({ baseSalary: 2_500_000, signingBonus: 300_000 }, dek);
    assert.doesNotMatch(offEnc.compensationEncrypted, /2500000/);
    const offDec = decryptOfferDoc({ _id: '4', company: 'Acme', role: 'SWE', currency: 'INR', ...offEnc }, dek);
    assert.equal(offDec.compensation.baseSalary, 2_500_000);
  });

  it('builds baseline Prep Kit deterministically without LLM calls', () => {
    const kit = buildBaselinePrepKit({
      company: 'NovaAI',
      role: 'Backend Node Engineer',
      roundType: 'system_design',
      jdText: 'Looking for Node.js, PostgreSQL, Kubernetes, and Kafka expertise.',
      masterResumeText: 'Built Node.js and PostgreSQL APIs serving high throughput traffic.',
      profile: { skills: ['Node.js', 'PostgreSQL'], currentCompany: 'PrevCorp' },
    });

    assert.match(kit.companySnapshot, /NovaAI/);
    assert.ok(kit.likelyQuestions.length >= 3);
    assert.ok(kit.questionsToAsk.length >= 2);
  });

  describe('AI Prep & Mock Interview with Privacy Mode scrubbing', () => {
    const dek = generateDataKey();
    const userId = new mongoose.Types.ObjectId();
    const originals = {
      ApiFind: ApiKeySecret.find,
      ConfigFindOne: AISpendingConfig.findOne,
      UsageFind: AIUsageLog.find,
      UsageCreate: AIUsageLog.create,
    };

    before(() => {
      ApiKeySecret.find = () => ({
        lean: async () => [
          {
            userId,
            provider: 'openrouter',
            apiKeyEncrypted: encryptField('mock-openrouter-placeholder-token-001', dek),
            defaultModel: 'openai/gpt-4o-mini',
            isPreferred: true,
            revokedAt: null,
          },
        ],
      });
      AISpendingConfig.findOne = () => ({
        lean: async () => ({
          userId,
          monthlyCapUsd: 20,
          perFeatureLimits: { prep: 25, mock: 50, debrief: 20 },
        }),
      });
      AIUsageLog.find = () => ({ lean: async () => [] });
      AIUsageLog.create = async (doc) => {
        const rec = { _id: new mongoose.Types.ObjectId(), ...doc };
        return { ...rec, toObject: () => rec };
      };
    });

    after(() => {
      ApiKeySecret.find = originals.ApiFind;
      AISpendingConfig.findOne = originals.ConfigFindOne;
      AIUsageLog.find = originals.UsageFind;
      AIUsageLog.create = originals.UsageCreate;
    });

    it('scrubs candidate PII before AI Prep and scores Mock Interview rubric safely', async () => {
      let capturedPrepPrompt = '';
      const prepMockFetch = async (_url, init) => {
        capturedPrepPrompt = String(init.body || '');
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    companySnapshot: 'Fast-growing API platform.',
                    focusGaps: ['Kafka'],
                    technicalTopics: ['Node.js streams'],
                    likelyQuestions: [
                      {
                        category: 'technical',
                        question: 'How do backpressure and streams work in Node?',
                        talkingPoints: 'Reference stream pipe error handling.',
                      },
                    ],
                    starStories: [{ prompt: 'Scaling DB', tieToResumeHint: 'Master resume project' }],
                    questionsToAsk: ['What does on-call look like?'],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 80 },
          }),
        };
      };

      const prepOut = await generateInterviewPrepKitWithAI({
        userId,
        userDek: dek,
        privacyMode: true,
        profile: {
          email: 'secret.candidate@example.com',
          phone: '+91-9811122233',
          skills: ['Node.js'],
        },
        masterResumeText: 'Contact me at secret.candidate@example.com for Node.js work.',
        company: 'StreamCo',
        role: 'Senior Backend Engineer',
        fetchImpl: prepMockFetch,
      });

      assert.doesNotMatch(capturedPrepPrompt, /secret\.candidate@example\.com/);
      assert.equal(prepOut.prepKit.likelyQuestions[0].category, 'technical');

      const startOut = await startMockInterviewWithAI({
        userId,
        userDek: dek,
        privacyMode: true,
        profile: {},
        company: 'StreamCo',
        role: 'Backend Engineer',
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          text: JSON.stringify({
            choices: [{ message: { content: 'Welcome! Tell me about a high-throughput API you scaled.' } }],
            usage: { prompt_tokens: 50, completion_tokens: 30 },
          }),
        }),
      });
      assert.match(startOut.openingMessage, /high-throughput API/);

      const evalOut = await respondOrEvaluateMockWithAI({
        userId,
        userDek: dek,
        privacyMode: true,
        profile: {},
        company: 'StreamCo',
        role: 'Backend Engineer',
        transcript: [
          { role: 'interviewer', content: startOut.openingMessage },
          { role: 'candidate', content: 'We added Redis read caching and cut p95 latency by 60%.' },
        ],
        finishNow: true,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          text: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    overallScore: 112, // must clamp cleanly to 100
                    summary: 'Concrete metrics and clear diagnosis.',
                    dimensionScores: { clarity: 90, technicalDepth: 85, specificity: 88, starStructure: 80 },
                    strengths: ['Quantified p95 latency reduction'],
                    gaps: ['Mention cache invalidation edge cases'],
                    improvedSampleAnswers: [],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 80, completion_tokens: 90 },
          }),
        }),
      });
      assert.equal(evalOut.completed, true);
      assert.equal(evalOut.feedback.overallScore, 100);
      assert.equal(evalOut.feedback.dimensionScores.clarity, 90);
    });
  });
});
