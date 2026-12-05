import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileText, Info, Save, Upload } from 'lucide-react';
import { api } from '../lib/api.js';

export function ResumePage() {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState('Master Resume');
  const [rawText, setRawText] = useState('');
  const [statusMsg, setStatusMsg] = useState({ type: '', text: '' });

  const { data, isLoading } = useQuery({
    queryKey: ['resumes', 'master'],
    queryFn: () => api.get('/resumes/master'),
  });

  useEffect(() => {
    if (data?.resume) {
      setTitle(data.resume.title || 'Master Resume');
      setRawText(data.resume.rawText || '');
    }
  }, [data]);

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
      setStatusMsg({
        type: 'success',
        text: `Parsed "${res.resume.originalFileName}" successfully. Review and edit below if needed.`,
      });
    },
    onError: (err) => {
      setStatusMsg({ type: 'error', text: err.message || 'Resume upload failed.' });
    },
  });

  const saveMutation = useMutation({
    mutationFn: (payload) => api.put('/resumes/master', payload),
    onSuccess: (res) => {
      queryClient.setQueryData(['resumes', 'master'], res);
      queryClient.invalidateQueries({ queryKey: ['resumes'] });
      setStatusMsg({ type: 'success', text: 'Master resume saved.' });
    },
    onError: (err) => {
      setStatusMsg({ type: 'error', text: err.message || 'Failed to save master resume.' });
    },
  });

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setStatusMsg({ type: '', text: '' });
    uploadMutation.mutate(file);
    e.target.value = '';
  };

  const handleDownloadOriginal = async () => {
    if (!data?.resume?._id) return;
    try {
      const res = await api.get(`/resumes/${data.resume._id}/file-url`);
      const origin = api.baseUrl.startsWith('http')
        ? new URL(api.baseUrl).origin
        : window.location.origin;
      window.open(`${origin}${res.downloadPath}`, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setStatusMsg({ type: 'error', text: err.message || 'Could not generate download link.' });
    }
  };

  const handleSave = (e) => {
    e.preventDefault();
    setStatusMsg({ type: '', text: '' });
    saveMutation.mutate({ title, rawText });
  };

  const resume = data?.resume;
  const structured = resume?.structured;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Master Resume
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Upload your PDF or DOCX resume to extract text, then edit freely as your single source
            of truth.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {resume?.hasEncryptedFile && (
            <button type="button" onClick={handleDownloadOriginal} className="btn-secondary">
              <Download className="h-4 w-4" />
              <span>Download Encrypted Original</span>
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
          <strong>Accuracy rule:</strong> Every tailored resume, cover letter, and form answer is
          grounded strictly in your Master Resume and Profile. JobPilot never fabricates roles,
          metrics, or skills you do not have.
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

      {isLoading ? (
        <p className="text-sm text-slate-500">Loading master resume...</p>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          <form onSubmit={handleSave} className="card space-y-4 p-5 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                <FileText className="h-4 w-4 text-brand-600" />
                <span>Editable Resume Text</span>
              </div>
              {resume?.originalFileName && (
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Source file: {resume.originalFileName}
                </span>
              )}
            </div>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Resume Title
              </span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="input-field max-w-sm"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Plain Text Content
              </span>
              <textarea
                rows={22}
                required
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder="Upload a PDF/DOCX file above or paste your resume text here..."
                className="input-field font-mono text-xs leading-relaxed"
              />
            </label>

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

          {/* Parsed Structure Preview */}
          <div className="card space-y-4 p-5">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Parsed Structure Preview
            </h2>

            {!structured ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Upload or save your resume text to inspect detected contact details, skills, and
                sections.
              </p>
            ) : (
              <div className="space-y-4 text-xs">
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
                  {structured.links?.length > 0 && (
                    <div className="pt-1">
                      {structured.links.map((link) => (
                        <p key={link} className="truncate text-brand-600 dark:text-brand-400">
                          {link}
                        </p>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <p className="mb-2 font-semibold text-slate-700 dark:text-slate-200">
                    Detected Skills ({structured.skills?.length || 0})
                  </p>
                  {structured.skills?.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {structured.skills.slice(0, 25).map((s) => (
                        <span
                          key={s}
                          className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                        >
                          {s}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-slate-500">No explicit Skills heading detected yet.</p>
                  )}
                </div>

                <div className="space-y-2">
                  <p className="font-semibold text-slate-700 dark:text-slate-200">
                    Detected Sections
                  </p>
                  {Object.entries(structured.sections || {}).map(([name, content]) => (
                    <div
                      key={name}
                      className="flex items-center justify-between rounded-md border border-slate-200 px-2.5 py-1.5 dark:border-slate-800"
                    >
                      <span className="capitalize text-slate-700 dark:text-slate-300">{name}</span>
                      <span className="text-slate-500 dark:text-slate-400">
                        {content ? `${content.split('\n').length} lines` : 'Empty'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
