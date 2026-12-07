import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Building2,
  CalendarPlus,
  CheckCircle2,
  Compass,
  Copy,
  ExternalLink,
  Link2Off,
  MailPlus,
  Sparkles,
  Trash2,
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

export function GrowthPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState('company');
  const [msg, setMsg] = useState({ type: '', text: '' });

  // Company Research Card form
  const [researchForm, setResearchForm] = useState({
    jobId: '',
    company: '',
    role: '',
    jdText: '',
    notes: '',
    useAi: true,
  });

  // LinkedIn Helper form
  const [liForm, setLiForm] = useState({
    targetRole: 'Software Engineer',
    section: 'headline',
    currentText: '',
    useAi: true,
  });
  const [liRoleEdited, setLiRoleEdited] = useState(false);
  const [liResult, setLiResult] = useState(null);

  // Google Gmail Draft & Calendar forms
  const [gmailForm, setGmailForm] = useState({
    draftId: '',
    to: '',
    subject: '',
    body: '',
  });
  const [calForm, setCalForm] = useState({
    jobId: '',
    title: '',
    startIso: '',
    endIso: '',
    location: '',
    description: '',
  });

  useEffect(() => {
    const googleStatus = searchParams.get('google');
    if (googleStatus === 'connected') {
      const prov = searchParams.get('provider') || 'Google';
      setActiveTab('google');
      setMsg({ type: 'success', text: `Connected ${prov} via least-privilege OAuth.` });
      setSearchParams({}, { replace: true });
    } else if (googleStatus === 'error') {
      const reason = searchParams.get('reason') || 'Authorization canceled or failed';
      setActiveTab('google');
      setMsg({ type: 'error', text: `Google OAuth error: ${reason}` });
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const { data: jobsData } = useQuery({
    queryKey: ['jobs', 'for-growth'],
    queryFn: () => api.get('/jobs'),
  });

  const { data: cardsData, isLoading: loadingCards } = useQuery({
    queryKey: ['growth', 'company-cards'],
    queryFn: () => api.get('/growth/company-cards'),
  });

  const { data: googleStatusData } = useQuery({
    queryKey: ['google', 'status'],
    queryFn: () => api.get('/google/status'),
  });

  const { data: draftsData } = useQuery({
    queryKey: ['drafts', 'for-gmail'],
    queryFn: () => api.get('/drafts'),
  });

  const { data: profileData } = useQuery({
    queryKey: ['profile'],
    queryFn: () => api.get('/profile'),
  });

  useEffect(() => {
    const p = profileData?.profile;
    if (!p || liRoleEdited) return;
    const derived =
      p.currentTitle ||
      (p.isFresher ? 'Software Developer (Fresher)' : 'Software Engineer');
    setLiForm((prev) => ({ ...prev, targetRole: derived }));
  }, [profileData?.profile, liRoleEdited]);

  const jobs = jobsData?.jobs || [];
  const cards = cardsData?.cards || [];
  const drafts = draftsData?.drafts || [];
  const googleCfg = googleStatusData || {
    configured: false,
    providers: { google_gmail: { connected: false }, google_calendar: { connected: false } },
  };

  const createCardMutation = useMutation({
    mutationFn: (payload) => api.post('/growth/company-cards', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['growth', 'company-cards'] });
      queryClient.invalidateQueries({ queryKey: ['ai', 'spending'] });
      setMsg({ type: 'success', text: 'Encrypted Company Research Card saved.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const deleteCardMutation = useMutation({
    mutationFn: (id) => api.delete(`/growth/company-cards/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['growth', 'company-cards'] }),
  });

  const optimizeLiMutation = useMutation({
    mutationFn: (payload) => api.post('/growth/linkedin/optimize', payload),
    onSuccess: (res) => {
      setLiResult(res);
      queryClient.invalidateQueries({ queryKey: ['ai', 'spending'] });
      setMsg({ type: 'success', text: 'LinkedIn variations ready for manual copy-paste.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const connectGoogleMutation = useMutation({
    mutationFn: (provider) => api.post('/google/connect', { provider }),
    onSuccess: (res) => {
      if (res.authUrl && isSafeHttpUrl(res.authUrl)) {
        window.location.assign(res.authUrl);
      }
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const disconnectGoogleMutation = useMutation({
    mutationFn: (provider) => api.delete(`/google/${provider}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['google', 'status'] });
      setMsg({ type: 'success', text: 'Google OAuth connection removed and revoked.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const createGmailDraftMutation = useMutation({
    mutationFn: (payload) => api.post('/google/gmail/create-draft', payload),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['drafts'] });
      setMsg({
        type: 'success',
        text: `Draft saved inside your Gmail Drafts folder (ID: ${res.gmailDraftId}). Review and send inside Gmail manually.`,
      });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const createCalEventMutation = useMutation({
    mutationFn: (payload) => api.post('/google/calendar/interview-event', payload),
    onSuccess: (res) => {
      setMsg({
        type: 'success',
        text: `Interview event scheduled on Google Calendar${res.htmlLink ? ' — open link below.' : '.'}`,
        link: res.htmlLink || '',
      });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-white">
          <Compass className="h-6 w-6 text-brand-600" />
          <span>Company Research, LinkedIn Helper &amp; Google Sync</span>
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Generate company briefings, optimize LinkedIn profile sections strictly from your Master
          Resume, and optionally sync Gmail Drafts &amp; Google Calendar interviews.
        </p>
      </div>

      {msg.text && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-3 text-sm ${
            msg.type === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {msg.type === 'error' ? (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            )}
            <span>{msg.text}</span>
          </div>
          {msg.link && isSafeHttpUrl(msg.link) && (
            <a
              href={msg.link}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-semibold underline"
            >
              <span>Open Calendar Event</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      )}

      {/* Sub-Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
        {[
          { id: 'company', label: `Company Research Cards (${cards.length})` },
          { id: 'linkedin', label: 'LinkedIn Optimization Helper' },
          { id: 'google', label: 'Gmail Drafts & Calendar OAuth' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
              activeTab === tab.id
                ? 'bg-brand-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* TAB 1: COMPANY RESEARCH CARDS */}
      {activeTab === 'company' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              createCardMutation.mutate(researchForm);
            }}
            className="card space-y-3 p-5 lg:col-span-5"
          >
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <Building2 className="h-4 w-4 text-brand-600" />
              <span>Generate Company Research Card</span>
            </h2>

            <select
              value={researchForm.jobId}
              onChange={(e) => {
                const job = jobs.find((j) => j._id === e.target.value);
                setResearchForm((p) => ({
                  ...p,
                  jobId: e.target.value,
                  ...(job ? { company: job.company, role: job.title, jdText: job.jdText || '' } : {}),
                }));
              }}
              className="input-field"
            >
              <option value="">-- Pick Tracked Job (optional) --</option>
              {jobs.map((j) => (
                <option key={j._id} value={j._id}>
                  {j.company} — {j.title}
                </option>
              ))}
            </select>

            <div className="grid grid-cols-2 gap-3">
              <input
                type="text"
                required
                placeholder="Company *"
                value={researchForm.company}
                onChange={(e) => setResearchForm((p) => ({ ...p, company: e.target.value }))}
                className="input-field"
              />
              <input
                type="text"
                placeholder="Role"
                value={researchForm.role}
                onChange={(e) => setResearchForm((p) => ({ ...p, role: e.target.value }))}
                className="input-field"
              />
            </div>

            <textarea
              rows={4}
              placeholder="Paste job description or engineering blog excerpt..."
              value={researchForm.jdText}
              onChange={(e) => setResearchForm((p) => ({ ...p, jdText: e.target.value }))}
              className="input-field"
            />
            <textarea
              rows={2}
              placeholder="Your notes or product observations..."
              value={researchForm.notes}
              onChange={(e) => setResearchForm((p) => ({ ...p, notes: e.target.value }))}
              className="input-field"
            />

            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={researchForm.useAi}
                onChange={(e) => setResearchForm((p) => ({ ...p, useAi: e.target.checked }))}
              />
              <span>Analyze with AI (uncheck for free deterministic briefing)</span>
            </label>

            <button
              type="submit"
              disabled={createCardMutation.isPending}
              className="btn-primary w-full"
            >
              {createCardMutation.isPending ? 'Researching...' : 'Build Company Card'}
            </button>
          </form>

          <div className="space-y-4 lg:col-span-7">
            {loadingCards ? (
              <div className="card p-6 text-sm text-slate-500">Loading research cards...</div>
            ) : cards.length === 0 ? (
              <div className="card p-6 text-sm text-slate-500 dark:text-slate-400">
                No company research cards yet. Generate one before interviews or recruiter screens.
              </div>
            ) : (
              cards.map((item) => {
                const c = item.card || {};
                return (
                  <div key={item._id} className="card space-y-2.5 p-5 text-xs">
                    <div className="flex items-start justify-between">
                      <div>
                        <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                          {item.company}
                          {item.role ? ` — ${item.role}` : ''}
                        </h3>
                        <p className="text-slate-500 dark:text-slate-400">
                          {item.provider}/{item.model} · {new Date(item.createdAt).toLocaleDateString()}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => deleteCardMutation.mutate(item._id)}
                        className="rounded p-1 text-slate-400 hover:text-rose-600"
                        aria-label="Delete research card"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>

                    {c.overview && <p className="text-slate-700 dark:text-slate-200">{c.overview}</p>}
                    {c.productAndMarket && (
                      <p className="text-slate-600 dark:text-slate-300">
                        <strong>Product &amp; Market:</strong> {c.productAndMarket}
                      </p>
                    )}
                    {c.engineeringCulture && (
                      <p className="text-slate-600 dark:text-slate-300">
                        <strong>Engineering Signals:</strong> {c.engineeringCulture}
                      </p>
                    )}
                    {c.smartQuestions?.length > 0 && (
                      <div>
                        <p className="font-semibold text-slate-800 dark:text-slate-200">
                          Smart Questions to Ask:
                        </p>
                        <ul className="list-disc pl-4 text-slate-600 dark:text-slate-400">
                          {c.smartQuestions.map((q, idx) => (
                            <li key={idx}>{q}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* TAB 2: LINKEDIN PROFILE OPTIMIZATION HELPER */}
      {activeTab === 'linkedin' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              optimizeLiMutation.mutate(liForm);
            }}
            className="card space-y-4 p-5 lg:col-span-5"
          >
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
                <Sparkles className="h-4 w-4 text-brand-600" />
                <span>LinkedIn Section Optimizer</span>
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                To respect LinkedIn ToS, JobPilot never accesses or edits your LinkedIn account
                automatically — paste drafts here and copy-paste your chosen version manually.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <input
                type="text"
                required
                placeholder="Target Role *"
                value={liForm.targetRole}
                onChange={(e) => {
                  setLiRoleEdited(true);
                  setLiForm((p) => ({ ...p, targetRole: e.target.value }));
                }}
                className="input-field"
              />
              <select
                value={liForm.section}
                onChange={(e) => setLiForm((p) => ({ ...p, section: e.target.value }))}
                className="input-field"
              >
                <option value="headline">Headline</option>
                <option value="about">About / Summary</option>
                <option value="experience_bullets">Experience Bullets</option>
                <option value="skills">Featured Skills</option>
              </select>
            </div>

            <textarea
              rows={6}
              placeholder="Paste your current LinkedIn Headline / About / Role bullets..."
              value={liForm.currentText}
              onChange={(e) => setLiForm((p) => ({ ...p, currentText: e.target.value }))}
              className="input-field"
            />

            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={liForm.useAi}
                onChange={(e) => setLiForm((p) => ({ ...p, useAi: e.target.checked }))}
              />
              <span>Generate AI variations (uncheck for offline keyword gap analysis)</span>
            </label>

            <button
              type="submit"
              disabled={optimizeLiMutation.isPending}
              className="btn-primary w-full"
            >
              {optimizeLiMutation.isPending ? 'Optimizing...' : 'Optimize Section'}
            </button>
          </form>

          <div className="card space-y-4 p-5 lg:col-span-7">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Truthful Rewrite Variations &amp; Keyword Gaps
            </h2>

            {!liResult ? (
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Submit a section on the left to check missing profile keywords and generate clear,
                honest variations anchored to your Master Resume.
              </p>
            ) : (
              <div className="space-y-4 text-xs">
                {liResult.missingKeywords?.length > 0 && (
                  <div>
                    <p className="mb-1.5 font-semibold text-amber-700 dark:text-amber-300">
                      Profile / Target-Role Keywords Missing from Draft:
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {liResult.missingKeywords.map((kw, i) => (
                        <span
                          key={i}
                          className="rounded bg-amber-50 px-2 py-0.5 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
                        >
                          {kw}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {liResult.rationale && (
                  <p className="text-slate-600 dark:text-slate-300">{liResult.rationale}</p>
                )}

                <div className="space-y-3">
                  {(liResult.options || []).map((opt, idx) => (
                    <div
                      key={idx}
                      className="space-y-1.5 rounded-lg border border-slate-200 p-3 dark:border-slate-800"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold uppercase text-brand-600 dark:text-brand-400">
                          {opt.style.replace('_', ' ')}
                        </span>
                        <button
                          type="button"
                          onClick={() => navigator.clipboard?.writeText(opt.text)}
                          className="btn-secondary px-2 py-0.5 text-[11px]"
                        >
                          <Copy className="h-3 w-3" />
                          <span>Copy</span>
                        </button>
                      </div>
                      <p className="whitespace-pre-wrap text-slate-800 dark:text-slate-200">
                        {opt.text}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: OPTIONAL GOOGLE OAUTH (GMAIL DRAFTS & CALENDAR) */}
      {activeTab === 'google' && (
        <div className="space-y-6">
          {!googleCfg.configured && (
            <div className="card border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
              Google OAuth client credentials (<code>GOOGLE_CLIENT_ID</code> and{' '}
              <code>GOOGLE_CLIENT_SECRET</code>) are not configured in <code>.env</code>. You can
              continue using JobPilot's encrypted Forwarding Inbox &amp; manual <code>mailto:</code>{' '}
              flow without Google OAuth, or configure OAuth in <code>.env</code> whenever ready.
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            {[
              {
                id: 'google_gmail',
                title: 'Gmail Drafts Integration',
                scopeNote: 'Least-privilege scope: gmail.compose (creates drafts only — never sends mail or reads your inbox).',
                state: googleCfg.providers?.google_gmail,
              },
              {
                id: 'google_calendar',
                title: 'Google Calendar Interview Sync',
                scopeNote: 'Least-privilege scope: calendar.events (creates scheduled interview blocks on request).',
                state: googleCfg.providers?.google_calendar,
              },
            ].map((item) => (
              <div key={item.id} className="card flex flex-col justify-between gap-3 p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      {item.title}
                    </h3>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                        item.state?.connected
                          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {item.state?.connected ? 'Connected' : 'Not Connected'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{item.scopeNote}</p>
                </div>

                <div className="flex gap-2">
                  {item.state?.connected ? (
                    <button
                      type="button"
                      onClick={() => disconnectGoogleMutation.mutate(item.id)}
                      className="btn-secondary text-xs text-rose-600"
                    >
                      <Link2Off className="h-3.5 w-3.5" />
                      <span>Disconnect &amp; Revoke</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!googleCfg.configured || connectGoogleMutation.isPending}
                      onClick={() => connectGoogleMutation.mutate(item.id)}
                      className="btn-primary text-xs"
                    >
                      <span>Connect {item.id === 'google_gmail' ? 'Gmail Drafts' : 'Calendar'}</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            {/* Create Gmail Draft */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createGmailDraftMutation.mutate(gmailForm);
              }}
              className="card space-y-3 p-5"
            >
              <h3 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
                <MailPlus className="h-4 w-4 text-brand-600" />
                <span>Push Saved Draft into Gmail Drafts Folder</span>
              </h3>
              <select
                value={gmailForm.draftId}
                onChange={(e) => {
                  const d = drafts.find((x) => x._id === e.target.value);
                  setGmailForm({
                    draftId: e.target.value,
                    to: d?.recipientEmail || '',
                    subject: d?.subject || '',
                    body: d?.body || '',
                  });
                }}
                className="input-field"
              >
                <option value="">-- Pick Saved Draft (or type below) --</option>
                {drafts.map((d) => (
                  <option key={d._id} value={d._id}>
                    [{d.kind}] {d.subject || d.body?.slice(0, 40)}
                  </option>
                ))}
              </select>
              <input
                type="email"
                placeholder="Recipient Email"
                value={gmailForm.to}
                onChange={(e) => setGmailForm((p) => ({ ...p, to: e.target.value }))}
                className="input-field"
              />
              <input
                type="text"
                placeholder="Subject"
                value={gmailForm.subject}
                onChange={(e) => setGmailForm((p) => ({ ...p, subject: e.target.value }))}
                className="input-field"
              />
              <textarea
                rows={4}
                required
                placeholder="Email draft body..."
                value={gmailForm.body}
                onChange={(e) => setGmailForm((p) => ({ ...p, body: e.target.value }))}
                className="input-field"
              />
              <button
                type="submit"
                disabled={
                  !googleCfg.providers?.google_gmail?.connected ||
                  createGmailDraftMutation.isPending
                }
                className="btn-primary w-full"
              >
                Save as Gmail Draft (Never Auto-Sends)
              </button>
            </form>

            {/* Schedule Interview Event */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createCalEventMutation.mutate(calForm);
              }}
              className="card space-y-3 p-5"
            >
              <h3 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
                <CalendarPlus className="h-4 w-4 text-brand-600" />
                <span>Create Google Calendar Interview Block</span>
              </h3>
              <select
                value={calForm.jobId}
                onChange={(e) => {
                  const job = jobs.find((j) => j._id === e.target.value);
                  setCalForm((p) => ({
                    ...p,
                    jobId: e.target.value,
                    title: job ? `Interview: ${job.company} — ${job.title}` : p.title,
                  }));
                }}
                className="input-field"
              >
                <option value="">-- Link Tracked Job (optional) --</option>
                {jobs.map((j) => (
                  <option key={j._id} value={j._id}>
                    {j.company} — {j.title}
                  </option>
                ))}
              </select>
              <input
                type="text"
                required
                placeholder="Event Title *"
                value={calForm.title}
                onChange={(e) => setCalForm((p) => ({ ...p, title: e.target.value }))}
                className="input-field"
              />
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Start Time *
                  </span>
                  <input
                    type="datetime-local"
                    required
                    value={calForm.startIso}
                    onChange={(e) => setCalForm((p) => ({ ...p, startIso: e.target.value }))}
                    className="input-field"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    End Time *
                  </span>
                  <input
                    type="datetime-local"
                    required
                    value={calForm.endIso}
                    onChange={(e) => setCalForm((p) => ({ ...p, endIso: e.target.value }))}
                    className="input-field"
                  />
                </label>
              </div>
              <input
                type="text"
                placeholder="Meeting URL or Location"
                value={calForm.location}
                onChange={(e) => setCalForm((p) => ({ ...p, location: e.target.value }))}
                className="input-field"
              />
              <textarea
                rows={2}
                placeholder="Round focus, interviewer names, prep notes..."
                value={calForm.description}
                onChange={(e) => setCalForm((p) => ({ ...p, description: e.target.value }))}
                className="input-field"
              />
              <button
                type="submit"
                disabled={
                  !googleCfg.providers?.google_calendar?.connected ||
                  createCalEventMutation.isPending
                }
                className="btn-primary w-full"
              >
                Schedule Calendar Event
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
