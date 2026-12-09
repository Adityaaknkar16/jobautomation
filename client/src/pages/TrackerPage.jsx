import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  Calendar,
  ExternalLink,
  FileText,
  MapPin,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../lib/api.js';

const COLUMNS = ['Saved', 'Applied', 'Interview', 'Offer', 'Rejected'];

const COLUMN_STYLES = {
  Saved: 'border-t-slate-400',
  Applied: 'border-t-blue-500',
  Interview: 'border-t-amber-500',
  Offer: 'border-t-emerald-500',
  Rejected: 'border-t-rose-500',
};

const EMPTY_JOB_FORM = {
  company: '',
  title: '',
  link: '',
  source: 'Manual',
  location: '',
  status: 'Saved',
  followUpDate: '',
  postedDate: '',
  salaryRangeText: '',
  matchScore: '',
  linkedResumeVersionId: '',
  emailStyleUsed: '',
  notes: '',
  jdText: '',
};

export function TrackerPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [searchQuery, setSearchQuery] = useState('');
  const [draggingId, setDraggingId] = useState(null);
  const [dragOverColumn, setDragOverColumn] = useState(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState(null);
  const [form, setForm] = useState(EMPTY_JOB_FORM);
  const [formError, setFormError] = useState('');
  const [duplicateMatches, setDuplicateMatches] = useState([]);
  const [drawerTab, setDrawerTab] = useState('details'); // details | verdict | snapshots
  const [reSnapshotJd, setReSnapshotJd] = useState('');
  const [timelineNote, setTimelineNote] = useState('');

  const { data: jobsData, isLoading } = useQuery({
    queryKey: ['jobs', 'list'],
    queryFn: () => api.get('/jobs'),
  });

  const { data: resumesData } = useQuery({
    queryKey: ['resumes'],
    queryFn: () => api.get('/resumes'),
  });

  const { data: verdictData, isFetching: loadingVerdict } = useQuery({
    queryKey: ['jobs', selectedJobId, 'verdict'],
    queryFn: () => api.get(`/jobs/${selectedJobId}/verdict`),
    enabled: Boolean(modalOpen && selectedJobId && drawerTab === 'verdict'),
  });

  const { data: snapshotsData, isFetching: loadingSnapshots } = useQuery({
    queryKey: ['jobs', selectedJobId, 'snapshots'],
    queryFn: () => api.get(`/jobs/${selectedJobId}/snapshots`),
    enabled: Boolean(modalOpen && selectedJobId && drawerTab === 'snapshots'),
  });

  const jobs = jobsData?.jobs || [];
  const allResumes = resumesData?.resumes || [];

  // Support deep linking ?job=<id> from Dashboard follow-ups
  const deepLinkHandled = useRef(null);
  useEffect(() => {
    const deepJobId = searchParams.get('job');
    if (!deepJobId || deepLinkHandled.current === deepJobId) return;
    const target = jobs.find((j) => j._id === deepJobId);
    if (target) {
      deepLinkHandled.current = deepJobId;
      openEditModal(target);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, jobs]);

  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return jobs;
    return jobs.filter((job) =>
      [job.company, job.title, job.location, job.source, job.notes]
        .filter(Boolean)
        .some((val) => val.toLowerCase().includes(q))
    );
  }, [jobs, searchQuery]);

  const jobsByStatus = useMemo(() => {
    const map = Object.fromEntries(COLUMNS.map((c) => [c, []]));
    for (const job of filteredJobs) {
      if (map[job.status]) {
        map[job.status].push(job);
      }
    }
    return map;
  }, [filteredJobs]);

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['jobs'] });
  };

  const createMutation = useMutation({
    mutationFn: (payload) => api.post('/jobs', payload),
    onSuccess: () => {
      setDuplicateMatches([]);
      invalidateAll();
      closeModal();
    },
    onError: (err) => {
      if (err.code === 'DUPLICATE_JOB_WARNING' && err.details?.matches) {
        setDuplicateMatches(err.details.matches);
        setFormError(err.message);
      } else {
        setFormError(err.message || 'Failed to add job.');
      }
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }) => api.patch(`/jobs/${id}`, payload),
    onSuccess: (res) => {
      invalidateAll();
      if (res?.job) {
        syncFormWithJob(res.job);
      }
    },
    onError: (err) => setFormError(err.message || 'Failed to update job.'),
  });

  const moveMutation = useMutation({
    mutationFn: ({ id, status, order }) => api.patch(`/jobs/${id}/move`, { status, order }),
    onSuccess: invalidateAll,
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => api.delete(`/jobs/${id}`),
    onSuccess: () => {
      invalidateAll();
      closeModal();
    },
  });

  const addTimelineMutation = useMutation({
    mutationFn: ({ jobId, note }) => api.post(`/applications/${jobId}/timeline`, { note }),
    onSuccess: () => {
      setTimelineNote('');
      invalidateAll();
    },
  });

  const reSnapshotMutation = useMutation({
    mutationFn: ({ jobId, jdText }) =>
      api.post(`/jobs/${jobId}/snapshots`, { jdText: jdText || undefined }),
    onSuccess: () => {
      setReSnapshotJd('');
      queryClient.invalidateQueries({ queryKey: ['jobs', selectedJobId, 'snapshots'] });
    },
  });

  function syncFormWithJob(job) {
    setForm({
      company: job.company || '',
      title: job.title || '',
      link: job.link || '',
      source: job.source || 'Manual',
      location: job.location || '',
      status: job.status || 'Saved',
      followUpDate: job.followUpDate ? String(job.followUpDate).slice(0, 10) : '',
      postedDate: job.postedDate ? String(job.postedDate).slice(0, 10) : '',
      salaryRangeText: job.salaryRangeText || '',
      matchScore: job.matchScore ?? '',
      linkedResumeVersionId:
        typeof job.linkedResumeVersionId === 'object' && job.linkedResumeVersionId !== null
          ? job.linkedResumeVersionId._id
          : job.linkedResumeVersionId || '',
      emailStyleUsed: job.emailStyleUsed || '',
      notes: job.notes || '',
      jdText: job.jdText || '',
    });
  }

  function openCreateModal(defaultStatus = 'Saved') {
    setSelectedJobId(null);
    setDrawerTab('details');
    setDuplicateMatches([]);
    setForm({ ...EMPTY_JOB_FORM, status: defaultStatus });
    setFormError('');
    setTimelineNote('');
    setModalOpen(true);
  }

  function openEditModal(job) {
    setSelectedJobId(job._id);
    setDrawerTab('details');
    setDuplicateMatches([]);
    syncFormWithJob(job);
    setFormError('');
    setTimelineNote('');
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setSelectedJobId(null);
    setDuplicateMatches([]);
    setFormError('');
  }

  const handleSaveJob = (e, overrideDuplicate = false) => {
    if (e) e.preventDefault();
    setFormError('');
    const payload = {
      ...form,
      followUpDate: form.followUpDate || null,
      postedDate: form.postedDate || null,
      matchScore: form.matchScore === '' ? null : Number(form.matchScore),
      linkedResumeVersionId: form.linkedResumeVersionId || null,
      ...(overrideDuplicate ? { overrideDuplicate: true } : {}),
    };

    if (selectedJobId) {
      updateMutation.mutate({ id: selectedJobId, payload });
    } else {
      createMutation.mutate(payload);
    }
  };

  const handleDropOnColumn = (targetStatus) => {
    setDragOverColumn(null);
    if (!draggingId) return;
    const job = jobs.find((j) => j._id === draggingId);
    setDraggingId(null);
    if (!job || job.status === targetStatus) return;
    moveMutation.mutate({
      id: job._id,
      status: targetStatus,
      order: jobsByStatus[targetStatus]?.length || 0,
    });
  };

  const activeJob = selectedJobId ? jobs.find((j) => j._id === selectedJobId) : null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Job Tracker
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Drag cards across stages or click any job to edit notes, follow-up dates, and timeline.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search company, role, location..."
              className="input-field w-64 pl-9"
            />
          </div>
          <button type="button" onClick={() => openCreateModal('Saved')} className="btn-primary">
            <Plus className="h-4 w-4" />
            <span>Add Job</span>
          </button>
        </div>
      </div>

      {/* Kanban Columns */}
      {isLoading ? (
        <p className="text-sm text-slate-500">Loading jobs...</p>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-5">
          {COLUMNS.map((column) => {
            const items = jobsByStatus[column] || [];
            const isOver = dragOverColumn === column;
            return (
              <div
                key={column}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverColumn(column);
                }}
                onDragLeave={() => setDragOverColumn(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDropOnColumn(column);
                }}
                className={`flex min-h-[420px] flex-col rounded-xl border border-t-4 bg-slate-100/70 p-3 transition dark:bg-slate-900/60 ${
                  COLUMN_STYLES[column]
                } ${
                  isOver
                    ? 'border-brand-500 ring-2 ring-brand-500/20'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="mb-3 flex items-center justify-between px-1">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      {column}
                    </h2>
                    <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-slate-600 shadow-sm dark:bg-slate-800 dark:text-slate-300">
                      {items.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => openCreateModal(column)}
                    className="rounded-md p-1 text-slate-500 hover:bg-white hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    title={`Add job to ${column}`}
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex flex-1 flex-col gap-2.5">
                  {items.length === 0 ? (
                    <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-slate-300 p-4 text-center text-xs text-slate-400 dark:border-slate-700">
                      Drop job here
                    </div>
                  ) : (
                    items.map((job) => (
                      <JobCard
                        key={job._id}
                        job={job}
                        onDragStart={() => setDraggingId(job._id)}
                        onDragEnd={() => {
                          setDraggingId(null);
                          setDragOverColumn(null);
                        }}
                        onClick={() => openEditModal(job)}
                        onQuickMove={(nextStatus) =>
                          moveMutation.mutate({ id: job._id, status: nextStatus })
                        }
                      />
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Job Create / Detail Drawer Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-sm">
          <div className="flex h-full w-full max-w-2xl flex-col overflow-y-auto bg-white p-6 shadow-2xl dark:bg-slate-900">
            <div className="mb-5 flex items-center justify-between border-b border-slate-200 pb-4 dark:border-slate-800">
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                  {selectedJobId ? `${form.title} @ ${form.company}` : 'Add Job to Tracker'}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {selectedJobId
                    ? 'Update job details, linked resume version, and timeline history.'
                    : 'Save a job manually or from a pasted job posting.'}
                </p>
              </div>
              <button
                type="button"
                onClick={closeModal}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {formError && (
              <div className="mb-4 space-y-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300">
                <p>{formError}</p>
                {duplicateMatches.length > 0 && (
                  <div className="space-y-2 pt-1 text-xs">
                    {duplicateMatches.map((m) => (
                      <div
                        key={m.jobId}
                        className="flex items-center justify-between rounded bg-white/80 p-2 text-slate-800 dark:bg-slate-900 dark:text-slate-200"
                      >
                        <div>
                          <p className="font-semibold">
                            {m.title} @ {m.company} ({m.status})
                          </p>
                          <p className="text-slate-500">
                            {m.reasons.join(' · ')} · Added{' '}
                            {new Date(m.createdAt).toLocaleDateString()}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const existing = jobs.find((j) => j._id === m.jobId);
                            if (existing) openEditModal(existing);
                          }}
                          className="btn-secondary px-2 py-1 text-xs"
                        >
                          Open Existing
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => handleSaveJob(null, true)}
                      className="btn-primary text-xs"
                    >
                      Add Anyway (Override Duplicate Warning)
                    </button>
                  </div>
                )}
              </div>
            )}

            {selectedJobId && (
              <div className="mb-4 flex gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
                {[
                  ['details', 'Details & Timeline'],
                  ['verdict', 'Should I Apply?'],
                  ['snapshots', 'Snapshots & Diff'],
                ].map(([tabId, label]) => (
                  <button
                    key={tabId}
                    type="button"
                    onClick={() => setDrawerTab(tabId)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                      drawerTab === tabId
                        ? 'bg-brand-600 text-white'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            {selectedJobId && drawerTab === 'verdict' ? (
              <div className="space-y-4">
                {loadingVerdict ? (
                  <p className="text-xs text-slate-500">Evaluating rules...</p>
                ) : verdictData ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between rounded-xl border border-slate-200 p-4 dark:border-slate-800">
                      <div>
                        <p className="text-xs text-slate-500">Deterministic Verdict</p>
                        <p
                          className={`text-2xl font-bold ${
                            verdictData.verdict === 'Yes'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : verdictData.verdict === 'No'
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {verdictData.verdict}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs text-slate-500">Fit Score</p>
                        <p className="text-xl font-bold text-slate-900 dark:text-white">
                          {verdictData.score}/100
                        </p>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Top 3 Reasons
                      </p>
                      <ul className="list-disc space-y-1.5 pl-5 text-xs text-slate-600 dark:text-slate-300">
                        {(verdictData.topReasons || []).map((r, i) => (
                          <li key={i}>{r}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : selectedJobId && drawerTab === 'snapshots' ? (
              <div className="space-y-4">
                <div className="space-y-2 rounded-xl bg-slate-50 p-4 dark:bg-slate-800/40">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Re-snapshot Posting (compare if live posting changed)
                  </p>
                  <textarea
                    rows={4}
                    value={reSnapshotJd}
                    onChange={(e) => setReSnapshotJd(e.target.value)}
                    placeholder="Paste updated JD text (leave blank to snapshot current JD)..."
                    className="input-field font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      reSnapshotMutation.mutate({ jobId: selectedJobId, jdText: reSnapshotJd })
                    }
                    disabled={reSnapshotMutation.isPending}
                    className="btn-primary text-xs"
                  >
                    Take New Snapshot
                  </button>
                </div>

                {loadingSnapshots ? (
                  <p className="text-xs text-slate-500">Loading snapshots...</p>
                ) : (
                  <>
                    {snapshotsData?.latestDiff && (
                      <div className="space-y-1.5 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                          Diff vs Previous Snapshot (+{snapshotsData.latestDiff.addedCount} / -
                          {snapshotsData.latestDiff.removedCount})
                        </p>
                        <div className="max-h-48 overflow-y-auto font-mono text-[11px]">
                          {snapshotsData.latestDiff.lines.map((l, idx) => (
                            <div
                              key={idx}
                              className={
                                l.type === 'added'
                                  ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                                  : l.type === 'removed'
                                    ? 'bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300'
                                    : 'text-slate-500'
                              }
                            >
                              {l.type === 'added' ? '+ ' : l.type === 'removed' ? '- ' : '  '}
                              {l.line}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="space-y-2">
                      {(snapshotsData?.snapshots || []).map((s) => (
                        <div
                          key={s._id}
                          className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800"
                        >
                          <div className="flex justify-between font-semibold">
                            <span>
                              {s.title} ({s.trigger})
                            </span>
                            <span className="text-slate-500">
                              {new Date(s.retrievedAt).toLocaleString()}
                            </span>
                          </div>
                          <p className="mt-1 line-clamp-3 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                            {s.jdText || '(Empty JD text)'}
                          </p>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            ) : (
              <>
            <form onSubmit={(e) => handleSaveJob(e, false)} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <ModalField label="Company *">
                  <input
                    type="text"
                    required
                    value={form.company}
                    onChange={(e) => setForm({ ...form, company: e.target.value })}
                    placeholder="Acme Corp"
                    className="input-field"
                  />
                </ModalField>
                <ModalField label="Job Title *">
                  <input
                    type="text"
                    required
                    value={form.title}
                    onChange={(e) => setForm({ ...form, title: e.target.value })}
                    placeholder="Full-Stack Engineer"
                    className="input-field"
                  />
                </ModalField>
                <ModalField label="Status">
                  <select
                    value={form.status}
                    onChange={(e) => setForm({ ...form, status: e.target.value })}
                    className="input-field"
                  >
                    {COLUMNS.map((status) => (
                      <option key={status} value={status}>
                        {status}
                      </option>
                    ))}
                  </select>
                </ModalField>
                <ModalField label="Location">
                  <input
                    type="text"
                    value={form.location}
                    onChange={(e) => setForm({ ...form, location: e.target.value })}
                    placeholder="Remote / Bengaluru"
                    className="input-field"
                  />
                </ModalField>
                <ModalField label="Job Link">
                  <input
                    type="url"
                    value={form.link}
                    onChange={(e) => setForm({ ...form, link: e.target.value })}
                    placeholder="https://boards.greenhouse.io/..."
                    className="input-field"
                  />
                </ModalField>
                <ModalField label="Source">
                  <input
                    type="text"
                    value={form.source}
                    onChange={(e) => setForm({ ...form, source: e.target.value })}
                    placeholder="Manual / Greenhouse / Referral"
                    className="input-field"
                  />
                </ModalField>
                <ModalField label="Follow-up Date">
                  <input
                    type="date"
                    value={form.followUpDate}
                    onChange={(e) => setForm({ ...form, followUpDate: e.target.value })}
                    className="input-field"
                  />
                </ModalField>
                <ModalField label="Match Score (0–100)">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={form.matchScore}
                    onChange={(e) => setForm({ ...form, matchScore: e.target.value })}
                    placeholder="Optional"
                    className="input-field"
                  />
                </ModalField>
                <ModalField label="Posted Date">
                  <input
                    type="date"
                    value={form.postedDate}
                    onChange={(e) => setForm({ ...form, postedDate: e.target.value })}
                    className="input-field"
                  />
                </ModalField>
                <ModalField label="Salary Range">
                  <input
                    type="text"
                    value={form.salaryRangeText}
                    onChange={(e) => setForm({ ...form, salaryRangeText: e.target.value })}
                    placeholder="e.g. 25-32 LPA"
                    className="input-field"
                  />
                </ModalField>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <ModalField label="Linked Resume Version">
                  <select
                    value={form.linkedResumeVersionId}
                    onChange={(e) => setForm({ ...form, linkedResumeVersionId: e.target.value })}
                    className="input-field"
                  >
                    <option value="">None linked</option>
                    {allResumes.map((r) => (
                      <option key={r._id} value={r._id}>
                        {r.title} {r.isMaster ? '(Master)' : ''}
                      </option>
                    ))}
                  </select>
                </ModalField>

                <ModalField label="Email Style Used">
                  <input
                    type="text"
                    value={form.emailStyleUsed}
                    onChange={(e) => setForm({ ...form, emailStyleUsed: e.target.value })}
                    placeholder="e.g. Concise referral, Direct cold"
                    className="input-field"
                  />
                </ModalField>
              </div>

              <ModalField label="Notes">
                <textarea
                  rows={3}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  placeholder="Recruiter name, referral context, interview takeaways..."
                  className="input-field"
                />
              </ModalField>

              <ModalField label="Job Description (JD Text)">
                <textarea
                  rows={5}
                  value={form.jdText}
                  onChange={(e) => setForm({ ...form, jdText: e.target.value })}
                  placeholder="Paste the job description here for keyword tracking and tailoring..."
                  className="input-field font-mono text-xs"
                />
              </ModalField>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
                {selectedJobId ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm('Delete this job and its application history?')) {
                        deleteMutation.mutate(selectedJobId);
                      }
                    }}
                    className="btn-secondary text-rose-600 dark:text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                    <span>Delete Job</span>
                  </button>
                ) : (
                  <span />
                )}

                <div className="flex items-center gap-2">
                  <button type="button" onClick={closeModal} className="btn-secondary">
                    Close
                  </button>
                  <button
                    type="submit"
                    disabled={createMutation.isPending || updateMutation.isPending}
                    className="btn-primary"
                  >
                    {selectedJobId ? 'Save Changes' : 'Add Job'}
                  </button>
                </div>
              </div>
            </form>

            {/* Activity Timeline */}
            {selectedJobId && activeJob && (
              <div className="mt-8 border-t border-slate-200 pt-6 dark:border-slate-800">
                <h3 className="mb-3 text-sm font-semibold text-slate-900 dark:text-white">
                  Activity Timeline
                </h3>

                <div className="mb-4 flex gap-2">
                  <input
                    type="text"
                    value={timelineNote}
                    onChange={(e) => setTimelineNote(e.target.value)}
                    placeholder="Log a note (e.g. Spoke with recruiter, sent follow-up)..."
                    className="input-field"
                  />
                  <button
                    type="button"
                    disabled={!timelineNote.trim() || addTimelineMutation.isPending}
                    onClick={() =>
                      addTimelineMutation.mutate({
                        jobId: selectedJobId,
                        note: timelineNote.trim(),
                      })
                    }
                    className="btn-secondary shrink-0"
                  >
                    Log Note
                  </button>
                </div>

                <div className="space-y-3">
                  {[...(activeJob.activityTimeline || [])]
                    .reverse()
                    .map((event, idx) => (
                      <div
                        key={event._id || idx}
                        className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-800/40"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            {event.fromStatus && event.fromStatus !== event.toStatus
                              ? `${event.fromStatus} -> ${event.toStatus}`
                              : event.toStatus}
                          </span>
                          <span className="text-slate-500 dark:text-slate-400">
                            {new Date(event.changedAt).toLocaleString()} ({event.source})
                          </span>
                        </div>
                        {event.note && (
                          <p className="mt-1 text-slate-600 dark:text-slate-300">{event.note}</p>
                        )}
                      </div>
                    ))}
                </div>
              </div>
            )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function JobCard({ job, onDragStart, onDragEnd, onClick, onQuickMove }) {
  const isOverdue =
    job.followUpDate &&
    !['Offer', 'Rejected'].includes(job.status) &&
    new Date(job.followUpDate) < new Date();

  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onClick}
      className="cursor-pointer rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm transition hover:border-brand-300 hover:shadow-md dark:border-slate-800 dark:bg-slate-900 dark:hover:border-brand-700"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-slate-900 dark:text-white">
            {job.title}
          </h3>
          <p className="truncate text-xs font-medium text-slate-600 dark:text-slate-400">
            {job.company}
          </p>
        </div>

        {job.matchScore !== null && job.matchScore !== undefined && (
          <span className="shrink-0 rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
            {job.matchScore}%
          </span>
        )}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
        {job.location && (
          <span className="inline-flex items-center gap-1">
            <MapPin className="h-3 w-3" />
            {job.location}
          </span>
        )}
        {job.source && (
          <span className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">
            {job.source}
          </span>
        )}
      </div>

      {(job.followUpDate || job.linkedResumeVersionId || job.link) && (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2">
            {job.followUpDate && (
              <span
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium ${
                  isOverdue
                    ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                    : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                <Calendar className="h-3 w-3" />
                {new Date(job.followUpDate).toLocaleDateString()}
              </span>
            )}
            {job.linkedResumeVersionId && (
              <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                <FileText className="h-3 w-3" />
                Resume linked
              </span>
            )}
          </div>

          {job.link && (
            <a
              href={job.link}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="text-brand-600 hover:text-brand-700 dark:text-brand-400"
              title="Open job posting"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      )}

      {/* Accessible status quick-move for keyboard & mobile */}
      <div className="mt-2" onClick={(e) => e.stopPropagation()}>
        <select
          aria-label={`Move ${job.title} status`}
          value={job.status}
          onChange={(e) => onQuickMove(e.target.value)}
          className="w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
        >
          {COLUMNS.map((c) => (
            <option key={c} value={c}>
              Stage: {c}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

function ModalField({ label, children }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
        {label}
      </span>
      {children}
    </label>
  );
}
