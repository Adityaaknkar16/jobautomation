import mongoose from 'mongoose';
import { DealbreakerConfig } from '../../models/DealbreakerConfig.js';
import { Profile } from '../../models/Profile.js';
import { Resume } from '../../models/Resume.js';
import { RoleProfile } from '../../models/RoleProfile.js';
import { callAiCompletion } from '../aiProvider.js';
import { decryptProfileDoc, decryptResumeDoc } from '../fieldCrypto.js';
import { extractJdKeywords } from '../resumeTailor.js';
import { normalizeTitleAndSeniority } from './normalizer.js';

export const MAINTAINED_TITLE_SYNONYMS = {
  'java developer': [
    { title: 'Backend Engineer', weight: 0.9 },
    { title: 'Java Backend Engineer', weight: 1.0 },
    { title: 'Spring Boot Developer', weight: 0.9 },
    { title: 'Software Engineer', weight: 0.8 },
    { title: 'SDE', weight: 0.8 },
  ],
  'backend engineer': [
    { title: 'Backend Developer', weight: 1.0 },
    { title: 'Software Engineer', weight: 0.85 },
    { title: 'API Engineer', weight: 0.85 },
    { title: 'Distributed Systems Engineer', weight: 0.8 },
  ],
  'full stack developer': [
    { title: 'Full Stack Engineer', weight: 1.0 },
    { title: 'Software Engineer', weight: 0.85 },
    { title: 'Web Application Developer', weight: 0.85 },
    { title: 'MERN Stack Developer', weight: 0.9 },
  ],
  'frontend developer': [
    { title: 'Frontend Engineer', weight: 1.0 },
    { title: 'React Developer', weight: 0.9 },
    { title: 'UI Engineer', weight: 0.85 },
    { title: 'Web Developer', weight: 0.8 },
  ],
  'software engineer': [
    { title: 'Software Developer', weight: 1.0 },
    { title: 'SDE', weight: 0.95 },
    { title: 'Application Developer', weight: 0.85 },
    { title: 'Product Engineer', weight: 0.8 },
  ],
  'software developer': [
    { title: 'Software Engineer', weight: 1.0 },
    { title: 'SWE', weight: 0.95 },
    { title: 'SDE', weight: 0.95 },
    { title: 'Backend Engineer', weight: 0.8 },
  ],
  'data scientist': [
    { title: 'Machine Learning Engineer', weight: 0.9 },
    { title: 'Applied Scientist', weight: 0.85 },
    { title: 'Data Analyst', weight: 0.75 },
  ],
  'devops engineer': [
    { title: 'Site Reliability Engineer', weight: 0.95 },
    { title: 'Platform Engineer', weight: 0.9 },
    { title: 'Cloud Infrastructure Engineer', weight: 0.85 },
  ],
};

export function expandDeterministicTitleSynonyms(targetTitles = []) {
  const seen = new Set(targetTitles.map((t) => String(t.title || t).toLowerCase()));
  const out = [];

  for (const item of targetTitles) {
    const raw = typeof item === 'string' ? item : item?.title || '';
    const { normalizedTitle } = normalizeTitleAndSeniority(raw);
    const list =
      MAINTAINED_TITLE_SYNONYMS[raw.toLowerCase()] ||
      MAINTAINED_TITLE_SYNONYMS[normalizedTitle] ||
      [];
    for (const syn of list) {
      const key = syn.title.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ title: syn.title, weight: syn.weight, source: 'alias' });
      }
    }
  }
  return out.slice(0, 12);
}

async function generateAiTitleSynonyms({
  userId,
  userDek,
  privacyMode,
  profile,
  targetTitles,
  skills,
}) {
  if (!userId || !userDek || targetTitles.length === 0) return [];
  try {
    const res = await callAiCompletion({
      userId,
      userDek,
      privacyMode,
      profile,
      feature: 'tailor',
      expectJson: true,
      temperature: 0.2,
      systemPrompt: `Generate adjacent job titles and synonyms for job matching. Return JSON ONLY:
{ "synonyms": Array<{ "title": string, "weight": number }> }
Weight should be between 0.5 and 1.0. Max 8 items.`,
      userPrompt: `Target titles: ${targetTitles.map((t) => t.title).join(', ')}
Skills: ${skills.slice(0, 15).join(', ')}
Experience: ${profile?.totalExperience ?? 0} years (fresher: ${Boolean(profile?.isFresher)})`,
    });

    const list = Array.isArray(res.json?.synonyms) ? res.json.synonyms : [];
    return list
      .filter((s) => s?.title && String(s.title).trim())
      .slice(0, 8)
      .map((s) => ({
        title: String(s.title).trim(),
        weight: Math.max(0.3, Math.min(1.5, Number(s.weight) || 0.8)),
        source: 'ai',
      }));
  } catch {
    return [];
  }
}

export function buildDraftRoleProfileFromData({
  profile = {},
  masterResume = null,
  dealbreakers = {},
}) {
  const resumeText = String(masterResume?.rawText || '');
  const structuredSkills = Array.isArray(masterResume?.structured?.skills)
    ? masterResume.structured.skills
    : [];
  const profileSkills = Array.isArray(profile?.skills) ? profile.skills : [];

  const combinedSkills = Array.from(
    new Set([
      ...profileSkills,
      ...structuredSkills,
      ...(resumeText ? extractJdKeywords(resumeText, 20) : []),
    ])
  ).filter(Boolean);

  const rawTitle = String(profile?.currentTitle || '').replace(/\s*\(fresher\)/i, '').trim();
  const inferredTitles = [];
  if (rawTitle) {
    inferredTitles.push({ title: rawTitle, weight: 1.2, source: 'user' });
  } else if (combinedSkills.some((s) => /react|node|express|typescript|javascript/i.test(s))) {
    inferredTitles.push({ title: 'Full Stack Developer', weight: 1.0, source: 'alias' });
    inferredTitles.push({ title: 'Software Engineer', weight: 1.0, source: 'alias' });
  } else if (combinedSkills.some((s) => /java|spring/i.test(s))) {
    inferredTitles.push({ title: 'Java Developer', weight: 1.0, source: 'alias' });
    inferredTitles.push({ title: 'Backend Engineer', weight: 0.9, source: 'alias' });
  } else if (combinedSkills.some((s) => /python|pandas|pytorch|tensorflow/i.test(s))) {
    inferredTitles.push({ title: 'Python Developer', weight: 1.0, source: 'alias' });
    inferredTitles.push({ title: 'Backend Engineer', weight: 0.85, source: 'alias' });
  } else {
    inferredTitles.push({ title: 'Software Engineer', weight: 1.0, source: 'alias' });
  }

  const mustHaveSkills = combinedSkills.slice(0, 6);
  const niceToHaveSkills = combinedSkills.slice(6, 18);

  const isFresher = Boolean(profile?.isFresher);
  const expYears = Number(profile?.totalExperience || 0);
  const experienceMin = isFresher ? 0 : Math.max(0, expYears - 1);
  const experienceMax = isFresher ? 2 : Math.max(expYears + 3, 2);

  const locs = new Set(
    [
      ...(Array.isArray(dealbreakers?.allowedLocations) ? dealbreakers.allowedLocations : []),
      profile?.city,
      profile?.country,
      'Remote',
    ]
      .map((l) => String(l || '').trim())
      .filter(Boolean)
  );

  const isIndia =
    !profile?.country || /india/i.test(String(profile.country || '')) || locs.has('India');

  const preferredCities = Array.from(locs).filter(
    (l) => !/^(?:remote|india|worldwide|hybrid|anywhere)$/i.test(l)
  );
  const preferredCountries = isIndia ? ['IN'] : [];

  return {
    targetTitles: inferredTitles,
    titleSynonyms: expandDeterministicTitleSynonyms(inferredTitles),
    mustHaveSkills,
    niceToHaveSkills,
    avoidSkills: [],
    experienceMin,
    experienceMax,
    employmentTypes: isFresher ? ['full_time', 'internship'] : ['full_time'],
    locations: Array.from(locs),
    preferredCountries,
    preferredCities,
    remotePreference: 'any',
    acceptedTimezoneOverlapHours: 4,
    showVisaRelocationJobs: false,
    remoteFromIndia: isIndia,
    allowWorldwideRemote: true,
    minSalary: dealbreakers?.minSalaryAnnual || null,
    minSalaryCurrency: dealbreakers?.salaryCurrency || 'INR',
    excludedCompanies: Array.isArray(dealbreakers?.excludedCompanies)
      ? dealbreakers.excludedCompanies
      : [],
    excludedKeywords: Array.isArray(dealbreakers?.excludedKeywords)
      ? dealbreakers.excludedKeywords
      : [],
    language: 'en',
    generatedFromResume: Boolean(resumeText || structuredSkills.length > 0),
    reviewed: false,
  };
}

export async function getOrGenerateRoleProfile({
  userId,
  userDek = null,
  privacyMode = true,
  forceRegenerate = false,
  useAiSynonyms = true,
} = {}) {
  const dbReady = mongoose.connection?.readyState === 1;
  const canQueryRoleProfile = dbReady || RoleProfile.findOne !== mongoose.Model.findOne;
  if (canQueryRoleProfile) {
    const existing = await RoleProfile.findOne({ userId }).lean();
    if (existing && !forceRegenerate) {
      return existing;
    }
  }

  const canQueryProfile = dbReady || Profile.findOne !== mongoose.Model.findOne;
  const canQueryResume = dbReady || Resume.findOne !== mongoose.Model.findOne;
  const canQueryDealbreakers = dbReady || DealbreakerConfig.findOne !== mongoose.Model.findOne;

  const [profileDoc, masterDoc, dealbreakers] = await Promise.all([
    canQueryProfile ? Profile.findOne({ userId }).lean() : null,
    canQueryResume ? Resume.findOne({ userId, isMaster: true }).lean() : null,
    canQueryDealbreakers ? DealbreakerConfig.findOne({ userId }).lean() : null,
  ]);

  const profile = userDek && profileDoc ? decryptProfileDoc(profileDoc, userDek) || {} : profileDoc || {};
  const masterResume = userDek && masterDoc ? decryptResumeDoc(masterDoc, userDek) : null;

  const draft = buildDraftRoleProfileFromData({
    profile,
    masterResume,
    dealbreakers: dealbreakers || {},
  });

  if (useAiSynonyms && userDek) {
    const aiSyns = await generateAiTitleSynonyms({
      userId,
      userDek,
      privacyMode,
      profile,
      targetTitles: draft.targetTitles,
      skills: [...draft.mustHaveSkills, ...draft.niceToHaveSkills],
    });
    if (aiSyns.length > 0) {
      const seen = new Set(draft.titleSynonyms.map((s) => s.title.toLowerCase()));
      for (const syn of aiSyns) {
        if (!seen.has(syn.title.toLowerCase())) {
          draft.titleSynonyms.push(syn);
          seen.add(syn.title.toLowerCase());
        }
      }
    }
  }

  const canSaveRoleProfile = dbReady || RoleProfile.findOneAndUpdate !== mongoose.Model.findOneAndUpdate;
  if (!canSaveRoleProfile) {
    return draft;
  }

  const saved = await RoleProfile.findOneAndUpdate(
    { userId },
    { $set: draft },
    { new: true, upsert: true, runValidators: true }
  ).lean();

  return saved;
}

export function getPreviewSampleJobs(now = new Date()) {
  const d = (daysAgo) => new Date(now.getTime() - daysAgo * 86400000);
  return [
    {
      title: 'Backend Software Engineer (Node.js)',
      company: 'Postman',
      locations: ['Bengaluru, India', 'Hybrid'],
      remoteType: 'hybrid',
      country: 'India',
      descriptionText: 'Build APIs in Node.js, TypeScript, PostgreSQL, Redis, and Docker.',
      experienceMin: 0,
      experienceMax: 2,
      salaryMin: 1800000,
      salaryMax: 2400000,
      currency: 'INR',
      salaryPeriod: 'year',
      postedAt: d(1),
      applyUrl: 'https://boards.greenhouse.io/postman/jobs/1',
      source: 'sample',
    },
    {
      title: 'Java Backend Engineer (Spring Boot)',
      company: 'Razorpay',
      locations: ['Bengaluru, India'],
      remoteType: 'onsite',
      country: 'India',
      descriptionText: 'Java 17, Spring Boot microservices, Kafka, MySQL, AWS, distributed payments.',
      experienceMin: 2,
      experienceMax: 5,
      salaryMin: 2200000,
      salaryMax: 3200000,
      currency: 'INR',
      salaryPeriod: 'year',
      postedAt: d(2),
      applyUrl: 'https://boards.greenhouse.io/razorpay/jobs/2',
      source: 'sample',
    },
    {
      title: 'Full Stack Developer (React / Node.js)',
      company: 'BrowserStack',
      locations: ['Remote, India'],
      remoteType: 'remote',
      country: 'India',
      descriptionText: 'React, TypeScript, Express, MongoDB, Tailwind CSS, REST APIs, Git.',
      experienceMin: 1,
      experienceMax: 3,
      postedAt: d(0),
      applyUrl: 'https://boards.greenhouse.io/browserstack/jobs/3',
      source: 'sample',
    },
    {
      title: 'Software Engineer Intern',
      company: 'Meesho',
      locations: ['Bengaluru, India'],
      remoteType: 'onsite',
      country: 'India',
      descriptionText: 'Java or Node.js, SQL, problem solving, data structures, REST APIs.',
      experienceMin: 0,
      experienceMax: 1,
      employmentType: 'internship',
      postedAt: d(1),
      applyUrl: 'https://jobs.lever.co/meesho/4',
      source: 'sample',
    },
    {
      title: 'Frontend Engineer - React / Next.js',
      company: 'Vercel',
      locations: ['Worldwide Remote'],
      remoteType: 'remote',
      country: 'Worldwide',
      descriptionText: 'Next.js, React, TypeScript, Tailwind CSS, Vite, performance tuning.',
      experienceMin: 2,
      experienceMax: 5,
      salaryMin: 120000,
      salaryMax: 160000,
      currency: 'USD',
      salaryPeriod: 'year',
      postedAt: d(3),
      applyUrl: 'https://boards.greenhouse.io/vercel/jobs/5',
      source: 'sample',
    },
    {
      title: 'Senior Staff Systems Architect',
      company: 'Stripe',
      locations: ['San Francisco, USA'],
      remoteType: 'onsite',
      country: 'United States',
      descriptionText: 'Ruby, Go, distributed ledger architecture, 10+ years systems experience.',
      experienceMin: 10,
      experienceMax: 15,
      postedAt: d(10),
      applyUrl: 'https://boards.greenhouse.io/stripe/jobs/6',
      source: 'sample',
    },
    {
      title: 'Python FastAPI & ML Engineer',
      company: 'HuggingScale',
      locations: ['Remote'],
      remoteType: 'remote',
      country: 'Worldwide',
      descriptionText: 'Python, FastAPI, PyTorch, PostgreSQL, Qdrant vector DB, Docker.',
      experienceMin: 1,
      experienceMax: 4,
      postedAt: d(4),
      applyUrl: 'https://jobs.ashbyhq.com/huggingscale/7',
      source: 'sample',
    },
    {
      title: 'Enterprise Account Executive',
      company: 'CloudCRM',
      locations: ['Mumbai, India'],
      remoteType: 'hybrid',
      country: 'India',
      descriptionText: 'Enterprise SaaS B2B quota ownership, Salesforce pipeline, cold outreach.',
      experienceMin: 4,
      experienceMax: 8,
      postedAt: d(1),
      applyUrl: 'https://jobs.lever.co/cloudcrm/8',
      source: 'sample',
    },
    {
      title: 'DevOps & Kubernetes Platform Engineer',
      company: 'Cloudflare',
      locations: ['Remote, India'],
      remoteType: 'remote',
      country: 'India',
      descriptionText: 'Kubernetes, Terraform, AWS, Linux, CI/CD, Prometheus, Grafana, Go.',
      experienceMin: 2,
      experienceMax: 5,
      postedAt: d(5),
      applyUrl: 'https://boards.greenhouse.io/cloudflare/jobs/9',
      source: 'sample',
    },
    {
      title: 'SDE-1 (Full Stack)',
      company: 'FlipTech',
      locations: ['Hyderabad, India'],
      remoteType: 'hybrid',
      country: 'India',
      descriptionText: 'JavaScript, React, Node.js, MongoDB, Express, GitHub Actions.',
      experienceMin: 0,
      experienceMax: 2,
      postedAt: d(2),
      applyUrl: 'https://jobs.lever.co/fliptech/10',
      source: 'sample',
    },
    {
      title: 'Technical Recruiter',
      company: 'TalentOps',
      locations: ['Bengaluru, India'],
      remoteType: 'hybrid',
      country: 'India',
      descriptionText: 'Sourcing engineering candidates, managing interview pipelines, ATS operations.',
      experienceMin: 2,
      experienceMax: 4,
      postedAt: d(1),
      applyUrl: 'https://apply.workable.com/talentops/11',
      source: 'sample',
    },
    {
      title: 'Senior Data Analyst (SQL / Power BI)',
      company: 'FinMetric',
      locations: ['Pune, India'],
      remoteType: 'hybrid',
      country: 'India',
      descriptionText: 'SQL, dbt, Snowflake, Power BI, Tableau, Python data pipelines.',
      experienceMin: 3,
      experienceMax: 6,
      postedAt: d(6),
      applyUrl: 'https://jobs.lever.co/finmetric/12',
      source: 'sample',
    },
    {
      title: 'Junior Software Developer (Fresher)',
      company: 'StartLabs',
      locations: ['Pune, India'],
      remoteType: 'onsite',
      country: 'India',
      descriptionText: 'HTML5, CSS3, JavaScript, React, Node.js, MongoDB, SQL, Agile.',
      experienceMin: 0,
      experienceMax: 1,
      postedAt: d(1),
      applyUrl: 'https://apply.workable.com/startlabs/13',
      source: 'sample',
    },
    {
      title: 'QA Automation Engineer (Playwright / Cypress)',
      company: 'TestGrid',
      locations: ['Remote, India'],
      remoteType: 'remote',
      country: 'India',
      descriptionText: 'TypeScript, Playwright, Cypress, CI/CD, API automation testing, Postman.',
      experienceMin: 1,
      experienceMax: 3,
      postedAt: d(7),
      applyUrl: 'https://boards.greenhouse.io/testgrid/14',
      source: 'sample',
    },
    {
      title: 'React Native Mobile Developer',
      company: 'PayWave',
      locations: ['Bengaluru, India'],
      remoteType: 'hybrid',
      country: 'India',
      descriptionText: 'React Native, TypeScript, Redux Toolkit, REST APIs, Android & iOS builds.',
      experienceMin: 1,
      experienceMax: 4,
      postedAt: d(3),
      applyUrl: 'https://jobs.lever.co/paywave/15',
      source: 'sample',
    },
    {
      title: 'Staff Go Backend Engineer (US Only)',
      company: 'WestCoastCloud',
      locations: ['Seattle, USA'],
      remoteType: 'remote',
      country: 'United States',
      descriptionText: 'US Remote only. Go, Kubernetes, gRPC, distributed storage.',
      experienceMin: 7,
      experienceMax: 10,
      postedAt: d(2),
      applyUrl: 'https://jobs.ashbyhq.com/westcoastcloud/16',
      source: 'sample',
    },
    {
      title: 'Unpaid Web Development Intern',
      company: 'FreeInternHub',
      locations: ['Remote, India'],
      remoteType: 'remote',
      country: 'India',
      descriptionText: 'Unpaid internship learning HTML, CSS, React basics.',
      experienceMin: 0,
      experienceMax: 0,
      employmentType: 'internship',
      postedAt: d(2),
      applyUrl: 'https://example.org/jobs/17',
      source: 'sample',
    },
    {
      title: 'Chartered Accountant & Tax Lead',
      company: 'LedgerCorp',
      locations: ['Delhi, India'],
      remoteType: 'onsite',
      country: 'India',
      descriptionText: 'GST filings, statutory audits, IFRS reconciliation, payroll.',
      experienceMin: 4,
      experienceMax: 8,
      postedAt: d(4),
      applyUrl: 'https://example.org/jobs/18',
      source: 'sample',
    },
    {
      title: 'SWE-2 (Distributed Systems / Java)',
      company: 'Atlassian',
      locations: ['Bengaluru, India', 'Remote, India'],
      remoteType: 'remote',
      country: 'India',
      descriptionText: 'Java, Spring Boot, Microservices, Kafka, AWS, DynamoDB, Docker.',
      experienceMin: 2,
      experienceMax: 5,
      postedAt: d(1),
      applyUrl: 'https://jobs.lever.co/atlassian/19',
      source: 'sample',
    },
    {
      title: 'AI / LLM Engineer (RAG & Vector Search)',
      company: 'VectorMind',
      locations: ['Remote (Worldwide)'],
      remoteType: 'remote',
      country: 'Worldwide',
      descriptionText: 'Python, Node.js, LangChain, Qdrant, PostgreSQL, REST APIs, prompt eval.',
      experienceMin: 1,
      experienceMax: 4,
      postedAt: d(0),
      applyUrl: 'https://jobs.ashbyhq.com/vectormind/20',
      source: 'sample',
    },
  ];
}
