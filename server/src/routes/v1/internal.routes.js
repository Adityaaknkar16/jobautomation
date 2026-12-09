import crypto from 'node:crypto';
import express from 'express';
import { env } from '../../config/env.js';
import { Source } from '../../models/Source.js';
import { AlertSettings } from '../../models/AlertSettings.js';
import { ApiError } from '../../utils/apiError.js';
import { asyncHandler, sendSuccess } from '../../utils/apiResponse.js';
import { runDiscoveryForUser } from '../../services/jobDiscovery.js';
import { runScheduledDiscoveryBatch } from '../../services/discovery/engine.js';
import { sendDailyDigestForUser } from '../../services/digestService.js';
import { pruneStorageData } from '../../services/storage/retentionService.js';
import { runDataIntegrityAudit } from '../../services/storage/integrityService.js';

const router = express.Router();

function requireCronSecret(req, _res, next) {
  const bearer = req.get('authorization')?.startsWith('Bearer ')
    ? req.get('authorization').slice(7).trim()
    : '';
  const provided = req.get('x-cron-secret') || bearer || '';
  const expected = env.cronSecret;
  if (!provided || !expected) {
    return next(ApiError.unauthorized('Missing cron secret.', 'CRON_UNAUTHORIZED'));
  }
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return next(ApiError.unauthorized('Invalid cron secret.', 'CRON_UNAUTHORIZED'));
  }
  return next();
}

router.use(requireCronSecret);

/**
 * Idempotent Mongo-locked resumable batch discovery endpoint for Render Cron Jobs / GitHub Actions.
 */
router.post(
  '/discovery/run',
  asyncHandler(async (req, res) => {
    const timeBudgetMs = Math.max(5000, Math.min(120000, Number(req.body?.timeBudgetMs) || 25000));
    const batchSize = Math.max(1, Math.min(10, Number(req.body?.batchSize) || 4));
    const result = await runScheduledDiscoveryBatch({ timeBudgetMs, batchSize });
    return sendSuccess(res, result);
  })
);

/**
 * Triggered externally by Render Cron Job / GitHub Actions (not node-cron inside web process).
 */
router.post(
  '/cron/discover',
  asyncHandler(async (_req, res) => {
    const dueSources = await Source.find({
      enabled: true,
      schedule: { $ne: 'manual' },
    }).lean();

    const now = Date.now();
    const minIntervalBySchedule = {
      hourly: 55 * 60 * 1000,
      every_6h: 5.5 * 60 * 60 * 1000,
      daily: 23 * 60 * 60 * 1000,
    };

    const userSourceMap = new Map();
    for (const s of dueSources) {
      const interval = minIntervalBySchedule[s.schedule] ?? 23 * 60 * 60 * 1000;
      const last = s.lastRunAt ? new Date(s.lastRunAt).getTime() : 0;
      if (now - last >= interval) {
        const uid = String(s.userId);
        if (!userSourceMap.has(uid)) userSourceMap.set(uid, []);
        userSourceMap.get(uid).push(s._id);
      }
    }

    const summary = [];
    for (const [userId, sourceIds] of userSourceMap.entries()) {
      try {
        const resUser = await runDiscoveryForUser({ userId, sourceIds });
        summary.push({ userId, sourcesProcessed: resUser.length });
      } catch (err) {
        console.error(`[internal/discovery] Failed for user ${userId}:`, err);
        summary.push({ userId, error: err?.message || 'Discovery failed' });
      }
    }

    return sendSuccess(res, { usersProcessed: summary.length, summary });
  })
);

router.post(
  '/cron/digest',
  asyncHandler(async (_req, res) => {
    const enabledAlerts = await AlertSettings.find({ digestEnabled: true }).lean();
    const now = Date.now();
    const twentyHoursMs = 20 * 60 * 60 * 1000;

    let sentCount = 0;
    for (const alert of enabledAlerts) {
      const lastSent = alert.lastDigestSentAt ? new Date(alert.lastDigestSentAt).getTime() : 0;
      if (now - lastSent < twentyHoursMs) continue;
      try {
        await sendDailyDigestForUser({ userId: alert.userId });
        sentCount += 1;
      } catch (err) {
        console.error(`[internal/digest] Failed for user ${alert.userId}:`, err);
      }
    }

    return sendSuccess(res, { sentCount });
  })
);

router.post(
  '/cron/prune',
  asyncHandler(async (_req, res) => {
    const result = await pruneStorageData();
    return sendSuccess(res, result);
  })
);

router.post(
  '/cron/integrity',
  asyncHandler(async (_req, res) => {
    const report = await runDataIntegrityAudit();
    return sendSuccess(res, report);
  })
);

export default router;
