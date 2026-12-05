import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, ExternalLink, Mail, Plus, Sparkles, Trash2 } from 'lucide-react';
import { api } from '../lib/api.js';

export function OutreachPage() {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    jobId: '',
    kind: 'cold_email',
    style: 'concise',
    language: 'en',
    recipientName: '',
    recipientEmail: '',
    recipientRole: '',
    company: '',
    jobTitle: '',
    jdText: '',
    snippetIds: [],
  });
  const [activeDraft, setActiveDraft] = useState(null);
  const [copiedId, setCopiedId] = useState('');
  const [snippetForm, setSnippetForm] = useState({ title: '', tagsText: '', content: '' });
  const [error, setError] = useState('');

  const { data: jobsData } = useQuery({
    queryKey: ['jobs', 'list'],
    queryFn: () => api.get('/jobs'),
  });
  const { data: draftsData } = useQuery({
    queryKey: ['drafts'],
    queryFn: () => api.get('/drafts'),
  });
  const { data: snippetsData } = useQuery({
    queryKey: ['snippets'],
    queryFn: () => api.get('/snippets'),
  });

  const generateMutation = useMutation({
    mutationFn: () => api.post('/ai/email', { ...form, saveDraft: true }),
    onSuccess: (res) => {
      setError('');
      setActiveDraft(res.draft);
      queryClient.invalidateQueries({ queryKey: ['drafts'] });
      queryClient.invalidateQueries({ queryKey: ['snippets'] });
      queryClient.invalidateQueries({ queryKey: ['ai', 'spending'] });
    },
    onError: (err) => setError(err.message || 'Generation failed.'),
  });

  const updateDraftMutation = useMutation({
    mutationFn: ({ id, payload }) => api.patch(`/drafts/${id}`, payload),
    onSuccess: (res) => {
      setActiveDraft(res.draft);
      queryClient.invalidateQueries({ queryKey: ['drafts'] });
    },
  });

  const deleteDraftMutation = useMutation({
    mutationFn: (id) => api.delete(`/drafts/${id}`),
    onSuccess: (_, id) => {
      if (activeDraft?._id === id) setActiveDraft(null);
      queryClient.invalidateQueries({ queryKey: ['drafts'] });
    },
  });

  const addSnippetMutation = useMutation({
    mutationFn: () =>
      api.post('/snippets', {
        title: snippetForm.title,
        tags: snippetForm.tagsText
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        content: snippetForm.content,
      }),
    onSuccess: () => {
      setSnippetForm({ title: '', tagsText: '', content: '' });
      queryClient.invalidateQueries({ queryKey: ['snippets'] });
    },
  });

  const deleteSnippetMutation = useMutation({
    mutationFn: (id) => api.delete(`/snippets/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['snippets'] }),
  });

  const jobs = jobsData?.jobs || [];
  const drafts = draftsData?.drafts || [];
  const snippets = snippetsData?.snippets || [];

  const handleSelectJob = (jobId) => {
    const job = jobs.find((j) => j._id === jobId);
    setForm((prev) => ({
      ...prev,
      jobId,
      company: job?.company || prev.company,
      jobTitle: job?.title || prev.jobTitle,
      jdText: job?.jdText || prev.jdText,
    }));
  };

  const buildMailtoHref = (draft) => {
    const to = encodeURIComponent(draft.recipientEmail || '');
    const subject = encodeURIComponent(draft.subject || '');
    const body = encodeURIComponent(draft.body || '');
    return `mailto:${to}?subject=${subject}&body=${body}`;
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Outreach Drafts & Cover-Letter Library
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Draft cold emails, cover letters, recruiter notes, and follow-ups. Nothing is ever sent
          automatically—copy or open in your mail client after reviewing.
        </p>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Generator */}
        <div className="card space-y-4 p-6">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Draft Generator
          </h2>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Type
              </span>
              <select
                value={form.kind}
                onChange={(e) => setForm({ ...form, kind: e.target.value })}
                className="input-field"
              >
                <option value="cold_email">Cold Email</option>
                <option value="cover_letter">Cover Letter</option>
                <option value="recruiter_message">Recruiter Message</option>
                <option value="follow_up">Follow-up</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Style
              </span>
              <input
                type="text"
                value={form.style}
                onChange={(e) => setForm({ ...form, style: e.target.value })}
                placeholder="concise, warm, technical"
                className="input-field"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Language
              </span>
              <select
                value={form.language}
                onChange={(e) => setForm({ ...form, language: e.target.value })}
                className="input-field"
              >
                <option value="en">English</option>
                <option value="hi">Hindi</option>
                <option value="mr">Marathi</option>
              </select>
            </label>
          </div>

          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Target Job (optional)
            </span>
            <select
              value={form.jobId}
              onChange={(e) => handleSelectJob(e.target.value)}
              className="input-field"
            >
              <option value="">— Custom company / role —</option>
              {jobs.map((j) => (
                <option key={j._id} value={j._id}>
                  {j.title} @ {j.company}
                </option>
              ))}
            </select>
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="text"
              value={form.company}
              onChange={(e) => setForm({ ...form, company: e.target.value })}
              placeholder="Company"
              className="input-field"
            />
            <input
              type="text"
              value={form.jobTitle}
              onChange={(e) => setForm({ ...form, jobTitle: e.target.value })}
              placeholder="Role Title"
              className="input-field"
            />
            <input
              type="text"
              value={form.recipientName}
              onChange={(e) => setForm({ ...form, recipientName: e.target.value })}
              placeholder="Recipient Name"
              className="input-field"
            />
            <input
              type="email"
              value={form.recipientEmail}
              onChange={(e) => setForm({ ...form, recipientEmail: e.target.value })}
              placeholder="Recipient Email (for mailto)"
              className="input-field"
            />
          </div>

          {snippets.length > 0 && (
            <div>
              <p className="mb-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                Include Cover-Letter Snippets
              </p>
              <div className="flex flex-wrap gap-2">
                {snippets.map((s) => {
                  const selected = form.snippetIds.includes(s._id);
                  return (
                    <button
                      key={s._id}
                      type="button"
                      onClick={() =>
                        setForm((prev) => ({
                          ...prev,
                          snippetIds: selected
                            ? prev.snippetIds.filter((id) => id !== s._id)
                            : [...prev.snippetIds, s._id],
                        }))
                      }
                      className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                        selected
                          ? 'bg-brand-600 text-white'
                          : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {s.title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => generateMutation.mutate()}
            disabled={generateMutation.isPending}
            className="btn-primary w-full"
          >
            <Sparkles className="h-4 w-4" />
            <span>{generateMutation.isPending ? 'Generating Draft...' : 'Generate Draft'}</span>
          </button>
        </div>

        {/* Active Draft Editor */}
        <div className="card space-y-4 p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Editable Draft
            </h2>
            {activeDraft && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(
                      activeDraft.subject
                        ? `Subject: ${activeDraft.subject}\n\n${activeDraft.body}`
                        : activeDraft.body
                    );
                    setCopiedId(activeDraft._id);
                    setTimeout(() => setCopiedId(''), 1500);
                  }}
                  className="btn-secondary px-2.5 py-1.5 text-xs"
                >
                  {copiedId === activeDraft._id ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>Copy</span>
                </button>
                <a
                  href={buildMailtoHref(activeDraft)}
                  onClick={() =>
                    updateDraftMutation.mutate({
                      id: activeDraft._id,
                      payload: { status: 'opened_mailto' },
                    })
                  }
                  className="btn-secondary px-2.5 py-1.5 text-xs"
                >
                  <Mail className="h-3.5 w-3.5" />
                  <span>Open in Mail</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            )}
          </div>

          {!activeDraft ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Generate a new draft or click one from Saved Drafts below to edit and send yourself.
            </p>
          ) : (
            <div className="space-y-3">
              <input
                type="text"
                value={activeDraft.subject || ''}
                onChange={(e) => setActiveDraft({ ...activeDraft, subject: e.target.value })}
                placeholder="Subject"
                className="input-field"
              />
              <textarea
                rows={11}
                value={activeDraft.body || ''}
                onChange={(e) => setActiveDraft({ ...activeDraft, body: e.target.value })}
                className="input-field text-xs leading-relaxed"
              />
              <div className="flex justify-between">
                <button
                  type="button"
                  onClick={() =>
                    updateDraftMutation.mutate({
                      id: activeDraft._id,
                      payload: {
                        subject: activeDraft.subject,
                        body: activeDraft.body,
                        status: 'approved',
                      },
                    })
                  }
                  className="btn-primary text-xs"
                >
                  Save & Mark Approved
                </button>
                <span className="self-center text-xs text-slate-500">
                  Status: {activeDraft.status}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Saved Drafts + Snippets Library */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="card space-y-3 p-5">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Saved Drafts ({drafts.length})
          </h2>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {drafts.map((d) => (
              <div key={d._id} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                <button
                  type="button"
                  onClick={() => setActiveDraft(d)}
                  className="min-w-0 flex-1 text-left hover:text-brand-600"
                >
                  <p className="truncate font-semibold text-slate-800 dark:text-slate-200">
                    {d.subject || d.kind}
                  </p>
                  <p className="text-slate-500">
                    {d.kind.replace('_', ' ')} · {d.status}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => deleteDraftMutation.mutate(d._id)}
                  className="rounded p-1 text-rose-600 hover:bg-rose-50 dark:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="card space-y-4 p-5">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Cover-Letter Snippet Library
          </h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              addSnippetMutation.mutate();
            }}
            className="space-y-2 rounded-lg bg-slate-50 p-3 dark:bg-slate-800/40"
          >
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                required
                value={snippetForm.title}
                onChange={(e) => setSnippetForm({ ...snippetForm, title: e.target.value })}
                placeholder="Snippet title (e.g. Scale Impact)"
                className="input-field text-xs"
              />
              <input
                type="text"
                value={snippetForm.tagsText}
                onChange={(e) => setSnippetForm({ ...snippetForm, tagsText: e.target.value })}
                placeholder="Tags (comma-separated)"
                className="input-field text-xs"
              />
            </div>
            <textarea
              rows={2}
              required
              value={snippetForm.content}
              onChange={(e) => setSnippetForm({ ...snippetForm, content: e.target.value })}
              placeholder="Reusable paragraph that worked well..."
              className="input-field text-xs"
            />
            <button type="submit" className="btn-secondary text-xs">
              <Plus className="h-3.5 w-3.5" />
              <span>Save Snippet</span>
            </button>
          </form>

          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {snippets.map((s) => (
              <div key={s._id} className="flex items-start justify-between gap-2 py-2.5 text-xs">
                <div>
                  <p className="font-semibold text-slate-800 dark:text-slate-200">{s.title}</p>
                  <p className="mt-0.5 text-slate-600 dark:text-slate-400">{s.content}</p>
                </div>
                <button
                  type="button"
                  onClick={() => deleteSnippetMutation.mutate(s._id)}
                  className="rounded p-1 text-rose-600 hover:bg-rose-50 dark:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
