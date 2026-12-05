import {
  AI_MODEL_PRICING_PER_1M,
  AI_PRICING_DISCLAIMER,
  AI_PRICING_UPDATED_AT,
  resolveModelPricing,
} from '../config/aiPricing.js';
import { AISpendingConfig } from '../models/AISpendingConfig.js';
import { AIUsageLog } from '../models/AIUsageLog.js';
import { ApiError } from '../utils/apiError.js';

/**
 * Rough token estimation (~4 chars/token) when a provider response omits usage metadata.
 */
export function estimateTokenCount(text = '') {
  const str = String(text || '');
  if (!str) return 0;
  return Math.max(1, Math.ceil(str.length / 4));
}

/**
 * Compute estimated USD cost for a request from token counts and configured pricing.
 */
export function calculateEstimatedCostUsd({ model, inputTokens = 0, outputTokens = 0 }) {
  const pricing = resolveModelPricing(model);
  const inputCost = (Math.max(0, inputTokens) / 1_000_000) * pricing.inputUsdPer1M;
  const outputCost = (Math.max(0, outputTokens) / 1_000_000) * pricing.outputUsdPer1M;
  return Number((inputCost + outputCost).toFixed(6));
}

export function getMonthWindowUTC(now = new Date()) {
  const d = new Date(now);
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0, 0));
  return { start, end };
}

export function getDayStartUTC(now = new Date()) {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0));
}

export async function getOrCreateSpendingConfig(userId) {
  let config = await AISpendingConfig.findOne({ userId }).lean();
  if (!config) {
    const created = await AISpendingConfig.create({ userId });
    config = created.toObject();
  }
  return config;
}

/**
 * Evaluate monthly spend and hourly per-feature usage from usage logs (pure aggregation).
 */
export function summarizeUsageLogs({ logs = [], config, now = new Date() }) {
  const { start: monthStart } = getMonthWindowUTC(now);
  const dayStart = getDayStartUTC(now);
  const hourAgo = new Date(new Date(now).getTime() - 60 * 60 * 1000);

  let monthCostUsd = 0;
  let monthInputTokens = 0;
  let monthOutputTokens = 0;
  let todayCostUsd = 0;
  let todayTokens = 0;
  const byFeature = {};
  const lastHourByFeature = {};
  const dailyMap = new Map();

  for (let i = 13; i >= 0; i -= 1) {
    const d = new Date(dayStart);
    d.setUTCDate(d.getUTCDate() - i);
    dailyMap.set(d.toISOString().slice(0, 10), { date: d.toISOString().slice(0, 10), costUsd: 0, tokens: 0 });
  }

  for (const log of logs) {
    const ts = new Date(log.createdAt || now);
    const inTok = Number(log.inputTokens || 0);
    const outTok = Number(log.outputTokens || 0);
    const cost = Number(log.estimatedCostUsd || 0);

    if (ts >= monthStart) {
      monthCostUsd += cost;
      monthInputTokens += inTok;
      monthOutputTokens += outTok;

      if (!byFeature[log.feature]) {
        byFeature[log.feature] = { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
      }
      byFeature[log.feature].requests += 1;
      byFeature[log.feature].inputTokens += inTok;
      byFeature[log.feature].outputTokens += outTok;
      byFeature[log.feature].costUsd = Number((byFeature[log.feature].costUsd + cost).toFixed(6));
    }

    if (ts >= dayStart) {
      todayCostUsd += cost;
      todayTokens += inTok + outTok;
    }

    if (ts >= hourAgo) {
      lastHourByFeature[log.feature] = (lastHourByFeature[log.feature] || 0) + 1;
    }

    const dayKey = ts.toISOString().slice(0, 10);
    if (dailyMap.has(dayKey)) {
      const bucket = dailyMap.get(dayKey);
      bucket.costUsd = Number((bucket.costUsd + cost).toFixed(6));
      bucket.tokens += inTok + outTok;
    }
  }

  const cap = Number(config?.monthlyCapUsd ?? 10);
  const warnPct = Number(config?.warningThresholdPercent ?? 80);
  const roundedMonthCost = Number(monthCostUsd.toFixed(6));
  const percentUsed = cap > 0 ? Math.round((roundedMonthCost / cap) * 100) : roundedMonthCost > 0 ? 100 : 0;

  return {
    today: {
      costUsd: Number(todayCostUsd.toFixed(6)),
      tokens: todayTokens,
    },
    month: {
      costUsd: roundedMonthCost,
      inputTokens: monthInputTokens,
      outputTokens: monthOutputTokens,
      totalTokens: monthInputTokens + monthOutputTokens,
      capUsd: cap,
      warningThresholdPercent: warnPct,
      percentUsed,
      warningReached: percentUsed >= warnPct,
      capReached: cap <= 0 || roundedMonthCost >= cap,
    },
    byFeature,
    lastHourByFeature,
    dailySeries: Array.from(dailyMap.values()),
  };
}

/**
 * Enforce monthly cap and per-feature hourly loop protection before executing any AI call.
 */
export async function assertWithinAiBudget({ userId, feature, now = new Date() }) {
  const config = await getOrCreateSpendingConfig(userId);
  const { start: monthStart } = getMonthWindowUTC(now);

  const logs = await AIUsageLog.find({
    userId,
    createdAt: { $gte: monthStart },
  }).lean();

  const summary = summarizeUsageLogs({ logs, config, now });

  if (summary.month.capReached) {
    throw new ApiError(
      429,
      'AI_SPENDING_CAP_REACHED',
      `Monthly AI spending cap reached ($${summary.month.costUsd.toFixed(4)} / $${summary.month.capUsd.toFixed(2)}). Raise your cap in Settings to continue.`
    );
  }

  const featureLimit = config.perFeatureLimits?.[feature] ?? 30;
  const hourlyCount = summary.lastHourByFeature[feature] || 0;
  if (hourlyCount >= featureLimit) {
    throw new ApiError(
      429,
      'AI_FEATURE_RATE_LIMIT',
      `Hourly AI limit (${featureLimit}/hr) reached for "${feature}" to prevent runaway loops.`
    );
  }

  return { config, summary };
}

/**
 * Record an AI request's token counts and estimated cost after completion.
 */
export async function recordAiUsage({
  userId,
  feature,
  provider,
  model,
  inputTokens,
  outputTokens,
}) {
  const estimatedCostUsd = calculateEstimatedCostUsd({ model, inputTokens, outputTokens });
  const log = await AIUsageLog.create({
    userId,
    feature,
    provider,
    model,
    inputTokens,
    outputTokens,
    estimatedCostUsd,
  });
  return log.toObject();
}

export async function getFullSpendingReport(userId, now = new Date()) {
  const config = await getOrCreateSpendingConfig(userId);
  const { start: monthStart } = getMonthWindowUTC(now);
  const fourteenDaysAgo = new Date(getDayStartUTC(now).getTime() - 13 * 24 * 60 * 60 * 1000);
  const queryStart = monthStart < fourteenDaysAgo ? monthStart : fourteenDaysAgo;

  const logs = await AIUsageLog.find({
    userId,
    createdAt: { $gte: queryStart },
  }).lean();

  const summary = summarizeUsageLogs({ logs, config, now });

  return {
    config,
    summary,
    pricingTable: AI_MODEL_PRICING_PER_1M,
    pricingUpdatedAt: AI_PRICING_UPDATED_AT,
    pricingDisclaimer: AI_PRICING_DISCLAIMER,
  };
}
