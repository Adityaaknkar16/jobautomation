import { callAiCompletion } from './aiProvider.js';

function clampScore(val, fallback = 70) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(100, Math.round(num)));
}

/**
 * Start a multi-turn mock interview session tailored to company, role, round type, and difficulty.
 */
export async function startMockInterviewWithAI({
  userId,
  userDek,
  privacyMode = true,
  profile = {},
  masterResumeText = '',
  company,
  role,
  roundType = 'technical',
  difficulty = 'mid',
  jdText = '',
  provider = '',
  model = '',
  fetchImpl,
}) {
  const systemPrompt = `You are conducting a realistic ${difficulty}-level ${roundType.replace('_', ' ')} job interview for ${role} at ${company}.
STRICT RULES:
1. Ask ONE focused, realistic opening interview question grounded in the JD and candidate resume.
2. Keep it conversational and concise (2-4 sentences max), without giving away answers.`;

  const userPrompt = `Role: ${role} at ${company}
Round Type: ${roundType} (${difficulty} level)
JD Excerpt: ${String(jdText || 'General role scope').slice(0, 2500)}
Candidate Background Excerpt: ${String(masterResumeText || '').slice(0, 2500)}

Start the interview with a brief greeting and your first question.`;

  const aiRes = await callAiCompletion({
    userId,
    userDek,
    privacyMode,
    profile,
    feature: 'mock',
    systemPrompt,
    userPrompt,
    provider,
    model,
    expectJson: false,
    temperature: 0.4,
    fetchImpl,
  });

  const opening = String(aiRes.text || '').trim();
  return {
    openingMessage: opening,
    provider: aiRes.provider,
    model: aiRes.model,
    usage: aiRes.usage,
    privacyModeApplied: aiRes.privacyModeApplied,
  };
}

/**
 * Advance an active mock interview: probe deeper based on candidate's last answer,
 * or conclude with scored rubric feedback.
 */
export async function respondOrEvaluateMockWithAI({
  userId,
  userDek,
  privacyMode = true,
  profile = {},
  masterResumeText = '',
  company,
  role,
  roundType = 'technical',
  difficulty = 'mid',
  jdText = '',
  transcript = [],
  finishNow = false,
  provider = '',
  model = '',
  fetchImpl,
}) {
  const transcriptText = transcript
    .map((m) => `${m.role === 'interviewer' ? 'Interviewer' : 'Candidate'}: ${m.content}`)
    .join('\n\n');

  if (!finishNow) {
    const systemPrompt = `You are the interviewer in an ongoing ${difficulty}-level ${roundType.replace('_', ' ')} interview for ${role} at ${company}.
Give brief 1-2 sentence natural acknowledgment or follow-up challenge on the candidate's answer, then ask ONE clear next question (never fabricate facts about the candidate).`;

    const userPrompt = `JD Context: ${String(jdText || '').slice(0, 1500)}
Candidate Resume Excerpt: ${String(masterResumeText || '').slice(0, 2000)}

Transcript So Far:
${transcriptText}

Respond as the interviewer with your next follow-up or question.`;

    const aiRes = await callAiCompletion({
      userId,
      userDek,
      privacyMode,
      profile,
      feature: 'mock',
      systemPrompt,
      userPrompt,
      provider,
      model,
      expectJson: false,
      temperature: 0.4,
      fetchImpl,
    });

    return {
      completed: false,
      interviewerReply: String(aiRes.text || '').trim(),
      feedback: null,
      provider: aiRes.provider,
      model: aiRes.model,
      usage: aiRes.usage,
    };
  }

  const systemPrompt = `You are a fair, constructive hiring bar-raiser evaluating a completed mock interview transcript.
STRICT RULES:
1. Score strictly from what the candidate actually said in the transcript — never invent accomplishments.
2. Return valid JSON ONLY with keys:
   - "overallScore": integer 0-100
   - "summary": concise overall verdict (2-3 sentences)
   - "dimensionScores": { "clarity": 0-100, "technicalDepth": 0-100, "specificity": 0-100, "starStructure": 0-100 }
   - "strengths": string[]
   - "gaps": string[]
   - "improvedSampleAnswers": Array<{ "question": string, "suggestedImprovement": string }>`;

  const userPrompt = `Role: ${role} at ${company} (${roundType}, ${difficulty})
Master Resume Reference: ${String(masterResumeText || '').slice(0, 2000)}

Full Transcript:
${transcriptText}

Provide structured JSON rubric feedback.`;

  const aiRes = await callAiCompletion({
    userId,
    userDek,
    privacyMode,
    profile,
    feature: 'mock',
    systemPrompt,
    userPrompt,
    provider,
    model,
    expectJson: true,
    temperature: 0.25,
    fetchImpl,
  });

  const j = aiRes.json || {};
  const dim = j.dimensionScores || {};
  const feedback = {
    overallScore: clampScore(j.overallScore, 72),
    summary: String(j.summary || 'Mock session evaluated. Review concrete examples and metric clarity below.').trim(),
    dimensionScores: {
      clarity: clampScore(dim.clarity, 72),
      technicalDepth: clampScore(dim.technicalDepth, 70),
      specificity: clampScore(dim.specificity, 68),
      starStructure: clampScore(dim.starStructure, 70),
    },
    strengths: Array.isArray(j.strengths) ? j.strengths.map(String) : [],
    gaps: Array.isArray(j.gaps) ? j.gaps.map(String) : [],
    improvedSampleAnswers: Array.isArray(j.improvedSampleAnswers)
      ? j.improvedSampleAnswers.map((a) => ({
          question: String(a?.question || '').trim(),
          suggestedImprovement: String(a?.suggestedImprovement || '').trim(),
        }))
      : [],
  };

  return {
    completed: true,
    interviewerReply: '',
    feedback,
    provider: aiRes.provider,
    model: aiRes.model,
    usage: aiRes.usage,
  };
}

/**
 * Draft a concise, specific post-interview thank-you / follow-up email from the candidate's debrief notes.
 */
export async function generateDebriefFollowUpWithAI({
  userId,
  userDek,
  privacyMode = true,
  profile = {},
  debrief,
  provider = '',
  model = '',
  fetchImpl,
}) {
  const systemPrompt = `You are drafting a brief, thoughtful post-interview thank-you email for the candidate to review and edit.
Never invent topics not present in the debrief notes. Keep under 160 words.`;

  const userPrompt = `Company: ${debrief.company}
Role: ${debrief.role}
Round: ${debrief.roundName}
Interviewers: ${(debrief.interviewers || []).join(', ') || 'Hiring Team'}
Topics/Questions Discussed: ${(debrief.questionsAsked || []).join('; ') || 'Role scope and technical background'}
What Went Well: ${debrief.wentWell || 'Engaging conversation'}
Additional Notes: ${debrief.notes || ''}`;

  const aiRes = await callAiCompletion({
    userId,
    userDek,
    privacyMode,
    profile,
    feature: 'debrief',
    systemPrompt,
    userPrompt,
    provider,
    model,
    expectJson: false,
    temperature: 0.35,
    fetchImpl,
  });

  return {
    followUpDraft: String(aiRes.text || '').trim(),
    provider: aiRes.provider,
    model: aiRes.model,
    usage: aiRes.usage,
    privacyModeApplied: aiRes.privacyModeApplied,
  };
}
