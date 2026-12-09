import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  BookmarkPlus,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Radar,
  RefreshCw,
  Send,
  TrendingUp,
  Users,
} from 'lucide-react';
import { api } from '../lib/api.js';

function isSafeHttpUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const STATUS_BADGE_STYLES = {
  Saved: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  Applied: 'bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300',
  Interview: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
  Offer: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
  Rejected: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
};

export function DashboardPage() {
  const queryClient = useQueryClient();

  const { data, isLoading, error } = useQuery({
    queryKey: ['jobs', 'dashboard'],
    queryFn: () => api.get('/jobs/dashboard'),
  });

  const { data: inboxData, isLoading: loadingInbox } = useQuery({
    queryKey: ['discover', 'inbox', 'new'],
    queryFn: () => api.get('/discover/inbox?status=new'),
  });

  const crawlMutation = useMutation({
    mutationFn: () => api.post('/discover/run', { includeStarterPresets: true }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['discover', 'inbox'] });
      queryClient.invalidateQueries({ queryKey: ['sources'] });
    },
  });

  const saveInboxMutation = useMutation({
    mutationFn: (id) => api.post(`/discover/inbox/${id}/save`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['discover', 'inbox'] });
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
  });

  const inboxJobs = inboxData?.jobs || [];

  if (isLoading) {
    return <div className="text-sm text-slate-500 dark:text-slate-400">Loading dashboard...</div>;
  }

  if (error) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300">
        {error.message}
      </div>
    );
  }

  if (!data) {
    return <div className="text-sm text-slate-500 dark:text-slate-400">No dashboard data.</div>;
  }

  const {
    totals,
    statusCounts,
    applicationsPerWeek,
    overdueFollowUps,
    upcomingFollowUps,
    recentActivity,
  } = data;

  const maxWeekly = Math.max(1, ...applicationsPerWeek.map((w) => w.count));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Track weekly application momentum, interview conversion, and overdue follow-ups.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => crawlMutation.mutate()}
            disabled={crawlMutation.isPending}
            className="btn-secondary"
          >
            <RefreshCw className={`h-4 w-4 ${crawlMutation.isPending ? 'animate-spin' : ''}`} />
            <span>{crawlMutation.isPending ? 'Crawling Jobs...' : 'Crawl Public Jobs'}</span>
          </button>
          <Link to="/tracker" className="btn-primary">
            <span>Open Job Tracker</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </div>

      {crawlMutation.isError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200">
          Crawl failed: {crawlMutation.error?.message || 'Check backend server & network connection.'}
        </div>
      )}

      {crawlMutation.isSuccess && (
        <div className="space-y-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200">
          <p>
            Public job crawl complete across {crawlMutation.data?.results?.length || 0} feed(s) —
            added{' '}
            {(crawlMutation.data?.results || []).reduce((acc, r) => acc + (r.storedNew || 0), 0)}{' '}
            new job(s) to Inbox.
          </p>
          {Array.isArray(crawlMutation.data?.results) && crawlMutation.data.results.length > 0 && (
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {crawlMutation.data.results.map((r, idx) => (
                <span
                  key={r.sourceId || idx}
                  className={`rounded px-2 py-0.5 font-medium ${
                    r.status === 'success'
                      ? 'bg-white/70 text-emerald-800 dark:bg-slate-900/60 dark:text-emerald-300'
                      : 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200'
                  }`}
                >
                  {r.platform || r.name}:{' '}
                  {r.status === 'success'
                    ? `${r.fetched} fetched (+${r.storedNew} new)`
                    : r.error || 'failed'}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          title="Applications This Week"
          value={totals.applicationsThisWeek}
          subtitle={`${totals.appliedTotal} total applied across ${totals.totalJobs} tracked`}
          icon={Send}
          tone="brand"
        />
        <MetricCard
          title="Response Rate"
          value={`${totals.responseRate}%`}
          subtitle={`${totals.respondedTotal} of ${totals.appliedTotal} applied received a response`}
          icon={TrendingUp}
          tone="emerald"
        />
        <MetricCard
          title="Interviews"
          value={totals.activeInterviews}
          subtitle={`${totals.interviewsReached} reached interview stage (${totals.offers} offers)`}
          icon={Users}
          tone="amber"
        />
        <MetricCard
          title="Overdue Follow-ups"
          value={totals.overdueFollowUpsCount}
          subtitle={
            totals.overdueFollowUpsCount > 0
              ? 'Action needed on active applications'
              : 'All follow-ups on track'
          }
          icon={totals.overdueFollowUpsCount > 0 ? AlertCircle : CheckCircle2}
          tone={totals.overdueFollowUpsCount > 0 ? 'rose' : 'emerald'}
        />
      </div>

      {/* Weekly Applications + Stage Distribution */}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="card p-5 lg:col-span-2">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Applications per Week
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">Last 8 weeks</p>
            </div>
          </div>

          <div className="flex h-48 items-end gap-2 pt-4 sm:gap-4">
            {applicationsPerWeek.map((week) => {
              const heightPct = Math.round((week.count / maxWeekly) * 100);
              return (
                <div key={week.weekStart} className="flex flex-1 flex-col items-center gap-2">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    {week.count}
                  </span>
                  <div className="flex h-32 w-full items-end rounded-lg bg-slate-100 p-1 dark:bg-slate-800/70">
                    <div
                      style={{ height: `${Math.max(week.count > 0 ? 12 : 4, heightPct)}%` }}
                      className={`w-full rounded-md transition-all ${
                        week.count > 0
                          ? 'bg-brand-600 dark:bg-brand-500'
                          : 'bg-slate-300/60 dark:bg-slate-700/60'
                      }`}
                      title={`Week of ${week.weekStart}: ${week.count} applications`}
                    />
                  </div>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    {week.weekStart.slice(5)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="card p-5">
          <h2 className="mb-4 text-base font-semibold text-slate-900 dark:text-white">
            Pipeline Breakdown
          </h2>
          <div className="space-y-3">
            {Object.entries(statusCounts).map(([status, count]) => {
              const pct =
                totals.totalJobs > 0 ? Math.round((count / totals.totalJobs) * 100) : 0;
              return (
                <div key={status} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className={`rounded-md px-2 py-0.5 font-medium ${STATUS_BADGE_STYLES[status]}`}>
                      {status}
                    </span>
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      {count} ({pct}%)
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                    <div
                      className="h-full rounded-full bg-brand-600 dark:bg-brand-500"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Follow-ups & Recent Activity */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="card p-5">
          <div className="mb-4 flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-rose-600 dark:text-rose-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Overdue & Upcoming Follow-ups
            </h2>
          </div>

          {overdueFollowUps.length === 0 && upcomingFollowUps.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">
              No overdue or upcoming follow-ups scheduled in the next 7 days.
            </p>
          ) : (
            <div className="space-y-2.5">
              {overdueFollowUps.map((item) => (
                <Link
                  key={item.jobId}
                  to={`/tracker?job=${item.jobId}`}
                  className="flex items-center justify-between rounded-lg border border-rose-200 bg-rose-50/70 p-3 transition hover:bg-rose-50 dark:border-rose-900/50 dark:bg-rose-950/30 dark:hover:bg-rose-950/50"
                >
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      {item.title} — {item.company}
                    </p>
                    <p className="text-xs text-rose-700 dark:text-rose-300">
                      Due {new Date(item.followUpDate).toLocaleDateString()} ({item.daysOverdue}d
                      overdue)
                    </p>
                  </div>
                  <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${STATUS_BADGE_STYLES[item.status]}`}>
                    {item.status}
                  </span>
                </Link>
              ))}

              {upcomingFollowUps.map((item) => (
                <Link
                  key={item.jobId}
                  to={`/tracker?job=${item.jobId}`}
                  className="flex items-center justify-between rounded-lg border border-slate-200 p-3 transition hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
                >
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      {item.title} — {item.company}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Follow up on {new Date(item.followUpDate).toLocaleDateString()} (in{' '}
                      {item.daysUntil}d)
                    </p>
                  </div>
                  <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${STATUS_BADGE_STYLES[item.status]}`}>
                    {item.status}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className="card p-5">
          <h2 className="mb-4 text-base font-semibold text-slate-900 dark:text-white">
            Recent Activity
          </h2>
          {recentActivity.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">
              No application activity yet. Add your first job in the Job Tracker.
            </p>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {recentActivity.slice(0, 8).map((ev, idx) => (
                <div key={`${ev.jobId}-${idx}`} className="py-2.5 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-900 dark:text-white">
                      {ev.title} · {ev.company}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {new Date(ev.changedAt).toLocaleDateString()}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                    {ev.note || (ev.fromStatus ? `${ev.fromStatus} -> ${ev.toStatus}` : ev.toStatus)}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Top Discovered Jobs Feed Right on Dashboard */}
      <div className="card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Radar className="h-5 w-5 text-brand-600" />
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Discovered Job Positions ({inboxJobs.length})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Top matches ranked against your resume.
              </p>
            </div>
          </div>
          <Link
            to="/discover"
            className="inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:underline dark:text-brand-400"
          >
            <span>Open Full Discovery Hub</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        {loadingInbox ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">Loading discovered positions...</p>
        ) : inboxJobs.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-slate-200 p-4 dark:border-slate-800">
            <p className="text-sm text-slate-600 dark:text-slate-400">
              No discovered job positions in your Inbox yet. Click <strong>Crawl Public Jobs</strong>{' '}
              to fetch live postings automatically.
            </p>
            <button
              type="button"
              onClick={() => crawlMutation.mutate()}
              disabled={crawlMutation.isPending}
              className="btn-primary text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${crawlMutation.isPending ? 'animate-spin' : ''}`} />
              <span>{crawlMutation.isPending ? 'Crawling...' : 'Crawl Jobs Now'}</span>
            </button>
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {inboxJobs.slice(0, 6).map((job) => (
              <div
                key={job._id}
                className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 p-3.5 text-xs dark:border-slate-800"
              >
                <div className="space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    {isSafeHttpUrl(job.link) ? (
                      <a
                        href={job.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-slate-900 hover:text-brand-600 dark:text-white dark:hover:text-brand-400"
                      >
                        <span className="line-clamp-1">{job.title}</span>
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    ) : (
                      <span className="font-semibold text-slate-900 dark:text-white line-clamp-1">
                        {job.title}
                      </span>
                    )}
                    <span className="shrink-0 rounded bg-brand-50 px-1.5 py-0.5 text-[10px] font-bold text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
                      {job.matchScore ?? 0}%
                    </span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300">
                    {job.company}
                    {job.location ? ` • ${job.location}` : ''}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Source: {job.platform} · Verdict: <strong>{job.verdict || 'Maybe'}</strong>
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {isSafeHttpUrl(job.link) && (
                    <a
                      href={job.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-secondary flex-1 py-1.5 text-xs"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>Open Listing</span>
                    </a>
                  )}

                  <button
                    type="button"
                    disabled={saveInboxMutation.isPending}
                    onClick={() => saveInboxMutation.mutate(job._id)}
                    className="btn-secondary flex-1 py-1.5 text-xs"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5 text-brand-600" />
                    <span>Save to Tracker</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function MetricCard({ title, value, subtitle, icon: Icon, tone }) {
  const toneClasses = {
    brand: 'bg-brand-50 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300',
    emerald: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300',
    amber: 'bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300',
    rose: 'bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300',
  };

  return (
    <div className="card p-5">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{title}</p>
          <p className="mt-2 text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            {value}
          </p>
        </div>
        <div className={`rounded-xl p-2.5 ${toneClasses[tone]}`}>
          <Icon className="h-5 w-5" />
        </div>
      </div>
      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
    </div>
  );
}
