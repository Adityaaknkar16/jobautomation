import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Copy,
  Inbox,
  Link2Off,
  MailCheck,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import { api } from '../lib/api.js';

const JOB_STATUSES = ['Saved', 'Applied', 'Interview', 'Offer', 'Rejected'];

export function AlertsAndInboxPage() {
  const queryClient = useQueryClient();
  const [msg, setMsg] = useState({ type: '', text: '' });

  // Digest settings form
  const [alertForm, setAlertForm] = useState({
    digestEnabled: false,
    preferredTimeUtc: '08:00',
    minScore: 65,
    channels: { email: true, webPush: false, telegram: false },
  });

  // Forwarding inbox form & filter
  const [allowedSendersText, setAllowedSendersText] = useState('');
  const [inboxEnabled, setInboxEnabled] = useState(true);
  const [reviewFilter, setReviewFilter] = useState('pending');
  const [confirmSelections, setConfirmSelections] = useState({});
  const [telegramLinkData, setTelegramLinkData] = useState(null);

  const { data: alertSettingsData } = useQuery({
    queryKey: ['alerts', 'settings'],
    queryFn: () => api.get('/alerts/settings'),
  });

  const {
    data: digestPreviewData,
    refetch: refetchDigestPreview,
    isFetching: fetchingPreview,
  } = useQuery({
    queryKey: ['alerts', 'digest', 'preview'],
    queryFn: () => api.get('/alerts/digest/preview'),
  });

  const { data: inboxConfigData } = useQuery({
    queryKey: ['inbound-email', 'config'],
    queryFn: () => api.get('/inbound-email/config'),
  });

  const { data: inboundEventsData, isLoading: loadingInbound } = useQuery({
    queryKey: ['inbound-email', 'events', reviewFilter],
    queryFn: () => api.get(`/inbound-email?reviewState=${encodeURIComponent(reviewFilter)}`),
  });

  const { data: jobsData } = useQuery({
    queryKey: ['jobs', 'list-for-inbox'],
    queryFn: () => api.get('/jobs'),
  });

  const { data: telegramStatusData } = useQuery({
    queryKey: ['telegram', 'status'],
    queryFn: () => api.get('/telegram/status'),
  });

  useEffect(() => {
    if (alertSettingsData?.settings) {
      const s = alertSettingsData.settings;
      setAlertForm({
        digestEnabled: Boolean(s.digestEnabled),
        preferredTimeUtc: s.preferredTimeUtc || '08:00',
        minScore: s.minScore ?? 65,
        channels: {
          email: s.channels?.email ?? true,
          webPush: Boolean(s.channels?.webPush),
          telegram: Boolean(s.channels?.telegram),
        },
      });
    }
  }, [alertSettingsData]);

  useEffect(() => {
    if (inboxConfigData?.config) {
      setAllowedSendersText((inboxConfigData.config.allowedSenders || []).join('\n'));
      setInboxEnabled(inboxConfigData.config.enabled ?? true);
    }
  }, [inboxConfigData]);

  const inboundConfig = inboxConfigData?.config || null;
  const inboundEvents = inboundEventsData?.events || [];
  const jobs = jobsData?.jobs || [];
  const telegramLinked = Boolean(telegramStatusData?.linked);

  const saveAlertsMutation = useMutation({
    mutationFn: (payload) => api.put('/alerts/settings', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['alerts'] });
      setMsg({ type: 'success', text: 'Smart alert & digest preferences saved.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const sendDigestMutation = useMutation({
    mutationFn: () => api.post('/alerts/digest/send', {}),
    onSuccess: (res) => {
      const delivered = res.deliveredVia?.length ? res.deliveredVia.join(', ') : 'none configured';
      setMsg({
        type: 'success',
        text: `Digest processed (${res.matchCount} match(es), ${res.overdueCount} overdue follow-up(s); delivered via: ${delivered}).`,
      });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const saveForwardingConfigMutation = useMutation({
    mutationFn: (payload) => api.put('/inbound-email/config', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inbound-email', 'config'] });
      setMsg({ type: 'success', text: 'Forwarding inbox allow-list and settings saved.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const rotateAddressMutation = useMutation({
    mutationFn: () => api.post('/inbound-email/rotate', {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inbound-email', 'config'] });
      setMsg({
        type: 'success',
        text: 'Forwarding address rotated. Your previous forwarding address is now inactive.',
      });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const confirmInboundMutation = useMutation({
    mutationFn: ({ id, jobId, status }) =>
      api.post(`/inbound-email/${id}/confirm`, { jobId, status }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inbound-email', 'events'] });
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
      setMsg({ type: 'success', text: 'Job status updated in your Tracker after confirmation.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const dismissInboundMutation = useMutation({
    mutationFn: (id) => api.post(`/inbound-email/${id}/dismiss`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inbound-email', 'events'] });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const deleteInboundMutation = useMutation({
    mutationFn: (id) => api.delete(`/inbound-email/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inbound-email', 'events'] });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const generateTelegramLinkMutation = useMutation({
    mutationFn: () => api.post('/telegram/link-code', {}),
    onSuccess: (data) => {
      setTelegramLinkData(data);
      setMsg({
        type: 'success',
        text: `Generated one-time /link code (valid for ${data.expiresInMinutes} minutes).`,
      });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const unlinkTelegramMutation = useMutation({
    mutationFn: () => api.post('/telegram/unlink', {}),
    onSuccess: () => {
      setTelegramLinkData(null);
      queryClient.invalidateQueries({ queryKey: ['telegram', 'status'] });
      setMsg({ type: 'success', text: 'Telegram account unlinked.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const handleSaveForwardingConfig = (e) => {
    e.preventDefault();
    const allowedSenders = allowedSendersText
      .split(/[\n,]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    saveForwardingConfigMutation.mutate({
      allowedSenders,
      enabled: inboxEnabled,
    });
  };

  const copyText = async (val, label) => {
    try {
      await navigator.clipboard.writeText(val);
      setMsg({ type: 'success', text: `${label} copied to clipboard.` });
    } catch {
      setMsg({ type: 'error', text: `Could not copy ${label} automatically.` });
    }
  };

  const getSelectionForEvent = (evt) => {
    const cur = confirmSelections[evt._id] || {};
    return {
      jobId: cur.jobId ?? evt.matchedJobId ?? (jobs[0]?._id || ''),
      status: cur.status ?? evt.suggestedStatus ?? 'Interview',
    };
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-white">
          <Bell className="h-6 w-6 text-brand-600" />
          <span>Alerts, Forwarding Inbox &amp; Telegram Capture</span>
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Configure one daily high-match digest, forward recruiter emails into your allow-listed
          inbox for confirmation, and capture jobs from Telegram.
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

      {/* SECTION 1: DAILY DIGEST SETTINGS + PREVIEW */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="card space-y-4 p-5 lg:col-span-5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
            <Bell className="h-4 w-4 text-brand-600" />
            <span>Smart Alerts &amp; Daily Digest</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            At most one summary digest per day plus overdue follow-up reminders. No spam.
          </p>

          <label className="flex items-center gap-2.5 text-sm font-medium text-slate-800 dark:text-slate-200">
            <input
              type="checkbox"
              checked={alertForm.digestEnabled}
              onChange={(e) =>
                setAlertForm((p) => ({ ...p, digestEnabled: e.target.checked }))
              }
              className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
            />
            <span>Enable Daily Digest</span>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Preferred Time (UTC HH:MM)
              </label>
              <input
                type="text"
                pattern="^(?:[01]\d|2[0-3]):[0-5]\d$"
                value={alertForm.preferredTimeUtc}
                onChange={(e) =>
                  setAlertForm((p) => ({ ...p, preferredTimeUtc: e.target.value }))
                }
                placeholder="08:00"
                className="input-field"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Minimum Match Score (%)
              </label>
              <input
                type="number"
                min={0}
                max={100}
                value={alertForm.minScore}
                onChange={(e) =>
                  setAlertForm((p) => ({ ...p, minScore: Number(e.target.value) || 0 }))
                }
                className="input-field"
              />
            </div>
          </div>

          <div className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Delivery Channels
            </p>
            {[
              { key: 'email', label: 'Email (SMTP)' },
              { key: 'telegram', label: 'Telegram Bot (if linked)' },
              { key: 'webPush', label: 'Web Push preference' },
            ].map((ch) => (
              <label
                key={ch.key}
                className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300"
              >
                <input
                  type="checkbox"
                  checked={Boolean(alertForm.channels[ch.key])}
                  onChange={(e) =>
                    setAlertForm((p) => ({
                      ...p,
                      channels: { ...p.channels, [ch.key]: e.target.checked },
                    }))
                  }
                  className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                />
                <span>{ch.label}</span>
              </label>
            ))}
          </div>

          <button
            type="button"
            onClick={() => saveAlertsMutation.mutate(alertForm)}
            disabled={saveAlertsMutation.isPending}
            className="btn-primary w-full"
          >
            {saveAlertsMutation.isPending ? 'Saving...' : 'Save Alert Preferences'}
          </button>
        </div>

        <div className="card space-y-4 p-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Digest Preview
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Top matches &ge; {alertForm.minScore}% ({digestPreviewData?.topMatches?.length || 0})
                {' • '}Overdue follow-ups ({digestPreviewData?.overdueFollowUps?.length || 0})
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => refetchDigestPreview()}
                disabled={fetchingPreview}
                className="btn-secondary px-3 py-1.5 text-xs"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${fetchingPreview ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
              <button
                type="button"
                onClick={() => sendDigestMutation.mutate()}
                disabled={sendDigestMutation.isPending}
                className="btn-primary px-3 py-1.5 text-xs"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{sendDigestMutation.isPending ? 'Sending...' : 'Send Digest Now'}</span>
              </button>
            </div>
          </div>

          <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
            {digestPreviewData?.text || 'No preview loaded yet.'}
          </pre>
        </div>
      </div>

      {/* SECTION 2: TELEGRAM CAPTURE */}
      <div className="card space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <MessageSquare className="h-4 w-4 text-brand-600" />
              <span>Telegram Job Capture Bot</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Send any job link or description to your JobPilot Telegram bot to save it privately
              to your encrypted Job Tracker. Only your linked Telegram chat ID is authorized.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-full px-3 py-1 text-xs font-medium ${
                telegramLinked
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {telegramLinked ? 'Telegram Linked' : 'Not Linked'}
            </span>

            <button
              type="button"
              onClick={() => generateTelegramLinkMutation.mutate()}
              disabled={generateTelegramLinkMutation.isPending}
              className="btn-primary px-3 py-1.5 text-xs"
            >
              <span>
                {telegramLinked ? 'Re-generate /link Code' : 'Generate /link Code'}
              </span>
            </button>

            {telegramLinked && (
              <button
                type="button"
                onClick={() => unlinkTelegramMutation.mutate()}
                disabled={unlinkTelegramMutation.isPending}
                className="btn-secondary px-3 py-1.5 text-xs text-rose-600 hover:bg-rose-50 dark:text-rose-400"
              >
                <Link2Off className="h-3.5 w-3.5" />
                <span>Unlink</span>
              </button>
            )}
          </div>
        </div>

        {telegramStatusData?.linkedAt && (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Linked on {new Date(telegramStatusData.linkedAt).toLocaleString()}.
          </p>
        )}

        {telegramLinkData && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand-200 bg-brand-50/70 p-3 text-xs dark:border-brand-900/50 dark:bg-brand-950/30">
            <div>
              <p className="font-semibold text-slate-900 dark:text-white">
                Send this exact message to your JobPilot Telegram bot within{' '}
                {telegramLinkData.expiresInMinutes} minutes:
              </p>
              <code className="mt-1 inline-block rounded bg-white px-2 py-1 font-mono text-sm font-bold text-brand-700 dark:bg-slate-900 dark:text-brand-300">
                {telegramLinkData.command}
              </code>
            </div>
            <button
              type="button"
              onClick={() => copyText(telegramLinkData.command, 'Telegram /link command')}
              className="btn-secondary px-3 py-1.5 text-xs"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>Copy Command</span>
            </button>
          </div>
        )}
      </div>

      {/* SECTION 3: FORWARDING INBOX */}
      <div className="grid gap-6 lg:grid-cols-12">
        <form onSubmit={handleSaveForwardingConfig} className="card space-y-4 p-5 lg:col-span-5">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <ShieldCheck className="h-4 w-4 text-brand-600" />
              <span>Forwarding Inbox Security</span>
            </h2>
            <button
              type="button"
              onClick={() => rotateAddressMutation.mutate()}
              disabled={rotateAddressMutation.isPending}
              className="btn-secondary px-2.5 py-1 text-xs"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Rotate Address</span>
            </button>
          </div>

          <p className="text-xs text-slate-500 dark:text-slate-400">
            Forward application receipts or interview invites here instead of granting full Gmail
            OAuth access. Tracking pixels &amp; scripts are stripped, and unapproved senders are
            rejected.
          </p>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
            <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Your Unique Forwarding Address
            </p>
            <div className="flex items-center justify-between gap-2">
              <code className="truncate text-xs font-medium text-slate-900 dark:text-slate-100">
                {inboundConfig?.forwardingAddress || 'Loading...'}
              </code>
              {inboundConfig?.forwardingAddress && (
                <button
                  type="button"
                  onClick={() => copyText(inboundConfig.forwardingAddress, 'Forwarding address')}
                  className="rounded p-1 text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
                  aria-label="Copy forwarding address"
                >
                  <Copy className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          <label className="flex items-center gap-2 text-sm font-medium text-slate-800 dark:text-slate-200">
            <input
              type="checkbox"
              checked={inboxEnabled}
              onChange={(e) => setInboxEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
            />
            <span>Accept Inbound Forwarded Emails</span>
          </label>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Sender Allow-List (one email per line) *
            </label>
            <textarea
              rows={3}
              value={allowedSendersText}
              onChange={(e) => setAllowedSendersText(e.target.value)}
              placeholder="you@gmail.com&#10;personal@domain.com"
              className="input-field font-mono text-xs"
            />
          </div>

          <button
            type="submit"
            disabled={saveForwardingConfigMutation.isPending}
            className="btn-primary w-full"
          >
            {saveForwardingConfigMutation.isPending
              ? 'Saving...'
              : 'Save Sender Allow-List & Inbox Settings'}
          </button>
        </form>

        <div className="card space-y-4 p-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
                <Inbox className="h-4 w-4 text-brand-600" />
                <span>Status Suggestions Queue</span>
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Status updates never apply silently — review and confirm each suggestion below.
              </p>
            </div>

            <div className="flex items-center gap-1.5">
              {['pending', 'confirmed', 'dismissed'].map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setReviewFilter(st)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition ${
                    reviewFilter === st
                      ? 'bg-brand-100 text-brand-800 dark:bg-brand-500/20 dark:text-brand-200'
                      : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          {loadingInbound ? (
            <p className="py-6 text-center text-sm text-slate-500">Loading forwarded emails...</p>
          ) : inboundEvents.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
              No {reviewFilter} forwarded emails. Forward an application confirmation or interview
              invite from an allow-listed sender to review status suggestions here.
            </div>
          ) : (
            <div className="space-y-3">
              {inboundEvents.map((evt) => {
                const selection = getSelectionForEvent(evt);
                return (
                  <div
                    key={evt._id}
                    className="space-y-3 rounded-lg border border-slate-200 p-4 dark:border-slate-800"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-slate-900 dark:text-white">
                          {evt.subject || '(No subject)'}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          From: {evt.fromAddress} • Received{' '}
                          {new Date(evt.receivedAt).toLocaleString()}
                        </p>
                      </div>
                      <span className="rounded bg-brand-50 px-2.5 py-0.5 text-xs font-medium text-brand-700 dark:bg-brand-950/40 dark:text-brand-300">
                        Suggested: {evt.suggestedStatus} ({evt.matchConfidence || 'unmatched'})
                      </span>
                    </div>

                    {evt.body && (
                      <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded bg-slate-50 p-2.5 font-sans text-xs text-slate-700 dark:bg-slate-950 dark:text-slate-300">
                        {evt.body}
                      </pre>
                    )}

                    {evt.reviewState === 'pending' && (
                      <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                        <select
                          value={selection.jobId}
                          onChange={(e) =>
                            setConfirmSelections((prev) => ({
                              ...prev,
                              [evt._id]: { ...selection, jobId: e.target.value },
                            }))
                          }
                          className="input-field max-w-xs py-1.5 text-xs"
                        >
                          <option value="">Select tracked job...</option>
                          {jobs.map((j) => (
                            <option key={j._id} value={j._id}>
                              {j.company} — {j.title} ({j.status})
                            </option>
                          ))}
                        </select>

                        <select
                          value={selection.status}
                          onChange={(e) =>
                            setConfirmSelections((prev) => ({
                              ...prev,
                              [evt._id]: { ...selection, status: e.target.value },
                            }))
                          }
                          className="input-field w-36 py-1.5 text-xs"
                        >
                          {JOB_STATUSES.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          disabled={!selection.jobId || confirmInboundMutation.isPending}
                          onClick={() =>
                            confirmInboundMutation.mutate({
                              id: evt._id,
                              jobId: selection.jobId,
                              status: selection.status,
                            })
                          }
                          className="btn-primary px-3 py-1.5 text-xs"
                        >
                          <MailCheck className="h-3.5 w-3.5" />
                          <span>Confirm Update</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => dismissInboundMutation.mutate(evt._id)}
                          className="btn-secondary px-2.5 py-1.5 text-xs"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          <span>Dismiss</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => deleteInboundMutation.mutate(evt._id)}
                          className="rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                          aria-label="Delete email event"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
