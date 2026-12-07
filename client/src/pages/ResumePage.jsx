import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Download,
  FileSearch,
  FileText,
  Info,
  Plus,
  Save,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import { api } from '../lib/api.js';

export function ResumePage() {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState('Master Resume');
  const [templateStyle, setTemplateStyle] = useState('classic');
  const [rawText, setRawText] = useState('');
  const [statusMsg, setStatusMsg] = useState({ type: '', text: '' });

  // Base versions creator
  const [baseForm, setBaseForm] = useState({
    title: '',
    baseCategory: 'Backend',
    templateStyle: 'classic',
    rawText: '',
  });

  // ATS Checker state
  const [atsResumeId, setAtsResumeId] = useState('');
  const [atsJdText, setAtsJdText] = useState('');
  const [atsReport, setAtsReport] = useState(null);
  const [atsFixedText, setAtsFixedText] = useState('');

  const { data: masterData, isLoading } = useQuery({
    queryKey: ['resumes', 'master'],
    queryFn: () => api.get('/resumes/master'),
  });

  const { data: allResumesData } = useQuery({
    queryKey: ['resumes'],
    queryFn: () => api.get('/resumes'),
  });

  useEffect(() => {
    if (masterData?.resume) {
      setTitle(masterData.resume.title || 'Master Resume');
      setTemplateStyle(masterData.resume.templateStyle || 'classic');
      setRawText(masterData.resume.rawText || '');
      if (!atsResumeId) setAtsResumeId(masterData.resume._id);
    }
  }, [masterData]);

  const uploadMutation = useMutation({
    mutationFn: (file) => {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('title', title || 'Master Resume');
      return api.post('/resumes/master/upload', formData);
    },
    onSuccess: (res) => {
      queryClient.setQueryData(['resumes', 'master'], res);
      queryClient.invalidateQueries({ queryKey: ['resumes'] });
      queryClient.invalidateQueries({ queryKey: ['discover', 'inbox'] });
      setStatusMsg({
        type: 'success',
        text: `Parsed "${res.resume.originalFileName}" successfully. Review and edit below if needed.`,
      });
    },
    onError: (err) => setStatusMsg({ type: 'error', text: err.message || 'Resume upload failed.' }),
  });

  const saveMutation = useMutation({
    mutationFn: (payload) => api.put('/resumes/master', payload),
    onSuccess: (res) => {
      queryClient.setQueryData(['resumes', 'master'], res);
      queryClient.invalidateQueries({ queryKey: ['resumes'] });
      queryClient.invalidateQueries({ queryKey: ['discover', 'inbox'] });
      setStatusMsg({ type: 'success', text: 'Master resume saved.' });
    },
    onError: (err) => setStatusMsg({ type: 'error', text: err.message || 'Failed to save.' }),
  });

  const createBaseMutation = useMutation({
    mutationFn: (payload) => api.post('/resumes/base', payload),
    onSuccess: () => {
      setBaseForm({ title: '', baseCategory: 'Backend', templateStyle: 'classic', rawText: '' });
      queryClient.invalidateQueries({ queryKey: ['resumes'] });
      setStatusMsg({ type: 'success', text: 'Base resume version added.' });
    },
    onError: (err) => setStatusMsg({ type: 'error', text: err.message }),
  });

  const deleteResumeMutation = useMutation({
    mutationFn: (id) => api.delete(`/resumes/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['resumes'] }),
  });

  const atsCheckMutation = useMutation({
    mutationFn: ({ file = null }) => {
      if (file) {
        const fd = new FormData();
        fd.append('file', file);
        if (atsJdText) fd.append('jdText', atsJdText);
        return api.post('/resumes/ats-check', fd);
      }
      return api.post('/resumes/ats-check', {
        resumeId: atsResumeId || undefined,
        rawText: !atsResumeId ? rawText : undefined,
        jdText: atsJdText,
      });
    },
    onSuccess: (res) => {
      setAtsReport(res);
      setAtsFixedText('');
    },
    onError: (err) => setStatusMsg({ type: 'error', text: err.message }),
  });

  const atsFixMutation = useMutation({
    mutationFn: async () => {
      const res = await api.post('/resumes/ats-fix', {
        resumeId: atsResumeId || undefined,
        rawText: !atsResumeId ? rawText : undefined,
        templateStyle,
        saveVersion: true,
      });
      return res;
    },
    onSuccess: async (res) => {
      setAtsFixedText(res.fixedText || '');
      setAtsReport(res.atsReport);
      queryClient.invalidateQueries({ queryKey: ['resumes'] });
      setStatusMsg({ type: 'success', text: 'Saved ATS-safe version and exporting PDF.' });
      await api.download(
        '/export/pdf',
        { rawText: res.fixedText, title: 'ATS-Safe-Resume', templateStyle },
        'ATS-Safe-Resume.pdf'
      );
    },
    onError: (err) => setStatusMsg({ type: 'error', text: err.message }),
  });

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setStatusMsg({ type: '', text: '' });
    uploadMutation.mutate(file);
    e.target.value = '';
  };

  const handleDownloadOriginal = async () => {
    if (!masterData?.resume?._id) return;
    try {
      const res = await api.get(`/resumes/${masterData.resume._id}/file-url`);
      const origin = api.baseUrl.startsWith('http')
        ? new URL(api.baseUrl).origin
        : window.location.origin;
      window.open(`${origin}${res.downloadPath}`, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setStatusMsg({ type: 'error', text: err.message || 'Could not generate download link.' });
    }
  };

  const handleExport = async (format, textToExport, exportTitle = 'Resume') => {
    await api.download(
      `/export/${format}`,
      { rawText: textToExport, title: exportTitle, templateStyle },
      `${exportTitle.replace(/\s+/g, '_')}.${format}`
    );
  };

  const resume = masterData?.resume;
  const structured = resume?.structured;
  const allResumes = allResumesData?.resumes || [];
  const baseVersions = allResumesData?.baseVersions || [];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Resumes, Base Versions & ATS Checker
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Maintain your Master Resume, create role-specific base versions, check ATS parsing
            hazards, and export clean PDF/DOCX files.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {resume?.hasEncryptedFile && (
            <button type="button" onClick={handleDownloadOriginal} className="btn-secondary">
              <Download className="h-4 w-4" />
              <span>Original File</span>
            </button>
          )}
          <label className="btn-primary cursor-pointer">
            <Upload className="h-4 w-4" />
            <span>{uploadMutation.isPending ? 'Parsing...' : 'Upload PDF / DOCX'}</span>
            <input
              type="file"
              accept=".pdf,.docx"
              onChange={handleFileChange}
              disabled={uploadMutation.isPending}
              className="hidden"
            />
          </label>
        </div>
      </div>

      <div className="flex items-start gap-2.5 rounded-xl border border-brand-200 bg-brand-50/70 p-4 text-xs text-brand-900 dark:border-brand-900/50 dark:bg-brand-950/30 dark:text-brand-200">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          <strong>Accuracy rule:</strong> Every tailored resume, ATS fix, cover letter, and form
          answer is grounded strictly in your Master Resume and Profile. JobPilot never fabricates
          experience.
        </span>
      </div>

      {statusMsg.text && (
        <div
          className={`rounded-lg border px-3.5 py-2.5 text-sm ${
            statusMsg.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300'
              : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Master Resume Editor + Preview */}
      {isLoading ? (
        <p className="text-sm text-slate-500">Loading master resume...</p>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveMutation.mutate({ title, templateStyle, rawText });
            }}
            className="card space-y-4 p-5 lg:col-span-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                <FileText className="h-4 w-4 text-brand-600" />
                <span>Master Resume</span>
              </div>
              <div className="flex gap-2">
                {rawText.trim() && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleExport('pdf', rawText, title)}
                      className="btn-secondary px-2.5 py-1 text-xs"
                    >
                      Export PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExport('docx', rawText, title)}
                      className="btn-secondary px-2.5 py-1 text-xs"
                    >
                      Export DOCX
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Resume Title
                </span>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="input-field"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Export Template (ATS-Safe)
                </span>
                <select
                  value={templateStyle}
                  onChange={(e) => setTemplateStyle(e.target.value)}
                  className="input-field"
                >
                  <option value="classic">Classic Single-Column</option>
                  <option value="modern-clean">Modern Clean</option>
                  <option value="compact">Compact</option>
                </select>
              </label>
            </div>

            <textarea
              rows={18}
              required
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="Upload a PDF/DOCX file above or paste your resume text here..."
              className="input-field font-mono text-xs leading-relaxed"
            />

            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {rawText.length.toLocaleString()} characters
              </span>
              <button
                type="submit"
                disabled={saveMutation.isPending || rawText.trim().length < 10}
                className="btn-primary"
              >
                <Save className="h-4 w-4" />
                <span>{saveMutation.isPending ? 'Saving...' : 'Save Master Resume'}</span>
              </button>
            </div>
          </form>

          <div className="card space-y-4 p-5">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Parsed Structure Preview
            </h2>
            {!structured ? (
              <p className="text-xs text-slate-500">Upload or save text to inspect sections.</p>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="space-y-1 rounded-lg bg-slate-50 p-3 dark:bg-slate-800/50">
                  <p className="font-semibold text-slate-700 dark:text-slate-200">
                    Detected Contact
                  </p>
                  <p className="text-slate-600 dark:text-slate-400">
                    Email: {structured.email || '—'}
                  </p>
                  <p className="text-slate-600 dark:text-slate-400">
                    Phone: {structured.phone || '—'}
                  </p>
                </div>

                <div>
                  <p className="mb-1.5 font-semibold text-slate-700 dark:text-slate-200">
                    Detected Skills ({structured.skills?.length || 0})
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {(structured.skills || []).slice(0, 20).map((s) => (
                      <span
                        key={s}
                        className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      >
                        {s}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ATS Resume Checker */}
      <section className="card space-y-5 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 dark:border-slate-800">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <FileSearch className="h-4 w-4 text-brand-600" />
              <span>ATS Resume Checker</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Checks tables, columns, text boxes, images, headers/footers, fonts, headings, date
              consistency, and JD keyword gaps. Scores are estimates only.
            </p>
          </div>
          <label className="btn-secondary cursor-pointer text-xs">
            <Upload className="h-3.5 w-3.5" />
            <span>Check Uploaded PDF/DOCX</span>
            <input
              type="file"
              accept=".pdf,.docx"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) atsCheckMutation.mutate({ file });
                e.target.value = '';
              }}
            />
          </label>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-3">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Select Saved Resume
              </span>
              <select
                value={atsResumeId}
                onChange={(e) => setAtsResumeId(e.target.value)}
                className="input-field"
              >
                <option value="">Use current editor text</option>
                {allResumes.map((r) => (
                  <option key={r._id} value={r._id}>
                    {r.title} {r.isMaster ? '(Master)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Optional Job Description (to check keyword gaps)
              </span>
              <textarea
                rows={4}
                value={atsJdText}
                onChange={(e) => setAtsJdText(e.target.value)}
                placeholder="Paste target JD..."
                className="input-field font-mono text-xs"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => atsCheckMutation.mutate({})}
                disabled={atsCheckMutation.isPending}
                className="btn-primary text-xs"
              >
                <FileSearch className="h-4 w-4" />
                <span>{atsCheckMutation.isPending ? 'Checking...' : 'Run ATS Check'}</span>
              </button>
              <button
                type="button"
                onClick={() => atsFixMutation.mutate()}
                disabled={atsFixMutation.isPending}
                className="btn-secondary text-xs"
              >
                <Wrench className="h-4 w-4" />
                <span>Fix & Export ATS-Safe PDF</span>
              </button>
            </div>
          </div>

          {atsReport && (
            <div className="space-y-3 rounded-xl bg-slate-50 p-4 dark:bg-slate-800/40">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-2xl font-bold text-slate-900 dark:text-white">
                    {atsReport.estimatedScore}/100
                  </p>
                  <p className="text-[11px] text-slate-500">{atsReport.scoreLabel}</p>
                </div>
                <div className="flex flex-wrap gap-2 text-[11px]">
                  {Object.entries(atsReport.breakdown || {}).map(([k, v]) => (
                    <span
                      key={k}
                      className="rounded bg-white px-2 py-1 capitalize shadow-sm dark:bg-slate-900"
                    >
                      {k}: <strong>{v}</strong>
                    </span>
                  ))}
                </div>
              </div>

              {atsReport.problems?.length === 0 ? (
                <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>No ATS formatting or structural hazards detected!</span>
                </div>
              ) : (
                <div className="space-y-2">
                  {atsReport.problems.map((p) => (
                    <div
                      key={p.id}
                      className="rounded-lg border border-slate-200 bg-white p-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                    >
                      <p className="font-semibold text-slate-900 dark:text-white">
                        [{p.severity.toUpperCase()}] {p.title}
                      </p>
                      <p className="mt-0.5 text-slate-600 dark:text-slate-400">{p.detail}</p>
                      <p className="mt-1 font-medium text-brand-600 dark:text-brand-400">
                        Fix: {p.fix}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              {atsFixedText && (
                <p className="text-xs text-emerald-700 dark:text-emerald-300">
                  Normalized ATS-safe version saved and exported.
                </p>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Role-Specific Base Versions */}
      <section className="card space-y-4 p-6">
        <h2 className="text-base font-semibold text-slate-900 dark:text-white">
          Additional Base Versions (Backend, Full-Stack, Data, etc.)
        </h2>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            createBaseMutation.mutate(baseForm);
          }}
          className="grid gap-3 rounded-xl bg-slate-50 p-4 dark:bg-slate-800/40"
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <input
              type="text"
              required
              value={baseForm.title}
              onChange={(e) => setBaseForm({ ...baseForm, title: e.target.value })}
              placeholder="Title (e.g. Backend Node.js Base)"
              className="input-field"
            />
            <input
              type="text"
              required
              value={baseForm.baseCategory}
              onChange={(e) => setBaseForm({ ...baseForm, baseCategory: e.target.value })}
              placeholder="Category (Backend / Full-Stack / Data)"
              className="input-field"
            />
            <select
              value={baseForm.templateStyle}
              onChange={(e) => setBaseForm({ ...baseForm, templateStyle: e.target.value })}
              className="input-field"
            >
              <option value="classic">Classic</option>
              <option value="modern-clean">Modern Clean</option>
              <option value="compact">Compact</option>
            </select>
          </div>
          <textarea
            rows={4}
            required
            value={baseForm.rawText}
            onChange={(e) => setBaseForm({ ...baseForm, rawText: e.target.value })}
            placeholder="Paste base resume text tailored for this role track..."
            className="input-field font-mono text-xs"
          />
          <button type="submit" disabled={createBaseMutation.isPending} className="btn-secondary w-fit">
            <Plus className="h-4 w-4" />
            <span>Add Base Version</span>
          </button>
        </form>

        {baseVersions.length > 0 && (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {baseVersions.map((bv) => (
              <div key={bv._id} className="flex items-center justify-between py-3 text-xs">
                <div>
                  <p className="font-semibold text-slate-900 dark:text-white">
                    {bv.title}{' '}
                    <span className="ml-2 rounded bg-brand-50 px-2 py-0.5 text-[10px] text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
                      {bv.baseCategory}
                    </span>
                  </p>
                  <p className="text-slate-500">
                    Template: {bv.templateStyle} · Updated {new Date(bv.updatedAt).toLocaleDateString()}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleExport('pdf', bv.rawText, bv.title)}
                    className="btn-secondary px-2 py-1 text-xs"
                  >
                    PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport('docx', bv.rawText, bv.title)}
                    className="btn-secondary px-2 py-1 text-xs"
                  >
                    DOCX
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteResumeMutation.mutate(bv._id)}
                    className="btn-secondary px-2 py-1 text-xs text-rose-600 dark:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
