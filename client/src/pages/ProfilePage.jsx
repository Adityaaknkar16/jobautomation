import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  FileText,
  GraduationCap,
  Pencil,
  Plus,
  Save,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../lib/api.js';

const EMPTY_PROFILE = {
  name: '',
  email: '',
  phone: '',
  city: '',
  state: '',
  country: '',
  pin: '',
  linkedin: '',
  github: '',
  portfolio: '',
  currentCompany: '',
  currentTitle: '',
  totalExperience: 0,
  isFresher: false,
  noticePeriod: '',
  currentCTC: '',
  expectedCTC: '',
  education: '',
  college: '',
  graduationYear: '',
  skills: [],
  willingToRelocate: false,
  workAuthorization: '',
};

const EMPTY_QA = {
  keyword: '',
  aliasesText: '',
  category: 'general',
  answer: '',
};

export function ProfilePage() {
  const queryClient = useQueryClient();
  const resumeInputRef = useRef(null);
  const [form, setForm] = useState(EMPTY_PROFILE);
  const [skillInput, setSkillInput] = useState('');
  const [profileMsg, setProfileMsg] = useState({ type: '', text: '' });
  const [overwriteOnImport, setOverwriteOnImport] = useState(false);
  const [saveAsMasterOnImport, setSaveAsMasterOnImport] = useState(true);

  const [qaForm, setQaForm] = useState(EMPTY_QA);
  const [editingQaId, setEditingQaId] = useState(null);
  const [qaMsg, setQaMsg] = useState({ type: '', text: '' });
  const [historySearch, setHistorySearch] = useState('');
  const [historyForm, setHistoryForm] = useState({ question: '', answer: '', company: '' });

  const { data: profileData, isLoading: loadingProfile } = useQuery({
    queryKey: ['profile'],
    queryFn: () => api.get('/profile'),
  });

  const { data: answersData, isLoading: loadingAnswers } = useQuery({
    queryKey: ['profile', 'answers'],
    queryFn: () => api.get('/profile/answers'),
  });

  const { data: historyData } = useQuery({
    queryKey: ['profile', 'answer-history', historySearch],
    queryFn: () =>
      api.get(
        `/profile/answer-history${historySearch.trim() ? `?q=${encodeURIComponent(historySearch.trim())}` : ''}`
      ),
  });

  useEffect(() => {
    if (profileData?.profile) {
      const p = profileData.profile;
      setForm({
        ...EMPTY_PROFILE,
        ...p,
        graduationYear: p.graduationYear ?? '',
        totalExperience: p.totalExperience ?? 0,
        isFresher: Boolean(p.isFresher),
        skills: Array.isArray(p.skills) ? p.skills : [],
      });
    }
  }, [profileData]);

  const saveProfileMutation = useMutation({
    mutationFn: (payload) => api.put('/profile', payload),
    onSuccess: (res) => {
      queryClient.setQueryData(['profile'], res);
      queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
      queryClient.invalidateQueries({ queryKey: ['discover', 'inbox'] });
      setProfileMsg({ type: 'success', text: 'Profile saved successfully.' });
    },
    onError: (err) => {
      const detail = err.details?.[0]
        ? `${err.details[0].path}: ${err.details[0].message}`
        : err.message;
      setProfileMsg({ type: 'error', text: detail || 'Failed to save profile.' });
    },
  });

  const importResumeMutation = useMutation({
    mutationFn: ({ file = null, useMasterResume = false }) => {
      if (file) {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('overwriteExisting', String(overwriteOnImport));
        fd.append('alsoSaveMasterResume', String(saveAsMasterOnImport));
        fd.append('saveToProfile', 'true');
        return api.post('/profile/import-resume', fd);
      }
      return api.post('/profile/import-resume', {
        useMasterResume,
        overwriteExisting: overwriteOnImport,
        saveToProfile: true,
      });
    },
    onSuccess: (res) => {
      if (res?.profile) {
        const p = res.profile;
        queryClient.setQueryData(['profile'], { profile: p });
        setForm({
          ...EMPTY_PROFILE,
          ...p,
          graduationYear: p.graduationYear ?? '',
          totalExperience: p.totalExperience ?? 0,
          isFresher: Boolean(p.isFresher),
          skills: Array.isArray(p.skills) ? p.skills : [],
        });
      }
      queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
      queryClient.invalidateQueries({ queryKey: ['discover', 'inbox'] });
      if (res?.masterResumeSaved) {
        queryClient.invalidateQueries({ queryKey: ['resumes'] });
        queryClient.invalidateQueries({ queryKey: ['resumes', 'master'] });
      }
      const filledKeys = Object.keys(res?.updates || {});
      const rescoredCount = res?.inboxRescored?.updatedCount || 0;
      setProfileMsg({
        type: 'success',
        text:
          filledKeys.length > 0
            ? `Autofilled & saved ${filledKeys.length} profile field(s) from resume (${filledKeys.join(', ')})${
                res?.masterResumeSaved ? ' and updated Master Resume for job matching' : ''
              }${rescoredCount > 0 ? ` — re-scored ${rescoredCount} inbox job(s)` : ''}.`
            : 'Resume parsed cleanly. Existing filled fields were kept unchanged (enable "Overwrite filled fields" to replace them).',
      });
    },
    onError: (err) => {
      setProfileMsg({
        type: 'error',
        text: err.message || 'Could not parse uploaded resume. Ensure it is a valid PDF or DOCX.',
      });
    },
  });

  const handleResumeFileChange = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setProfileMsg({ type: '', text: '' });
    importResumeMutation.mutate({ file });
  };

  const applyFresherPreset = () => {
    setForm((prev) => ({
      ...prev,
      isFresher: true,
      totalExperience: 0,
      noticePeriod: prev.noticePeriod || 'Immediate',
      currentTitle: prev.currentTitle || 'Software Developer (Fresher)',
    }));
  };

  const saveQaMutation = useMutation({
    mutationFn: ({ id, payload }) =>
      id ? api.put(`/profile/answers/${id}`, payload) : api.post('/profile/answers', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['profile', 'answers'] });
      setQaForm(EMPTY_QA);
      setEditingQaId(null);
      setQaMsg({ type: 'success', text: editingQaId ? 'Answer updated.' : 'Saved Q&A added.' });
    },
    onError: (err) => {
      setQaMsg({ type: 'error', text: err.message || 'Could not save Q&A entry.' });
    },
  });

  const deleteQaMutation = useMutation({
    mutationFn: (id) => api.delete(`/profile/answers/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['profile', 'answers'] });
      queryClient.invalidateQueries({ queryKey: ['profile', 'answer-history'] });
    },
  });

  const addHistoryMutation = useMutation({
    mutationFn: (payload) => api.post('/profile/answer-history', payload),
    onSuccess: () => {
      setHistoryForm({ question: '', answer: '', company: '' });
      queryClient.invalidateQueries({ queryKey: ['profile', 'answer-history'] });
      queryClient.invalidateQueries({ queryKey: ['profile', 'answers'] });
    },
  });

  const deleteHistoryMutation = useMutation({
    mutationFn: (id) => api.delete(`/profile/answer-history/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['profile', 'answer-history'] });
      queryClient.invalidateQueries({ queryKey: ['profile', 'answers'] });
    },
  });

  const handleAddSkill = () => {
    const items = skillInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) return;

    const existingLower = new Set(form.skills.map((s) => s.toLowerCase()));
    const next = [...form.skills];
    for (const item of items) {
      if (!existingLower.has(item.toLowerCase())) {
        existingLower.add(item.toLowerCase());
        next.push(item);
      }
    }
    setForm({ ...form, skills: next });
    setSkillInput('');
  };

  const handleRemoveSkill = (skillToRemove) => {
    setForm({
      ...form,
      skills: form.skills.filter((s) => s !== skillToRemove),
    });
  };

  const handleProfileSubmit = (e) => {
    e.preventDefault();
    setProfileMsg({ type: '', text: '' });
    saveProfileMutation.mutate({
      ...form,
      totalExperience: Number(form.totalExperience || 0),
      graduationYear: form.graduationYear === '' ? null : Number(form.graduationYear),
    });
  };

  const handleQaSubmit = (e) => {
    e.preventDefault();
    setQaMsg({ type: '', text: '' });
    const aliases = qaForm.aliasesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    saveQaMutation.mutate({
      id: editingQaId,
      payload: {
        keyword: qaForm.keyword,
        aliases,
        category: qaForm.category || 'general',
        answer: qaForm.answer,
      },
    });
  };

  const startEditQa = (item) => {
    setEditingQaId(item._id);
    setQaForm({
      keyword: item.keyword,
      aliasesText: (item.aliases || []).join(', '),
      category: item.category || 'general',
      answer: item.answer,
    });
    setQaMsg({ type: '', text: '' });
  };

  if (loadingProfile) {
    return <div className="text-sm text-slate-500 dark:text-slate-400">Loading profile...</div>;
  }

  const answers = answersData?.answers || [];
  const conflicts = historyData?.conflicts || answersData?.conflicts || [];
  const answerHistory = historyData?.history || [];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Profile & Saved Q&A
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Your canonical candidate details and reusable answers for job application forms.
        </p>
      </div>

      {/* Candidate Profile Form */}
      <form onSubmit={handleProfileSubmit} className="card space-y-6 p-6">
        <div className="space-y-3 border-b border-slate-200 pb-4 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Candidate Profile
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                One profile per account. Used for autofill, fresher job filtering, and resume/email context.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={resumeInputRef}
                type="file"
                accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                onChange={handleResumeFileChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => resumeInputRef.current?.click()}
                disabled={importResumeMutation.isPending}
                className="btn-secondary"
              >
                <Upload className="h-4 w-4 text-brand-600" />
                <span>
                  {importResumeMutation.isPending ? 'Parsing Resume...' : 'Upload Resume & Autofill'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setProfileMsg({ type: '', text: '' });
                  importResumeMutation.mutate({ useMasterResume: true });
                }}
                disabled={importResumeMutation.isPending}
                className="btn-secondary px-3 text-xs"
                title="Extract details from your already-saved Master Resume"
              >
                <FileText className="h-3.5 w-3.5" />
                <span>Fill from Master</span>
              </button>
              <button
                type="submit"
                disabled={saveProfileMutation.isPending}
                className="btn-primary"
              >
                <Save className="h-4 w-4" />
                <span>{saveProfileMutation.isPending ? 'Saving...' : 'Save profile'}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5 text-xs text-slate-600 dark:text-slate-400">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={saveAsMasterOnImport}
                onChange={(e) => setSaveAsMasterOnImport(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
              />
              <span>Also save uploaded file as Master Resume (unlocks job match % scores)</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={overwriteOnImport}
                onChange={(e) => setOverwriteOnImport(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
              />
              <span>Overwrite existing non-empty fields on upload</span>
            </label>
          </div>
        </div>

        {profileMsg.text && (
          <div
            className={`rounded-lg border px-3.5 py-2.5 text-sm ${
              profileMsg.type === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300'
                : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300'
            }`}
          >
            {profileMsg.text}
          </div>
        )}

        {/* Basic Contact */}
        <div>
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Personal & Location
          </h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Full Name">
              <input
                type="text"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="input-field"
              />
            </Field>
            <Field label="Email">
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="input-field"
              />
            </Field>
            <Field label="Phone">
              <input
                type="text"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="+91 98765 43210"
                className="input-field"
              />
            </Field>
            <Field label="City">
              <input
                type="text"
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
                placeholder="Bengaluru"
                className="input-field"
              />
            </Field>
            <Field label="State / Province">
              <input
                type="text"
                value={form.state}
                onChange={(e) => setForm({ ...form, state: e.target.value })}
                placeholder="Karnataka"
                className="input-field"
              />
            </Field>
            <Field label="Country">
              <input
                type="text"
                value={form.country}
                onChange={(e) => setForm({ ...form, country: e.target.value })}
                placeholder="India"
                className="input-field"
              />
            </Field>
            <Field label="PIN / Postal Code">
              <input
                type="text"
                value={form.pin}
                onChange={(e) => setForm({ ...form, pin: e.target.value })}
                placeholder="560001"
                className="input-field"
              />
            </Field>
          </div>
        </div>

        {/* Links */}
        <div>
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Links
          </h3>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="LinkedIn URL">
              <input
                type="url"
                value={form.linkedin}
                onChange={(e) => setForm({ ...form, linkedin: e.target.value })}
                placeholder="https://linkedin.com/in/username"
                className="input-field"
              />
            </Field>
            <Field label="GitHub URL">
              <input
                type="url"
                value={form.github}
                onChange={(e) => setForm({ ...form, github: e.target.value })}
                placeholder="https://github.com/username"
                className="input-field"
              />
            </Field>
            <Field label="Portfolio / Website">
              <input
                type="url"
                value={form.portfolio}
                onChange={(e) => setForm({ ...form, portfolio: e.target.value })}
                placeholder="https://yoursite.dev"
                className="input-field"
              />
            </Field>
          </div>
        </div>

        {/* Work & Compensation */}
        <div>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Experience & Availability
            </h3>
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-brand-200 bg-brand-50/70 px-3 py-1 text-xs font-medium text-brand-800 dark:border-brand-900/60 dark:bg-brand-950/40 dark:text-brand-200">
                <input
                  type="checkbox"
                  checked={Boolean(form.isFresher)}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      isFresher: e.target.checked,
                      totalExperience: e.target.checked ? 0 : prev.totalExperience,
                    }))
                  }
                  className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                />
                <GraduationCap className="h-3.5 w-3.5" />
                <span>Fresher / New Grad Mode (0–1 yr)</span>
              </label>
              <button
                type="button"
                onClick={applyFresherPreset}
                className="btn-secondary px-2.5 py-1 text-xs"
              >
                Apply Fresher Defaults
              </button>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label={form.isFresher ? 'Latest Internship / Project Org' : 'Current Company'}>
              <input
                type="text"
                value={form.currentCompany}
                onChange={(e) => setForm({ ...form, currentCompany: e.target.value })}
                placeholder={form.isFresher ? 'e.g. Summer Intern / Campus Lab (optional)' : ''}
                className="input-field"
              />
            </Field>
            <Field label={form.isFresher ? 'Target / Latest Role Title' : 'Current Title'}>
              <input
                type="text"
                value={form.currentTitle}
                onChange={(e) => setForm({ ...form, currentTitle: e.target.value })}
                placeholder={form.isFresher ? 'Software Developer (Fresher)' : 'Senior Software Engineer'}
                className="input-field"
              />
            </Field>
            <Field label="Total Experience (years)">
              <input
                type="number"
                step="0.5"
                min="0"
                max="60"
                value={form.totalExperience}
                onChange={(e) => setForm({ ...form, totalExperience: e.target.value })}
                className="input-field"
              />
            </Field>
            <Field label="Notice Period">
              <input
                type="text"
                value={form.noticePeriod}
                onChange={(e) => setForm({ ...form, noticePeriod: e.target.value })}
                placeholder={form.isFresher ? 'Immediate' : '30 days / Immediate'}
                className="input-field"
              />
            </Field>
            <Field label="Current CTC / Salary">
              <input
                type="text"
                value={form.currentCTC}
                onChange={(e) => setForm({ ...form, currentCTC: e.target.value })}
                placeholder={form.isFresher ? 'N/A (Fresher)' : '22 LPA or $130,000'}
                className="input-field"
              />
            </Field>
            <Field label="Expected CTC / Salary">
              <input
                type="text"
                value={form.expectedCTC}
                onChange={(e) => setForm({ ...form, expectedCTC: e.target.value })}
                placeholder={form.isFresher ? '4 - 8 LPA or Entry-level market' : '30 LPA or $155,000'}
                className="input-field"
              />
            </Field>
          </div>
        </div>

        {/* Education & Work Auth */}
        <div>
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Education & Work Authorization
          </h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Education / Degree">
              <input
                type="text"
                value={form.education}
                onChange={(e) => setForm({ ...form, education: e.target.value })}
                placeholder="B.Tech in Computer Science"
                className="input-field"
              />
            </Field>
            <Field label="College / University">
              <input
                type="text"
                value={form.college}
                onChange={(e) => setForm({ ...form, college: e.target.value })}
                className="input-field"
              />
            </Field>
            <Field label="Graduation Year">
              <input
                type="number"
                min="1950"
                max="2040"
                value={form.graduationYear}
                onChange={(e) => setForm({ ...form, graduationYear: e.target.value })}
                placeholder="2021"
                className="input-field"
              />
            </Field>
            <Field label="Work Authorization">
              <input
                type="text"
                value={form.workAuthorization}
                onChange={(e) => setForm({ ...form, workAuthorization: e.target.value })}
                placeholder="Authorized without sponsorship"
                className="input-field"
              />
            </Field>
          </div>

          <label className="mt-4 inline-flex cursor-pointer items-center gap-2.5 text-sm text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={Boolean(form.willingToRelocate)}
              onChange={(e) => setForm({ ...form, willingToRelocate: e.target.checked })}
              className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
            />
            <span>Willing to relocate</span>
          </label>
        </div>

        {/* Skills */}
        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Skills
          </h3>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={skillInput}
              onChange={(e) => setSkillInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddSkill();
                }
              }}
              placeholder="Add skills (comma-separated, e.g. React, Node.js, MongoDB)"
              className="input-field max-w-md"
            />
            <button type="button" onClick={handleAddSkill} className="btn-secondary">
              <Plus className="h-4 w-4" />
              <span>Add</span>
            </button>
          </div>

          {form.skills.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {form.skills.map((skill) => (
                <span
                  key={skill}
                  className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-3 py-1 text-xs font-medium text-brand-700 dark:bg-brand-500/15 dark:text-brand-300"
                >
                  {skill}
                  <button
                    type="button"
                    onClick={() => handleRemoveSkill(skill)}
                    className="rounded-full p-0.5 hover:bg-brand-100 dark:hover:bg-brand-500/30"
                    aria-label={`Remove ${skill}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      </form>

      {/* Saved Q&A */}
      <section className="card space-y-5 p-6">
        <div className="border-b border-slate-200 pb-4 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Saved Q&A Pairs
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Keyword-to-answer mappings checked first when autofilling repeated application form
            questions.
          </p>
        </div>

        {qaMsg.text && (
          <div
            className={`rounded-lg border px-3.5 py-2.5 text-sm ${
              qaMsg.type === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300'
                : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300'
            }`}
          >
            {qaMsg.text}
          </div>
        )}

        {conflicts.length > 0 && (
          <div className="space-y-1.5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
            <p className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-4 w-4" />
              <span>Conflicting Answers Detected</span>
            </p>
            {conflicts.map((c) => (
              <p key={c.conceptKey}>
                <strong>{c.label}:</strong>{' '}
                {c.values.map((v) => `"${v.value}"`).join(' vs ')}
              </p>
            ))}
          </div>
        )}

        <form onSubmit={handleQaSubmit} className="grid gap-4 rounded-xl bg-slate-50 p-4 dark:bg-slate-800/40">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Primary Keyword / Question Phrase *">
              <input
                type="text"
                required
                value={qaForm.keyword}
                onChange={(e) => setQaForm({ ...qaForm, keyword: e.target.value })}
                placeholder="e.g. notice period, sponsorship, remote"
                className="input-field"
              />
            </Field>
            <Field label="Aliases (comma-separated)">
              <input
                type="text"
                value={qaForm.aliasesText}
                onChange={(e) => setQaForm({ ...qaForm, aliasesText: e.target.value })}
                placeholder="how soon can you join, availability"
                className="input-field"
              />
            </Field>
            <Field label="Category">
              <select
                value={qaForm.category}
                onChange={(e) => setQaForm({ ...qaForm, category: e.target.value })}
                className="input-field"
              >
                <option value="general">General</option>
                <option value="compensation">Compensation</option>
                <option value="logistics">Logistics & Notice</option>
                <option value="authorization">Work Authorization</option>
                <option value="motivation">Motivation / Culture</option>
              </select>
            </Field>
          </div>

          <Field label="Saved Answer *">
            <textarea
              required
              rows={2}
              value={qaForm.answer}
              onChange={(e) => setQaForm({ ...qaForm, answer: e.target.value })}
              placeholder="My notice period is 30 days (negotiable for early release)."
              className="input-field"
            />
          </Field>

          <div className="flex items-center gap-2">
            <button type="submit" disabled={saveQaMutation.isPending} className="btn-primary">
              {editingQaId ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
              <span>{editingQaId ? 'Update Q&A' : 'Add Saved Q&A'}</span>
            </button>
            {editingQaId && (
              <button
                type="button"
                onClick={() => {
                  setEditingQaId(null);
                  setQaForm(EMPTY_QA);
                }}
                className="btn-secondary"
              >
                Cancel
              </button>
            )}
          </div>
        </form>

        {loadingAnswers ? (
          <p className="text-sm text-slate-500">Loading saved answers...</p>
        ) : answers.length === 0 ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">
            No saved answers yet. Add common questions like salary expectations, notice period,
            or work authorization above.
          </p>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {answers.map((item) => (
              <div key={item._id} className="flex flex-col justify-between gap-3 py-3.5 sm:flex-row sm:items-start">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                      {item.keyword}
                    </span>
                    <span className="rounded-md bg-brand-50 px-2 py-0.5 text-[11px] font-medium text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
                      {item.category}
                    </span>
                    {(item.aliases || []).map((alias) => (
                      <span
                        key={alias}
                        className="text-xs text-slate-500 dark:text-slate-400"
                      >
                        • {alias}
                      </span>
                    ))}
                  </div>
                  <p className="text-sm text-slate-700 dark:text-slate-300">{item.answer}</p>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => startEditQa(item)}
                    className="btn-secondary px-2.5 py-1.5 text-xs"
                    aria-label="Edit saved answer"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteQaMutation.mutate(item._id)}
                    className="btn-secondary px-2.5 py-1.5 text-xs text-rose-600 dark:text-rose-400"
                    aria-label="Delete saved answer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Answer History Log & Search */}
      <section className="card space-y-5 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 dark:border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Confirmed Answer History
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Search past answers you submitted on applications and stay consistent across roles.
            </p>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
              placeholder="Search past questions or answers..."
              className="input-field w-64 pl-9 text-xs"
            />
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            addHistoryMutation.mutate(historyForm);
          }}
          className="grid gap-3 rounded-xl bg-slate-50 p-4 sm:grid-cols-4 dark:bg-slate-800/40"
        >
          <input
            type="text"
            required
            value={historyForm.question}
            onChange={(e) => setHistoryForm({ ...historyForm, question: e.target.value })}
            placeholder="Question asked"
            className="input-field text-xs"
          />
          <input
            type="text"
            required
            value={historyForm.answer}
            onChange={(e) => setHistoryForm({ ...historyForm, answer: e.target.value })}
            placeholder="Answer you gave"
            className="input-field text-xs sm:col-span-2"
          />
          <div className="flex gap-2">
            <input
              type="text"
              value={historyForm.company}
              onChange={(e) => setHistoryForm({ ...historyForm, company: e.target.value })}
              placeholder="Company"
              className="input-field text-xs"
            />
            <button type="submit" className="btn-secondary shrink-0 text-xs">
              Log
            </button>
          </div>
        </form>

        {answerHistory.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            No confirmed answer history recorded yet.
          </p>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {answerHistory.map((item) => (
              <div key={item._id} className="flex items-start justify-between gap-3 py-3 text-xs">
                <div>
                  <p className="font-semibold text-slate-800 dark:text-slate-200">
                    {item.question}
                    {item.company && (
                      <span className="ml-2 text-slate-500">· {item.company}</span>
                    )}
                  </p>
                  <p className="mt-0.5 text-slate-600 dark:text-slate-300">{item.answer}</p>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    {new Date(item.answeredAt).toLocaleString()} ({item.source})
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => deleteHistoryMutation.mutate(item._id)}
                  className="btn-secondary px-2 py-1 text-xs text-rose-600 dark:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function Field({ label, children }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
        {label}
      </span>
      {children}
    </label>
  );
}
