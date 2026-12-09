import { AlertSettings } from '../models/AlertSettings.js';
import { DiscoveredJob } from '../models/DiscoveredJob.js';
import { Job } from '../models/Job.js';
import { Application } from '../models/Application.js';
import { User } from '../models/User.js';
import { listUserInboxCursor } from './storage/userJobRepository.js';
import { decryptDataKey, decryptField } from '../utils/encryption.js';
import { decryptApplicationHistory, decryptDiscoveredJobDoc } from './fieldCrypto.js';
import { computeDashboardMetrics } from './dashboardMetrics.js';
import { sendTransactionalEmail } from './mailer.js';
import { sendTelegramMessage } from './telegramService.js';

export async function getOrCreateAlertSettings(userId) {
  let doc = await AlertSettings.findOne({ userId }).lean();
  if (!doc) {
    const created = await AlertSettings.create({ userId });
    doc = created.toObject();
  }
  return doc;
}

/**
 * Build Top 10 new job matches + overdue follow-up alerts for a user.
 */
export async function buildDailyDigestForUser({ userId, userDek = null }) {
  let dek = userDek;
  const user = await User.findById(userId).select('+dataKeyCiphertext').lean();
  if (!user) return null;
  if (!dek) {
    dek = decryptDataKey(user.dataKeyCiphertext);
  }

  const settings = await getOrCreateAlertSettings(userId);
  const minScore = settings.minScore ?? 65;

  const [ujInbox, discoveredDocs, jobs, applications] = await Promise.all([
    listUserInboxCursor({ userId, status: 'new', minScore, limit: 10 }).catch(() => ({ items: [] })),
    DiscoveredJob.find({
      userId,
      status: 'new',
      lifecycleStatus: { $ne: 'closed' },
      matchScore: { $gte: minScore },
    })
      .sort({ matchScore: -1, discoveredAt: -1 })
      .limit(10)
      .lean(),
    Job.find({ userId }).lean(),
    Application.find({ userId }).lean(),
  ]);

  const userJobMatches = (ujInbox.items || []).map((item) => ({
    title: item.job?.title || 'Job',
    company: item.job?.company || 'Company',
    location: (item.job?.locations || []).map((l) => l.city || l.country).filter(Boolean).join(', ') || 'Remote',
    link: item.job?.applyUrl || '',
    matchScore: item.matchScore ?? 0,
    verdict: String(item.verdict || 'maybe').replace(/^\w/, (c) => c.toUpperCase()),
  }));

  const topMatches =
    userJobMatches.length > 0
      ? userJobMatches
      : discoveredDocs.map((d) => decryptDiscoveredJobDoc(d, dek));
  const decryptedApps = applications.map((a) => ({
    ...a,
    history: decryptApplicationHistory(a.history || [], dek),
  }));
  const metrics = computeDashboardMetrics({ jobs, applications: decryptedApps });
  const overdueFollowUps = metrics.overdueFollowUps || [];

  return {
    settings,
    user: {
      id: String(user._id),
      name: user.name,
      email: decryptField(user.emailEncrypted, dek),
      telegramChatId: user.telegramChatId || null,
    },
    topMatches,
    overdueFollowUps,
  };
}

export function formatDigestText({ topMatches = [], overdueFollowUps = [] }) {
  const lines = ['JobPilot Daily Digest', ''];

  if (topMatches.length === 0) {
    lines.push('No new matches above your score threshold today.');
  } else {
    lines.push(`Top ${topMatches.length} New Matches:`);
    topMatches.forEach((job, idx) => {
      lines.push(
        `${idx + 1}. [${job.matchScore}% | ${job.verdict}] ${job.title} at ${job.company} (${job.location || 'Unspecified'}) - ${job.link}`
      );
    });
  }

  lines.push('');
  if (overdueFollowUps.length > 0) {
    lines.push(`Overdue Follow-ups (${overdueFollowUps.length}):`);
    for (const item of overdueFollowUps) {
      lines.push(`- ${item.title} @ ${item.company} (${item.daysOverdue}d overdue)`);
    }
  } else {
    lines.push('No overdue follow-ups today.');
  }

  return lines.join('\n');
}

/**
 * Deliver a digest via configured channels (Email, Telegram, Web Push payload).
 */
export async function sendDailyDigestForUser({ userId, userDek = null }) {
  const digest = await buildDailyDigestForUser({ userId, userDek });
  if (!digest) return null;

  const text = formatDigestText(digest);
  const deliveries = [];

  if (digest.settings.channels?.email) {
    const mailRes = await sendTransactionalEmail({
      to: digest.user.email,
      subject: `JobPilot Daily Digest: ${digest.topMatches.length} matches, ${digest.overdueFollowUps.length} overdue follow-ups`,
      text,
      meta: { kind: 'daily_digest' },
    });
    if (mailRes?.delivered !== false) {
      deliveries.push('email');
    }
  }

  if (digest.settings.channels?.telegram && digest.user.telegramChatId) {
    const tgRes = await sendTelegramMessage({
      chatId: digest.user.telegramChatId,
      text: text.slice(0, 4000),
    });
    if (tgRes?.sent) {
      deliveries.push('telegram');
    }
  }

  await AlertSettings.findOneAndUpdate(
    { userId },
    { $set: { lastDigestSentAt: new Date() } }
  );

  return {
    deliveredVia: deliveries,
    matchCount: digest.topMatches.length,
    overdueCount: digest.overdueFollowUps.length,
    digestText: text,
  };
}
