import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Plus,
  Scale,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '../lib/api.js';

function fmtMoney(num, currency = 'INR') {
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: currency || 'INR',
      maximumFractionDigits: 0,
    }).format(num || 0);
  } catch {
    return `${currency} ${Math.round(num || 0).toLocaleString()}`;
  }
}

export function OffersPage() {
  const queryClient = useQueryClient();
  const [msg, setMsg] = useState({ type: '', text: '' });

  const [form, setForm] = useState({
    jobId: '',
    company: '',
    role: '',
    location: '',
    remotePolicy: 'hybrid',
    currency: 'INR',
    status: 'evaluating',
    decisionDeadline: '',
    baseSalary: '',
    signingBonus: '',
    annualBonusTarget: '',
    annualBonusPct: '',
    equityTotal: '',
    equityVestYears: 4,
    equityCliffYears: 1,
    relocationBonus: '',
    benefitsValueAnnual: '',
    taxRateEstimatePct: 0,
    costOfLivingIndex: 100,
    notes: '',
  });

  const [negForm, setNegForm] = useState({
    targetOfferId: '',
    competingOfferIds: [],
    targetAsk: '',
    leverageNotes: '',
  });
  const [negResult, setNegResult] = useState(null);

  const { data: jobsData } = useQuery({
    queryKey: ['jobs', 'for-offers'],
    queryFn: () => api.get('/jobs'),
  });

  const { data: offersData, isLoading } = useQuery({
    queryKey: ['offers'],
    queryFn: () => api.get('/offers'),
  });

  const jobs = jobsData?.jobs || [];
  const offers = offersData?.offers || [];
  const bestByCurrency = offersData?.bestByCurrency || {};
  const hasMixedCurrencies = Boolean(offersData?.hasMixedCurrencies);

  const createOfferMutation = useMutation({
    mutationFn: (payload) => api.post('/offers', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['offers'] });
      setForm((p) => ({
        ...p,
        jobId: '',
        company: '',
        role: '',
        baseSalary: '',
        signingBonus: '',
        annualBonusTarget: '',
        annualBonusPct: '',
        equityTotal: '',
        relocationBonus: '',
        benefitsValueAnnual: '',
        notes: '',
      }));
      setMsg({ type: 'success', text: 'Offer saved encrypted and added to comparison matrix.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const patchStatusMutation = useMutation({
    mutationFn: ({ id, status }) => api.patch(`/offers/${id}`, { status }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['offers'] }),
  });

  const deleteOfferMutation = useMutation({
    mutationFn: (id) => api.delete(`/offers/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['offers'] }),
  });

  const draftNegMutation = useMutation({
    mutationFn: ({ offerId, ...body }) => api.post(`/offers/${offerId}/negotiation-script`, body),
    onSuccess: (res) => {
      setNegResult(res);
      queryClient.invalidateQueries({ queryKey: ['ai', 'spending'] });
      setMsg({ type: 'success', text: 'Counter-offer talking points & email drafted for review.' });
    },
    onError: (err) => setMsg({ type: 'error', text: err.message }),
  });

  const handleSubmitOffer = (e) => {
    e.preventDefault();
    createOfferMutation.mutate({
      jobId: form.jobId || null,
      company: form.company.trim(),
      role: form.role.trim(),
      location: form.location.trim(),
      remotePolicy: form.remotePolicy,
      currency: form.currency.trim().toUpperCase(),
      status: form.status,
      decisionDeadline: form.decisionDeadline || null,
      compensation: {
        baseSalary: Number(form.baseSalary) || 0,
        signingBonus: Number(form.signingBonus) || 0,
        annualBonusTarget: Number(form.annualBonusTarget) || 0,
        annualBonusPct: Number(form.annualBonusPct) || 0,
        equityTotal: Number(form.equityTotal) || 0,
        equityVestYears: Number(form.equityVestYears) || 4,
        equityCliffYears: Number(form.equityCliffYears ?? 1),
        relocationBonus: Number(form.relocationBonus) || 0,
        benefitsValueAnnual: Number(form.benefitsValueAnnual) || 0,
        taxRateEstimatePct: Number(form.taxRateEstimatePct) || 0,
        costOfLivingIndex: Number(form.costOfLivingIndex) || 100,
        notes: form.notes,
      },
    });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-white">
          <Scale className="h-6 w-6 text-brand-600" />
          <span>Salary &amp; Offer Comparison Vault</span>
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Store offer compensation encrypted with your personal DEK, normalize Year-1 vs 4-year total
          comp after vesting cliffs and cost-of-living index, and draft counter-offer emails.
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

      {hasMixedCurrencies && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            Mixed offer currencies detected. Best-in-class badges are calculated per currency so
            USD and INR amounts are not equated directly.
          </span>
        </div>
      )}

      {/* Side-by-Side Matrix */}
      <div className="card overflow-x-auto p-5">
        <h2 className="mb-3 text-base font-semibold text-slate-900 dark:text-white">
          Side-by-Side Total Compensation Comparison ({offers.length})
        </h2>

        {isLoading ? (
          <p className="py-6 text-sm text-slate-500">Loading offers...</p>
        ) : offers.length === 0 ? (
          <p className="py-6 text-sm text-slate-500 dark:text-slate-400">
            No offers saved yet. Add two or more offers below to compare Year-1 cash, vesting equity,
            and cost-of-living adjusted value cleanly.
          </p>
        ) : (
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <th className="py-2 pr-3 font-semibold">Company / Role</th>
                <th className="py-2 pr-3 font-semibold">Base</th>
                <th className="py-2 pr-3 font-semibold">Annual Bonus</th>
                <th className="py-2 pr-3 font-semibold">Equity / Yr</th>
                <th className="py-2 pr-3 font-semibold">Sign-On + Reloc</th>
                <th className="py-2 pr-3 font-semibold">Year-1 Total</th>
                <th className="py-2 pr-3 font-semibold">4-Yr Avg / Yr</th>
                <th className="py-2 pr-3 font-semibold">Est. Net / COL</th>
                <th className="py-2 pr-3 font-semibold">Status</th>
                <th className="py-2 font-semibold" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {offers.map((offer) => {
                const c = offer.computed || {};
                const winners = bestByCurrency[offer.currency] || {};
                const isBest4Yr = winners.highest4YrAvgId === String(offer._id);
                const isBestY1 = winners.highestYear1Id === String(offer._id);

                return (
                  <tr key={offer._id} className="align-top">
                    <td className="py-3 pr-3">
                      <p className="font-semibold text-slate-900 dark:text-white">{offer.company}</p>
                      <p className="text-slate-600 dark:text-slate-300">{offer.role}</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {offer.location || offer.remotePolicy}
                        {offer.decisionDeadline &&
                          ` · Due ${new Date(offer.decisionDeadline).toLocaleDateString()}`}
                      </p>
                    </td>
                    <td className="py-3 pr-3 font-medium">
                      {fmtMoney(c.baseSalary, offer.currency)}
                    </td>
                    <td className="py-3 pr-3">{fmtMoney(c.annualBonusValue, offer.currency)}</td>
                    <td className="py-3 pr-3">
                      {fmtMoney(c.annualEquityAvg, offer.currency)}
                      <span className="block text-[10px] text-slate-500">
                        {c.equityVestYears}yr vest / {c.equityCliffYears}yr cliff
                      </span>
                    </td>
                    <td className="py-3 pr-3">
                      {fmtMoney((c.signingBonus || 0) + (c.relocationBonus || 0), offer.currency)}
                    </td>
                    <td className="py-3 pr-3 font-semibold">
                      {fmtMoney(c.year1TotalComp, offer.currency)}
                      {isBestY1 && (
                        <span className="ml-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                          Top Y1
                        </span>
                      )}
                    </td>
                    <td className="py-3 pr-3 font-bold text-brand-700 dark:text-brand-300">
                      {fmtMoney(c.fourYearAvgAnnualComp, offer.currency)}
                      {isBest4Yr && (
                        <span className="ml-1 rounded bg-brand-100 px-1.5 py-0.5 text-[10px] text-brand-800 dark:bg-brand-500/20 dark:text-brand-200">
                          Best 4Yr
                        </span>
                      )}
                    </td>
                    <td className="py-3 pr-3">
                      <div>Net: {fmtMoney(c.estimatedNetAnnualComp, offer.currency)}</div>
                      <div className="text-[10px] text-slate-500">
                        COL({c.costOfLivingIndex}):{' '}
                        {fmtMoney(c.colAdjustedRecurringComp, offer.currency)}
                      </div>
                    </td>
                    <td className="py-3 pr-3">
                      <select
                        value={offer.status}
                        onChange={(e) =>
                          patchStatusMutation.mutate({ id: offer._id, status: e.target.value })
                        }
                        className="input-field py-1 text-xs"
                      >
                        {['evaluating', 'negotiating', 'accepted', 'declined', 'expired'].map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-3">
                      <button
                        type="button"
                        onClick={() => deleteOfferMutation.mutate(offer._id)}
                        className="rounded p-1 text-slate-400 hover:text-rose-600"
                        aria-label={`Delete offer from ${offer.company}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Add Offer + Negotiation Advisor */}
      <div className="grid gap-6 lg:grid-cols-12">
        <form onSubmit={handleSubmitOffer} className="card space-y-4 p-5 lg:col-span-6">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
            <Plus className="h-4 w-4 text-brand-600" />
            <span>Add Job Offer (AES-256-GCM Encrypted)</span>
          </h2>

          <div className="grid gap-3 sm:grid-cols-2">
            <select
              value={form.jobId}
              onChange={(e) => {
                const job = jobs.find((j) => j._id === e.target.value);
                setForm((p) => ({
                  ...p,
                  jobId: e.target.value,
                  ...(job ? { company: job.company, role: job.title, location: job.location || '' } : {}),
                }));
              }}
              className="input-field sm:col-span-2"
            >
              <option value="">-- Link Tracked Job (optional) --</option>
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
              value={form.company}
              onChange={(e) => setForm((p) => ({ ...p, company: e.target.value }))}
              className="input-field"
            />
            <input
              type="text"
              required
              placeholder="Role *"
              value={form.role}
              onChange={(e) => setForm((p) => ({ ...p, role: e.target.value }))}
              className="input-field"
            />
            <input
              type="text"
              placeholder="Location"
              value={form.location}
              onChange={(e) => setForm((p) => ({ ...p, location: e.target.value }))}
              className="input-field"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={form.currency}
                onChange={(e) => setForm((p) => ({ ...p, currency: e.target.value }))}
                className="input-field"
              >
                {['INR', 'USD', 'EUR', 'GBP', 'CAD', 'SGD'].map((cur) => (
                  <option key={cur} value={cur}>
                    {cur}
                  </option>
                ))}
              </select>
              <select
                value={form.remotePolicy}
                onChange={(e) => setForm((p) => ({ ...p, remotePolicy: e.target.value }))}
                className="input-field"
              >
                {['remote', 'hybrid', 'onsite'].map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Base Salary / Yr
              </span>
              <input
                type="number"
                min={0}
                value={form.baseSalary}
                onChange={(e) => setForm((p) => ({ ...p, baseSalary: e.target.value }))}
                className="input-field"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Signing Bonus
              </span>
              <input
                type="number"
                min={0}
                value={form.signingBonus}
                onChange={(e) => setForm((p) => ({ ...p, signingBonus: e.target.value }))}
                className="input-field"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Annual Bonus (Amount)
              </span>
              <input
                type="number"
                min={0}
                value={form.annualBonusTarget}
                onChange={(e) => setForm((p) => ({ ...p, annualBonusTarget: e.target.value }))}
                className="input-field"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Or Bonus % of Base
              </span>
              <input
                type="number"
                min={0}
                max={200}
                value={form.annualBonusPct}
                onChange={(e) => setForm((p) => ({ ...p, annualBonusPct: e.target.value }))}
                className="input-field"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Total Equity Grant
              </span>
              <input
                type="number"
                min={0}
                value={form.equityTotal}
                onChange={(e) => setForm((p) => ({ ...p, equityTotal: e.target.value }))}
                className="input-field"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Vest Years / Cliff
              </span>
              <div className="grid grid-cols-2 gap-1">
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={form.equityVestYears}
                  onChange={(e) => setForm((p) => ({ ...p, equityVestYears: e.target.value }))}
                  className="input-field"
                  title="Vesting years"
                />
                <input
                  type="number"
                  min={0}
                  max={4}
                  value={form.equityCliffYears}
                  onChange={(e) => setForm((p) => ({ ...p, equityCliffYears: e.target.value }))}
                  className="input-field"
                  title="Cliff years"
                />
              </div>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Relocation Bonus
              </span>
              <input
                type="number"
                min={0}
                value={form.relocationBonus}
                onChange={(e) => setForm((p) => ({ ...p, relocationBonus: e.target.value }))}
                className="input-field"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Est. Tax % / COL Index
              </span>
              <div className="grid grid-cols-2 gap-1">
                <input
                  type="number"
                  min={0}
                  max={70}
                  value={form.taxRateEstimatePct}
                  onChange={(e) => setForm((p) => ({ ...p, taxRateEstimatePct: e.target.value }))}
                  className="input-field"
                  title="Effective tax rate %"
                />
                <input
                  type="number"
                  min={20}
                  max={400}
                  value={form.costOfLivingIndex}
                  onChange={(e) => setForm((p) => ({ ...p, costOfLivingIndex: e.target.value }))}
                  className="input-field"
                  title="Cost of Living index (100 = baseline)"
                />
              </div>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Decision Deadline
              </span>
              <input
                type="date"
                value={form.decisionDeadline}
                onChange={(e) => setForm((p) => ({ ...p, decisionDeadline: e.target.value }))}
                className="input-field"
              />
            </label>
          </div>

          <textarea
            rows={2}
            placeholder="Benefits, WFH stipend, on-call notes..."
            value={form.notes}
            onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))}
            className="input-field"
          />

          <button
            type="submit"
            disabled={createOfferMutation.isPending}
            className="btn-primary w-full"
          >
            {createOfferMutation.isPending ? 'Encrypting & Saving...' : 'Save Offer'}
          </button>
        </form>

        {/* Counter-Offer Script Helper */}
        <div className="card space-y-4 p-5 lg:col-span-6">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
            <Sparkles className="h-4 w-4 text-brand-600" />
            <span>Negotiation &amp; Counter-Offer Script Draft</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Generate polite talking points and an editable counter-offer email backed strictly by
            your saved numbers (never auto-sent).
          </p>

          <select
            value={negForm.targetOfferId}
            onChange={(e) => setNegForm((p) => ({ ...p, targetOfferId: e.target.value }))}
            className="input-field"
          >
            <option value="">-- Select Offer to Negotiate --</option>
            {offers.map((o) => (
              <option key={o._id} value={o._id}>
                {o.company} — {o.role} ({fmtMoney(o.computed?.fourYearAvgAnnualComp, o.currency)}/yr)
              </option>
            ))}
          </select>

          {offers.length > 1 && (
            <div className="space-y-1">
              <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Optional Competing Offers to Reference
              </p>
              <div className="flex flex-wrap gap-2">
                {offers
                  .filter((o) => o._id !== negForm.targetOfferId)
                  .map((o) => {
                    const checked = negForm.competingOfferIds.includes(o._id);
                    return (
                      <label
                        key={o._id}
                        className="flex items-center gap-1.5 rounded border border-slate-200 px-2.5 py-1 text-xs dark:border-slate-800"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setNegForm((p) => ({
                              ...p,
                              competingOfferIds: e.target.checked
                                ? [...p.competingOfferIds, o._id]
                                : p.competingOfferIds.filter((id) => id !== o._id),
                            }))
                          }
                        />
                        <span>{o.company}</span>
                      </label>
                    );
                  })}
              </div>
            </div>
          )}

          <input
            type="text"
            placeholder="Desired ask (e.g. +10% base or extra signing bonus)"
            value={negForm.targetAsk}
            onChange={(e) => setNegForm((p) => ({ ...p, targetAsk: e.target.value }))}
            className="input-field"
          />

          <textarea
            rows={2}
            placeholder="Leverage / rationale notes (scope, domain expertise, timeline)"
            value={negForm.leverageNotes}
            onChange={(e) => setNegForm((p) => ({ ...p, leverageNotes: e.target.value }))}
            className="input-field"
          />

          <button
            type="button"
            disabled={!negForm.targetOfferId || draftNegMutation.isPending}
            onClick={() =>
              draftNegMutation.mutate({
                offerId: negForm.targetOfferId,
                competingOfferIds: negForm.competingOfferIds,
                targetAsk: negForm.targetAsk,
                leverageNotes: negForm.leverageNotes,
              })
            }
            className="btn-primary w-full"
          >
            {draftNegMutation.isPending ? 'Drafting...' : 'Draft Counter-Offer Script'}
          </button>

          {negResult && (
            <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950">
              {negResult.talkingPoints?.length > 0 && (
                <div>
                  <p className="font-semibold text-slate-900 dark:text-white">Talking Points:</p>
                  <ul className="list-disc space-y-1 pl-4 text-slate-700 dark:text-slate-300">
                    {negResult.talkingPoints.map((pt, i) => (
                      <li key={i}>{pt}</li>
                    ))}
                  </ul>
                </div>
              )}
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    Subject: {negResult.emailSubject}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      navigator.clipboard?.writeText(
                        `Subject: ${negResult.emailSubject}\n\n${negResult.emailBody}`
                      )
                    }
                    className="btn-secondary px-2 py-0.5 text-[11px]"
                  >
                    <Copy className="h-3 w-3" />
                    <span>Copy</span>
                  </button>
                </div>
                <pre className="whitespace-pre-wrap font-sans text-slate-700 dark:text-slate-300">
                  {negResult.emailBody}
                </pre>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
