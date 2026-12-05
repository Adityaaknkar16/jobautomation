import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { startRegistration } from '@simplewebauthn/browser';
import {
  AlertOctagon,
  Copy,
  Download,
  Fingerprint,
  KeyRound,
  Lock,
  Plus,
  Puzzle,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { api } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';

export function SecurityPage() {
  const { user, refetchUser, logoutAll, triggerPanic } = useAuth();
  const queryClient = useQueryClient();

  const [verifyTokenInput, setVerifyTokenInput] = useState('');
  const [setup2faData, setSetup2faData] = useState(null);
  const [enableCode, setEnableCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState([]);
  const [disableForm, setDisableForm] = useState({ password: '', code: '' });
  const [deleteForm, setDeleteForm] = useState({ password: '', confirmation: '' });

  const [passkeyName, setPasskeyName] = useState('My Device Passkey');
  const [reauthNeeded, setReauthNeeded] = useState(false);
  const [reauthForm, setReauthForm] = useState({ password: '', code: '' });
  const [extTokenForm, setExtTokenForm] = useState({
    name: 'Chrome Extension',
    ttlDays: 30,
    scopes: ['read:profile', 'write:jobs', 'read:answers', 'ai:answer'],
  });
  const [createdExtToken, setCreatedExtToken] = useState('');
  const [statusMsg, setStatusMsg] = useState({ type: '', text: '' });

  const { data: sessionsData } = useQuery({
    queryKey: ['auth', 'sessions'],
    queryFn: () => api.get('/auth/sessions'),
  });

  const { data: passkeysData } = useQuery({
    queryKey: ['passkeys'],
    queryFn: () => api.get('/passkeys'),
  });

  const { data: auditData } = useQuery({
    queryKey: ['account', 'audit-logs'],
    queryFn: () => api.get('/account/audit-logs'),
  });

  const { data: extTokensData } = useQuery({
    queryKey: ['extension-tokens'],
    queryFn: () => api.get('/extension-tokens'),
  });

  const privacyMutation = useMutation({
    mutationFn: (privacyMode) => api.patch('/account/privacy-mode', { privacyMode }),
    onSuccess: () => {
      refetchUser();
      queryClient.invalidateQueries({ queryKey: ['account', 'audit-logs'] });
    },
  });

  const rotateKeyMutation = useMutation({
    mutationFn: () => api.post('/account/rotate-key'),
    onSuccess: (res) => {
      refetchUser();
      queryClient.invalidateQueries({ queryKey: ['account', 'audit-logs'] });
      setStatusMsg({
        type: 'success',
        text: `User encryption key rotated successfully (version ${res.dataKeyVersion}).`,
      });
    },
    onError: (err) => setStatusMsg({ type: 'error', text: err.message }),
  });

  const start2faMutation = useMutation({
    mutationFn: () => api.post('/auth/2fa/setup'),
    onSuccess: (res) => {
      setSetup2faData(res);
      setRecoveryCodes([]);
      setStatusMsg({ type: '', text: '' });
    },
  });

  const enable2faMutation = useMutation({
    mutationFn: (code) => api.post('/auth/2fa/enable', { code }),
    onSuccess: (res) => {
      setSetup2faData(null);
      setEnableCode('');
      setRecoveryCodes(res.recoveryCodes || []);
      refetchUser();
      queryClient.invalidateQueries({ queryKey: ['account', 'audit-logs'] });
      setStatusMsg({
        type: 'success',
        text: '2FA enabled! Save your single-use recovery codes below in a secure password manager.',
      });
    },
    onError: (err) => setStatusMsg({ type: 'error', text: err.message }),
  });

  const disable2faMutation = useMutation({
    mutationFn: (payload) => api.post('/auth/2fa/disable', payload),
    onSuccess: () => {
      setDisableForm({ password: '', code: '' });
      refetchUser();
      queryClient.invalidateQueries({ queryKey: ['account', 'audit-logs'] });
      setStatusMsg({ type: 'success', text: '2FA disabled.' });
    },
    onError: (err) => setStatusMsg({ type: 'error', text: err.message }),
  });

  const registerPasskeyMutation = useMutation({
    mutationFn: async () => {
      const { challengeId, options } = await api.post('/passkeys/register/options', {});
      const credential = await startRegistration(options);
      return api.post('/passkeys/register/verify', {
        challengeId,
        name: passkeyName.trim() || 'Passkey',
        credential,
      });
    },
    onSuccess: () => {
      setReauthNeeded(false);
      setPasskeyName('My Device Passkey');
      queryClient.invalidateQueries({ queryKey: ['passkeys'] });
      queryClient.invalidateQueries({ queryKey: ['account', 'audit-logs'] });
      setStatusMsg({ type: 'success', text: 'Passkey registered.' });
    },
    onError: (err) => {
      if (err.code === 'REAUTH_REQUIRED') {
        setReauthNeeded(true);
        setStatusMsg({
          type: 'error',
          text: 'Confirm your password (and 2FA) below before adding or removing passkeys.',
        });
      } else {
        setStatusMsg({ type: 'error', text: err.message || 'Passkey registration failed.' });
      }
    },
  });

  const deletePasskeyMutation = useMutation({
    mutationFn: (id) => api.delete(`/passkeys/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['passkeys'] });
      queryClient.invalidateQueries({ queryKey: ['account', 'audit-logs'] });
      setStatusMsg({ type: 'success', text: 'Passkey removed.' });
    },
    onError: (err) => {
      if (err.code === 'REAUTH_REQUIRED') {
        setReauthNeeded(true);
        setStatusMsg({
          type: 'error',
          text: 'Confirm your password (and 2FA) below before removing a passkey.',
        });
      } else {
        setStatusMsg({ type: 'error', text: err.message });
      }
    },
  });

  const reauthMutation = useMutation({
    mutationFn: (payload) => api.post('/auth/reauthenticate', payload),
    onSuccess: () => {
      setReauthNeeded(false);
      setReauthForm({ password: '', code: '' });
      setStatusMsg({
        type: 'success',
        text: 'Identity confirmed for 10 minutes. Retry your passkey action now.',
      });
    },
    onError: (err) => setStatusMsg({ type: 'error', text: err.message }),
  });

  const revokeSessionMutation = useMutation({
    mutationFn: (sessionId) => api.delete(`/auth/sessions/${sessionId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['auth', 'sessions'] });
      queryClient.invalidateQueries({ queryKey: ['account', 'audit-logs'] });
    },
  });

  const createExtTokenMutation = useMutation({
    mutationFn: (payload) => api.post('/extension-tokens', payload),
    onSuccess: (res) => {
      setCreatedExtToken(res.token || '');
      queryClient.invalidateQueries({ queryKey: ['extension-tokens'] });
      queryClient.invalidateQueries({ queryKey: ['account', 'audit-logs'] });
      setStatusMsg({
        type: 'success',
        text: 'Scoped Chrome Extension token created. Copy it now — it will never be displayed again.',
      });
    },
    onError: (err) => setStatusMsg({ type: 'error', text: err.message }),
  });

  const revokeExtTokenMutation = useMutation({
    mutationFn: (id) => api.delete(`/extension-tokens/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['extension-tokens'] });
      queryClient.invalidateQueries({ queryKey: ['account', 'audit-logs'] });
      setStatusMsg({ type: 'success', text: 'Extension token revoked.' });
    },
    onError: (err) => setStatusMsg({ type: 'error', text: err.message }),
  });

  const verifyEmailMutation = useMutation({
    mutationFn: (token) => api.post('/auth/verify-email', { token }),
    onSuccess: () => {
      setVerifyTokenInput('');
      refetchUser();
      setStatusMsg({ type: 'success', text: 'Email verified.' });
    },
    onError: (err) => setStatusMsg({ type: 'error', text: err.message }),
  });

  const resendVerifyMutation = useMutation({
    mutationFn: () => api.post('/auth/resend-verification'),
    onSuccess: () => setStatusMsg({ type: 'success', text: 'Verification email sent.' }),
  });

  const deleteAccountMutation = useMutation({
    mutationFn: (payload) => api.delete('/account', payload),
    onSuccess: () => {
      queryClient.setQueryData(['auth', 'me'], null);
      queryClient.clear();
    },
    onError: (err) => setStatusMsg({ type: 'error', text: err.message }),
  });

  const triggerExport = (format) => {
    window.open(`${api.baseUrl}/account/export?format=${format}`, '_blank', 'noopener,noreferrer');
  };

  const handlePanicClick = async () => {
    if (
      !window.confirm(
        'ACTIVATE PANIC LOCKDOWN? This immediately locks your account, revokes all sessions, extension tokens, API keys, and disconnects Gmail/Calendar/Telegram. You will need a password reset + 2FA to log back in.'
      )
    ) {
      return;
    }
    await triggerPanic();
  };

  const sessions = sessionsData?.sessions || [];
  const passkeys = passkeysData?.passkeys || [];
  const auditLogs = auditData?.logs || [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Security, Privacy & Controls
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Manage passkeys, 2FA, active sessions, panic lockdown, key rotation, and your audit
          trail.
        </p>
      </div>

      {statusMsg.text && (
        <div
          className={`rounded-lg border px-4 py-3 text-sm ${
            statusMsg.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300'
              : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Email Verification + Privacy Mode */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="card space-y-4 p-5">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <ShieldCheck className="h-4 w-4 text-brand-600" />
              <span>Email Verification</span>
            </h2>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                user?.emailVerified
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                  : 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
              }`}
            >
              {user?.emailVerified ? 'Verified' : 'Unverified'}
            </span>
          </div>

          {!user?.emailVerified && (
            <div className="space-y-3 text-xs">
              <p className="text-slate-600 dark:text-slate-400">
                Verify your email address by pasting your verification token or requesting a new one.
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={verifyTokenInput}
                  onChange={(e) => setVerifyTokenInput(e.target.value)}
                  placeholder="Paste verification token..."
                  className="input-field font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => verifyEmailMutation.mutate(verifyTokenInput)}
                  disabled={!verifyTokenInput.trim() || verifyEmailMutation.isPending}
                  className="btn-primary shrink-0"
                >
                  Verify
                </button>
              </div>
              <button
                type="button"
                onClick={() => resendVerifyMutation.mutate()}
                disabled={resendVerifyMutation.isPending}
                className="btn-secondary text-xs"
              >
                Resend verification email
              </button>
            </div>
          )}
        </div>

        <div className="card space-y-4 p-5">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <Lock className="h-4 w-4 text-brand-600" />
              <span>AI Privacy Mode</span>
            </h2>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                checked={Boolean(user?.privacyMode)}
                onChange={(e) => privacyMutation.mutate(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-brand-600"
              />
              <span>{user?.privacyMode ? 'Enabled' : 'Disabled'}</span>
            </label>
          </div>
          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            <strong>Transparency notice:</strong> When AI features are used, relevant resume text and
            prompts are sent to your chosen AI provider (OpenRouter or Google Gemini). Privacy Mode
            redacts phone numbers, emails, street/PIN addresses, and dates of birth before sending.
          </p>
        </div>
      </div>

      {/* Passkeys (WebAuthn) */}
      <div className="card space-y-4 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <Fingerprint className="h-4 w-4 text-brand-600" />
              <span>Passkeys (WebAuthn)</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Passwordless hardware/platform login with recent re-authentication required before
              adding or removing keys.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={passkeyName}
              onChange={(e) => setPasskeyName(e.target.value)}
              placeholder="Passkey name"
              className="input-field w-48 text-xs"
            />
            <button
              type="button"
              onClick={() => registerPasskeyMutation.mutate()}
              disabled={registerPasskeyMutation.isPending}
              className="btn-primary text-xs"
            >
              <Plus className="h-4 w-4" />
              <span>Add Passkey</span>
            </button>
          </div>
        </div>

        {reauthNeeded && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900/50 dark:bg-amber-950/30">
            <p className="mb-3 text-xs font-semibold text-amber-900 dark:text-amber-200">
              Recent authentication required — confirm your identity to modify passkeys:
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <input
                type="password"
                value={reauthForm.password}
                onChange={(e) => setReauthForm({ ...reauthForm, password: e.target.value })}
                placeholder="Password"
                className="input-field w-48 text-xs"
              />
              {user?.twoFactorEnabled && (
                <input
                  type="text"
                  value={reauthForm.code}
                  onChange={(e) => setReauthForm({ ...reauthForm, code: e.target.value })}
                  placeholder="2FA code"
                  className="input-field w-36 font-mono text-xs"
                />
              )}
              <button
                type="button"
                onClick={() => reauthMutation.mutate(reauthForm)}
                disabled={reauthMutation.isPending}
                className="btn-primary text-xs"
              >
                Confirm Identity
              </button>
            </div>
          </div>
        )}

        {passkeys.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            No passkeys registered yet.
          </p>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {passkeys.map((pk) => (
              <div key={pk.id} className="flex items-center justify-between gap-3 py-3 text-xs">
                <div>
                  <p className="font-semibold text-slate-800 dark:text-slate-200">{pk.name}</p>
                  <p className="text-slate-500 dark:text-slate-400">
                    Added {new Date(pk.createdAt).toLocaleDateString()} · Last used:{' '}
                    {pk.lastUsedAt ? new Date(pk.lastUsedAt).toLocaleString() : 'Never'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => deletePasskeyMutation.mutate(pk.id)}
                  className="btn-secondary px-2.5 py-1 text-xs text-rose-600 dark:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Remove</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 2FA */}
      <div className="card space-y-4 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <KeyRound className="h-4 w-4 text-brand-600" />
              <span>Two-Factor Authentication (TOTP)</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Protect your encrypted profile, resumes, and API keys with an authenticator app.
            </p>
          </div>
          {!user?.twoFactorEnabled && !setup2faData && (
            <button
              type="button"
              onClick={() => start2faMutation.mutate()}
              className="btn-primary"
            >
              Set up 2FA
            </button>
          )}
        </div>

        {setup2faData && (
          <div className="grid gap-6 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2 dark:border-slate-800 dark:bg-slate-800/40">
            <div className="flex flex-col items-center gap-2">
              <img
                src={setup2faData.qrDataUrl}
                alt="2FA QR Code"
                className="h-44 w-44 rounded-lg border border-slate-200 bg-white p-2"
              />
              <code className="rounded bg-slate-200 px-2 py-1 text-[11px] dark:bg-slate-800">
                {setup2faData.secret}
              </code>
            </div>
            <div className="space-y-3">
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Scan the QR code in Google Authenticator, 1Password, or Authy, then enter the
                6-digit code to activate 2FA.
              </p>
              <input
                type="text"
                value={enableCode}
                onChange={(e) => setEnableCode(e.target.value)}
                placeholder="6-digit code"
                className="input-field font-mono"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => enable2faMutation.mutate(enableCode)}
                  disabled={enableCode.trim().length < 6 || enable2faMutation.isPending}
                  className="btn-primary"
                >
                  Confirm & Enable
                </button>
                <button
                  type="button"
                  onClick={() => setSetup2faData(null)}
                  className="btn-secondary"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}

        {recoveryCodes.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900/50 dark:bg-amber-950/30">
            <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
              Single-use Recovery Codes (shown once — store safely):
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {recoveryCodes.map((c) => (
                <code
                  key={c}
                  className="rounded bg-white px-2.5 py-1 text-center font-mono text-xs text-slate-800 dark:bg-slate-900 dark:text-slate-200"
                >
                  {c}
                </code>
              ))}
            </div>
          </div>
        )}

        {user?.twoFactorEnabled && (
          <div className="flex flex-wrap items-end gap-3 rounded-lg bg-slate-50 p-4 dark:bg-slate-800/40">
            <label className="block">
              <span className="mb-1 block text-xs text-slate-600 dark:text-slate-400">
                Current Password
              </span>
              <input
                type="password"
                value={disableForm.password}
                onChange={(e) => setDisableForm({ ...disableForm, password: e.target.value })}
                className="input-field"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-slate-600 dark:text-slate-400">
                Authenticator Code
              </span>
              <input
                type="text"
                value={disableForm.code}
                onChange={(e) => setDisableForm({ ...disableForm, code: e.target.value })}
                className="input-field font-mono"
              />
            </label>
            <button
              type="button"
              onClick={() => disable2faMutation.mutate(disableForm)}
              disabled={disable2faMutation.isPending}
              className="btn-secondary text-rose-600 dark:text-rose-400"
            >
              Disable 2FA
            </button>
          </div>
        )}
      </div>

      {/* Panic Button + Encryption Rotation + Data Export */}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="card border-rose-200 p-5 dark:border-rose-900/50">
          <h2 className="flex items-center gap-2 text-base font-semibold text-rose-700 dark:text-rose-400">
            <AlertOctagon className="h-4 w-4" />
            <span>Emergency Panic Button</span>
          </h2>
          <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
            Immediately locks your account, revokes every session, refresh token, extension token,
            and API key, and disconnects Gmail, Calendar, and Telegram.
          </p>
          <button
            type="button"
            onClick={handlePanicClick}
            className="btn-primary mt-4 w-full bg-rose-600 hover:bg-rose-700"
          >
            Activate Panic Lockdown
          </button>
        </div>

        <div className="card space-y-3 p-5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
            <RefreshCw className="h-4 w-4 text-brand-600" />
            <span>Envelope Encryption</span>
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Personal AES-256-GCM DEK (master version <code>{user?.dataKeyVersion || 'k1'}</code>).
          </p>
          <button
            type="button"
            onClick={() => rotateKeyMutation.mutate()}
            disabled={rotateKeyMutation.isPending}
            className="btn-secondary w-full"
          >
            <RefreshCw className="h-4 w-4" />
            <span>{rotateKeyMutation.isPending ? 'Rotating...' : 'Rotate Encryption Key'}</span>
          </button>
        </div>

        <div className="card space-y-3 p-5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
            <Download className="h-4 w-4 text-brand-600" />
            <span>Full Data Export</span>
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Download all decrypted profile, resume, Q&A, and job data.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => triggerExport('json')}
              className="btn-secondary flex-1"
            >
              JSON
            </button>
            <button
              type="button"
              onClick={() => triggerExport('xlsx')}
              className="btn-secondary flex-1"
            >
              Excel
            </button>
          </div>
        </div>
      </div>

      {/* Chrome Extension Scoped API Tokens */}
      <div className="card space-y-4 p-6">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
            <Puzzle className="h-4 w-4 text-brand-600" />
            <span>Chrome Extension API Tokens</span>
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Generate scoped Bearer tokens for the JobPilot Chrome Extension instead of sharing your
            browser cookies or master password. Stored hashed in MongoDB and instantly revocable.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block sm:col-span-2">
            <span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
              Token Label
            </span>
            <input
              type="text"
              value={extTokenForm.name}
              onChange={(e) => setExtTokenForm((p) => ({ ...p, name: e.target.value }))}
              placeholder="e.g. Work Laptop Chrome"
              className="input-field"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
              Expires In
            </span>
            <select
              value={extTokenForm.ttlDays}
              onChange={(e) =>
                setExtTokenForm((p) => ({ ...p, ttlDays: Number(e.target.value) || 30 }))
              }
              className="input-field"
            >
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
              <option value={60}>60 days</option>
              <option value={90}>90 days</option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap gap-3">
          {[
            { id: 'read:profile', label: 'Read Profile & Resumes (Autofill & Score)' },
            { id: 'write:jobs', label: 'Save Jobs & Answer History' },
            { id: 'read:answers', label: 'Read Saved Q&A' },
            { id: 'ai:answer', label: 'Draft Screening Answers with AI' },
          ].map((sc) => {
            const checked = extTokenForm.scopes.includes(sc.id);
            return (
              <label
                key={sc.id}
                className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-700 dark:border-slate-800 dark:text-slate-300"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) =>
                    setExtTokenForm((p) => ({
                      ...p,
                      scopes: e.target.checked
                        ? [...p.scopes, sc.id]
                        : p.scopes.filter((x) => x !== sc.id),
                    }))
                  }
                  className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                />
                <span>{sc.label}</span>
              </label>
            );
          })}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            disabled={
              !extTokenForm.name.trim() ||
              extTokenForm.scopes.length === 0 ||
              createExtTokenMutation.isPending
            }
            onClick={() => createExtTokenMutation.mutate(extTokenForm)}
            className="btn-primary text-xs"
          >
            <Plus className="h-4 w-4" />
            <span>
              {createExtTokenMutation.isPending ? 'Generating...' : 'Generate Extension Token'}
            </span>
          </button>
        </div>

        {createdExtToken && (
          <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
            <p className="font-semibold">
              Copy this token into the JobPilot Extension Options now (shown only once):
            </p>
            <div className="flex items-center justify-between gap-2">
              <code className="break-all rounded bg-white px-2 py-1 font-mono text-xs text-slate-900 dark:bg-slate-900 dark:text-slate-100">
                {createdExtToken}
              </code>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(createdExtToken);
                    setStatusMsg({ type: 'success', text: 'Extension token copied to clipboard.' });
                  } catch {
                    setStatusMsg({ type: 'error', text: 'Copy failed; please copy manually.' });
                  }
                }}
                className="btn-secondary shrink-0 px-2.5 py-1 text-xs"
              >
                <Copy className="h-3.5 w-3.5" />
                <span>Copy</span>
              </button>
            </div>
          </div>
        )}

        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {(extTokensData?.tokens || []).length === 0 ? (
            <p className="py-3 text-xs text-slate-500 dark:text-slate-400">
              No extension tokens generated yet.
            </p>
          ) : (
            (extTokensData?.tokens || []).map((t) => {
              const isRevoked = Boolean(t.revokedAt);
              const isExpired = !isRevoked && new Date(t.expiresAt) <= new Date();
              return (
                <div key={t._id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        {t.name}
                      </span>
                      <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {t.tokenPrefix}
                      </code>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          isRevoked || isExpired
                            ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                            : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                        }`}
                      >
                        {isRevoked ? 'Revoked' : isExpired ? 'Expired' : 'Active'}
                      </span>
                    </div>
                    <p className="text-slate-500 dark:text-slate-400">
                      Scopes: {(t.scopes || []).join(', ')} · Expires:{' '}
                      {new Date(t.expiresAt).toLocaleDateString()} · Last used:{' '}
                      {t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : 'Never'}
                    </p>
                  </div>

                  {!isRevoked && (
                    <button
                      type="button"
                      onClick={() => revokeExtTokenMutation.mutate(t._id)}
                      disabled={revokeExtTokenMutation.isPending}
                      className="btn-secondary px-2.5 py-1 text-xs text-rose-600 dark:text-rose-400"
                    >
                      Revoke
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Active Sessions */}
      <div className="card space-y-4 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Active Sessions
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Rotating refresh tokens detect replay automatically and revoke the session family.
            </p>
          </div>
          <button
            type="button"
            onClick={() => logoutAll()}
            className="btn-secondary text-rose-600 dark:text-rose-400"
          >
            Log out everywhere
          </button>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {sessions.map((s) => (
            <div key={s.id} className="flex items-center justify-between gap-3 py-3 text-xs">
              <div className="min-w-0">
                <p className="truncate font-medium text-slate-800 dark:text-slate-200">
                  {s.userAgent || 'Unknown device'}{' '}
                  {s.isCurrent && (
                    <span className="ml-2 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                      Current
                    </span>
                  )}
                </p>
                <p className="text-slate-500 dark:text-slate-400">
                  IP: {s.ipAddress || 'local'} · Last active:{' '}
                  {new Date(s.lastUsedAt).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => revokeSessionMutation.mutate(s.id)}
                className="btn-secondary px-2.5 py-1 text-xs text-rose-600 dark:text-rose-400"
              >
                Revoke
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Audit Log */}
      <div className="card space-y-3 p-6">
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
          <Shield className="h-4 w-4 text-brand-600" />
          <span>Security Audit Log</span>
        </h2>
        <div className="max-h-64 divide-y divide-slate-200 overflow-y-auto text-xs dark:divide-slate-800">
          {auditLogs.map((log) => (
            <div key={log._id} className="flex items-center justify-between gap-3 py-2">
              <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                {log.action}
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                {log.ipAddress || '—'} · {new Date(log.createdAt).toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Danger Zone: Account Deletion */}
      <div className="card border-rose-200 p-6 dark:border-rose-900/50">
        <h2 className="flex items-center gap-2 text-base font-semibold text-rose-700 dark:text-rose-400">
          <ShieldAlert className="h-4 w-4" />
          <span>Delete Account & Wipe All Data</span>
        </h2>
        <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
          Permanently deletes your profile, encrypted resume files, passkeys, saved Q&A, tracked
          jobs, sessions, and audit logs.
        </p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="mb-1 block text-xs text-slate-600 dark:text-slate-400">Password</span>
            <input
              type="password"
              value={deleteForm.password}
              onChange={(e) => setDeleteForm({ ...deleteForm, password: e.target.value })}
              className="input-field"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-slate-600 dark:text-slate-400">
              Type DELETE MY ACCOUNT
            </span>
            <input
              type="text"
              value={deleteForm.confirmation}
              onChange={(e) => setDeleteForm({ ...deleteForm, confirmation: e.target.value })}
              placeholder="DELETE MY ACCOUNT"
              className="input-field"
            />
          </label>
          <button
            type="button"
            onClick={() => deleteAccountMutation.mutate(deleteForm)}
            disabled={
              deleteForm.confirmation !== 'DELETE MY ACCOUNT' ||
              !deleteForm.password ||
              deleteAccountMutation.isPending
            }
            className="btn-secondary border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-400"
          >
            <Trash2 className="h-4 w-4" />
            <span>Permanently Delete Account</span>
          </button>
        </div>
      </div>
    </div>
  );
}
