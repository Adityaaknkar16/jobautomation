import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Coins, Info, Save } from 'lucide-react';
import { api } from '../lib/api.js';

export function SpendingPage() {
  const queryClient = useQueryClient();
  const [monthlyCapUsd, setMonthlyCapUsd] = useState(10);
  const [warningThresholdPercent, setWarningThresholdPercent] = useState(80);
  const [perFeatureLimits, setPerFeatureLimits] = useState({});
  const [savedMsg, setSavedMsg] = useState({ type: '', text: '' });

  const { data, isLoading } = useQuery({
    queryKey: ['ai', 'spending'],
    queryFn: () => api.get('/ai/spending'),
  });

  useEffect(() => {
    if (data?.config) {
      setMonthlyCapUsd(data.config.monthlyCapUsd ?? 10);
      setWarningThresholdPercent(data.config.warningThresholdPercent ?? 80);
      setPerFeatureLimits(data.config.perFeatureLimits || {});
    }
  }, [data]);

  const updateMutation = useMutation({
    mutationFn: (payload) => api.put('/ai/spending', payload),
    onSuccess: (res) => {
      queryClient.setQueryData(['ai', 'spending'], res);
      setSavedMsg({ type: 'success', text: 'Spending cap and per-feature rate limits saved.' });
    },
    onError: (err) => {
      setSavedMsg({ type: 'error', text: err.message || 'Could not save spending limits.' });
    },
  });

  if (isLoading) {
    return <div className="text-sm text-slate-500">Loading AI spending meter...</div>;
  }

  const { summary, pricingTable, pricingUpdatedAt, pricingDisclaimer } = data || {};
  const month = summary?.month || {};
  const today = summary?.today || {};
  const dailySeries = summary?.dailySeries || [];
  const maxDailyCost = Math.max(0.01, ...dailySeries.map((d) => d.costUsd || 0));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          AI Spending Meter & Limits
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Track input/output token estimates, set hard monthly caps, and prevent runaway request
          loops.
        </p>
      </div>

      {month.capReached ? (
        <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
          <span>
            <strong>Monthly cap reached:</strong> AI features are paused at $
            {month.costUsd?.toFixed(4)} / ${month.capUsd?.toFixed(2)}. Increase your cap below to
            resume.
          </span>
        </div>
      ) : month.warningReached ? (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
          <span>
            You have used {month.percentUsed}% of your ${month.capUsd?.toFixed(2)} monthly AI cap.
          </span>
        </div>
      ) : null}

      {/* Summary KPIs */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="card p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Today</p>
          <p className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">
            ${(today.costUsd || 0).toFixed(4)}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {(today.tokens || 0).toLocaleString()} tokens
          </p>
        </div>

        <div className="card p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            This Month vs Cap
          </p>
          <p className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">
            ${(month.costUsd || 0).toFixed(4)}{' '}
            <span className="text-sm font-normal text-slate-500">
              / ${(month.capUsd || 0).toFixed(2)}
            </span>
          </p>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            <div
              style={{ width: `${Math.min(100, month.percentUsed || 0)}%` }}
              className={`h-full rounded-full ${
                month.capReached
                  ? 'bg-rose-600'
                  : month.warningReached
                    ? 'bg-amber-500'
                    : 'bg-brand-600'
              }`}
            />
          </div>
        </div>

        <div className="card p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Monthly Tokens
          </p>
          <p className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">
            {(month.totalTokens || 0).toLocaleString()}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {(month.inputTokens || 0).toLocaleString()} in ·{' '}
            {(month.outputTokens || 0).toLocaleString()} out
          </p>
        </div>
      </div>

      {/* 14-day Chart & Settings */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="card p-5">
          <h2 className="mb-4 flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
            <Coins className="h-4 w-4 text-brand-600" />
            <span>Last 14 Days Estimated Spend</span>
          </h2>
          <div className="flex h-40 items-end gap-1.5 pt-4">
            {dailySeries.map((day) => {
              const pct = Math.round(((day.costUsd || 0) / maxDailyCost) * 100);
              return (
                <div key={day.date} className="flex flex-1 flex-col items-center gap-1">
                  <div className="flex h-28 w-full items-end rounded bg-slate-100 p-0.5 dark:bg-slate-800">
                    <div
                      style={{ height: `${Math.max(day.costUsd > 0 ? 10 : 4, pct)}%` }}
                      className="w-full rounded bg-brand-600"
                      title={`${day.date}: $${day.costUsd.toFixed(4)} (${day.tokens} tokens)`}
                    />
                  </div>
                  <span className="text-[10px] text-slate-500">{day.date.slice(8)}</span>
                </div>
              );
            })}
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSavedMsg({ type: '', text: '' });
            updateMutation.mutate({
              monthlyCapUsd: Number(monthlyCapUsd),
              warningThresholdPercent: Number(warningThresholdPercent),
              perFeatureLimits,
            });
          }}
          className="card space-y-4 p-5"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Caps & Loop Protection
            </h2>
            <button type="submit" disabled={updateMutation.isPending} className="btn-primary text-xs">
              <Save className="h-4 w-4" />
              <span>Save Limits</span>
            </button>
          </div>

          {savedMsg.text && (
            <p
              className={`rounded-lg px-3 py-2 text-xs ${
                savedMsg.type === 'error'
                  ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/30 dark:text-rose-300'
                  : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300'
              }`}
            >
              {savedMsg.text}
            </p>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Monthly Cap (USD)
              </span>
              <input
                type="number"
                step="0.5"
                min="0"
                max="10000"
                value={monthlyCapUsd}
                onChange={(e) => setMonthlyCapUsd(e.target.value)}
                className="input-field"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Warning Threshold (%)
              </span>
              <input
                type="number"
                min="1"
                max="100"
                value={warningThresholdPercent}
                onChange={(e) => setWarningThresholdPercent(e.target.value)}
                className="input-field"
              />
            </label>
          </div>

          <div>
            <p className="mb-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
              Per-Feature Hourly Rate Limits (req/hr)
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {Object.entries(perFeatureLimits).map(([feature, limit]) => (
                <label key={feature} className="block">
                  <span className="mb-0.5 block text-[11px] capitalize text-slate-500">
                    {feature.replace('_', ' ')}
                  </span>
                  <input
                    type="number"
                    min="1"
                    max="500"
                    value={limit}
                    onChange={(e) =>
                      setPerFeatureLimits({
                        ...perFeatureLimits,
                        [feature]: Number(e.target.value),
                      })
                    }
                    className="input-field px-2 py-1 text-xs"
                  />
                </label>
              ))}
            </div>
          </div>
        </form>
      </div>

      {/* Pricing Table */}
      <div className="card space-y-3 p-5">
        <div className="flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
          <span>
            {pricingDisclaimer} (Table updated: {pricingUpdatedAt})
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                <th className="py-2 font-medium">Model</th>
                <th className="py-2 font-medium">Input ($ / 1M tokens)</th>
                <th className="py-2 font-medium">Output ($ / 1M tokens)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {Object.entries(pricingTable || {}).map(([model, rates]) => (
                <tr key={model}>
                  <td className="py-2 font-mono text-slate-800 dark:text-slate-200">{model}</td>
                  <td className="py-2 text-slate-600 dark:text-slate-400">${rates.inputUsdPer1M}</td>
                  <td className="py-2 text-slate-600 dark:text-slate-400">
                    ${rates.outputUsdPer1M}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
