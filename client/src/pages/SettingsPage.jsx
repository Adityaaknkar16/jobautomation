import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Info, Key, Save, Sliders, Trash2 } from 'lucide-react';
import { api } from '../lib/api.js';

export function SettingsPage() {
  const queryClient = useQueryClient();
  const [keyForm, setKeyForm] = useState({
    provider: 'openrouter',
    apiKey: '',
    defaultModel: 'google/gemma-4-26b-a4b-it',
    isPreferred: true,
  });
  const [dealForm, setDealForm] = useState({
    minSalaryAnnual: 0,
    salaryCurrency: 'INR',
    allowedLocationsText: '',
    excludedCompaniesText: '',
    excludedKeywordsText: '',
    maxExperienceGapYears: 2,
    weights: { skills: 40, experience: 20, salary: 15, location: 15, quality: 10 },
  });
  const [msg, setMsg] = useState({ type: '', text: '' });

  const { data: keysData } = useQuery({
    queryKey: ['ai', 'keys'],
    queryFn: () => api.get('/ai/keys'),
  });

  const { data: dealData } = useQuery({
    queryKey: ['profile', 'dealbreakers'],
    queryFn: () => api.get('/profile/dealbreakers'),
  });

  useEffect(() => {
    if (dealData?.dealbreakers) {
      const d = dealData.dealbreakers;
      setDealForm({
        minSalaryAnnual: d.minSalaryAnnual ?? 0,
        salaryCurrency: d.salaryCurrency || 'INR',
        allowedLocationsText: (d.allowedLocations || []).join(', '),
        excludedCompaniesText: (d.excludedCompanies || []).join(', '),
        excludedKeywordsText: (d.excludedKeywords || []).join(', '),
        maxExperienceGapYears: d.maxExperienceGapYears ?? 2,
        weights: d.weights || { skills: 40, experience: 20, salary: 15, location: 15, quality: 10 },
      });
    }
  }, [dealData]);

  const saveKeyMutation = useMutation({
    mutationFn: (payload) => api.put('/ai/keys', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ai', 'keys'] });
      setKeyForm((prev) => ({ ...prev, apiKey: '' }));
      setMsg({ type: 'success', text: 'API key encrypted and stored in your vault.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const deleteKeyMutation = useMutation({
    mutationFn: (provider) => api.delete(`/ai/keys/${provider}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ai', 'keys'] });
      setMsg({ type: 'success', text: 'API key removed.' });
    },
  });

  const saveDealbreakersMutation = useMutation({
    mutationFn: (payload) => api.put('/profile/dealbreakers', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['profile', 'dealbreakers'] });
      setMsg({ type: 'success', text: 'Dealbreakers and verdict weights saved.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const splitList = (str) =>
    str
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  const savedKeys = keysData?.keys || [];
  const envFallback = keysData?.envFallbackAvailable || {};

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          AI Keys & Decision Rules
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Store your encrypted AI provider API keys and configure "Should I apply?" dealbreakers.
        </p>
      </div>

      <div className="flex items-start gap-2.5 rounded-xl border border-brand-200 bg-brand-50/70 p-4 text-xs text-brand-900 dark:border-brand-900/50 dark:bg-brand-950/30 dark:text-brand-200">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          <strong>Data notice:</strong> When you trigger AI features (Tailor, Outreach), relevant
          resume text and prompts are sent to your selected provider (OpenRouter or Google Gemini).
          Stored keys are encrypted with your personal AES-256-GCM DEK and are never returned to the
          browser after saving.
        </span>
      </div>

      {msg.text && (
        <div
          className={`rounded-lg border px-4 py-3 text-sm ${
            msg.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300'
              : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300'
          }`}
        >
          {msg.text}
        </div>
      )}

      {/* AI Keys */}
      <div className="grid gap-6 lg:grid-cols-2">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setMsg({ type: '', text: '' });
            saveKeyMutation.mutate(keyForm);
          }}
          className="card space-y-4 p-6"
        >
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
            <Key className="h-4 w-4 text-brand-600" />
            <span>Add / Update AI Provider Key</span>
          </h2>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Provider
              </span>
              <select
                value={keyForm.provider}
                onChange={(e) => {
                  const provider = e.target.value;
                  setKeyForm({
                    ...keyForm,
                    provider,
                    defaultModel:
                      provider === 'gemini' ? 'gemini-2.5-flash' : 'google/gemma-4-26b-a4b-it',
                  });
                }}
                className="input-field"
              >
                <option value="gemini">Google Gemini</option>
                <option value="openrouter">OpenRouter</option>
              </select>
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Default Model
              </span>
              <input
                type="text"
                value={keyForm.defaultModel}
                onChange={(e) => setKeyForm({ ...keyForm, defaultModel: e.target.value })}
                className="input-field font-mono text-xs"
              />
            </label>
          </div>

          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              API Key (encrypted at rest; never sent back)
            </span>
            <input
              type="password"
              required
              value={keyForm.apiKey}
              onChange={(e) => setKeyForm({ ...keyForm, apiKey: e.target.value })}
              placeholder={keyForm.provider === 'gemini' ? 'AIza...' : 'sk-or-v1-...'}
              className="input-field font-mono text-xs"
            />
          </label>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={keyForm.isPreferred}
              onChange={(e) => setKeyForm({ ...keyForm, isPreferred: e.target.checked })}
              className="h-4 w-4 rounded border-slate-300 text-brand-600"
            />
            <span>Use as my preferred default AI provider</span>
          </label>

          <button type="submit" disabled={saveKeyMutation.isPending} className="btn-primary">
            <Save className="h-4 w-4" />
            <span>{saveKeyMutation.isPending ? 'Encrypting...' : 'Save Encrypted Key'}</span>
          </button>
        </form>

        <div className="card space-y-4 p-6">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Saved AI Keys
          </h2>
          {savedKeys.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No personal vault keys saved yet.
              {(envFallback.gemini || envFallback.openrouter) &&
                ' Server .env fallback key is currently detected.'}
            </p>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {savedKeys.map((k) => (
                <div key={k.provider} className="flex items-center justify-between py-3 text-xs">
                  <div>
                    <p className="font-semibold capitalize text-slate-900 dark:text-white">
                      {k.provider}{' '}
                      <span className="ml-1 font-mono text-slate-500">••••{k.last4}</span>
                      {k.isPreferred && (
                        <span className="ml-2 rounded bg-brand-50 px-1.5 py-0.5 text-[10px] font-semibold text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
                          Preferred
                        </span>
                      )}
                    </p>
                    <p className="text-slate-500 dark:text-slate-400">Model: {k.defaultModel}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => deleteKeyMutation.mutate(k.provider)}
                    className="btn-secondary px-2.5 py-1 text-xs text-rose-600 dark:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Dealbreakers & Weights */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setMsg({ type: '', text: '' });
          saveDealbreakersMutation.mutate({
            minSalaryAnnual: Number(dealForm.minSalaryAnnual || 0),
            salaryCurrency: dealForm.salaryCurrency,
            allowedLocations: splitList(dealForm.allowedLocationsText),
            excludedCompanies: splitList(dealForm.excludedCompaniesText),
            excludedKeywords: splitList(dealForm.excludedKeywordsText),
            maxExperienceGapYears: Number(dealForm.maxExperienceGapYears || 0),
            weights: dealForm.weights,
          });
        }}
        className="card space-y-5 p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 dark:border-slate-800">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <Sliders className="h-4 w-4 text-brand-600" />
              <span>"Should I Apply?" Dealbreakers & Scoring Weights</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Deterministic rules evaluated for every job in your tracker.
            </p>
          </div>
          <button
            type="submit"
            disabled={saveDealbreakersMutation.isPending}
            className="btn-primary"
          >
            <Save className="h-4 w-4" />
            <span>Save Rules</span>
          </button>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Minimum Annual Salary
            </span>
            <input
              type="number"
              min="0"
              value={dealForm.minSalaryAnnual}
              onChange={(e) => setDealForm({ ...dealForm, minSalaryAnnual: e.target.value })}
              placeholder="e.g. 2400000"
              className="input-field"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Salary Currency
            </span>
            <input
              type="text"
              value={dealForm.salaryCurrency}
              onChange={(e) => setDealForm({ ...dealForm, salaryCurrency: e.target.value })}
              className="input-field"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Max Experience Stretch (years)
            </span>
            <input
              type="number"
              min="0"
              max="20"
              value={dealForm.maxExperienceGapYears}
              onChange={(e) => setDealForm({ ...dealForm, maxExperienceGapYears: e.target.value })}
              className="input-field"
            />
          </label>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Allowed Locations (comma-separated)
            </span>
            <input
              type="text"
              value={dealForm.allowedLocationsText}
              onChange={(e) => setDealForm({ ...dealForm, allowedLocationsText: e.target.value })}
              placeholder="Bengaluru, Remote, Pune"
              className="input-field"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Excluded Companies
            </span>
            <input
              type="text"
              value={dealForm.excludedCompaniesText}
              onChange={(e) => setDealForm({ ...dealForm, excludedCompaniesText: e.target.value })}
              placeholder="Company X, Agency Y"
              className="input-field"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Excluded Keywords
            </span>
            <input
              type="text"
              value={dealForm.excludedKeywordsText}
              onChange={(e) => setDealForm({ ...dealForm, excludedKeywordsText: e.target.value })}
              placeholder="unpaid, crypto, 6 days a week"
              className="input-field"
            />
          </label>
        </div>

        <div>
          <p className="mb-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
            Verdict Weights
          </p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {Object.entries(dealForm.weights).map(([k, val]) => (
              <label key={k} className="block">
                <span className="mb-1 block text-[11px] capitalize text-slate-500">{k}</span>
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={val}
                  onChange={(e) =>
                    setDealForm({
                      ...dealForm,
                      weights: { ...dealForm.weights, [k]: Number(e.target.value) },
                    })
                  }
                  className="input-field text-xs"
                />
              </label>
            ))}
          </div>
        </div>
      </form>
    </div>
  );
}
