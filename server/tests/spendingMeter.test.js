import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {
  assertWithinAiBudget,
  calculateEstimatedCostUsd,
  estimateTokenCount,
  summarizeUsageLogs,
} from '../src/services/spendingMeter.js';
import { AISpendingConfig } from '../src/models/AISpendingConfig.js';
import { AIUsageLog } from '../src/models/AIUsageLog.js';

describe('AI spending meter', () => {
  const originals = {};
  const userId = new mongoose.Types.ObjectId();

  function chain(result) {
    const obj = {
      lean: async () => result,
      then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
    };
    return obj;
  }

  let stubConfig;
  let stubLogs;

  before(() => {
    originals.ConfigFindOne = AISpendingConfig.findOne;
    originals.LogFind = AIUsageLog.find;

    AISpendingConfig.findOne = () => chain(stubConfig);
    AIUsageLog.find = () => chain(stubLogs);
  });

  after(() => {
    AISpendingConfig.findOne = originals.ConfigFindOne;
    AIUsageLog.find = originals.LogFind;
  });

  it('estimates tokens and calculates model costs accurately', () => {
    assert.equal(estimateTokenCount('12345678'), 2);
    // gemini-2.5-flash: $0.15/1M in, $0.60/1M out
    const cost = calculateEstimatedCostUsd({
      model: 'gemini-2.5-flash',
      inputTokens: 1_000_000,
      outputTokens: 500_000,
    });
    assert.equal(cost, 0.45);
  });

  it('summarizes monthly/daily spend, warning threshold, and cap state', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const config = {
      monthlyCapUsd: 5,
      warningThresholdPercent: 80,
      perFeatureLimits: { tailor: 10 },
    };
    const logs = [
      {
        feature: 'tailor',
        inputTokens: 1000,
        outputTokens: 500,
        estimatedCostUsd: 2.5,
        createdAt: '2026-12-09T10:00:00Z',
      },
      {
        feature: 'email',
        inputTokens: 800,
        outputTokens: 300,
        estimatedCostUsd: 1.75,
        createdAt: '2026-12-10T11:30:00Z',
      },
    ];

    const summary = summarizeUsageLogs({ logs, config, now });
    assert.equal(summary.month.costUsd, 4.25);
    assert.equal(summary.month.percentUsed, 85);
    assert.equal(summary.month.warningReached, true);
    assert.equal(summary.month.capReached, false);
    assert.equal(summary.today.costUsd, 1.75);
    assert.equal(summary.lastHourByFeature.email, 1);
  });

  it('pauses AI calls when monthly cap is reached or hourly feature loop limit hits', async () => {
    const now = new Date('2026-12-10T12:00:00Z');
    stubConfig = {
      monthlyCapUsd: 2,
      warningThresholdPercent: 80,
      perFeatureLimits: { tailor: 2, email: 10 },
    };
    stubLogs = [
      {
        feature: 'tailor',
        inputTokens: 1000,
        outputTokens: 1000,
        estimatedCostUsd: 2.1,
        createdAt: '2026-12-10T11:50:00Z',
      },
    ];

    await assert.rejects(
      () => assertWithinAiBudget({ userId, feature: 'tailor', now }),
      (err) => err.code === 'AI_SPENDING_CAP_REACHED' && err.statusCode === 429
    );

    // Raise cap, trigger per-feature hourly loop protection instead
    stubConfig.monthlyCapUsd = 50;
    stubLogs.push({
      feature: 'tailor',
      inputTokens: 1000,
      outputTokens: 1000,
      estimatedCostUsd: 0.1,
      createdAt: '2026-12-10T11:55:00Z',
    });

    await assert.rejects(
      () => assertWithinAiBudget({ userId, feature: 'tailor', now }),
      (err) => err.code === 'AI_FEATURE_RATE_LIMIT' && err.statusCode === 429
    );

    // Different feature under limit still succeeds
    const ok = await assertWithinAiBudget({ userId, feature: 'email', now });
    assert.equal(ok.summary.month.capReached, false);
  });
});
