import { callAiCompletion } from './aiProvider.js';

const TECH_TERMS = [
  'javascript',
  'typescript',
  'node.js',
  'react',
  'next.js',
  'python',
  'go',
  'java',
  'mongodb',
  'postgresql',
  'redis',
  'kafka',
  'kubernetes',
  'docker',
  'aws',
  'gcp',
  'graphql',
  'microservices',
  'ci/cd',
];

function extractStackMentions(text = '') {
  const lower = String(text || '').toLowerCase();
  return TECH_TERMS.filter((term) => lower.includes(term));
}

/**
 * Deterministic baseline Company Research Card (zero AI calls/cost).
 */
export function buildBaselineCompanyCard({
  company = '',
  role = '',
  jdText = '',
  notes = '',
}) {
  const stack = extractStackMentions(`${jdText}\n${notes}`);
  const isRemote = /\bremote\b/i.test(jdText);
  const isStartup = /\b(seed|series\s+[ab]|early[- ]stage|fast[- ]paced|0\s+to\s+1)\b/i.test(
    `${jdText}\n${notes}`
  );

  return {
    overview: `${company || 'Company'} hiring for ${role || 'Engineering Role'}${isRemote ? ' (Remote-friendly signals detected)' : ''}${isStartup ? ' — early/growth-stage pace' : ''}.`,
    productAndMarket:
      notes?.trim() ||
      'Review the job description responsibilities and official engineering blog to anchor your domain pitch.',
    engineeringCulture:
      stack.length > 0
        ? `Primary technical signals mentioned: ${stack.join(', ')}.`
        : 'Confirm ownership boundaries, code review standards, and testing cadence with the team.',
    likelyPainPoints: [
      stack.includes('kubernetes') || stack.includes('microservices')
        ? 'Service reliability, deployment velocity, and cross-service observability'
        : 'Shipping dependable product features while paying down core technical debt',
      'Cross-functional alignment between product scope and engineering estimates',
    ],
    interviewFocusAreas:
      stack.length > 0
        ? stack.map((t) => `Applied architecture and debugging scenarios in ${t}`)
        : ['Core problem-solving, clean code structure, and ownership examples'],
    smartQuestions: [
      `What technical milestone is highest priority in the next 6 months for this ${role || 'team'}?`,
      'What separates someone good from someone truly exceptional in this role?',
    ],
  };
}

/**
 * Generate a structured Company Research Card via AI (strictly grounded, Privacy Mode respected).
 */
export async function generateCompanyResearchCardWithAI({
  userId,
  userDek,
  privacyMode = true,
  profile = {},
  company,
  role = '',
  jdText = '',
  notes = '',
  provider = '',
  model = '',
  fetchImpl,
}) {
  const baseline = buildBaselineCompanyCard({ company, role, jdText, notes });

  const systemPrompt = `You are a concise company & role research analyst helping a job applicant prepare honestly.
STRICT RULES:
1. Analyze only what is supported by the provided company/role/JD/notes and general public industry patterns — NEVER fabricate private financial numbers, unverified layoffs, or fake insider claims.
2. Return valid JSON ONLY with keys:
   - "overview": string
   - "productAndMarket": string
   - "engineeringCulture": string
   - "likelyPainPoints": string[]
   - "interviewFocusAreas": string[]
   - "smartQuestions": string[]`;

  const userPrompt = `Company: ${company}
Target Role: ${role || 'Role'}
Notes from User: ${notes || 'None'}
Job Description:
${String(jdText || 'Not provided').slice(0, 6000)}`;

  const aiRes = await callAiCompletion({
    userId,
    userDek,
    privacyMode,
    profile,
    feature: 'company_card',
    systemPrompt,
    userPrompt,
    provider,
    model,
    expectJson: true,
    temperature: 0.35,
    fetchImpl,
  });

  const j = aiRes.json || {};
  const toStrArr = (val, fallback) =>
    Array.isArray(val) && val.length > 0 ? val.map((x) => String(x || '').trim()).filter(Boolean) : fallback;

  return {
    card: {
      overview: String(j.overview || baseline.overview).trim(),
      productAndMarket: String(j.productAndMarket || baseline.productAndMarket).trim(),
      engineeringCulture: String(j.engineeringCulture || baseline.engineeringCulture).trim(),
      likelyPainPoints: toStrArr(j.likelyPainPoints, baseline.likelyPainPoints),
      interviewFocusAreas: toStrArr(j.interviewFocusAreas, baseline.interviewFocusAreas),
      smartQuestions: toStrArr(j.smartQuestions, baseline.smartQuestions),
    },
    provider: aiRes.provider,
    model: aiRes.model,
    usage: aiRes.usage,
    privacyModeApplied: aiRes.privacyModeApplied,
  };
}

/**
 * Find profile skills missing from a user's current LinkedIn section draft.
 */
export function computeLinkedInKeywordGaps({ currentText = '', profileSkills = [], targetRole = '' }) {
  const lower = String(currentText || '').toLowerCase();
  const gaps = [];
  for (const skill of profileSkills) {
    const clean = String(skill || '').trim();
    if (clean && !lower.includes(clean.toLowerCase())) {
      gaps.push(clean);
    }
  }
  const roleWords = String(targetRole || '')
    .split(/[\s,/|]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !lower.includes(w.toLowerCase()));
  return Array.from(new Set([...roleWords, ...gaps])).slice(0, 12);
}

/**
 * Generate LinkedIn profile section improvements for manual copy-paste (zero LinkedIn automation).
 */
export async function optimizeLinkedInSectionWithAI({
  userId,
  userDek,
  privacyMode = true,
  profile = {},
  masterResumeText = '',
  targetRole = 'Software Engineer',
  section = 'headline',
  currentText = '',
  useAi = true,
  provider = '',
  model = '',
  fetchImpl,
}) {
  const missingKeywords = computeLinkedInKeywordGaps({
    currentText,
    profileSkills: profile.skills || [],
    targetRole,
  });

  if (!useAi) {
    const skillsStr = (profile.skills || []).slice(0, 4).join(' • ');
    return {
      options: [
        {
          style: 'concise',
          text:
            section === 'headline'
              ? `${targetRole}${profile.currentCompany ? ` | Ex-${profile.currentCompany}` : ''}${skillsStr ? ` | ${skillsStr}` : ''}`
              : `${currentText || masterResumeText.slice(0, 400)}\n\nCore Skills: ${(profile.skills || []).join(', ')}`.trim(),
        },
      ],
      missingKeywords,
      rationale: 'Deterministic offline suggestion built from your profile & target role.',
      provider: 'local',
      model: 'deterministic',
      privacyModeApplied: true,
    };
  }

  const systemPrompt = `You are a candid LinkedIn profile editor helping an applicant optimize their "${section}" section for recruiter search clarity.
STRICT RULES:
1. NEVER invent employers, degrees, metrics, or skills absent from the provided Master Resume, Profile, and current LinkedIn text.
2. Output plain text variations strictly for the candidate to copy-paste manually into LinkedIn.
3. Return valid JSON ONLY with keys:
   - "options": Array<{ "style": "concise" | "impact_focused" | "keyword_rich", "text": string }>
   - "rationale": string`;

  const userPrompt = `Section: ${section}
Target Role: ${targetRole}
Current Draft:
${currentText || '(empty)'}

Profile Skills: ${(profile.skills || []).join(', ')}
Current Title: ${profile.currentTitle || ''} (${profile.totalExperience ?? 0} yrs)

Master Resume:
${String(masterResumeText || '').slice(0, 5000)}`;

  const aiRes = await callAiCompletion({
    userId,
    userDek,
    privacyMode,
    profile,
    feature: 'linkedin',
    systemPrompt,
    userPrompt,
    provider,
    model,
    expectJson: true,
    temperature: 0.4,
    fetchImpl,
  });

  const j = aiRes.json || {};
  const options = Array.isArray(j.options)
    ? j.options.map((o) => ({
        style: String(o?.style || 'concise').trim(),
        text: String(o?.text || '').trim(),
      }))
    : [];

  return {
    options,
    missingKeywords,
    rationale: String(j.rationale || '').trim(),
    provider: aiRes.provider,
    model: aiRes.model,
    usage: aiRes.usage,
    privacyModeApplied: aiRes.privacyModeApplied,
  };
}
