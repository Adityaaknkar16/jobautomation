import { compareResumeToJd } from './resumeTailor.js';

/**
 * Extract minimum years of experience mentioned in a JD (e.g. "3+ years", "2-5 yrs").
 */
export function extractYearsRequired(jdText = '') {
  const text = String(jdText || '');
  const rangeMatch = text.match(/(\d{1,2})\s*(?:-|to)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/i);
  if (rangeMatch) {
    return { minYears: Number(rangeMatch[1]), maxYears: Number(rangeMatch[2]) };
  }
  const singleMatch = text.match(/(?:minimum|at\s+least|min\.?)?\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:experience|exp)?/i);
  if (singleMatch) {
    return { minYears: Number(singleMatch[1]), maxYears: null };
  }
  return null;
}

/**
 * Extract annual salary estimate from text (normalizes LPA / Lakhs to INR annual, or raw USD/annual).
 */
export function extractAnnualSalaryNumber(salaryText = '') {
  const raw = String(salaryText || '');
  if (!raw.trim()) return null;

  const lpaMatch = raw.match(/(\d+(?:\.\d+)?)\s*(?:-\s*(\d+(?:\.\d+)?))?\s*(?:LPA|lakhs?\s*(?:per\s*annum|p\.a\.)?)/i);
  if (lpaMatch) {
    const high = lpaMatch[2] ? Number(lpaMatch[2]) : Number(lpaMatch[1]);
    return Math.round(high * 100_000);
  }

  const kMatch = raw.match(/(?:\$|USD|INR|Rs\.?|₹)?\s*(\d{2,4})\s*k\b/i);
  if (kMatch) {
    return Number(kMatch[1]) * 1000;
  }

  const numMatches = raw.replace(/,/g, '').match(/\b\d{6,9}\b/g);
  if (numMatches && numMatches.length > 0) {
    return Math.max(...numMatches.map(Number));
  }
  return null;
}

/**
 * Deterministic, explainable "Should I apply?" verdict engine.
 * Returns Yes, Maybe, or No plus the top 3 most impactful reasons.
 */
export function evaluateShouldIApply({
  job = {},
  profile = {},
  masterResumeText = '',
  dealbreakers = {},
  qualityFlags = [],
  now = new Date(),
}) {
  const reasons = [];
  const companyLower = String(job.company || '').toLowerCase();
  const combinedJd = `${job.title || ''} ${job.jdText || ''}`.toLowerCase();

  // 1. Hard dealbreaker checks
  const excludedCompanies = (dealbreakers.excludedCompanies || []).map((c) => c.toLowerCase()).filter(Boolean);
  if (excludedCompanies.some((c) => companyLower.includes(c))) {
    return {
      verdict: 'No',
      score: 0,
      topReasons: [
        `Company "${job.company}" matches your excluded companies list.`,
        'Blocked by saved dealbreaker rule.',
        'Override manually only if you update your dealbreakers.',
      ],
      checks: { dealbreakerBlocked: true },
    };
  }

  const excludedKeywords = (dealbreakers.excludedKeywords || []).map((k) => k.toLowerCase()).filter(Boolean);
  const hitExcluded = excludedKeywords.filter((kw) => combinedJd.includes(kw));
  if (hitExcluded.length > 0) {
    return {
      verdict: 'No',
      score: 10,
      topReasons: [
        `JD contains excluded dealbreaker keyword(s): ${hitExcluded.join(', ')}.`,
        'Blocked by saved keyword dealbreaker rule.',
        'Review job text before deciding whether to make an exception.',
      ],
      checks: { dealbreakerBlocked: true, hitExcluded },
    };
  }

  const weights = {
    skills: dealbreakers.weights?.skills ?? 40,
    experience: dealbreakers.weights?.experience ?? 20,
    salary: dealbreakers.weights?.salary ?? 15,
    location: dealbreakers.weights?.location ?? 15,
    quality: dealbreakers.weights?.quality ?? 10,
  };
  const totalWeight = Math.max(1, Object.values(weights).reduce((s, n) => s + n, 0));

  // 2. Skills match
  const effectiveResume = [masterResumeText || '', ...(profile.skills || [])]
    .filter(Boolean)
    .join('\n');
  const cmp = compareResumeToJd({
    resumeText: effectiveResume,
    profileSkills: profile.skills || [],
    jdText: job.jdText || '',
  });
  const skillsScore = job.matchScore ?? cmp.matchScore;
  if (skillsScore >= 70) {
    reasons.push({
      impact: 95,
      text: `Strong skill alignment (${skillsScore}% keyword match).`,
    });
  } else if (skillsScore >= 45) {
    reasons.push({
      impact: 70,
      text: `Moderate skill alignment (${skillsScore}% match; ${cmp.missingKeywords.length} JD gaps).`,
    });
  } else {
    reasons.push({
      impact: 90,
      text: `Low skill alignment (${skillsScore}% match against JD keywords).`,
    });
  }

  // 3. Experience check
  const reqExp = extractYearsRequired(job.jdText || '');
  const userExp = Number(profile.totalExperience ?? 0);
  const maxGap = Number(dealbreakers.maxExperienceGapYears ?? 2);
  const isFresherProfile = Boolean(profile.isFresher);
  const entryLevelMention =
    /\b(fresher|entry[\s-]?level|new\s+grad|graduate|junior|jr\.?|intern(?:ship)?|trainee|associate|sde[\s-]?1|sde[\s-]?i)\b/i.test(
      combinedJd
    );
  const seniorTitleMention =
    /\b(senior|sr\.?|staff|principal|lead|architect|director|vp|vice\s+president|manager|head\s+of)\b/i.test(
      String(job.title || '')
    );

  let expScore = 80;
  if (reqExp) {
    const gap = reqExp.minYears - userExp;
    if (gap <= 0 || (isFresherProfile && entryLevelMention && reqExp.minYears <= 2)) {
      expScore = 100;
      reasons.push({
        impact: 75,
        text: `Meets experience requirement (${reqExp.minYears}+ yrs required vs ${userExp} yrs yours).`,
      });
    } else if (gap <= maxGap) {
      expScore = 65;
      reasons.push({
        impact: 60,
        text: `Slight experience stretch (${reqExp.minYears}+ yrs required vs ${userExp} yrs yours).`,
      });
    } else {
      expScore = 15;
      reasons.push({
        impact: 92,
        text: `Experience gap exceeds threshold (${reqExp.minYears}+ yrs required vs ${userExp} yrs yours).`,
      });
    }
  } else if (isFresherProfile && entryLevelMention) {
    expScore = 100;
    reasons.push({
      impact: 75,
      text: 'Entry-level / fresher-friendly role aligned with your Fresher profile.',
    });
  } else if (isFresherProfile && seniorTitleMention) {
    expScore = 25;
    reasons.push({
      impact: 85,
      text: 'Title indicates Senior/Lead level while Fresher Mode is active.',
    });
  }

  // 4. Salary check
  let salaryScore = 70;
  const listedSalary = extractAnnualSalaryNumber(job.salaryRangeText || job.jdText || '');
  const minWanted = Number(dealbreakers.minSalaryAnnual || 0) || extractAnnualSalaryNumber(profile.expectedCTC || '') || 0;
  if (listedSalary && minWanted) {
    if (listedSalary >= minWanted) {
      salaryScore = 100;
      reasons.push({
        impact: 72,
        text: `Listed compensation meets your target minimum.`,
      });
    } else {
      salaryScore = 20;
      reasons.push({
        impact: 88,
        text: `Listed compensation appears below your target salary threshold.`,
      });
    }
  } else if (!listedSalary) {
    salaryScore = 60;
    reasons.push({
      impact: 40,
      text: `Compensation not disclosed in the posting.`,
    });
  }

  // 5. Location check
  let locationScore = 80;
  const locLower = String(job.location || '').toLowerCase();
  const isRemote = /\bremote\b/i.test(`${locLower} ${job.title || ''}`);
  const allowedLocs = (dealbreakers.allowedLocations || []).map((l) => l.toLowerCase()).filter(Boolean);
  const homeCountryLower = String(profile.country || '').trim().toLowerCase();
  const homeCityLower = String(profile.city || '').trim().toLowerCase();
  if (isRemote) {
    locationScore = 100;
    reasons.push({ impact: 65, text: 'Remote-friendly role.' });
  } else if (allowedLocs.length > 0 && locLower) {
    const matchesAllowed = allowedLocs.some((l) => locLower.includes(l));
    if (matchesAllowed) {
      locationScore = 100;
      reasons.push({ impact: 65, text: `Location matches allowed cities (${job.location}).` });
    } else if (profile.willingToRelocate) {
      locationScore = 70;
      reasons.push({
        impact: 55,
        text: `Location (${job.location}) is outside preferred list, though relocation is enabled.`,
      });
    } else {
      locationScore = 15;
      reasons.push({
        impact: 89,
        text: `Location (${job.location}) is outside your allowed locations and relocation is off.`,
      });
    }
  } else if (locLower) {
    if (
      (homeCountryLower && locLower.includes(homeCountryLower)) ||
      (homeCityLower && locLower.includes(homeCityLower))
    ) {
      locationScore = 100;
      reasons.push({ impact: 65, text: `Matches your preferred WFO / local country (${job.location}).` });
    } else if (profile.willingToRelocate) {
      locationScore = 85;
      reasons.push({
        impact: 55,
        text: `International / onsite location (${job.location}); Open to Relocate is enabled.`,
      });
    }
  }

  // 6. Posting age & quality flags
  let qualityScore = 90;
  let ageDays = null;
  if (job.postedDate) {
    ageDays = Math.floor((new Date(now).getTime() - new Date(job.postedDate).getTime()) / 86400000);
    if (ageDays > 60) {
      qualityScore -= 50;
      reasons.push({
        impact: 86,
        text: `Posting is ${ageDays} days old (>60 days — higher risk of stale/filled role).`,
      });
    }
  }
  if (qualityFlags.length > 0) {
    qualityScore = Math.max(0, qualityScore - qualityFlags.length * 25);
    reasons.push({
      impact: 84,
      text: `Quality flag(s): ${qualityFlags.map((f) => f.reason || f).slice(0, 2).join('; ')}`,
    });
  }

  const weighted =
    (skillsScore * weights.skills +
      expScore * weights.experience +
      salaryScore * weights.salary +
      locationScore * weights.location +
      qualityScore * weights.quality) /
    totalWeight;

  const finalScore = Math.round(weighted);
  let verdict = 'Maybe';
  if (finalScore >= 72 && expScore >= 50 && locationScore >= 40) {
    verdict = 'Yes';
  } else if (finalScore < 48 || (expScore <= 20 && locationScore <= 20)) {
    verdict = 'No';
  }

  reasons.sort((a, b) => b.impact - a.impact);
  const topReasons = reasons.slice(0, 3).map((r) => r.text);

  return {
    verdict,
    score: finalScore,
    topReasons,
    checks: {
      skillsScore,
      expScore,
      salaryScore,
      locationScore,
      qualityScore,
      ageDays,
      requiredYears: reqExp?.minYears ?? null,
    },
  };
}
