import { callAiCompletion } from './aiProvider.js';
import { normalizeResumeText } from './resumeParser.js';

const KNOWN_TECH_TERMS = [
  'javascript',
  'typescript',
  'react',
  'react.js',
  'next.js',
  'react native',
  'redux',
  'redux toolkit',
  'node.js',
  'express',
  'express.js',
  'mongodb',
  'mongoose',
  'postgresql',
  'mysql',
  'sql',
  'nosql',
  'redis',
  'qdrant',
  'docker',
  'kubernetes',
  'aws',
  'gcp',
  'azure',
  'vercel',
  'python',
  'django',
  'fastapi',
  'flask',
  'java',
  'spring',
  'spring boot',
  'c#',
  '.net',
  'asp.net',
  'php',
  'laravel',
  'ruby',
  'rails',
  'swift',
  'kotlin',
  'flutter',
  'dart',
  'go',
  'golang',
  'rust',
  'scala',
  'c++',
  'graphql',
  'rest api',
  'rest apis',
  'microservices',
  'socket.io',
  'webrtc',
  'tailwind css',
  'vue.js',
  'angular',
  'svelte',
  'vite',
  'html',
  'css',
  'git',
  'github',
  'postman',
  'ci/cd',
  'github actions',
  'jest',
  'vitest',
  'playwright',
  'cypress',
  'selenium',
  'linux',
  'bash',
  'nginx',
  'terraform',
  'ansible',
  'prometheus',
  'grafana',
  'kafka',
  'rabbitmq',
  'elasticsearch',
  'snowflake',
  'dbt',
  'pandas',
  'numpy',
  'pytorch',
  'tensorflow',
  'scikit-learn',
  'spark',
  'airflow',
  'power bi',
  'tableau',
  'excel',
  'llm',
  'nlp',
  'rag',
  'langchain',
  'opencv',
  'hugging face',
  'figma',
  'ui/ux',
  'jira',
  'solidity',
  'system design',
  'distributed systems',
  'agile',
  'scrum',
  'oauth',
  'jwt',
  'webauthn',
];

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'you',
  'your',
  'our',
  'are',
  'will',
  'have',
  'has',
  'from',
  'about',
  'into',
  'work',
  'working',
  'experience',
  'years',
  'year',
  'team',
  'role',
  'skills',
  'required',
  'preferred',
  'strong',
  'ability',
  'including',
  'using',
  'build',
  'building',
  'design',
  'develop',
  'developing',
  'engineer',
  'software',
  'good',
  'great',
  'must',
  'should',
  'could',
  'plus',
  'what',
  'who',
  'we',
]);

const SKILL_ALIAS_GROUPS = [
  ['react', 'react.js', 'reactjs'],
  ['node', 'node.js', 'nodejs'],
  ['express', 'express.js', 'expressjs'],
  ['next.js', 'nextjs'],
  ['vue', 'vue.js', 'vuejs'],
  ['tailwind css', 'tailwindcss', 'tailwind'],
  ['redux', 'redux toolkit'],
  ['html', 'html5'],
  ['css', 'css3'],
  ['rest api', 'rest apis', 'restful', 'restful api'],
  ['postgresql', 'postgres'],
  ['mongodb', 'mongo'],
  ['kubernetes', 'k8s'],
  ['ci/cd', 'cicd'],
  ['go', 'golang'],
  ['.net', 'dotnet', 'asp.net'],
  ['c#', 'c sharp'],
  ['scikit-learn', 'sklearn'],
  ['aws', 'amazon web services'],
  ['gcp', 'google cloud', 'google cloud platform'],
  ['azure', 'microsoft azure'],
  ['agile/scrum', 'agile', 'scrum'],
  ['ui/ux', 'ui ux', 'user interface', 'user experience'],
];

const SKILL_ALIAS_MAP = new Map();
for (const group of SKILL_ALIAS_GROUPS) {
  for (const variant of group) {
    SKILL_ALIAS_MAP.set(variant, group);
  }
}

export function getSkillVariants(term = '') {
  const lower = String(term || '').trim().toLowerCase();
  if (!lower) return [];
  return SKILL_ALIAS_MAP.get(lower) || [lower];
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function containsTerm(haystackLower, termLower) {
  const hay = String(haystackLower || '').toLowerCase();
  const term = String(termLower || '').trim().toLowerCase();
  if (!hay || !term) return false;
  const escaped = escapeRegex(term);
  const startBoundary = /^[a-z0-9]/i.test(term) ? '(?<![a-z0-9])' : '';
  const endBoundary = /[a-z0-9]$/i.test(term) ? '(?![a-z0-9])' : '';
  const re = new RegExp(`${startBoundary}${escaped}${endBoundary}`, 'i');
  return re.test(hay);
}

export function containsTermWithAliases(haystackLower, termLower) {
  const hay = String(haystackLower || '').toLowerCase();
  if (!hay || !termLower) return false;
  return getSkillVariants(termLower).some((variant) => containsTerm(hay, variant));
}

/**
 * Deterministically extract high-signal keywords from a job description.
 */
export function extractJdKeywords(jdText = '', maxKeywords = 30) {
  const lower = String(jdText || '').toLowerCase();
  if (!lower.trim()) return [];

  const found = [];
  const seen = new Set();

  for (const term of KNOWN_TECH_TERMS) {
    if (containsTerm(lower, term) && !seen.has(term)) {
      seen.add(term);
      found.push(term);
    }
  }

  // Supplement with frequent meaningful tokens from the JD
  const freq = new Map();
  const words = lower.match(/[a-z][a-z0-9.+#/-]{2,24}/g) || [];
  for (const w of words) {
    const clean = w.replace(/^[./-]+|[./-]+$/g, '');
    if (clean.length < 3 || STOP_WORDS.has(clean) || seen.has(clean)) continue;
    freq.set(clean, (freq.get(clean) || 0) + 1);
  }

  const extras = Array.from(freq.entries())
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([word]) => word);

  for (const w of extras) {
    if (found.length >= maxKeywords) break;
    if (!seen.has(w)) {
      seen.add(w);
      found.push(w);
    }
  }

  return found.slice(0, maxKeywords);
}

/**
 * Compare a candidate resume (+ master resume + profile skills) against a JD deterministically.
 */
export function compareResumeToJd({
  resumeText = '',
  masterText = '',
  profileSkills = [],
  jdText = '',
}) {
  const keywords = extractJdKeywords(jdText);
  const resumeLower = String(resumeText || '').toLowerCase();
  const supportHaystack = `${resumeText}\n${masterText}\n${(profileSkills || []).join(' ')}`.toLowerCase();

  const matchedKeywords = [];
  const missingKeywords = [];
  const supportedMissingKeywords = [];

  for (const kw of keywords) {
    if (containsTermWithAliases(resumeLower, kw)) {
      matchedKeywords.push(kw);
    } else {
      missingKeywords.push(kw);
      if (containsTermWithAliases(supportHaystack, kw)) {
        supportedMissingKeywords.push(kw);
      }
    }
  }

  const score =
    keywords.length > 0 ? Math.round((matchedKeywords.length / keywords.length) * 100) : 0;

  return {
    matchScore: score,
    matchedKeywords,
    missingKeywords,
    supportedMissingKeywords,
    totalJdKeywords: keywords.length,
  };
}

/**
 * Rank base resume versions (e.g., Master, Backend, Full-Stack, Data) for a given JD.
 */
export function suggestBestBaseVersion({ jdText = '', jobTitle = '', baseResumes = [] }) {
  const combinedJd = `${jobTitle}\n${jdText}`.toLowerCase();
  const scored = baseResumes.map((res) => {
    const cmp = compareResumeToJd({
      resumeText: res.rawText || '',
      jdText: combinedJd,
    });
    const category = String(res.baseCategory || '').toLowerCase();
    const categoryBonus = category && category !== 'general' && combinedJd.includes(category) ? 12 : 0;
    const finalScore = Math.min(100, cmp.matchScore + categoryBonus);
    return {
      resumeId: String(res._id),
      title: res.title,
      baseCategory: res.baseCategory || 'General',
      isMaster: Boolean(res.isMaster),
      score: finalScore,
      matchedCount: cmp.matchedKeywords.length,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return {
    suggested: scored[0] || null,
    ranked: scored,
  };
}

/**
 * Format structured tailored resume sections into clean single-column ATS-safe plain text.
 */
export function formatStructuredResumeText({ headerLine = '', sections = {} }) {
  const parts = [];
  if (headerLine.trim()) parts.push(headerLine.trim());

  const order = [
    ['SUMMARY', sections.summary],
    ['SKILLS', Array.isArray(sections.skills) ? sections.skills.join(', ') : sections.skills],
    ['EXPERIENCE', sections.experience],
    ['PROJECTS', sections.projects],
    ['EDUCATION', sections.education],
    ['CERTIFICATIONS', sections.certifications],
  ];

  for (const [heading, content] of order) {
    const val = String(content || '').trim();
    if (val) {
      parts.push(`${heading}\n${val}`);
    }
  }

  return normalizeResumeText(parts.join('\n\n'));
}

/**
 * Tailor a resume using the user's chosen AI provider while strictly preventing fabrication.
 */
export async function tailorResumeWithAI({
  userId,
  userDek,
  privacyMode = true,
  profile = {},
  masterResume,
  baseResume = null,
  jdText,
  jobTitle = '',
  company = '',
  provider = '',
  model = '',
  fetchImpl,
}) {
  const sourceResume = baseResume || masterResume;
  const baseline = compareResumeToJd({
    resumeText: sourceResume?.rawText || '',
    masterText: masterResume?.rawText || '',
    profileSkills: profile?.skills || [],
    jdText,
  });

  const systemPrompt = `You are a factual ATS resume editor.
STRICT RULES:
1. NEVER invent, exaggerate, or fabricate any company, job title, employment date, degree, certification, metric, or skill not explicitly present in the candidate's Master Resume or Profile.
2. Only reorder, emphasize, and concisely rephrase existing real achievements to align with the target job description.
3. Return valid JSON ONLY with keys:
   - "matchScore": integer 0-100 estimating alignment after tailoring
   - "tailoredText": full single-column plain-text ATS-safe resume using standard headings (SUMMARY, SKILLS, EXPERIENCE, PROJECTS, EDUCATION, CERTIFICATIONS)
   - "supportedKeywordsToHighlight": array of keywords from the JD that are genuinely supported by the candidate's Master Resume/Profile
   - "notes": short bullet summary of honest improvements made.`;

  const userPrompt = `Target Role: ${jobTitle || 'Target Role'} at ${company || 'Target Company'}

Candidate Profile Skills: ${(profile?.skills || []).join(', ') || 'See resume'}
Base/Master Resume:
${sourceResume?.rawText || ''}

${baseResume && masterResume && String(baseResume._id) !== String(masterResume._id) ? `Full Master Resume Reference:\n${masterResume.rawText}\n` : ''}
Job Description:
${jdText}`;

  const aiResult = await callAiCompletion({
    userId,
    userDek,
    privacyMode,
    profile,
    feature: 'tailor',
    systemPrompt,
    userPrompt,
    provider,
    model,
    expectJson: true,
    temperature: 0.2,
    fetchImpl,
  });

  const payload = aiResult.json || {};
  const tailoredText = normalizeResumeText(payload.tailoredText || sourceResume?.rawText || '');

  // Re-evaluate deterministically against the tailored text while ensuring missing-supported filter stays grounded
  const postEval = compareResumeToJd({
    resumeText: tailoredText,
    masterText: masterResume?.rawText || '',
    profileSkills: profile?.skills || [],
    jdText,
  });

  const aiScore = Number(payload.matchScore);
  const blendedScore = Number.isFinite(aiScore)
    ? Math.max(0, Math.min(100, Math.round(aiScore * 0.5 + postEval.matchScore * 0.5)))
    : postEval.matchScore;

  return {
    tailoredText,
    matchScore: blendedScore,
    matchedKeywords: postEval.matchedKeywords,
    missingKeywords: postEval.missingKeywords,
    supportedMissingKeywords: Array.from(
      new Set([...baseline.supportedMissingKeywords, ...postEval.supportedMissingKeywords])
    ),
    notes: String(payload.notes || ''),
    provider: aiResult.provider,
    model: aiResult.model,
    usage: aiResult.usage,
    privacyModeApplied: aiResult.privacyModeApplied,
  };
}
