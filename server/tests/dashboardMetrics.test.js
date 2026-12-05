import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeDashboardMetrics, getWeekStartUTC } from '../src/services/dashboardMetrics.js';

describe('dashboardMetrics', () => {
  it('computes Monday UTC week start consistently', () => {
    // 2026-12-09 is a Wednesday -> Monday is 2026-12-07
    const monday = getWeekStartUTC('2026-12-09T15:30:00Z');
    assert.equal(monday.toISOString(), '2026-12-07T00:00:00.000Z');

    // 2026-12-06 is a Sunday -> Monday is 2026-11-30
    const prevMonday = getWeekStartUTC('2026-12-06T10:00:00Z');
    assert.equal(prevMonday.toISOString(), '2026-11-30T00:00:00.000Z');
  });

  it('calculates response rate, weekly counts, interviews, and overdue follow-ups', () => {
    const now = new Date('2026-12-10T12:00:00Z');

    const jobs = [
      {
        _id: '1',
        company: 'Alpha',
        title: 'Backend Dev',
        status: 'Saved',
        followUpDate: '2026-12-08T00:00:00Z', // 2 days overdue
        createdAt: '2026-12-01T10:00:00Z',
      },
      {
        _id: '2',
        company: 'Beta',
        title: 'Fullstack Dev',
        status: 'Applied',
        appliedAt: '2026-12-08T09:00:00Z',
        followUpDate: '2026-12-12T00:00:00Z', // upcoming (2 days)
        createdAt: '2026-12-08T09:00:00Z',
      },
      {
        _id: '3',
        company: 'Gamma',
        title: 'Platform Eng',
        status: 'Interview',
        appliedAt: '2026-12-02T09:00:00Z',
        followUpDate: '2026-12-05T00:00:00Z', // overdue
        createdAt: '2026-12-01T09:00:00Z',
      },
      {
        _id: '4',
        company: 'Delta',
        title: 'Staff Eng',
        status: 'Rejected',
        appliedAt: '2026-12-08T11:00:00Z',
        followUpDate: '2026-12-01T00:00:00Z', // Rejected -> excluded from overdue!
        createdAt: '2026-12-07T09:00:00Z',
      },
    ];

    const applications = [
      {
        jobId: '1',
        history: [{ fromStatus: null, toStatus: 'Saved', changedAt: '2026-12-01T10:00:00Z' }],
      },
      {
        jobId: '2',
        history: [{ fromStatus: 'Saved', toStatus: 'Applied', changedAt: '2026-12-08T09:00:00Z' }],
      },
      {
        jobId: '3',
        history: [
          { fromStatus: 'Saved', toStatus: 'Applied', changedAt: '2026-12-02T09:00:00Z' },
          { fromStatus: 'Applied', toStatus: 'Interview', changedAt: '2026-12-06T09:00:00Z' },
        ],
      },
      {
        jobId: '4',
        history: [
          { fromStatus: 'Saved', toStatus: 'Applied', changedAt: '2026-12-08T11:00:00Z' },
          { fromStatus: 'Applied', toStatus: 'Rejected', changedAt: '2026-12-09T11:00:00Z' },
        ],
      },
    ];

    const metrics = computeDashboardMetrics({ jobs, applications, now });

    assert.equal(metrics.totals.totalJobs, 4);
    assert.equal(metrics.totals.appliedTotal, 3); // jobs 2, 3, 4
    assert.equal(metrics.totals.respondedTotal, 2); // jobs 3 (Interview) + 4 (Applied -> Rejected)
    assert.equal(metrics.totals.responseRate, 67);
    assert.equal(metrics.totals.applicationsThisWeek, 2); // jobs 2 and 4 applied week of 2026-12-07
    assert.equal(metrics.totals.activeInterviews, 1);
    assert.equal(metrics.totals.overdueFollowUpsCount, 2); // jobs 1 and 3 (earliest first)
    assert.equal(metrics.overdueFollowUps[0].jobId, '3');
    assert.equal(metrics.overdueFollowUps[1].jobId, '1');
    assert.equal(metrics.upcomingFollowUps.length, 1);
    assert.equal(metrics.upcomingFollowUps[0].jobId, '2');
  });
});
