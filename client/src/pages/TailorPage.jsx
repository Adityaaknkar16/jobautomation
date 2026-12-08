import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Sparkles, Wand2 } from 'lucide-react';
import { api } from '../lib/api.js';

export function TailorPage() {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const preselectedJobId = searchParams.get('jobId') || '';
  const [selectedJobId, setSelectedJobId] = useState(preselectedJobId);
  const [baseResumeId, setBaseResumeId] = useState('');
  const [company, setCompany] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [jdText, setJdText] = useState('');
  const [templateStyle, setTemplateStyle] = useState('classic');
  const [provider, setProvider] = useState('');
  const [suggestion, setSuggestion] = useState(null);
  const [result, setResult] = useState(null);
  const [editedText, setEditedText] = useState('');
  const [error, setError] = useState('');

  const { data: jobsData } = useQuery({
    queryKey: ['jobs', 'list'],
    queryFn: () => api.get('/jobs'),
  });

  const { data: resumesData } = useQuery({
    queryKey: ['resumes'],
    queryFn: () => api.get('/resumes'),
  });

  const jobs = jobsData?.jobs || [];
  const baseChoices = (resumesData?.resumes || []).filter((r) => r.isMaster || r.isBaseVersion);

  useEffect(() => {
    if (!preselectedJobId || jobs.length === 0 || company || jdText) return;
    const match = jobs.find((j) => j._id === preselectedJobId);
    if (match) {
      setSelectedJobId(match._id);
      setCompany(match.company || '');
      setJobTitle(match.title || '');
      setJdText(match.jdText || '');
    }
  }, [preselectedJobId, jobs, company, jdText]);

  const suggestMutation = useMutation({
    mutationFn: () =>
      api.post('/ai/suggest-base', {
        jobId: selectedJobId || null,
        jobTitle,
        jdText,
      }),
    onSuccess: (res) => {
      setSuggestion(res);
      if (res.suggested?.resumeId) {
        setBaseResumeId(res.suggested.resumeId);
      }
    },
  });

  const tailorMutation = useMutation({
    mutationFn: () =>
      api.post('/ai/tailor', {
        jobId: selectedJobId || null,
        baseResumeId: baseResumeId || null,
        company,
        jobTitle,
        jdText,
        templateStyle,
        provider,
        saveVersion: true,
      }),
    onSuccess: (res) => {
      setError('');
      setResult(res);
      setEditedText(res.tailoredText || '');
      queryClient.invalidateQueries({ queryKey: ['resumes'] });
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
      queryClient.invalidateQueries({ queryKey: ['ai', 'spending'] });
    },
    onError: (err) => setError(err.message || 'Tailoring failed.'),
  });

  const handleSelectJob = (jobId) => {
    setSelectedJobId(jobId);
    const job = jobs.find((j) => j._id === jobId);
    if (job) {
      setCompany(job.company || '');
      setJobTitle(job.title || '');
      setJdText(job.jdText || '');
    }
  };

  const handleExport = async (format) => {
    try {
      await api.download(
        `/export/${format}`,
        {
          rawText: editedText,
          title: `${company || 'tailored'}-${jobTitle || 'resume'}`,
          templateStyle,
        },
        `${(company || 'tailored').replace(/\s+/g, '_')}_resume.${format}`
      );
    } catch (err) {
      setError(err.message || `Export ${format.toUpperCase()} failed.`);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Resume Tailoring & ATS Exports
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Tailor your resume against any job description and export PDF or DOCX.
        </p>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="card space-y-4 p-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Pick Saved Job (optional)
              </span>
              <select
                value={selectedJobId}
                onChange={(e) => handleSelectJob(e.target.value)}
                className="input-field"
              >
                <option value="">— Paste custom JD —</option>
                {jobs.map((j) => (
                  <option key={j._id} value={j._id}>
                    {j.title} @ {j.company}
                  </option>
                ))}
              </select>
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Base Resume Version
              </span>
              <select
                value={baseResumeId}
                onChange={(e) => setBaseResumeId(e.target.value)}
                className="input-field"
              >
                <option value="">Master Resume (Default)</option>
                {baseChoices.map((r) => (
                  <option key={r._id} value={r._id}>
                    {r.title} ({r.baseCategory})
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Company
              </span>
              <input
                type="text"
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                className="input-field"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Role Title
              </span>
              <input
                type="text"
                value={jobTitle}
                onChange={(e) => setJobTitle(e.target.value)}
                className="input-field"
              />
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                ATS-Safe Template
              </span>
              <select
                value={templateStyle}
                onChange={(e) => setTemplateStyle(e.target.value)}
                className="input-field"
              >
                <option value="classic">Classic Single-Column</option>
                <option value="modern-clean">Modern Clean</option>
                <option value="compact">Compact (1-page fit)</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                AI Provider Override
              </span>
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                className="input-field"
              >
                <option value="">Preferred / Auto</option>
                <option value="gemini">Google Gemini</option>
                <option value="openrouter">OpenRouter</option>
              </select>
            </label>
          </div>

          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Job Description *
            </span>
            <textarea
              rows={10}
              value={jdText}
              onChange={(e) => setJdText(e.target.value)}
              placeholder="Paste the job description here..."
              className="input-field font-mono text-xs"
            />
          </label>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => suggestMutation.mutate()}
              disabled={!jdText.trim() || suggestMutation.isPending}
              className="btn-secondary"
            >
              <Wand2 className="h-4 w-4" />
              <span>Suggest Best Base</span>
            </button>
            <button
              type="button"
              onClick={() => tailorMutation.mutate()}
              disabled={jdText.trim().length < 20 || tailorMutation.isPending}
              className="btn-primary"
            >
              <Sparkles className="h-4 w-4" />
              <span>{tailorMutation.isPending ? 'Tailoring...' : 'Tailor & Save Version'}</span>
            </button>
          </div>

          {suggestion?.suggested && (
            <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
              Suggested base: <strong>{suggestion.suggested.title}</strong> ({suggestion.suggested.score}%
              baseline match)
            </p>
          )}
        </div>

        {/* Results */}
        <div className="card space-y-4 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Tailored Output
            </h2>
            {editedText && (
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => handleExport('pdf')}
                  className="btn-secondary px-3 py-1.5 text-xs"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExport('docx')}
                  className="btn-secondary px-3 py-1.5 text-xs"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>DOCX</span>
                </button>
              </div>
            )}
          </div>

          {!result ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Run tailoring on the left to inspect match score, supported missing keywords, and edit
              your tailored ATS-safe resume.
            </p>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between rounded-lg bg-slate-50 p-3 dark:bg-slate-800/50">
                <div>
                  <p className="text-xs text-slate-500">Estimated Match Score</p>
                  <p className="text-2xl font-bold text-brand-600 dark:text-brand-400">
                    {result.matchScore}/100
                  </p>
                </div>
                <div className="text-right text-[11px] text-slate-500">
                  <p>
                    {result.provider} / {result.model}
                  </p>
                  <p>{result.privacyModeApplied ? 'Privacy Mode redacted PII' : 'Standard mode'}</p>
                </div>
              </div>

              <div className="space-y-2 text-xs">
                <p className="font-semibold text-emerald-700 dark:text-emerald-400">
                  Matched Keywords ({result.matchedKeywords?.length || 0})
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {(result.matchedKeywords || []).map((kw) => (
                    <span
                      key={kw}
                      className="rounded-md bg-emerald-50 px-2 py-0.5 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                    >
                      {kw}
                    </span>
                  ))}
                </div>

                {result.supportedMissingKeywords?.length > 0 && (
                  <>
                    <p className="pt-2 font-semibold text-amber-700 dark:text-amber-400">
                      Missing Keywords Supported by Your Master Resume (Safe to Highlight)
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {result.supportedMissingKeywords.map((kw) => (
                        <span
                          key={kw}
                          className="rounded-md bg-amber-50 px-2 py-0.5 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
                        >
                          {kw}
                        </span>
                      ))}
                    </div>
                  </>
                )}

                {result.missingKeywords?.length > 0 && (
                  <>
                    <p className="pt-2 font-semibold text-slate-600 dark:text-slate-400">
                      Other JD Keywords Not in Resume (Do not invent if unverified)
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {result.missingKeywords.map((kw) => (
                        <span
                          key={kw}
                          className="rounded-md bg-slate-100 px-2 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                        >
                          {kw}
                        </span>
                      ))}
                    </div>
                  </>
                )}
              </div>

              <textarea
                rows={14}
                value={editedText}
                onChange={(e) => setEditedText(e.target.value)}
                className="input-field font-mono text-xs"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
