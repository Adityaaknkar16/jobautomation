import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Mail,
  Plus,
  Search,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react';
import { api } from '../lib/api.js';

const RELATIONSHIPS = ['recruiter', 'hiring_manager', 'referral', 'peer', 'alumni', 'founder', 'other'];
const REFERRAL_STATUSES = ['none', 'identified', 'requested', 'agreed', 'referred', 'declined'];
const OUTREACH_STATUSES = ['not_contacted', 'drafted', 'sent', 'replied', 'meeting_booked', 'cold'];

function isSafeHttpUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function NetworkingPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [msg, setMsg] = useState({ type: '', text: '' });

  const [searchQ, setSearchQ] = useState('');
  const [relationshipFilter, setRelationshipFilter] = useState('');
  const [dueOnly, setDueOnly] = useState(false);

  const [form, setForm] = useState({
    name: '',
    company: '',
    role: '',
    relationship: 'referral',
    referralStatus: 'identified',
    outreachStatus: 'not_contacted',
    email: '',
    phone: '',
    linkedinUrl: '',
    followUpIntervalDays: 7,
    nextFollowUpAt: '',
    linkedJobId: '',
    notes: '',
  });

  const { data: jobsData } = useQuery({
    queryKey: ['jobs', 'for-contacts'],
    queryFn: () => api.get('/jobs'),
  });

  const { data: contactsData, isLoading } = useQuery({
    queryKey: ['contacts', searchQ, relationshipFilter, dueOnly],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (searchQ.trim()) qs.set('q', searchQ.trim());
      if (relationshipFilter) qs.set('relationship', relationshipFilter);
      if (dueOnly) qs.set('dueOnly', 'true');
      return api.get(`/contacts?${qs.toString()}`);
    },
  });

  const jobs = jobsData?.jobs || [];
  const contacts = contactsData?.contacts || [];
  const summary = contactsData?.followUpSummary || {
    overdueContactsCount: 0,
    dueTodayContactsCount: 0,
    dueJobsCount: 0,
    dueJobs: [],
  };

  const createMutation = useMutation({
    mutationFn: (payload) => api.post('/contacts', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      setForm({
        name: '',
        company: '',
        role: '',
        relationship: 'referral',
        referralStatus: 'identified',
        outreachStatus: 'not_contacted',
        email: '',
        phone: '',
        linkedinUrl: '',
        followUpIntervalDays: 7,
        nextFollowUpAt: '',
        linkedJobId: '',
        notes: '',
      });
      setMsg({ type: 'success', text: 'Encrypted contact added to your Networking CRM.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const patchMutation = useMutation({
    mutationFn: ({ id, ...body }) => api.patch(`/contacts/${id}`, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['contacts'] }),
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const markContactedMutation = useMutation({
    mutationFn: ({ id, outreachStatus }) =>
      api.post(`/contacts/${id}/mark-contacted`, { outreachStatus }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      setMsg({
        type: 'success',
        text: 'Marked contacted and scheduled next follow-up date automatically.',
      });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => api.delete(`/contacts/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['contacts'] }),
  });

  const handleCreate = (e) => {
    e.preventDefault();
    createMutation.mutate({
      name: form.name.trim(),
      company: form.company.trim(),
      role: form.role.trim(),
      relationship: form.relationship,
      referralStatus: form.referralStatus,
      outreachStatus: form.outreachStatus,
      email: form.email.trim(),
      phone: form.phone.trim(),
      linkedinUrl: form.linkedinUrl.trim(),
      followUpIntervalDays: Number(form.followUpIntervalDays) || 7,
      nextFollowUpAt: form.nextFollowUpAt || null,
      linkedJobIds: form.linkedJobId ? [form.linkedJobId] : [],
      notes: form.notes,
    });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-white">
          <Users className="h-6 w-6 text-brand-600" />
          <span>Networking, Referrals &amp; Follow-Up Cadence</span>
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Track recruiters, hiring managers, and referral contacts (names, emails, phones, and
          notes are AES-256-GCM encrypted) alongside automated follow-up reminders.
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

      {/* Follow-Up Cadence Summary */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="card p-4">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Overdue Contact Follow-Ups
          </p>
          <p className="mt-1 text-2xl font-bold text-rose-600 dark:text-rose-400">
            {summary.overdueContactsCount}
          </p>
        </div>
        <div className="card p-4">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Contacts Due Today
          </p>
          <p className="mt-1 text-2xl font-bold text-amber-600 dark:text-amber-400">
            {summary.dueTodayContactsCount}
          </p>
        </div>
        <div className="card p-4">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Tracked Jobs Due for Follow-Up
          </p>
          <p className="mt-1 text-2xl font-bold text-brand-600 dark:text-brand-400">
            {summary.dueJobsCount}
          </p>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Add Contact Form */}
        <form onSubmit={handleCreate} className="card space-y-3 p-5 lg:col-span-5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
            <Plus className="h-4 w-4 text-brand-600" />
            <span>Add Contact</span>
          </h2>

          <div className="grid grid-cols-2 gap-3">
            <input
              type="text"
              required
              placeholder="Full Name *"
              value={form.name}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
              className="input-field"
            />
            <input
              type="text"
              required
              placeholder="Company *"
              value={form.company}
              onChange={(e) => setForm((p) => ({ ...p, company: e.target.value }))}
              className="input-field"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <input
              type="text"
              placeholder="Title / Role"
              value={form.role}
              onChange={(e) => setForm((p) => ({ ...p, role: e.target.value }))}
              className="input-field"
            />
            <select
              value={form.relationship}
              onChange={(e) => setForm((p) => ({ ...p, relationship: e.target.value }))}
              className="input-field"
            >
              {RELATIONSHIPS.map((r) => (
                <option key={r} value={r}>
                  {r.replace('_', ' ')}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Referral Status
              </span>
              <select
                value={form.referralStatus}
                onChange={(e) => setForm((p) => ({ ...p, referralStatus: e.target.value }))}
                className="input-field"
              >
                {REFERRAL_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Follow-Up Cadence (days)
              </span>
              <input
                type="number"
                min={1}
                max={90}
                value={form.followUpIntervalDays}
                onChange={(e) =>
                  setForm((p) => ({ ...p, followUpIntervalDays: e.target.value }))
                }
                className="input-field"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <input
              type="email"
              placeholder="Email (encrypted)"
              value={form.email}
              onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
              className="input-field"
            />
            <input
              type="text"
              placeholder="Phone (encrypted)"
              value={form.phone}
              onChange={(e) => setForm((p) => ({ ...p, phone: e.target.value }))}
              className="input-field"
            />
          </div>

          <input
            type="url"
            placeholder="LinkedIn URL (https://...)"
            value={form.linkedinUrl}
            onChange={(e) => setForm((p) => ({ ...p, linkedinUrl: e.target.value }))}
            className="input-field"
          />

          <div className="grid grid-cols-2 gap-3">
            <select
              value={form.linkedJobId}
              onChange={(e) => setForm((p) => ({ ...p, linkedJobId: e.target.value }))}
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
              type="date"
              value={form.nextFollowUpAt}
              onChange={(e) => setForm((p) => ({ ...p, nextFollowUpAt: e.target.value }))}
              className="input-field"
              title="Initial next follow-up date"
            />
          </div>

          <textarea
            rows={2}
            placeholder="Shared context, alumni link, referral notes (encrypted)..."
            value={form.notes}
            onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))}
            className="input-field"
          />

          <button
            type="submit"
            disabled={createMutation.isPending}
            className="btn-primary w-full"
          >
            {createMutation.isPending ? 'Saving...' : 'Save Contact'}
          </button>
        </form>

        {/* Contact Directory + Filter */}
        <div className="space-y-4 lg:col-span-7">
          <div className="card flex flex-wrap items-center gap-3 p-4">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="Search contacts..."
                className="input-field pl-8 text-xs"
              />
            </div>

            <select
              value={relationshipFilter}
              onChange={(e) => setRelationshipFilter(e.target.value)}
              className="input-field w-40 text-xs"
            >
              <option value="">All relationships</option>
              {RELATIONSHIPS.map((r) => (
                <option key={r} value={r}>
                  {r.replace('_', ' ')}
                </option>
              ))}
            </select>

            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={dueOnly}
                onChange={(e) => setDueOnly(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
              />
              <span>Due / Overdue Only</span>
            </label>
          </div>

          {isLoading ? (
            <div className="card p-6 text-sm text-slate-500">Loading contacts...</div>
          ) : contacts.length === 0 ? (
            <div className="card p-6 text-sm text-slate-500 dark:text-slate-400">
              No contacts match this view yet. Add recruiters, hiring managers, or warm referrals on
              the left.
            </div>
          ) : (
            <div className="space-y-3">
              {contacts.map((c) => {
                const isOverdue =
                  c.nextFollowUpAt && new Date(c.nextFollowUpAt).getTime() < Date.now();
                const safeLi = isSafeHttpUrl(c.linkedinUrl);

                return (
                  <div key={c._id} className="card space-y-2.5 p-4 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900 dark:text-white">
                            {c.name}
                          </span>
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-medium uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            {c.relationship.replace('_', ' ')}
                          </span>
                          {safeLi && (
                            <a
                              href={c.linkedinUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-0.5 text-brand-600 hover:underline dark:text-brand-400"
                            >
                              <span>LinkedIn</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                        <p className="text-slate-600 dark:text-slate-300">
                          {c.role ? `${c.role} at ` : ''}
                          <strong>{c.company}</strong>
                          {c.email ? ` • ${c.email}` : ''}
                          {c.phone ? ` • ${c.phone}` : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        {c.nextFollowUpAt && (
                          <span
                            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium ${
                              isOverdue
                                ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                                : 'bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300'
                            }`}
                          >
                            <CalendarClock className="h-3 w-3" />
                            <span>
                              Follow up {new Date(c.nextFollowUpAt).toLocaleDateString()}
                            </span>
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => deleteMutation.mutate(c._id)}
                          className="rounded p-1 text-slate-400 hover:text-rose-600"
                          aria-label={`Delete ${c.name}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {c.notes && (
                      <p className="whitespace-pre-wrap rounded bg-slate-50 p-2 text-slate-600 dark:bg-slate-950 dark:text-slate-300">
                        {c.notes}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 dark:border-slate-800">
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={c.outreachStatus}
                          onChange={(e) =>
                            patchMutation.mutate({ id: c._id, outreachStatus: e.target.value })
                          }
                          className="input-field w-36 py-1 text-xs"
                          title="Outreach status"
                        >
                          {OUTREACH_STATUSES.map((s) => (
                            <option key={s} value={s}>
                              {s.replace('_', ' ')}
                            </option>
                          ))}
                        </select>

                        <select
                          value={c.referralStatus}
                          onChange={(e) =>
                            patchMutation.mutate({ id: c._id, referralStatus: e.target.value })
                          }
                          className="input-field w-32 py-1 text-xs"
                          title="Referral status"
                        >
                          {REFERRAL_STATUSES.map((s) => (
                            <option key={s} value={s}>
                              Ref: {s}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            markContactedMutation.mutate({ id: c._id, outreachStatus: 'sent' })
                          }
                          className="btn-primary px-2.5 py-1 text-xs"
                        >
                          <UserCheck className="h-3.5 w-3.5" />
                          <span>Mark Contacted (+{c.followUpIntervalDays}d)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => navigate('/outreach')}
                          className="btn-secondary px-2.5 py-1 text-xs"
                        >
                          <Mail className="h-3.5 w-3.5" />
                          <span>Draft Email</span>
                        </button>
                      </div>
                    </div>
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
