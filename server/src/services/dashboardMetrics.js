import { JOB_STATUSES } from '../models/Job.js';

const ACTIVE_FOLLOWUP_EXCLUDED = new Set(['Offer', 'Rejected']);
const APPLIED_REACHED_STATUSES = new Set(['Applied', 'Interview', 'Offer']);
const INTERVIEW_REACHED_STATUSES = new Set(['Interview', 'Offer']);

/**
 * Get the UTC Monday 00:00:00 start of the week for a given date.
 */
export function getWeekStartUTC(dateInput) {
  const date = new Date(dateInput);
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  utc.setUTCDate(utc.getUTCDate() + diffToMonday);
  return utc;
}

function formatWeekKey(date) {
  return date.toISOString().slice(0, 10);
}

/**
 * Compute dashboard analytics from user's jobs and application status histories.
 */
export function computeDashboardMetrics({ jobs = [], applications = [], now = new Date() }) {
  const nowDate = new Date(now);
  const appByJobId = new Map();
  for (const app of applications) {
    appByJobId.set(String(app.jobId), app);
  }

  const statusCounts = Object.fromEntries(JOB_STATUSES.map((s) => [s, 0]));
  for (const job of jobs) {
    if (statusCounts[job.status] !== undefined) {
      statusCounts[job.status] += 1;
    }
  }

  // Build 8-week bucket map ending at current week
  const currentWeekStart = getWeekStartUTC(nowDate);
  const weekBuckets = [];
  const weekMap = new Map();
  for (let i = 7; i >= 0; i -= 1) {
    const start = new Date(currentWeekStart);
    start.setUTCDate(start.getUTCDate() - i * 7);
    const key = formatWeekKey(start);
    const entry = { weekStart: key, count: 0 };
    weekBuckets.push(entry);
    weekMap.set(key, entry);
  }

  let appliedTotal = 0;
  let respondedTotal = 0;
  let interviewReachedTotal = 0;
  const overdueFollowUps = [];
  const upcomingFollowUps = [];
  const recentActivity = [];

  for (const job of jobs) {
    const app = appByJobId.get(String(job._id));
    const history = Array.isArray(app?.history) ? app.history : [];

    const visitedStatuses = new Set([job.status]);
    for (const h of history) {
      if (h.toStatus) visitedStatuses.add(h.toStatus);
      if (h.fromStatus) visitedStatuses.add(h.fromStatus);
      recentActivity.push({
        jobId: String(job._id),
        company: job.company,
        title: job.title,
        fromStatus: h.fromStatus || null,
        toStatus: h.toStatus,
        note: h.note || '',
        source: h.source || 'manual',
        changedAt: h.changedAt,
      });
    }

    const wasApplied = Array.from(visitedStatuses).some((s) => APPLIED_REACHED_STATUSES.has(s));
    if (wasApplied) {
      appliedTotal += 1;

      const appliedEvent = history.find((h) => h.toStatus === 'Applied');
      const appliedDate = job.appliedAt || appliedEvent?.changedAt || job.createdAt;
      if (appliedDate) {
        const weekKey = formatWeekKey(getWeekStartUTC(appliedDate));
        const bucket = weekMap.get(weekKey);
        if (bucket) {
          bucket.count += 1;
        }
      }

      const reachedInterview = Array.from(visitedStatuses).some((s) =>
        INTERVIEW_REACHED_STATUSES.has(s)
      );
      const rejectedAfterApply =
        job.status === 'Rejected' &&
        (visitedStatuses.has('Applied') || visitedStatuses.has('Interview'));

      if (reachedInterview || rejectedAfterApply) {
        respondedTotal += 1;
      }
    }

    if (Array.from(visitedStatuses).some((s) => INTERVIEW_REACHED_STATUSES.has(s))) {
      interviewReachedTotal += 1;
    }

    if (job.followUpDate && !ACTIVE_FOLLOWUP_EXCLUDED.has(job.status)) {
      const followUp = new Date(job.followUpDate);
      const diffMs = nowDate.getTime() - followUp.getTime();
      if (diffMs > 0) {
        overdueFollowUps.push({
          jobId: String(job._id),
          company: job.company,
          title: job.title,
          status: job.status,
          followUpDate: followUp.toISOString(),
          daysOverdue: Math.max(1, Math.ceil(diffMs / (24 * 60 * 60 * 1000))),
        });
      } else {
        const daysUntil = Math.ceil(Math.abs(diffMs) / (24 * 60 * 60 * 1000));
        if (daysUntil <= 7) {
          upcomingFollowUps.push({
            jobId: String(job._id),
            company: job.company,
            title: job.title,
            status: job.status,
            followUpDate: followUp.toISOString(),
            daysUntil,
          });
        }
      }
    }
  }

  overdueFollowUps.sort(
    (a, b) => new Date(a.followUpDate).getTime() - new Date(b.followUpDate).getTime()
  );
  upcomingFollowUps.sort(
    (a, b) => new Date(a.followUpDate).getTime() - new Date(b.followUpDate).getTime()
  );
  recentActivity.sort(
    (a, b) => new Date(b.changedAt).getTime() - new Date(a.changedAt).getTime()
  );

  const responseRate = appliedTotal > 0 ? Math.round((respondedTotal / appliedTotal) * 100) : 0;
  const applicationsThisWeek = weekBuckets[weekBuckets.length - 1]?.count || 0;

  return {
    totals: {
      totalJobs: jobs.length,
      appliedTotal,
      applicationsThisWeek,
      responseRate,
      respondedTotal,
      activeInterviews: statusCounts.Interview,
      interviewsReached: interviewReachedTotal,
      offers: statusCounts.Offer,
      overdueFollowUpsCount: overdueFollowUps.length,
    },
    statusCounts,
    applicationsPerWeek: weekBuckets,
    overdueFollowUps,
    upcomingFollowUps,
    recentActivity: recentActivity.slice(0, 15),
  };
}
