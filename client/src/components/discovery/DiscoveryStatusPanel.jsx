import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Activity, AlertTriangle, Bug, CheckCircle2, Play, ShieldAlert, XCircle } from 'lucide-react';
import { api } from '../../lib/api.js';

const HEALTH_BADGES = {
  healthy: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
  idle: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  degraded: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
  failing: 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300',
  disabled: 'bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200',
};

export function DiscoveryStatusPanel() {
  const [debugUrl, setDebugUrl] = useState('');
  const [debugResult, setDebugResult] = useState(null);
  const [testResult, setTestResult] = useState(null);
  const [rawPayloadView, setRawPayloadView] = useState(null);
  const [sourceFilter, setSourceFilter] = useState('');
  const [healthFilter, setHealthFilter] = useState('all');

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['discover', 'status'],
    queryFn: () => api.get('/discover/status'),
  });

  const debugMutation = useMutation({
    mutationFn: (url) => api.post('/discover/debug-url', { url }),
    onSuccess: (res) => setDebugResult(res),
    onError: (err) =>
      setDebugResult({
        kept: false,
        droppedAt: 'request_error',
        stages: [{ stage: 'request', passed: false, detail: err.message }],
      }),
  });

  const testSourceMutation = useMutation({
    mutationFn: (id) => api.post(`/sources/${id}/test`, {}),
    onSuccess: (res, id) => setTestResult({ sourceId: id, ...res }),
    onError: (err, id) => setTestResult({ sourceId: id, ok: false, error: err.message }),
  });

  const toggleRawCaptureMutation = useMutation({
    mutationFn: ({ id, captureRawPayloads }) => api.patch(`/sources/${id}`, { captureRawPayloads }),
    onSuccess: () => refetch(),
  });

  const loadRawPayloadsMutation = useMutation({
    mutationFn: (id) => api.get(`/discover/raw-payloads/${id}`),
    onSuccess: (res, id) => setRawPayloadView({ sourceId: id, payloads: res.payloads || [] }),
  });

  const sources = data?.sources || [];
  const filteredSources = sources.filter((s) => {
    if (healthFilter !== 'all' && s.health !== healthFilter) return false;
    if (sourceFilter.trim()) {
      const q = sourceFilter.trim().toLowerCase();
      return `${s.name} ${s.platform} ${s.companyIdentifier || ''}`.toLowerCase().includes(q);
    }
    return true;
  });
  const trackedCompaniesCount = data?.trackedCompaniesCount ?? sources.length;
  const events = data?.events || [];
  const recentRuns = data?.recentRuns || [];
  const ingestErrorCount = data?.ingestErrorCount ?? 0;
  const attributions = data?.attributions || {};

  return (
    <div className="space-y-6">
      {/* Debug URL Stage Tracer */}
      <div className="card space-y-4 p-5">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
            <Bug className="h-4 w-4 text-brand-600" />
            <span>Why Was This Job Filtered? (URL Debugger)</span>
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Paste any job URL to trace domain checks, SSRF, robots.txt, extraction, hard filters, and 6-part scoring.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (debugUrl.trim()) debugMutation.mutate(debugUrl.trim());
          }}
          className="flex flex-wrap gap-2"
        >
          <input
            type="url"
            required
            value={debugUrl}
            onChange={(e) => setDebugUrl(e.target.value)}
            placeholder="https://boards.greenhouse.io/postman/jobs/..."
            className="input-field flex-1 text-xs"
          />
          <button type="submit" disabled={debugMutation.isPending} className="btn-primary text-xs">
            {debugMutation.isPending ? 'Inspecting...' : 'Trace URL'}
          </button>
        </form>

        {debugResult && (
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/50">
            <div className="flex items-center gap-2 font-semibold">
              {debugResult.kept ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              ) : (
                <XCircle className="h-4 w-4 text-rose-600" />
              )}
              <span className="text-slate-900 dark:text-white">
                {debugResult.kept
                  ? `Kept & Scored (${debugResult.job?.matchScore ?? 0}/100)`
                  : `Dropped at stage: ${debugResult.droppedAt}`}
              </span>
            </div>
            <ul className="space-y-1 pl-1">
              {(debugResult.stages || []).map((st, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span
                    className={`mt-0.5 font-semibold ${
                      st.passed ? 'text-emerald-600' : 'text-rose-600'
                    }`}
                  >
                    [{st.passed ? 'PASS' : 'DROP'}]
                  </span>
                  <span className="text-slate-700 dark:text-slate-300">
                    <strong>{st.stage}:</strong> {st.detail}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Live Source Test Preview */}
      {testResult && (
        <div className="card space-y-2 border-brand-200 p-4 text-xs dark:border-brand-900/60">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-slate-900 dark:text-white">
              Live Source Test Result ({testResult.ok ? `HTTP ${testResult.rawStatus}` : 'Failed'})
            </h3>
            <button
              type="button"
              onClick={() => setTestResult(null)}
              className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
            >
              Close
            </button>
          </div>
          {testResult.ok ? (
            <div className="space-y-2">
              <p className="text-emerald-700 dark:text-emerald-300">
                Parsed {testResult.parsedCount} jobs in {testResult.durationMs}ms.
                {testResult.attribution ? ` (${testResult.attribution})` : ''}
              </p>
              {(testResult.sampleJobs || []).map((j, idx) => (
                <div key={idx} className="rounded bg-slate-50 p-2 dark:bg-slate-800/60">
                  <strong>{j.title}</strong> ({j.normalizedTitle}) @ {j.company} —{' '}
                  {j.location || j.remoteType} [{j.confidence}]
                </div>
              ))}
            </div>
          ) : (
            <p className="text-rose-600 dark:text-rose-400">
              {testResult.errorCode}: {testResult.error}
            </p>
          )}
        </div>
      )}

      {/* Per-Source Health Table */}
      <div className="card space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <Activity className="h-4 w-4 text-brand-600" />
              <span>
                Source &amp; Company Health ({sources.length} user sources · {trackedCompaniesCount} companies tracked)
              </span>
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              placeholder="Filter company/source..."
              className="input-field w-44 py-1 text-xs"
            />
            <select
              value={healthFilter}
              onChange={(e) => setHealthFilter(e.target.value)}
              className="input-field w-32 py-1 text-xs"
            >
              <option value="all">All Health</option>
              <option value="healthy">Healthy</option>
              <option value="failing">Failing</option>
              <option value="disabled">Disabled</option>
              <option value="idle">Idle</option>
            </select>
            <button type="button" onClick={() => refetch()} className="btn-secondary text-xs">
              Refresh Status
            </button>
          </div>
        </div>

        {isLoading ? (
          <p className="text-xs text-slate-500">Loading discovery telemetry...</p>
        ) : sources.length === 0 ? (
          <p className="text-xs text-slate-500">No configured sources yet.</p>
        ) : (
          <div className="max-h-[420px] overflow-x-auto overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                  <th className="py-2 pr-3 font-medium">Source</th>
                  <th className="py-2 pr-3 font-medium">Health</th>
                  <th className="py-2 pr-3 font-medium">Found / New / Upd / Closed</th>
                  <th className="py-2 pr-3 font-medium">Last Error / Reason</th>
                  <th className="py-2 pr-3 font-medium">Raw Debug (7d)</th>
                  <th className="py-2 font-medium">Test now</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredSources.slice(0, 100).map((s) => (
                  <tr key={s._id}>
                    <td className="py-2.5 pr-3">
                      <p className="font-medium text-slate-900 dark:text-white">{s.name}</p>
                      <p className="text-[11px] text-slate-500">
                        {s.platform} {s.origin !== 'manual' ? `(${s.origin})` : ''}
                        {s.lastRunAt ? ` · ${new Date(s.lastRunAt).toLocaleString()}` : ''}
                      </p>
                    </td>
                    <td className="py-2.5 pr-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium capitalize ${
                          HEALTH_BADGES[s.health] || HEALTH_BADGES.idle
                        }`}
                      >
                        {s.health}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 text-slate-700 dark:text-slate-300">
                      {s.lastFetchedCount} / +{s.lastStoredCount} / ~{s.lastUpdatedCount} /{' '}
                      {s.lastClosedCount}
                    </td>
                    <td className="max-w-xs py-2.5 pr-3 text-slate-600 dark:text-slate-400">
                      {s.lastErrorReason ? (
                        <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400">
                          <AlertTriangle className="h-3 w-3 shrink-0" />
                          <span>
                            {s.lastErrorReason}: {s.lastRunMessage}
                          </span>
                        </span>
                      ) : (
                        <span className="truncate">{s.lastRunMessage || 'OK'}</span>
                      )}
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            toggleRawCaptureMutation.mutate({
                              id: s._id,
                              captureRawPayloads: !s.captureRawPayloads,
                            })
                          }
                          className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                            s.captureRawPayloads
                              ? 'bg-brand-100 text-brand-800 dark:bg-brand-950/50 dark:text-brand-200'
                              : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                          }`}
                        >
                          {s.captureRawPayloads ? 'On' : 'Off'}
                        </button>
                        {s.captureRawPayloads && (
                          <button
                            type="button"
                            onClick={() => loadRawPayloadsMutation.mutate(s._id)}
                            className="text-[11px] text-brand-600 hover:underline dark:text-brand-400"
                          >
                            View
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5">
                      <button
                        type="button"
                        onClick={() => testSourceMutation.mutate(s._id)}
                        disabled={testSourceMutation.isPending}
                        className="btn-secondary px-2 py-1 text-[11px]"
                      >
                        <Play className="h-3 w-3" />
                        <span>Test now</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {rawPayloadView && (
        <div className="card space-y-2 p-4 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-slate-900 dark:text-white">
              Recent Compressed Raw Payloads (Last {rawPayloadView.payloads.length})
            </h3>
            <button
              type="button"
              onClick={() => setRawPayloadView(null)}
              className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
            >
              Close
            </button>
          </div>
          {rawPayloadView.payloads.length === 0 ? (
            <p className="text-slate-500">No captured raw payloads yet (run discovery once with capture On).</p>
          ) : (
            rawPayloadView.payloads.map((p) => (
              <div key={p._id} className="space-y-1 rounded border border-slate-200 p-2 dark:border-slate-800">
                <p className="text-[11px] text-slate-500">
                  {new Date(p.createdAt).toLocaleString()} · {p.byteSize} bytes gzipped · hash{' '}
                  <code>{p.contentHash.slice(0, 12)}</code>
                </p>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 text-[11px] dark:bg-slate-950">
                  {p.preview}
                </pre>
              </div>
            ))
          )}
        </div>
      )}

      {/* Recent Structured Events, Runs & Attributions */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="card space-y-2 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Recent Crawler Events ({recentRuns.length} runs, {ingestErrorCount} DLQ errors)
            </h3>
          </div>
          {events.length === 0 ? (
            <p className="text-xs text-slate-500">No events logged yet.</p>
          ) : (
            <ul className="max-h-56 space-y-1.5 overflow-y-auto text-xs">
              {events.map((ev) => (
                <li
                  key={ev._id}
                  className="rounded border border-slate-100 p-2 dark:border-slate-800"
                >
                  <span className="font-semibold capitalize">{ev.eventType.replace('_', ' ')}</span>{' '}
                  ({ev.platform}) —{' '}
                  <span className={ev.status === 'error' ? 'text-rose-600' : 'text-emerald-600'}>
                    {ev.status}
                  </span>
                  {ev.reasonCode ? ` [${ev.reasonCode}]` : ''}: {ev.message}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="card space-y-2 p-5">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-white">
            <ShieldAlert className="h-4 w-4 text-brand-600" />
            <span>API Attribution &amp; Data Sources</span>
          </h3>
          <div className="grid gap-2 text-xs">
            {Object.entries(attributions).map(([k, info]) => (
              <div key={k} className="flex items-center justify-between rounded bg-slate-50 px-3 py-1.5 dark:bg-slate-800/50">
                <span className="font-medium text-slate-800 dark:text-slate-200">{info.name}</span>
                <a
                  href={info.attributionUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-brand-600 hover:underline dark:text-brand-400"
                >
                  {info.attributionText}
                </a>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
