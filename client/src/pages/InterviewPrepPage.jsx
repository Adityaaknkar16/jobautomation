import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Award,
  BookOpen,
  CheckCircle2,
  ClipboardList,
  Copy,
  GraduationCap,
  Mail,
  MessageSquare,
  Search,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '../lib/api.js';

const ROUND_OPTIONS = [
  { value: 'screening', label: 'Recruiter / Initial Screen' },
  { value: 'technical', label: 'Technical / Coding' },
  { value: 'system_design', label: 'System Design' },
  { value: 'behavioral', label: 'Behavioral / Leadership' },
  { value: 'hiring_manager', label: 'Hiring Manager' },
  { value: 'final', label: 'Final / Bar Raiser' },
];

export function InterviewPrepPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState('prep');
  const [msg, setMsg] = useState({ type: '', text: '' });

  // Tab 1: Prep Kit form
  const [prepForm, setPrepForm] = useState({
    jobId: '',
    company: '',
    role: '',
    roundType: 'technical',
    jdText: '',
    customFocus: '',
    useAi: true,
  });

  // Tab 2: Mock Interview
  const [mockForm, setMockForm] = useState({
    jobId: '',
    company: '',
    role: '',
    roundType: 'technical',
    difficulty: 'mid',
    jdText: '',
  });
  const [activeMockId, setActiveMockId] = useState('');
  const [mockReply, setMockReply] = useState('');

  // Tab 3: Debriefs + Question Bank search
  const [debriefSearch, setDebriefSearch] = useState('');
  const [debriefForm, setDebriefForm] = useState({
    jobId: '',
    company: '',
    role: '',
    roundName: 'Technical Interview',
    interviewDate: new Date().toISOString().slice(0, 10),
    outcome: 'pending',
    confidenceRating: 4,
    interviewersText: '',
    questionsText: '',
    wentWell: '',
    toImprove: '',
    notes: '',
  });

  const { data: jobsData } = useQuery({
    queryKey: ['jobs', 'for-prep'],
    queryFn: () => api.get('/jobs'),
  });

  const { data: prepsData, isLoading: loadingPreps } = useQuery({
    queryKey: ['interview-prep'],
    queryFn: () => api.get('/interview-prep'),
  });

  const { data: mocksData, isLoading: loadingMocks } = useQuery({
    queryKey: ['mock-interviews'],
    queryFn: () => api.get('/mock-interviews'),
  });

  const { data: debriefsData, isLoading: loadingDebriefs } = useQuery({
    queryKey: ['debriefs', debriefSearch],
    queryFn: () => api.get(`/debriefs?q=${encodeURIComponent(debriefSearch)}`),
  });

  const jobs = jobsData?.jobs || [];
  const preps = prepsData?.preps || [];
  const mocks = mocksData?.sessions || [];
  const debriefs = debriefsData?.debriefs || [];
  const questionBank = debriefsData?.questionBank || [];

  const activeMock = mocks.find((m) => m._id === activeMockId) || mocks[0] || null;

  const pickJobFor = (setter) => (jobId) => {
    const job = jobs.find((j) => j._id === jobId);
    setter((prev) => ({
      ...prev,
      jobId,
      ...(job
        ? {
            company: job.company || prev.company,
            role: job.title || prev.role,
            jdText: job.jdText !== undefined ? job.jdText : prev.jdText,
          }
        : {}),
    }));
  };

  // --- Mutations ---
  const generatePrepMutation = useMutation({
    mutationFn: (payload) => api.post('/interview-prep/generate', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['interview-prep'] });
      queryClient.invalidateQueries({ queryKey: ['ai', 'spending'] });
      setMsg({ type: 'success', text: 'Encrypted Interview Prep Kit generated and saved.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Prep generation failed.' }),
  });

  const deletePrepMutation = useMutation({
    mutationFn: (id) => api.delete(`/interview-prep/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['interview-prep'] }),
  });

  const startMockMutation = useMutation({
    mutationFn: (payload) => api.post('/mock-interviews/start', payload),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['mock-interviews'] });
      queryClient.invalidateQueries({ queryKey: ['ai', 'spending'] });
      setActiveMockId(res.session?._id || '');
      setMockReply('');
      setMsg({ type: 'success', text: 'Mock interview session started.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message || 'Could not start mock.' }),
  });

  const turnMockMutation = useMutation({
    mutationFn: ({ id, message, finishNow }) =>
      api.post(`/mock-interviews/${id}/message`, { message, finishNow }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['mock-interviews'] });
      queryClient.invalidateQueries({ queryKey: ['ai', 'spending'] });
      setMockReply('');
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const deleteMockMutation = useMutation({
    mutationFn: (id) => api.delete(`/mock-interviews/${id}`),
    onSuccess: (_, id) => {
      if (activeMockId === id) setActiveMockId('');
      queryClient.invalidateQueries({ queryKey: ['mock-interviews'] });
    },
  });

  const createDebriefMutation = useMutation({
    mutationFn: (payload) => api.post('/debriefs', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['debriefs'] });
      setDebriefForm({
        jobId: '',
        company: '',
        role: '',
        roundName: 'Technical Interview',
        interviewDate: new Date().toISOString().slice(0, 10),
        outcome: 'pending',
        confidenceRating: 4,
        interviewersText: '',
        questionsText: '',
        wentWell: '',
        toImprove: '',
        notes: '',
      });
      setMsg({ type: 'success', text: 'Encrypted debrief saved to your Interview Question Bank.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const patchDebriefOutcomeMutation = useMutation({
    mutationFn: ({ id, outcome }) => api.patch(`/debriefs/${id}`, { outcome }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['debriefs'] }),
  });

  const draftFollowUpMutation = useMutation({
    mutationFn: (id) => api.post(`/debriefs/${id}/follow-up`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['debriefs'] });
      queryClient.invalidateQueries({ queryKey: ['ai', 'spending'] });
      setMsg({
        type: 'success',
        text: 'Thank-you follow-up draft created for your review (never auto-sent).',
      });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const deleteDebriefMutation = useMutation({
    mutationFn: (id) => api.delete(`/debriefs/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['debriefs'] }),
  });

  const handleDebriefSubmit = (e) => {
    e.preventDefault();
    const interviewers = debriefForm.interviewersText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const questionsAsked = debriefForm.questionsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    createDebriefMutation.mutate({
      jobId: debriefForm.jobId || null,
      company: debriefForm.company.trim(),
      role: debriefForm.role.trim(),
      roundName: debriefForm.roundName.trim(),
      interviewDate: debriefForm.interviewDate,
      outcome: debriefForm.outcome,
      confidenceRating: Number(debriefForm.confidenceRating) || 3,
      interviewers,
      questionsAsked,
      wentWell: debriefForm.wentWell,
      toImprove: debriefForm.toImprove,
      notes: debriefForm.notes,
    });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-white">
          <GraduationCap className="h-6 w-6 text-brand-600" />
          <span>Interview Prep, Mock Simulator &amp; Debriefs</span>
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Generate truthful role-specific prep kits, practice interactive mock interviews with rubric
          scoring, and turn real interview rounds into an encrypted personal question bank.
        </p>
      </div>

      {msg.text && (
        <div
          className={`flex items-start gap-2 rounded-lg border px-4 py-3 text-sm ${
            msg.type === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200'
          }`}
        >
          {msg.type === 'error' ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <span>{msg.text}</span>
        </div>
      )}

      {/* Navigation Sub-Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
        {[
          { id: 'prep', label: `Prep Kits (${preps.length})`, icon: BookOpen },
          { id: 'mock', label: `Mock Interviews (${mocks.length})`, icon: MessageSquare },
          { id: 'debriefs', label: `Debriefs & Question Bank (${debriefs.length})`, icon: ClipboardList },
        ].map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition ${
              activeTab === id
                ? 'bg-brand-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            <Icon className="h-4 w-4" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* TAB 1: INTERVIEW PREP KITS */}
      {activeTab === 'prep' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setMsg({ type: '', text: '' });
              generatePrepMutation.mutate(prepForm);
            }}
            className="card space-y-4 p-5 lg:col-span-5"
          >
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <Sparkles className="h-4 w-4 text-brand-600" />
              <span>Generate Prep Kit</span>
            </h2>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Link to Tracked Job (optional)
              </label>
              <select
                value={prepForm.jobId}
                onChange={(e) => pickJobFor(setPrepForm)(e.target.value)}
                className="input-field"
              >
                <option value="">-- Custom Company / Role --</option>
                {jobs.map((j) => (
                  <option key={j._id} value={j._id}>
                    {j.company} — {j.title} ({j.status})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Company *
                </label>
                <input
                  type="text"
                  required
                  value={prepForm.company}
                  onChange={(e) => setPrepForm((p) => ({ ...p, company: e.target.value }))}
                  className="input-field"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Role *
                </label>
                <input
                  type="text"
                  required
                  value={prepForm.role}
                  onChange={(e) => setPrepForm((p) => ({ ...p, role: e.target.value }))}
                  className="input-field"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Round Type
              </label>
              <select
                value={prepForm.roundType}
                onChange={(e) => setPrepForm((p) => ({ ...p, roundType: e.target.value }))}
                className="input-field"
              >
                {ROUND_OPTIONS.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Focus Notes (optional)
              </label>
              <input
                type="text"
                value={prepForm.customFocus}
                onChange={(e) => setPrepForm((p) => ({ ...p, customFocus: e.target.value }))}
                placeholder="e.g. Redis caching, React concurrency, leadership STAR stories"
                className="input-field"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Job Description
              </label>
              <textarea
                rows={4}
                value={prepForm.jdText}
                onChange={(e) => setPrepForm((p) => ({ ...p, jdText: e.target.value }))}
                placeholder="Paste JD text if not already loaded from a tracked job..."
                className="input-field"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={prepForm.useAi}
                onChange={(e) => setPrepForm((p) => ({ ...p, useAi: e.target.checked }))}
                className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
              />
              <span>Enrich with AI (uncheck for free deterministic baseline prep kit)</span>
            </label>

            <button
              type="submit"
              disabled={generatePrepMutation.isPending}
              className="btn-primary w-full"
            >
              {generatePrepMutation.isPending ? 'Generating Prep Kit...' : 'Generate & Save Prep Kit'}
            </button>
          </form>

          <div className="space-y-4 lg:col-span-7">
            {loadingPreps ? (
              <div className="card p-6 text-sm text-slate-500">Loading prep kits...</div>
            ) : preps.length === 0 ? (
              <div className="card p-6 text-sm text-slate-500 dark:text-slate-400">
                No interview prep kits yet. Generate one on the left for your next round.
              </div>
            ) : (
              preps.map((p) => {
                const kit = p.prepKit || {};
                return (
                  <div key={p._id} className="card space-y-3 p-5">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                          {p.company} — {p.role}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Round: {p.roundType} · Source: {p.provider}/{p.model} ·{' '}
                          {new Date(p.createdAt).toLocaleDateString()}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => deletePrepMutation.mutate(p._id)}
                        className="rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                        aria-label="Delete prep kit"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>

                    {kit.companySnapshot && (
                      <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-700 dark:bg-slate-950 dark:text-slate-300">
                        {kit.companySnapshot}
                      </p>
                    )}

                    {kit.focusGaps?.length > 0 && (
                      <div>
                        <p className="mb-1 text-xs font-semibold text-amber-700 dark:text-amber-300">
                          JD Gaps to Brush Up On:
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {kit.focusGaps.map((g, i) => (
                            <span
                              key={i}
                              className="rounded bg-amber-50 px-2 py-0.5 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
                            >
                              {g}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {kit.likelyQuestions?.length > 0 && (
                      <div className="space-y-2">
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                          Likely Interview Questions
                        </p>
                        <div className="space-y-2">
                          {kit.likelyQuestions.map((q, i) => (
                            <div
                              key={i}
                              className="rounded-lg border border-slate-200 p-2.5 text-xs dark:border-slate-800"
                            >
                              <p className="font-semibold text-slate-900 dark:text-white">
                                [{q.category}] {q.question}
                              </p>
                              {q.talkingPoints && (
                                <p className="mt-1 text-slate-600 dark:text-slate-400">
                                  Talking points: {q.talkingPoints}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {kit.starStories?.length > 0 && (
                      <div>
                        <p className="mb-1 text-xs font-semibold text-slate-800 dark:text-slate-200">
                          Recommended STAR Stories (From Your Resume)
                        </p>
                        <ul className="list-disc space-y-1 pl-4 text-xs text-slate-600 dark:text-slate-400">
                          {kit.starStories.map((s, i) => (
                            <li key={i}>
                              <strong>{s.prompt}:</strong> {s.tieToResumeHint}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {kit.questionsToAsk?.length > 0 && (
                      <div>
                        <p className="mb-1 text-xs font-semibold text-slate-800 dark:text-slate-200">
                          Questions to Ask Your Interviewer
                        </p>
                        <ul className="list-disc space-y-1 pl-4 text-xs text-slate-600 dark:text-slate-400">
                          {kit.questionsToAsk.map((qa, i) => (
                            <li key={i}>{qa}</li>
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

      {/* TAB 2: MOCK INTERVIEW SIMULATOR */}
      {activeTab === 'mock' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setMsg({ type: '', text: '' });
                startMockMutation.mutate(mockForm);
              }}
              className="card space-y-3 p-4"
            >
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Start Mock Interview
              </h2>
              <select
                value={mockForm.jobId}
                onChange={(e) => pickJobFor(setMockForm)(e.target.value)}
                className="input-field"
              >
                <option value="">-- Pick Tracked Job (optional) --</option>
                {jobs.map((j) => (
                  <option key={j._id} value={j._id}>
                    {j.company} — {j.title}
                  </option>
                ))}
              </select>
              <input
                type="text"
                required
                placeholder="Company *"
                value={mockForm.company}
                onChange={(e) => setMockForm((p) => ({ ...p, company: e.target.value }))}
                className="input-field"
              />
              <input
                type="text"
                required
                placeholder="Role *"
                value={mockForm.role}
                onChange={(e) => setMockForm((p) => ({ ...p, role: e.target.value }))}
                className="input-field"
              />
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={mockForm.roundType}
                  onChange={(e) => setMockForm((p) => ({ ...p, roundType: e.target.value }))}
                  className="input-field"
                >
                  {ROUND_OPTIONS.slice(0, 5).map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.value}
                    </option>
                  ))}
                </select>
                <select
                  value={mockForm.difficulty}
                  onChange={(e) => setMockForm((p) => ({ ...p, difficulty: e.target.value }))}
                  className="input-field"
                >
                  {['junior', 'mid', 'senior', 'staff'].map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="submit"
                disabled={startMockMutation.isPending}
                className="btn-primary w-full"
              >
                {startMockMutation.isPending ? 'Starting...' : 'Begin Interactive Session'}
              </button>
            </form>

            <div className="card space-y-2 p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Past &amp; Active Sessions
              </h3>
              {loadingMocks ? (
                <p className="text-xs text-slate-500">Loading...</p>
              ) : mocks.length === 0 ? (
                <p className="text-xs text-slate-500">No mock sessions yet.</p>
              ) : (
                mocks.map((m) => (
                  <div
                    key={m._id}
                    className={`flex items-center justify-between gap-2 rounded-lg border p-2.5 text-xs ${
                      activeMock?._id === m._id
                        ? 'border-brand-500 bg-brand-50/60 dark:bg-brand-950/30'
                        : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveMockId(m._id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <p className="truncate font-semibold text-slate-900 dark:text-white">
                        {m.company} — {m.role}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {m.roundType} · {m.status === 'completed' ? `Score: ${m.overallScore}%` : 'In Progress'}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteMockMutation.mutate(m._id)}
                      className="rounded p-1 text-slate-400 hover:text-rose-600"
                      aria-label="Delete mock session"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="card flex flex-col justify-between p-5 lg:col-span-8">
            {!activeMock ? (
              <p className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
                Start or select a mock interview session to practice live Q&amp;A and receive rubric
                feedback.
              </p>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
                  <div>
                    <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                      {activeMock.company} — {activeMock.role}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {activeMock.roundType} ({activeMock.difficulty}) · {activeMock.status}
                    </p>
                  </div>
                  {activeMock.status === 'completed' && activeMock.overallScore !== null && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-3 py-1 text-sm font-bold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                      <Award className="h-4 w-4" />
                      <span>{activeMock.overallScore}%</span>
                    </span>
                  )}
                </div>

                {/* Transcript */}
                <div className="max-h-96 space-y-3 overflow-y-auto pr-1">
                  {(activeMock.transcript || []).map((turn, idx) => (
                    <div
                      key={idx}
                      className={`rounded-lg p-3 text-xs ${
                        turn.role === 'interviewer'
                          ? 'border border-slate-200 bg-slate-50 text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200'
                          : 'ml-6 border border-brand-200 bg-brand-50 text-slate-900 dark:border-brand-900/50 dark:bg-brand-950/30 dark:text-slate-100'
                      }`}
                    >
                      <p className="mb-1 text-[10px] font-bold uppercase tracking-wider opacity-70">
                        {turn.role === 'interviewer' ? 'Interviewer' : 'You'}
                      </p>
                      <p className="whitespace-pre-wrap">{turn.content}</p>
                    </div>
                  ))}
                </div>

                {/* Feedback Scorecard */}
                {activeMock.feedback && (
                  <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 text-xs dark:border-emerald-900/40 dark:bg-emerald-950/20">
                    <h4 className="font-bold text-slate-900 dark:text-white">
                      Interview Rubric Scorecard ({activeMock.feedback.overallScore}%)
                    </h4>
                    <p className="text-slate-700 dark:text-slate-300">
                      {activeMock.feedback.summary}
                    </p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {Object.entries(activeMock.feedback.dimensionScores || {}).map(([k, v]) => (
                        <div
                          key={k}
                          className="rounded border border-slate-200 bg-white p-2 text-center dark:border-slate-800 dark:bg-slate-900"
                        >
                          <p className="text-[10px] uppercase text-slate-500">{k}</p>
                          <p className="font-bold text-slate-900 dark:text-white">{v}%</p>
                        </div>
                      ))}
                    </div>
                    {activeMock.feedback.strengths?.length > 0 && (
                      <div>
                        <p className="font-semibold text-emerald-800 dark:text-emerald-300">
                          Strengths:
                        </p>
                        <ul className="list-disc pl-4">
                          {activeMock.feedback.strengths.map((s, i) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {activeMock.feedback.gaps?.length > 0 && (
                      <div>
                        <p className="font-semibold text-amber-800 dark:text-amber-300">
                          Areas to Tighten:
                        </p>
                        <ul className="list-disc pl-4">
                          {activeMock.feedback.gaps.map((g, i) => (
                            <li key={i}>{g}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}

                {/* Reply Controls */}
                {activeMock.status !== 'completed' && (
                  <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                    <textarea
                      rows={3}
                      value={mockReply}
                      onChange={(e) => setMockReply(e.target.value)}
                      placeholder="Type your response as in a real interview..."
                      className="input-field"
                    />
                    <div className="flex flex-wrap justify-between gap-2">
                      <button
                        type="button"
                        disabled={turnMockMutation.isPending}
                        onClick={() =>
                          turnMockMutation.mutate({
                            id: activeMock._id,
                            message: mockReply.trim(),
                            finishNow: true,
                          })
                        }
                        className="btn-secondary text-xs"
                      >
                        End Interview &amp; Get Rubric Feedback
                      </button>
                      <button
                        type="button"
                        disabled={!mockReply.trim() || turnMockMutation.isPending}
                        onClick={() =>
                          turnMockMutation.mutate({
                            id: activeMock._id,
                            message: mockReply.trim(),
                            finishNow: false,
                          })
                        }
                        className="btn-primary text-xs"
                      >
                        <Send className="h-3.5 w-3.5" />
                        <span>{turnMockMutation.isPending ? 'Thinking...' : 'Send Answer'}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: POST-INTERVIEW DEBRIEFS & SEARCHABLE QUESTION BANK */}
      {activeTab === 'debriefs' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <form onSubmit={handleDebriefSubmit} className="card space-y-3 p-5 lg:col-span-5">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Log Post-Interview Debrief
            </h2>

            <select
              value={debriefForm.jobId}
              onChange={(e) => pickJobFor(setDebriefForm)(e.target.value)}
              className="input-field"
            >
              <option value="">-- Link Tracked Job (optional) --</option>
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
                value={debriefForm.company}
                onChange={(e) => setDebriefForm((p) => ({ ...p, company: e.target.value }))}
                className="input-field"
              />
              <input
                type="text"
                required
                placeholder="Role *"
                value={debriefForm.role}
                onChange={(e) => setDebriefForm((p) => ({ ...p, role: e.target.value }))}
                className="input-field"
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <input
                type="text"
                placeholder="Round Name"
                value={debriefForm.roundName}
                onChange={(e) => setDebriefForm((p) => ({ ...p, roundName: e.target.value }))}
                className="input-field"
              />
              <input
                type="date"
                value={debriefForm.interviewDate}
                onChange={(e) => setDebriefForm((p) => ({ ...p, interviewDate: e.target.value }))}
                className="input-field"
              />
              <select
                value={debriefForm.outcome}
                onChange={(e) => setDebriefForm((p) => ({ ...p, outcome: e.target.value }))}
                className="input-field"
              >
                {['pending', 'passed', 'rejected', 'withdrew'].map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <input
                type="text"
                placeholder="Interviewers (comma-separated)"
                value={debriefForm.interviewersText}
                onChange={(e) =>
                  setDebriefForm((p) => ({ ...p, interviewersText: e.target.value }))
                }
                className="input-field"
              />
              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                <span>Confidence (1-5):</span>
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={debriefForm.confidenceRating}
                  onChange={(e) =>
                    setDebriefForm((p) => ({ ...p, confidenceRating: e.target.value }))
                  }
                  className="input-field w-16 py-1 text-xs"
                />
              </label>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Questions Asked (one per line — feeds your Question Bank)
              </label>
              <textarea
                rows={3}
                value={debriefForm.questionsText}
                onChange={(e) => setDebriefForm((p) => ({ ...p, questionsText: e.target.value }))}
                placeholder="Design a distributed rate limiter&#10;Tell me about a time you resolved production outage..."
                className="input-field"
              />
            </div>

            <textarea
              rows={2}
              placeholder="What went well?"
              value={debriefForm.wentWell}
              onChange={(e) => setDebriefForm((p) => ({ ...p, wentWell: e.target.value }))}
              className="input-field"
            />
            <textarea
              rows={2}
              placeholder="Gaps / What to tighten next time"
              value={debriefForm.toImprove}
              onChange={(e) => setDebriefForm((p) => ({ ...p, toImprove: e.target.value }))}
              className="input-field"
            />

            <button
              type="submit"
              disabled={createDebriefMutation.isPending}
              className="btn-primary w-full"
            >
              {createDebriefMutation.isPending ? 'Saving...' : 'Save Encrypted Debrief'}
            </button>
          </form>

          <div className="space-y-4 lg:col-span-7">
            <div className="card p-4">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  value={debriefSearch}
                  onChange={(e) => setDebriefSearch(e.target.value)}
                  placeholder="Search debriefs & real questions asked (e.g. rate limiter, Redis, behavioral)..."
                  className="input-field pl-9"
                />
              </div>
            </div>

            {/* Question Bank */}
            {questionBank.length > 0 && (
              <div className="card space-y-2 p-4">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Personal Question Bank ({questionBank.length})
                </h3>
                <div className="max-h-40 space-y-1.5 overflow-y-auto text-xs">
                  {questionBank.map((q, idx) => (
                    <div
                      key={idx}
                      className="rounded border border-slate-200 px-2.5 py-1.5 dark:border-slate-800"
                    >
                      <span className="font-medium text-slate-900 dark:text-white">
                        {q.question}
                      </span>{' '}
                      <span className="text-slate-500 dark:text-slate-400">
                        — {q.company} ({q.roundName})
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {loadingDebriefs ? (
              <div className="card p-6 text-sm text-slate-500">Loading debriefs...</div>
            ) : debriefs.length === 0 ? (
              <div className="card p-6 text-sm text-slate-500 dark:text-slate-400">
                No debrief notes yet. Log each interview right after finishing while details are
                fresh.
              </div>
            ) : (
              debriefs.map((d) => (
                <div key={d._id} className="card space-y-2.5 p-4 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                        {d.company} — {d.role} ({d.roundName})
                      </h3>
                      <p className="text-slate-500 dark:text-slate-400">
                        {new Date(d.interviewDate).toLocaleDateString()} · Confidence:{' '}
                        {d.confidenceRating}/5
                        {d.interviewers?.length > 0 &&
                          ` · With: ${d.interviewers.join(', ')}`}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <select
                        value={d.outcome}
                        onChange={(e) =>
                          patchDebriefOutcomeMutation.mutate({ id: d._id, outcome: e.target.value })
                        }
                        className="input-field py-1 text-xs"
                      >
                        {['pending', 'passed', 'rejected', 'withdrew'].map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => draftFollowUpMutation.mutate(d._id)}
                        disabled={draftFollowUpMutation.isPending}
                        className="btn-secondary px-2.5 py-1 text-xs"
                      >
                        <Mail className="h-3.5 w-3.5" />
                        <span>Thank-You Draft</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteDebriefMutation.mutate(d._id)}
                        className="rounded p-1 text-slate-400 hover:text-rose-600"
                        aria-label="Delete debrief"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {d.wentWell && (
                    <p className="text-emerald-700 dark:text-emerald-300">
                      <strong>Went Well:</strong> {d.wentWell}
                    </p>
                  )}
                  {d.toImprove && (
                    <p className="text-amber-700 dark:text-amber-300">
                      <strong>To Improve:</strong> {d.toImprove}
                    </p>
                  )}
                  {d.followUpDraft && (
                    <div className="space-y-1 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-700 dark:text-slate-200">
                          Thank-You Note Draft (Review Before Sending)
                        </span>
                        <button
                          type="button"
                          onClick={() => navigator.clipboard?.writeText(d.followUpDraft)}
                          className="btn-secondary px-2 py-0.5 text-[11px]"
                        >
                          <Copy className="h-3 w-3" />
                          <span>Copy</span>
                        </button>
                      </div>
                      <p className="whitespace-pre-wrap text-slate-700 dark:text-slate-300">
                        {d.followUpDraft}
                      </p>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
