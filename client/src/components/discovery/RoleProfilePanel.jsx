import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, Plus, RefreshCw, Save, Sparkles, Trash2 } from 'lucide-react';
import { api } from '../../lib/api.js';

function splitCsv(text) {
  return String(text || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function RoleProfilePanel({ onProfileUpdated }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(null);
  const [msg, setMsg] = useState({ type: '', text: '' });
  const [previews, setPreviews] = useState(null);

  const { data, isLoading } = useQuery({
    queryKey: ['role-profile'],
    queryFn: () => api.get('/role-profile'),
  });

  useEffect(() => {
    const rp = data?.roleProfile;
    if (!rp) return;
    setForm({
      targetTitles: rp.targetTitles || [],
      titleSynonyms: rp.titleSynonyms || [],
      mustHaveSkillsText: (rp.mustHaveSkills || []).join(', '),
      niceToHaveSkillsText: (rp.niceToHaveSkills || []).join(', '),
      avoidSkillsText: (rp.avoidSkills || []).join(', '),
      experienceMin: rp.experienceMin ?? 0,
      experienceMax: rp.experienceMax ?? 3,
      employmentTypes: rp.employmentTypes || ['full_time'],
      locationsText: (rp.locations || []).join(', '),
      preferredCountriesText: (rp.preferredCountries || ['IN']).join(', '),
      preferredCitiesText: (rp.preferredCities || []).join(', '),
      remotePreference: rp.remotePreference || 'india_first',
      acceptedTimezoneOverlapHours: rp.acceptedTimezoneOverlapHours ?? 3,
      showVisaRelocationJobs: Boolean(rp.showVisaRelocationJobs),
      remoteFromIndia: rp.remoteFromIndia ?? true,
      allowWorldwideRemote: rp.allowWorldwideRemote ?? true,
      minSalary: rp.minSalary ?? '',
      minSalaryCurrency: rp.minSalaryCurrency || 'INR',
      excludedCompaniesText: (rp.excludedCompanies || []).join(', '),
      excludedKeywordsText: (rp.excludedKeywords || []).join(', '),
      language: rp.language || 'en',
      reviewed: Boolean(rp.reviewed),
      generatedFromResume: Boolean(rp.generatedFromResume),
    });
  }, [data]);

  const toPayload = () => ({
    targetTitles: (form?.targetTitles || []).filter((t) => t.title.trim()),
    titleSynonyms: (form?.titleSynonyms || []).filter((t) => t.title.trim()),
    mustHaveSkills: splitCsv(form?.mustHaveSkillsText),
    niceToHaveSkills: splitCsv(form?.niceToHaveSkillsText),
    avoidSkills: splitCsv(form?.avoidSkillsText),
    experienceMin: Number(form?.experienceMin || 0),
    experienceMax: Number(form?.experienceMax || 0),
    employmentTypes: form?.employmentTypes || ['full_time'],
    locations: splitCsv(form?.locationsText),
    preferredCountries: splitCsv(form?.preferredCountriesText).map((c) => c.toUpperCase()),
    preferredCities: splitCsv(form?.preferredCitiesText),
    remotePreference: form?.remotePreference || 'india_first',
    acceptedTimezoneOverlapHours: Math.max(0, Math.min(12, Number(form?.acceptedTimezoneOverlapHours ?? 3))),
    showVisaRelocationJobs: Boolean(form?.showVisaRelocationJobs),
    remoteFromIndia: Boolean(form?.remoteFromIndia),
    allowWorldwideRemote: Boolean(form?.allowWorldwideRemote),
    minSalary: form?.minSalary === '' || form?.minSalary === null ? null : Number(form.minSalary),
    minSalaryCurrency: form?.minSalaryCurrency || 'INR',
    excludedCompanies: splitCsv(form?.excludedCompaniesText),
    excludedKeywords: splitCsv(form?.excludedKeywordsText),
    language: form?.language || 'en',
    reviewed: true,
  });

  const saveMutation = useMutation({
    mutationFn: () => api.put('/role-profile', toPayload()),
    onSuccess: (res) => {
      queryClient.setQueryData(['role-profile'], res);
      queryClient.invalidateQueries({ queryKey: ['discover', 'inbox'] });
      queryClient.invalidateQueries({ queryKey: ['jobs', 'inbox'] });
      setMsg({ type: 'success', text: 'Role Profile saved and marked reviewed.' });
      if (onProfileUpdated) onProfileUpdated();
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Could not save Role Profile.' }),
  });

  const regenerateMutation = useMutation({
    mutationFn: () => api.post('/role-profile/generate', { useAiSynonyms: true }),
    onSuccess: (res) => {
      queryClient.setQueryData(['role-profile'], res);
      setMsg({
        type: 'success',
        text: 'Generated Role Profile & adjacent title synonyms from your Master Resume and Profile.',
      });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Regeneration failed.' }),
  });

  const previewMutation = useMutation({
    mutationFn: () => api.post('/role-profile/preview-matches', toPayload()),
    onSuccess: (res) => {
      setPreviews(res.previews || []);
      setMsg({ type: 'success', text: 'Previewed scoring across 20 sample jobs.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Preview failed.' }),
  });

  if (isLoading || !form) {
    return <div className="card p-6 text-sm text-slate-500">Loading Role Profile...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="card space-y-5 p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4 dark:border-slate-800">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900 dark:text-white">
              <Sparkles className="h-5 w-5 text-brand-600" />
              <span>Role Profile (Matching Target)</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {form.reviewed
                ? 'Reviewed profile active for job scoring & hard filters.'
                : 'Auto-generated from your resume/profile — review and tune weights below.'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => regenerateMutation.mutate()}
              disabled={regenerateMutation.isPending}
              className="btn-secondary text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${regenerateMutation.isPending ? 'animate-spin' : ''}`} />
              <span>Regenerate from Resume</span>
            </button>
            <button
              type="button"
              onClick={() => previewMutation.mutate()}
              disabled={previewMutation.isPending}
              className="btn-secondary text-xs"
            >
              <Eye className="h-3.5 w-3.5 text-brand-600" />
              <span>{previewMutation.isPending ? 'Scoring...' : 'Preview 20 Sample Matches'}</span>
            </button>
            <button
              type="button"
              onClick={() => saveMutation.mutate()}
              disabled={saveMutation.isPending}
              className="btn-primary text-xs"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{saveMutation.isPending ? 'Saving...' : 'Save & Mark Reviewed'}</span>
            </button>
          </div>
        </div>

        {msg.text && (
          <div
            className={`rounded-lg border px-4 py-2.5 text-xs ${
              msg.type === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300'
                : 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300'
            }`}
          >
            {msg.text}
          </div>
        )}

        {/* Target Titles + Weights */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Target Job Titles & Weights
            </span>
            <button
              type="button"
              onClick={() =>
                setForm((p) => ({
                  ...p,
                  targetTitles: [...p.targetTitles, { title: '', weight: 1.0, source: 'user' }],
                }))
              }
              className="inline-flex items-center gap-1 text-xs font-medium text-brand-600 hover:underline dark:text-brand-400"
            >
              <Plus className="h-3.5 w-3.5" /> Add Title
            </button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {form.targetTitles.map((item, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <input
                  type="text"
                  value={item.title}
                  placeholder="e.g. Backend Engineer"
                  onChange={(e) => {
                    const next = [...form.targetTitles];
                    next[idx] = { ...next[idx], title: e.target.value };
                    setForm((p) => ({ ...p, targetTitles: next }));
                  }}
                  className="input-field flex-1 text-xs"
                />
                <input
                  type="number"
                  step="0.1"
                  min="0.1"
                  max="3"
                  value={item.weight}
                  onChange={(e) => {
                    const next = [...form.targetTitles];
                    next[idx] = { ...next[idx], weight: Number(e.target.value) || 1 };
                    setForm((p) => ({ ...p, targetTitles: next }));
                  }}
                  className="input-field w-20 text-xs"
                  title="Weight (0.1 - 3.0)"
                />
                <button
                  type="button"
                  onClick={() =>
                    setForm((p) => ({
                      ...p,
                      targetTitles: p.targetTitles.filter((_, i) => i !== idx),
                    }))
                  }
                  className="rounded p-1.5 text-slate-400 hover:text-rose-600"
                  aria-label="Remove title"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
          {form.titleSynonyms?.length > 0 && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Synonyms & adjacent titles: {form.titleSynonyms.map((s) => s.title).join(', ')}
            </p>
          )}
        </div>

        {/* Skills */}
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Must-Have Skills (comma-separated)
            </span>
            <textarea
              rows={2}
              value={form.mustHaveSkillsText}
              onChange={(e) => setForm((p) => ({ ...p, mustHaveSkillsText: e.target.value }))}
              className="input-field text-xs"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Nice-to-Have Skills
            </span>
            <textarea
              rows={2}
              value={form.niceToHaveSkillsText}
              onChange={(e) => setForm((p) => ({ ...p, niceToHaveSkillsText: e.target.value }))}
              className="input-field text-xs"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Avoid Skills (Hard Exclude)
            </span>
            <textarea
              rows={2}
              value={form.avoidSkillsText}
              onChange={(e) => setForm((p) => ({ ...p, avoidSkillsText: e.target.value }))}
              placeholder="e.g. salesforce, cold calling"
              className="input-field text-xs"
            />
          </label>
        </div>

        {/* Experience, Locations, Salary */}
        <div className="grid gap-4 sm:grid-cols-4">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Min Experience (yrs)
            </span>
            <input
              type="number"
              min="0"
              max="50"
              value={form.experienceMin}
              onChange={(e) => setForm((p) => ({ ...p, experienceMin: e.target.value }))}
              className="input-field text-xs"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Max Experience (yrs)
            </span>
            <input
              type="number"
              min="0"
              max="50"
              value={form.experienceMax}
              onChange={(e) => setForm((p) => ({ ...p, experienceMax: e.target.value }))}
              className="input-field text-xs"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Min Annual Salary (optional)
            </span>
            <input
              type="number"
              min="0"
              value={form.minSalary}
              onChange={(e) => setForm((p) => ({ ...p, minSalary: e.target.value }))}
              placeholder="e.g. 1200000"
              className="input-field text-xs"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Currency
            </span>
            <input
              type="text"
              value={form.minSalaryCurrency}
              onChange={(e) => setForm((p) => ({ ...p, minSalaryCurrency: e.target.value }))}
              className="input-field text-xs"
            />
          </label>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Locations (cities, India, Remote)
            </span>
            <input
              type="text"
              value={form.locationsText}
              onChange={(e) => setForm((p) => ({ ...p, locationsText: e.target.value }))}
              className="input-field text-xs"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Excluded Companies
            </span>
            <input
              type="text"
              value={form.excludedCompaniesText}
              onChange={(e) => setForm((p) => ({ ...p, excludedCompaniesText: e.target.value }))}
              className="input-field text-xs"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Excluded Keywords
            </span>
            <input
              type="text"
              value={form.excludedKeywordsText}
              onChange={(e) => setForm((p) => ({ ...p, excludedKeywordsText: e.target.value }))}
              placeholder="e.g. unpaid, php"
              className="input-field text-xs"
            />
          </label>
        </div>

        <div className="grid gap-4 rounded-xl border border-indigo-200/70 bg-indigo-50/40 p-4 sm:grid-cols-2 lg:grid-cols-4 dark:border-indigo-900/50 dark:bg-indigo-950/20">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Preferred Countries (ISO order)
            </span>
            <input
              type="text"
              value={form.preferredCountriesText}
              onChange={(e) => setForm((p) => ({ ...p, preferredCountriesText: e.target.value }))}
              placeholder="IN, SG, AE"
              className="input-field text-xs"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Preferred Cities (ranked priority)
            </span>
            <input
              type="text"
              value={form.preferredCitiesText}
              onChange={(e) => setForm((p) => ({ ...p, preferredCitiesText: e.target.value }))}
              placeholder="Bengaluru, Pune, Hyderabad, Mumbai"
              className="input-field text-xs"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Remote Priority Mode
            </span>
            <select
              value={form.remotePreference}
              onChange={(e) => setForm((p) => ({ ...p, remotePreference: e.target.value }))}
              className="input-field text-xs"
            >
              <option value="india_first">India-first (India + Remote IN first)</option>
              <option value="remote_only">Remote only</option>
              <option value="hybrid_ok">Hybrid &amp; Onsite welcome</option>
              <option value="any">Any location</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Min Timezone Overlap (hrs w/ IST)
            </span>
            <input
              type="number"
              min="0"
              max="12"
              value={form.acceptedTimezoneOverlapHours}
              onChange={(e) =>
                setForm((p) => ({ ...p, acceptedTimezoneOverlapHours: e.target.value }))
              }
              className="input-field text-xs"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-5 text-xs text-slate-700 dark:text-slate-300">
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={Boolean(form.remoteFromIndia)}
              onChange={(e) => setForm((p) => ({ ...p, remoteFromIndia: e.target.checked }))}
              className="h-4 w-4 rounded border-slate-300 text-brand-600"
            />
            <span>Remote from India enabled</span>
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={Boolean(form.allowWorldwideRemote)}
              onChange={(e) => setForm((p) => ({ ...p, allowWorldwideRemote: e.target.checked }))}
              className="h-4 w-4 rounded border-slate-300 text-brand-600"
            />
            <span>Include Worldwide Remote roles</span>
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={Boolean(form.showVisaRelocationJobs)}
              onChange={(e) => setForm((p) => ({ ...p, showVisaRelocationJobs: e.target.checked }))}
              className="h-4 w-4 rounded border-slate-300 text-brand-600"
            />
            <span>Show jobs that need visa or relocation</span>
          </label>
        </div>
      </div>

      {/* Preview 20 Sample Jobs */}
      {Array.isArray(previews) && (
        <div className="card space-y-3 p-5">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Sample Role Profile Match Preview ({previews.length} jobs)
          </h3>
          <div className="max-h-96 space-y-2 overflow-y-auto pr-1 text-xs">
            {previews.map((item, idx) => (
              <div
                key={idx}
                className={`rounded-lg border p-3 ${
                  item.filteredOut
                    ? 'border-rose-200 bg-rose-50/60 dark:border-rose-900/50 dark:bg-rose-950/20'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {item.title}
                    </span>{' '}
                    <span className="text-slate-500 dark:text-slate-400">
                      @ {item.company} • {item.location || item.remoteType}
                    </span>
                  </div>
                  {item.filteredOut ? (
                    <span className="rounded bg-rose-100 px-2 py-0.5 font-semibold text-rose-700 dark:bg-rose-900/50 dark:text-rose-200">
                      Filtered out ({item.filterStage})
                    </span>
                  ) : (
                    <span className="rounded bg-brand-50 px-2 py-0.5 font-bold text-brand-700 dark:bg-brand-500/20 dark:text-brand-300">
                      {item.matchScore}% match
                    </span>
                  )}
                </div>
                {item.scoreBreakdown && (
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    Breakdown: Title {item.scoreBreakdown.title}/30 · Skills{' '}
                    {item.scoreBreakdown.skills}/30 · Exp {item.scoreBreakdown.experience}/15 · Loc{' '}
                    {item.scoreBreakdown.location}/10 · Salary {item.scoreBreakdown.salary}/5 · Fresh{' '}
                    {item.scoreBreakdown.freshness}/10
                  </p>
                )}
                {item.whyMatched?.length > 0 && (
                  <p className="mt-1 text-emerald-700 dark:text-emerald-300">
                    Why: {item.whyMatched.join(' ')}
                  </p>
                )}
                {item.whatsMissing?.length > 0 && (
                  <p className="mt-0.5 text-amber-700 dark:text-amber-300">
                    Missing / Note: {item.whatsMissing.join(' ')}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
