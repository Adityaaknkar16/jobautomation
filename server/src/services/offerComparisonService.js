import { callAiCompletion } from './aiProvider.js';

function cleanMoney(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

/**
 * Deterministically normalize compensation components across base, bonuses, equity vesting,
 * signing/relocation one-offs, benefits, tax estimate, and Cost-of-Living index.
 */
export function normalizeOfferCompensation(compensation = {}) {
  const baseSalary = cleanMoney(compensation.baseSalary);
  const signingBonus = cleanMoney(compensation.signingBonus);
  const annualBonusTarget = cleanMoney(compensation.annualBonusTarget);
  const annualBonusPct = Math.min(200, cleanMoney(compensation.annualBonusPct));
  const equityTotal = cleanMoney(compensation.equityTotal);
  const equityVestYears = Math.max(1, Math.min(10, Number(compensation.equityVestYears) || 4));
  const equityCliffYears = Math.max(0, Math.min(4, Number(compensation.equityCliffYears ?? 1)));
  const relocationBonus = cleanMoney(compensation.relocationBonus);
  const benefitsValueAnnual = cleanMoney(compensation.benefitsValueAnnual);
  const taxRateEstimatePct = Math.min(70, cleanMoney(compensation.taxRateEstimatePct));
  const costOfLivingIndex =
    Number(compensation.costOfLivingIndex) > 0 ? Number(compensation.costOfLivingIndex) : 100;

  const annualBonusValue =
    annualBonusTarget > 0 ? annualBonusTarget : Math.round(baseSalary * (annualBonusPct / 100));

  const annualEquityAvg = equityTotal > 0 ? Math.round(equityTotal / equityVestYears) : 0;
  const year1Equity = equityCliffYears > 1 ? 0 : annualEquityAvg;

  const recurringAnnualComp = Math.round(
    baseSalary + annualBonusValue + annualEquityAvg + benefitsValueAnnual
  );
  const year1TotalComp = Math.round(
    baseSalary + annualBonusValue + year1Equity + signingBonus + relocationBonus + benefitsValueAnnual
  );

  // 4-year total cumulative compensation (caps equity recognized within first 4 years)
  const vestedWithin4YearsRatio = Math.min(1, 4 / equityVestYears);
  const fourYearEquity = Math.round(equityTotal * vestedWithin4YearsRatio);
  const fourYearTotalComp = Math.round(
    (baseSalary + annualBonusValue + benefitsValueAnnual) * 4 +
      fourYearEquity +
      signingBonus +
      relocationBonus
  );
  const fourYearAvgAnnualComp = Math.round(fourYearTotalComp / 4);

  const estimatedNetAnnualComp =
    taxRateEstimatePct > 0
      ? Math.round(recurringAnnualComp * (1 - taxRateEstimatePct / 100))
      : recurringAnnualComp;

  const colAdjustedRecurringComp = Math.round(recurringAnnualComp * (100 / costOfLivingIndex));

  return {
    baseSalary,
    signingBonus,
    annualBonusValue,
    annualBonusPct,
    equityTotal,
    equityVestYears,
    equityCliffYears,
    annualEquityAvg,
    year1Equity,
    relocationBonus,
    benefitsValueAnnual,
    taxRateEstimatePct,
    costOfLivingIndex,
    year1TotalComp,
    recurringAnnualComp,
    fourYearTotalComp,
    fourYearAvgAnnualComp,
    estimatedNetAnnualComp,
    colAdjustedRecurringComp,
  };
}

/**
 * Enrich decrypted Offer documents with normalized total compensation metrics and side-by-side winners.
 */
export function compareOffersNormalized(decryptedOffers = []) {
  const enriched = decryptedOffers.map((offer) => ({
    ...offer,
    computed: normalizeOfferCompensation(offer.compensation || {}),
  }));

  const currencies = Array.from(new Set(enriched.map((o) => (o.currency || 'INR').toUpperCase())));
  const hasMixedCurrencies = currencies.length > 1;

  // Group top rankings cleanly per currency so mixed currencies aren't naively equated
  const bestByCurrency = {};
  for (const cur of currencies) {
    const subset = enriched.filter((o) => (o.currency || 'INR').toUpperCase() === cur);
    const by4Yr = [...subset].sort(
      (a, b) => b.computed.fourYearAvgAnnualComp - a.computed.fourYearAvgAnnualComp
    );
    const byYear1 = [...subset].sort(
      (a, b) => b.computed.year1TotalComp - a.computed.year1TotalComp
    );
    const byBase = [...subset].sort((a, b) => b.computed.baseSalary - a.computed.baseSalary);
    const byCol = [...subset].sort(
      (a, b) => b.computed.colAdjustedRecurringComp - a.computed.colAdjustedRecurringComp
    );

    bestByCurrency[cur] = {
      highest4YrAvgId: by4Yr[0]?._id ? String(by4Yr[0]._id) : null,
      highestYear1Id: byYear1[0]?._id ? String(byYear1[0]._id) : null,
      highestBaseId: byBase[0]?._id ? String(byBase[0]._id) : null,
      highestColAdjustedId: byCol[0]?._id ? String(byCol[0]._id) : null,
    };
  }

  enriched.sort((a, b) => b.computed.fourYearAvgAnnualComp - a.computed.fourYearAvgAnnualComp);

  return {
    offers: enriched,
    currencies,
    hasMixedCurrencies,
    bestByCurrency,
  };
}

/**
 * Draft polite negotiation talking points & email script for human review (never auto-sends).
 */
export async function draftOfferNegotiationWithAI({
  userId,
  userDek,
  privacyMode = true,
  profile = {},
  targetOffer,
  competingOffers = [],
  targetAsk = '',
  leverageNotes = '',
  provider = '',
  model = '',
  fetchImpl,
}) {
  const norm = normalizeOfferCompensation(targetOffer.compensation || {});
  const competitorsBlock =
    competingOffers.length > 0
      ? competingOffers
          .map((o) => {
            const c = normalizeOfferCompensation(o.compensation || {});
            return `- ${o.company} (${o.role}): ${o.currency} Base ${c.baseSalary}, Year-1 ${c.year1TotalComp}, 4Yr Avg ${c.fourYearAvgAnnualComp}`;
          })
          .join('\n')
      : 'None referenced';

  const systemPrompt = `You are a collaborative career negotiation advisor drafting talking points and a polite counter-offer email for human review.
STRICT RULES:
1. Maintain appreciative, collaborative, non-ultimatum phrasing.
2. NEVER invent competing offers, numbers, or facts not explicitly supplied.
3. Return valid JSON ONLY with keys:
   - "talkingPoints": string[] (3-5 clear negotiation anchors)
   - "emailSubject": string
   - "emailBody": string (editable counter-offer email draft)`;

  const userPrompt = `Target Offer:
Company: ${targetOffer.company}
Role: ${targetOffer.role}
Currency: ${targetOffer.currency}
Current Base: ${norm.baseSalary}, Annual Bonus: ${norm.annualBonusValue}, Equity Avg/yr: ${norm.annualEquityAvg}, Signing: ${norm.signingBonus}, Year-1 Total: ${norm.year1TotalComp}
Desired Target / Ask: ${targetAsk || 'Modest base and/or signing bonus uplift'}
Candidate Leverage / Rationale: ${leverageNotes || 'Market alignment and immediate domain ramp-up'}
Other Active Offers for Context:
${competitorsBlock}`;

  const aiRes = await callAiCompletion({
    userId,
    userDek,
    privacyMode,
    profile,
    feature: 'email',
    systemPrompt,
    userPrompt,
    provider,
    model,
    expectJson: true,
    temperature: 0.35,
    fetchImpl,
  });

  const j = aiRes.json || {};
  return {
    talkingPoints: Array.isArray(j.talkingPoints) ? j.talkingPoints.map(String) : [],
    emailSubject: String(j.emailSubject || `${targetOffer.role} Offer — Follow-up & Questions`).trim(),
    emailBody: String(j.emailBody || '').trim(),
    provider: aiRes.provider,
    model: aiRes.model,
    usage: aiRes.usage,
    privacyModeApplied: aiRes.privacyModeApplied,
  };
}
