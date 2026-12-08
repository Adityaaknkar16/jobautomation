import { useEffect, useState } from 'react';
import {
  Briefcase,
  Eye,
  EyeOff,
  Fingerprint,
  KeyRound,
  Moon,
  ShieldAlert,
  Sun,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';
import { api } from '../lib/api.js';

export function AuthPage() {
  const { login, verify2faLogin, loginWithPasskey, register, authError } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [mode, setMode] = useState('login'); // login | register | 2fa | forgot | reset | panic_alert
  const [form, setForm] = useState({ name: '', email: '', password: '', token: '', code: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [tempToken, setTempToken] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token');
    if (window.location.pathname === '/reset-password' && token) {
      setMode('reset');
      setForm((prev) => ({ ...prev, token }));
    } else if (window.location.pathname === '/verify-email' && token) {
      api
        .post('/auth/verify-email', { token })
        .then(() => setMessage('Email verified! You can now sign in.'))
        .catch((err) => setError(err.message || 'Verification failed.'));
    } else if (window.location.pathname === '/panic' && token) {
      setMode('panic_alert');
      setForm((prev) => ({ ...prev, token }));
    }
  }, []);

  const handlePasskeySignIn = async () => {
    setError('');
    setMessage('');
    setSubmitting(true);
    try {
      await loginWithPasskey(form.email || '');
    } catch (err) {
      setError(err.message || 'Passkey sign-in failed or was cancelled.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setMessage('');
    setSubmitting(true);
    try {
      if (mode === 'login') {
        const res = await login({ email: form.email, password: form.password });
        if (res?.requires2FA) {
          setTempToken(res.tempToken);
          setMode('2fa');
        }
      } else if (mode === '2fa') {
        await verify2faLogin({ tempToken, code: form.code });
      } else if (mode === 'register') {
        await register({ name: form.name, email: form.email, password: form.password });
      } else if (mode === 'forgot') {
        const res = await api.post('/auth/forgot-password', { email: form.email });
        setMessage(res.message);
        setMode('reset');
      } else if (mode === 'reset') {
        await api.post('/auth/reset-password', {
          token: form.token,
          password: form.password,
          ...(form.code.trim() ? { code: form.code.trim() } : {}),
        });
        setMessage('Password reset complete. You can now sign in.');
        setMode('login');
      } else if (mode === 'panic_alert') {
        await api.post('/auth/panic-from-alert', { token: form.token });
        window.history.replaceState({}, '', '/');
        setMessage(
          'Emergency lockdown activated. Every session, refresh token, extension token, and OAuth link was revoked. Use Forgot Password (+2FA) to regain access.'
        );
        setMode('login');
      }
    } catch (err) {
      const detailMsg = err.details?.[0]?.message;
      setError(detailMsg || err.message || 'Request failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 py-12 dark:bg-slate-950">
      <div
        className="fixed right-4 top-4 inline-flex items-center rounded-lg border border-slate-200 bg-white p-0.5 shadow-sm dark:border-slate-700 dark:bg-slate-900"
        role="group"
        aria-label="Color theme"
      >
        <button
          type="button"
          onClick={() => theme !== 'light' && toggleTheme()}
          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
            theme === 'light'
              ? 'bg-slate-100 text-slate-900'
              : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
          }`}
          aria-pressed={theme === 'light'}
        >
          <Sun className="h-3.5 w-3.5 text-amber-500" />
          <span>Light</span>
        </button>
        <button
          type="button"
          onClick={() => theme !== 'dark' && toggleTheme()}
          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
            theme === 'dark'
              ? 'bg-slate-800 text-white'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
          }`}
          aria-pressed={theme === 'dark'}
        >
          <Moon className="h-3.5 w-3.5 text-brand-500 dark:text-brand-400" />
          <span>Dark</span>
        </button>
      </div>

      <div className="w-full max-w-md space-y-6">
        <div className="text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-600 text-white shadow-md">
            <Briefcase className="h-6 w-6" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            JobPilot
          </h1>
        </div>

        <div className="card p-6 sm:p-8">
          {(mode === 'login' || mode === 'register') && (
            <div className="mb-6 grid grid-cols-2 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setShowPassword(false);
                  setError('');
                }}
                className={`rounded-md py-2 text-sm font-medium transition ${
                  mode === 'login'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Sign in
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setShowPassword(false);
                  setError('');
                }}
                className={`rounded-md py-2 text-sm font-medium transition ${
                  mode === 'register'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Create account
              </button>
            </div>
          )}

          {!error && authError && (
            <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300">
              {authError.message}
            </div>
          )}
          {error && (
            <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300">
              {error}
            </div>
          )}
          {message && (
            <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300">
              {message}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'panic_alert' ? (
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-rose-700 dark:text-rose-400">
                  <ShieldAlert className="h-5 w-5" />
                  <span>Confirm Emergency Lockdown</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Clicking below will immediately lock your account, revoke all sessions, refresh
                  tokens, extension tokens, API keys, and disconnect integrations.
                </p>
                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-primary w-full bg-rose-600 hover:bg-rose-700"
                >
                  {submitting ? 'Locking account...' : "This Wasn't Me — Lock My Account"}
                </button>
              </div>
            ) : mode === '2fa' ? (
              <>
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                  <KeyRound className="h-4 w-4 text-brand-600" />
                  <span>Two-Factor Verification</span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Enter the 6-digit code from your authenticator app or a single-use recovery code.
                </p>
                <input
                  type="text"
                  required
                  value={form.code}
                  onChange={(e) => setForm({ ...form, code: e.target.value })}
                  placeholder="123456 or XXXX-XXXX"
                  className="input-field font-mono text-center tracking-widest"
                />
                <button type="submit" disabled={submitting} className="btn-primary w-full py-2.5">
                  {submitting ? 'Verifying...' : 'Verify & Sign in'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setTempToken('');
                    setError('');
                  }}
                  className="btn-secondary w-full"
                >
                  Back to login
                </button>
              </>
            ) : (
              <>
                {mode === 'register' && (
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Full name
                    </label>
                    <input
                      type="text"
                      required
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      placeholder="Aarav Sharma"
                      className="input-field"
                    />
                  </div>
                )}

                {(mode === 'login' || mode === 'register' || mode === 'forgot') && (
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Email address
                    </label>
                    <input
                      type="email"
                      required
                      value={form.email}
                      onChange={(e) => setForm({ ...form, email: e.target.value })}
                      placeholder="you@example.com"
                      className="input-field"
                    />
                  </div>
                )}

                {mode === 'reset' && (
                  <>
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Reset Token
                      </label>
                      <input
                        type="text"
                        required
                        value={form.token}
                        onChange={(e) => setForm({ ...form, token: e.target.value })}
                        placeholder="Paste single-use reset token"
                        className="input-field font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        2FA / Recovery Code (required if panic-locked)
                      </label>
                      <input
                        type="text"
                        value={form.code}
                        onChange={(e) => setForm({ ...form, code: e.target.value })}
                        placeholder="Optional unless panic-locked"
                        className="input-field font-mono text-xs"
                      />
                    </div>
                  </>
                )}

                {(mode === 'login' || mode === 'register' || mode === 'reset') && (
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                      {mode === 'reset' ? 'New Password' : 'Password'}
                    </label>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={mode === 'login' ? 1 : 10}
                        value={form.password}
                        onChange={(e) => setForm({ ...form, password: e.target.value })}
                        placeholder={
                          mode === 'login'
                            ? 'Enter your password'
                            : 'Min 10 chars with upper, lower, number/symbol'
                        }
                        className="input-field pr-10"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 transition hover:text-slate-700 dark:hover:text-slate-200"
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        aria-pressed={showPassword}
                      >
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>
                )}

                <button type="submit" disabled={submitting} className="btn-primary w-full py-2.5">
                  {submitting
                    ? 'Please wait...'
                    : mode === 'login'
                      ? 'Sign in to JobPilot'
                      : mode === 'register'
                        ? 'Create account'
                        : mode === 'forgot'
                          ? 'Send reset token'
                          : 'Reset password'}
                </button>
              </>
            )}
          </form>

          {mode === 'login' && (
            <div className="mt-4 space-y-3">
              <button
                type="button"
                onClick={handlePasskeySignIn}
                disabled={submitting}
                className="btn-secondary w-full py-2.5"
              >
                <Fingerprint className="h-4 w-4 text-brand-600" />
                <span>Sign in with a Passkey</span>
              </button>

              <div className="text-right">
                <button
                  type="button"
                  onClick={() => {
                    setMode('forgot');
                    setError('');
                    setMessage('');
                  }}
                  className="text-xs font-medium text-brand-600 hover:underline dark:text-brand-400"
                >
                  Forgot password?
                </button>
              </div>
            </div>
          )}

          {(mode === 'forgot' || mode === 'reset' || mode === 'panic_alert') && (
            <div className="mt-3 text-center">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setShowPassword(false);
                  setError('');
                }}
                className="text-xs font-medium text-brand-600 hover:underline dark:text-brand-400"
              >
                Back to sign in
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
