import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, ExternalLink, Play, Plus, Trash2 } from 'lucide-react';
import { api } from '../../lib/api.js';

export function SavedSearchesPanel() {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    name: '',
    keywordsText: '',
    locationsText: '',
    remoteType: 'all',
    jobType: 'all',
    region: 'all',
    minScore: 20,
  });
  const [runResult, setRunResult] = useState(null);
  const [msg, setMsg] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['discover', 'saved-searches'],
    queryFn: () => api.get('/discover/saved-searches'),
  });

  const createMutation = useMutation({
    mutationFn: (payload) => api.post('/discover/saved-searches', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['discover', 'saved-searches'] });
      setForm({
        name: '',
        keywordsText: '',
        locationsText: '',
        remoteType: 'all',
        jobType: 'all',
        region: 'all',
        minScore: 20,
      });
      setMsg('Saved search created.');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => api.delete(`/discover/saved-searches/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['discover', 'saved-searches'] }),
  });

  const runMutation = useMutation({
    mutationFn: (id) => api.post(`/discover/saved-searches/${id}/run`, {}),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['discover', 'saved-searches'] });
      setRunResult(res);
    },
  });

  const savedSearches = data?.savedSearches || [];

  return (
    <div className="space-y-6">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          createMutation.mutate({
            name: form.name.trim(),
            keywords: form.keywordsText.split(',').map((s) => s.trim()).filter(Boolean),
            locations: form.locationsText.split(',').map((s) => s.trim()).filter(Boolean),
            remoteType: form.remoteType,
            jobType: form.jobType,
            region: form.region,
            minScore: Number(form.minScore || 0),
          });
        }}
        className="card space-y-4 p-5"
      >
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
          <Bookmark className="h-4 w-4 text-brand-600" />
          <span>Create Saved Search</span>
        </h2>
        {msg && <p className="text-xs text-emerald-600 dark:text-emerald-400">{msg}</p>}

        <div className="grid gap-3 sm:grid-cols-3">
          <input
            type="text"
            required
            value={form.name}
            onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
            placeholder="Name (e.g. India Remote Node.js)"
            className="input-field text-xs"
          />
          <input
            type="text"
            value={form.keywordsText}
            onChange={(e) => setForm((p) => ({ ...p, keywordsText: e.target.value }))}
            placeholder="Keywords (node, react, java)"
            className="input-field text-xs"
          />
          <input
            type="text"
            value={form.locationsText}
            onChange={(e) => setForm((p) => ({ ...p, locationsText: e.target.value }))}
            placeholder="Locations (India, Remote)"
            className="input-field text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <select
            value={form.remoteType}
            onChange={(e) => setForm((p) => ({ ...p, remoteType: e.target.value }))}
            className="input-field w-auto text-xs"
          >
            <option value="all">Any Remote Mode</option>
            <option value="remote">Remote</option>
            <option value="hybrid">Hybrid</option>
            <option value="onsite">Onsite / WFO</option>
          </select>
          <select
            value={form.jobType}
            onChange={(e) => setForm((p) => ({ ...p, jobType: e.target.value }))}
            className="input-field w-auto text-xs"
          >
            <option value="all">All Types</option>
            <option value="full_time">Full-Time</option>
            <option value="internship">Internship</option>
          </select>
          <select
            value={form.region}
            onChange={(e) => setForm((p) => ({ ...p, region: e.target.value }))}
            className="input-field w-auto text-xs"
          >
            <option value="all">All Regions</option>
            <option value="india">India</option>
            <option value="worldwide">Worldwide Remote</option>
            <option value="other_countries">Other Countries</option>
          </select>
          <label className="inline-flex items-center gap-1.5">
            <span>Min Score:</span>
            <input
              type="number"
              min="0"
              max="100"
              value={form.minScore}
              onChange={(e) => setForm((p) => ({ ...p, minScore: e.target.value }))}
              className="input-field w-16 py-1 text-xs"
            />
          </label>
          <button type="submit" disabled={createMutation.isPending} className="btn-primary text-xs">
            <Plus className="h-3.5 w-3.5" />
            <span>Save Search</span>
          </button>
        </div>
      </form>

      <div className="space-y-3">
        {isLoading ? (
          <div className="card p-5 text-xs text-slate-500">Loading saved searches...</div>
        ) : savedSearches.length === 0 ? (
          <div className="card p-5 text-xs text-slate-500">No saved searches yet.</div>
        ) : (
          savedSearches.map((ss) => (
            <div key={ss._id} className="card flex flex-wrap items-center justify-between gap-3 p-4 text-xs">
              <div>
                <p className="font-semibold text-slate-900 dark:text-white">{ss.name}</p>
                <p className="text-slate-500 dark:text-slate-400">
                  Keywords: {(ss.keywords || []).join(', ') || 'From Role Profile'} · Region: {ss.region} · Min Score: {ss.minScore}%
                  {ss.lastRunAt ? ` · Last ran ${new Date(ss.lastRunAt).toLocaleString()} (${ss.lastMatchCount} hits)` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => runMutation.mutate(ss._id)}
                  disabled={runMutation.isPending}
                  className="btn-primary px-3 py-1.5 text-xs"
                >
                  <Play className="h-3 w-3" />
                  <span>{runMutation.isPending ? 'Running...' : 'Run Now'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => deleteMutation.mutate(ss._id)}
                  className="rounded p-1.5 text-slate-400 hover:text-rose-600"
                  aria-label="Delete saved search"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {runResult && (
        <div className="card space-y-2 p-5 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-slate-900 dark:text-white">
              Results for &ldquo;{runResult.savedSearch?.name}&rdquo; ({runResult.jobs?.length || 0})
            </h3>
            <button type="button" onClick={() => setRunResult(null)} className="text-slate-500">
              Clear
            </button>
          </div>
          {(runResult.jobs || []).slice(0, 15).map((job, idx) => (
            <div key={idx} className="flex items-center justify-between border-t border-slate-100 pt-2 dark:border-slate-800">
              <div>
                <span className="font-semibold text-slate-900 dark:text-white">{job.title}</span> —{' '}
                <span>{job.company}</span> ({job.matchScore}%)
              </div>
              {job.link && (
                <a
                  href={job.link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-brand-600 hover:underline dark:text-brand-400"
                >
                  Open <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
