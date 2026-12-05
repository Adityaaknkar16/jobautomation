import { callAiCompletion } from './aiProvider.js';
import { compareResumeToJd } from './resumeTailor.js';

/**
 * Deterministic baseline Interview Prep Kit (zero LLM calls, zero cost).
 */
export function buildBaselinePrepKit({
  company = '',
  role = '',
  roundType = 'technical',
  jdText = '',
  masterResumeText = '',
  profile = {},
}) {
  const analysis = compareResumeToJd({
    resumeText: masterResumeText,
    profileSkills: profile.skills || [],
    jdText: `${role}\n${jdText}`,
  });

  const matched = (analysis.matchedKeywords || []).slice(0, 8);
  const missing = (analysis.missingKeywords || []).slice(0, 8);

  return {
    companySnapshot: `${company || 'Target Company'} — ${role || 'Target Role'} (${roundType.replace('_', ' ')} round). Match score against your Master Resume: ${analysis.matchScore}%.`,
    focusGaps: missing,
    technicalTopics: matched.map((skill) => `Deep dive on production use cases and trade-offs with ${skill}`),
    likelyQuestions: [
      {
        category: 'technical',
        question: `Walk through the hardest system or bug you shipped using ${matched[0] || 'your core stack'}.`,
        talkingPoints: 'Explain architecture constraints, trade-offs, debugging steps, and measurable outcome.',
      },
      {
        category: 'behavioral',
        question: 'Tell me about a time you disagreed on an engineering or product approach.',
        talkingPoints: 'Use STAR structure; emphasize data-driven alignment and team outcome.',
      },
      {
        category: 'role_specific',
        question: missing[0]
          ? `How would you ramp up quickly on ${missing[0]} given your current background?`
          : `What 30/60/90-day impact would you prioritize in this ${role || 'role'}?`,
        talkingPoints: 'Connect transferable fundamentals from your past projects honestly without overclaiming.',
      },
    ],
    starStories: [
      {
        prompt: 'High-ownership delivery under ambiguity or tight timelines',
        tieToResumeHint: `Anchor to your recent work${profile.currentCompany ? ` at ${profile.currentCompany}` : ''}.`,
      },
      {
        prompt: 'Performance optimization, reliability fix, or scale bottleneck resolution',
        tieToResumeHint: 'State baseline metric, bottleneck root cause, fix, and post-fix measurement.',
      },
    ],
    questionsToAsk: [
      'What does success look like in the first 90 days for someone joining this team?',
      'What are the biggest technical or scaling bottlenecks the team is tackling this quarter?',
      'How do product and engineering collaborate when scoping new work?',
    ],
  };
}

function normalizeArrayOfStrings(arr) {
  return Array.isArray(arr) ? arr.map((x) => String(x || '').trim()).filter(Boolean) : [];
}

/**
 * Generate a personalized, truthful Interview Prep Kit with AI + fallback structure normalization.
 */
export async function generateInterviewPrepKitWithAI({
  userId,
  userDek,
  privacyMode = true,
  profile = {},
  masterResumeText = '',
  company,
  role,
  roundType = 'technical',
  jdText = '',
  customFocus = '',
  provider = '',
  model = '',
  fetchImpl,
}) {
  const baseline = buildBaselinePrepKit({
    company,
    role,
    roundType,
    jdText,
    masterResumeText,
    profile,
  });

  const systemPrompt = `You are a rigorous technical & career interview coach preparing a candidate from their real background.
STRICT RULES:
1. NEVER invent projects, metrics, titles, employers, or skills not present in the Master Resume or Profile.
2. Tailor questions specifically to the target role, company, round type (${roundType}), and JD gaps.
3. Return valid JSON ONLY with keys:
   - "companySnapshot": string
   - "focusGaps": string[]
   - "technicalTopics": string[]
   - "likelyQuestions": Array<{ "category": string, "question": string, "talkingPoints": string }>
   - "starStories": Array<{ "prompt": string, "tieToResumeHint": string }>
   - "questionsToAsk": string[]`;

  const userPrompt = `Company: ${company}
Role: ${role}
Round Type: ${roundType}
Additional Focus: ${customFocus || 'Standard round expectations'}
Baseline Missing JD Keywords: ${baseline.focusGaps.join(', ') || 'None'}

Job Description:
${String(jdText || 'Not provided').slice(0, 6000)}

Candidate Profile:
Title: ${profile.currentTitle || ''} (${profile.totalExperience ?? 0} yrs)
Skills: ${(profile.skills || []).join(', ')}

Master Resume:
${String(masterResumeText || '').slice(0, 7000)}`;

  const aiRes = await callAiCompletion({
    userId,
    userDek,
    privacyMode,
    profile,
    feature: 'prep',
    systemPrompt,
    userPrompt,
    provider,
    model,
    expectJson: true,
    temperature: 0.35,
    fetchImpl,
  });

  const j = aiRes.json || {};
  const prepKit = {
    companySnapshot: String(j.companySnapshot || baseline.companySnapshot).trim(),
    focusGaps:
      normalizeArrayOfStrings(j.focusGaps).length > 0
        ? normalizeArrayOfStrings(j.focusGaps)
        : baseline.focusGaps,
    technicalTopics:
      normalizeArrayOfStrings(j.technicalTopics).length > 0
        ? normalizeArrayOfStrings(j.technicalTopics)
        : baseline.technicalTopics,
    likelyQuestions:
      Array.isArray(j.likelyQuestions) && j.likelyQuestions.length > 0
        ? j.likelyQuestions.map((q) => ({
            category: String(q?.category || roundType).trim(),
            question: String(q?.question || '').trim(),
            talkingPoints: String(q?.talkingPoints || '').trim(),
          }))
        : baseline.likelyQuestions,
    starStories:
      Array.isArray(j.starStories) && j.starStories.length > 0
        ? j.starStories.map((s) => ({
            prompt: String(s?.prompt || '').trim(),
            tieToResumeHint: String(s?.tieToResumeHint || '').trim(),
          }))
        : baseline.starStories,
    questionsToAsk:
      normalizeArrayOfStrings(j.questionsToAsk).length > 0
        ? normalizeArrayOfStrings(j.questionsToAsk)
        : baseline.questionsToAsk,
  };

  return {
    prepKit,
    provider: aiRes.provider,
    model: aiRes.model,
    usage: aiRes.usage,
    privacyModeApplied: aiRes.privacyModeApplied,
  };
}
