import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Lock,
  Plus,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { api } from '../../lib/api.js';

const TYPE_LABELS = {
  ats_board: 'Company ATS Boards',
  aggregator: 'Aggregator APIs (India & Open Remote)',
  government: 'Official Govt & PSU Portals (.gov.in / .nic.in)',
  fresher_internship: 'Fresher & Internship Permitted Feeds',
  indian_employer: 'Indian Employer Career Pages (JSON-LD / Sitemap / RSS)',
  manual_only: 'Restricted Sites — Manual Links Only',
};

const STATUS_BADGE = {
  active: {
    label: 'Active',
    cls: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
    icon: CheckCircle2,
  },
  needs_key: {
    label: 'Needs key',
    cls: 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300',
    icon: KeyRound,
  },
  manual_links_only: {
    label: 'Manual links only',
    cls: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    icon: Lock,
  },
  disabled_after_errors: {
    label: 'Disabled after errors',
    cls: 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300',
    icon: AlertTriangle,
  },
};

export function SourceRegistryPanel() {
  const queryClient = useQueryClient();
  const [filterText, setFilterText] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [auditUrl, setAuditUrl] = useState('');
  const [auditName, setAuditName] = useState('');
  const [auditType, setAuditType] = useState('indian_employer');
  const [auditFeedback, setAuditFeedback] = useState(null);

  const { data, isLoading } = useQuery({
    queryKey: ['source-registry', statusFilter],
    queryFn: () =>
      api.get(
        `/source-registry?status=${encodeURIComponent(statusFilter)}`
      ),
  });

  const auditMutation = useMutation({
    mutationFn: () =>
      api.post('/source-registry/audit', {
        url: auditUrl.trim(),
        name: auditName.trim(),
        sourceType: auditType,
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['source-registry'] });
      setAuditFeedback({
        ok: Boolean(res?.allowed),
        message: res?.reason || 'Compliance review saved.',
        searchLink: res?.searchLink || '',
        status: res?.status || 'active',
      });
      if (res?.allowed) {
        setAuditUrl('');
        setAuditName('');
      }
    },
    onError: (err) => {
      setAuditFeedback({
        ok: false,
        message: err?.message || 'Site blocked by compliance gate.',
        searchLink: err?.details?.searchLink || '',
        status: 'manual_links_only',
      });
    },
  });

  const grouped = data?.grouped || {};
  const statusCounts = data?.statusCounts || {};
  const qLower = filterText.trim().toLowerCase();

  return (
    <div className="card space-y-5 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            <span>Compliance Gate &amp; India Source Registry</span>
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Every host is checked against robots.txt (24h cache), official ToS, and JobPilot&apos;s un-overridable denylist before requests are allowed.
          </p>
        </div>

        <div className="flex flex-wrap gap-2 text-[11px] font-medium">
          <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
            Active: {statusCounts.active || 0}
          </span>
          <span className="rounded-full bg-amber-50 px-2.5 py-1 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
            Needs key: {statusCounts.needs_key || 0}
          </span>
          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
            Manual links only: {statusCounts.manual_links_only || 0}
          </span>
          <span className="rounded-full bg-rose-50 px-2.5 py-1 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
            Disabled: {statusCounts.disabled_after_errors || 0}
          </span>
        </div>
      </div>

      {/* Audit New India Site Workflow */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (auditUrl.trim()) auditMutation.mutate();
        }}
        className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-900/50"
      >
        <p className="font-semibold text-slate-800 dark:text-slate-200">
          Audit &amp; Add New India Job Site (Checks robots.txt, Terms, Structured Data / API First)
        </p>
        <div className="grid gap-2 sm:grid-cols-12">
          <input
            type="text"
            value={auditName}
            onChange={(e) => setAuditName(e.target.value)}
            placeholder="Site Name (e.g. ISRO Careers)"
            className="input-field py-1.5 text-xs sm:col-span-3"
          />
          <input
            type="text"
            required
            value={auditUrl}
            onChange={(e) => setAuditUrl(e.target.value)}
            placeholder="https://careers.company.in or https://upsc.gov.in"
            className="input-field py-1.5 text-xs sm:col-span-5"
          />
          <select
            value={auditType}
            onChange={(e) => setAuditType(e.target.value)}
            className="input-field py-1.5 text-xs sm:col-span-2"
          >
            <option value="indian_employer">Employer Site</option>
            <option value="government">Govt (.gov.in)</option>
            <option value="fresher_internship">Fresher / Intern</option>
            <option value="ats_board">ATS Board</option>
          </select>
          <button
            type="submit"
            disabled={auditMutation.isPending}
            className="btn-primary py-1.5 text-xs sm:col-span-2"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{auditMutation.isPending ? 'Checking...' : 'Audit Site'}</span>
          </button>
        </div>

        {auditFeedback && (
          <div
            className={`flex flex-wrap items-center justify-between gap-2 rounded border px-3 py-2 text-xs ${
              auditFeedback.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200'
                : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200'
            }`}
          >
            <span>{auditFeedback.message}</span>
            {auditFeedback.searchLink && (
              <a
                href={auditFeedback.searchLink}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold underline"
              >
                <span>Open Search Link Instead</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        )}
      </form>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
          <input
            type="search"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Search registry by name, host, or platform..."
            className="input-field pl-8 py-1.5 text-xs"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="input-field w-auto py-1.5 text-xs"
        >
          <option value="all">All Statuses</option>
          <option value="active">Active</option>
          <option value="needs_key">Needs key</option>
          <option value="manual_links_only">Manual links only</option>
          <option value="disabled_after_errors">Disabled after errors</option>
        </select>
      </div>

      {isLoading ? (
        <p className="text-xs text-slate-500">Loading compliance source registry...</p>
      ) : (
        <div className="space-y-4">
          {Object.entries(TYPE_LABELS).map(([typeKey, groupTitle]) => {
            const list = (grouped[typeKey] || []).filter((item) =>
              !qLower
                ? true
                : `${item.name} ${item.host} ${item.platform} ${item.termsNote}`
                    .toLowerCase()
                    .includes(qLower)
            );
            if (list.length === 0) return null;

            return (
              <div key={typeKey} className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  {groupTitle} ({list.length})
                </h4>
                <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                  {list.slice(0, 50).map((entry) => {
                    const badge = STATUS_BADGE[entry.status] || STATUS_BADGE.active;
                    const Icon = badge.icon;
                    return (
                      <div
                        key={entry._id || `${entry.host}:${entry.platform}:${entry.companyIdentifier}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-800"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-slate-900 dark:text-white">
                              {entry.name}
                            </span>
                            <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                              {entry.host}
                            </code>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                              {entry.method}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
                            {entry.manualLinksOnly
                              ? `Why manual links only: ${entry.manualLinksReason || entry.termsNote}`
                              : entry.disabledReason || entry.termsNote || `Rate limit ${entry.rateLimit}ms`}
                          </p>
                        </div>
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.cls}`}
                        >
                          <Icon className="h-3 w-3" />
                          <span>{badge.label}</span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
