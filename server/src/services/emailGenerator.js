import { callAiCompletion } from './aiProvider.js';

/**
 * Draft a cold email, cover letter, recruiter message, or follow-up strictly for human review.
 * Never invents experience and never auto-sends.
 */
export async function generateOutreachDraftWithAI({
  userId,
  userDek,
  privacyMode = true,
  profile = {},
  masterResumeText = '',
  job = {},
  kind = 'cold_email',
  style = 'concise',
  recipientName = '',
  recipientRole = '',
  snippets = [],
  language = 'en',
  provider = '',
  model = '',
  fetchImpl,
}) {
  const languageLabel =
    language === 'hi' ? 'Hindi' : language === 'mr' ? 'Marathi' : 'English';

  const systemPrompt = `You are a candid career writing assistant drafting outreach for a human to review and edit before sending.
STRICT RULES:
1. NEVER invent experience, metrics, referrals, or achievements absent from the candidate's Master Resume or Profile.
2. Keep tone clear, specific, respectful, and free of fluff.
3. Write the output in ${languageLabel}.
4. Return valid JSON ONLY with keys: "subject" (short email subject; empty string if recruiter_message) and "body" (complete editable message).`;

  const snippetBlock =
    snippets.length > 0
      ? `\nSaved Reusable Paragraphs to Incorporate Where Helpful:\n${snippets
          .map((s) => `- [${s.title}]: ${s.content}`)
          .join('\n')}\n`
      : '';

  const userPrompt = `Draft Type: ${kind}
Style: ${style}
Recipient: ${recipientName || 'Hiring Manager'} (${recipientRole || 'Recruiter / Hiring Team'})
Target Company: ${job.company || 'Company'}
Target Role: ${job.title || 'Role'}

Job Description:
${job.jdText || 'Not provided'}
${snippetBlock}
Candidate Summary:
Name: ${profile.name || ''}
Current Role: ${profile.currentTitle || ''} at ${profile.currentCompany || ''}
Experience: ${profile.totalExperience || 0} years
Skills: ${(profile.skills || []).join(', ')}

Master Resume:
${masterResumeText}`;

  const aiResult = await callAiCompletion({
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
    temperature: 0.4,
    fetchImpl,
  });

  const payload = aiResult.json || {};
  return {
    subject: String(payload.subject || `${kind.replace('_', ' ')} — ${job.title || 'Application'}`).trim(),
    body: String(payload.body || '').trim(),
    provider: aiResult.provider,
    model: aiResult.model,
    usage: aiResult.usage,
    privacyModeApplied: aiResult.privacyModeApplied,
  };
}
