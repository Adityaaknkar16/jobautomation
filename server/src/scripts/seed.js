import { connectDB, disconnectDB } from '../config/db.js';
import { env } from '../config/env.js';
import { User } from '../models/User.js';
import { Profile } from '../models/Profile.js';
import { Resume } from '../models/Resume.js';
import { SavedAnswer } from '../models/SavedAnswer.js';
import { Job } from '../models/Job.js';
import { Application } from '../models/Application.js';
import { PublicJob } from '../models/PublicJob.js';
import { ensureStorageIndexes } from '../services/storage/ensureIndexes.js';
import { saveJobsBatch } from '../services/storage/saveJobService.js';
import { upsertUserJobForSharedJob } from '../services/storage/userJobRepository.js';
import { parseResumeSections } from '../services/resumeParser.js';
import {
  computeBlindIndex,
  decryptDataKey,
  encryptDataKey,
  encryptField,
  generateDataKey,
} from '../utils/encryption.js';
import {
  encryptHistoryNote,
  encryptJobFields,
  encryptProfileFields,
  encryptResumeFields,
  encryptSavedAnswerFields,
} from '../services/fieldCrypto.js';
import { validatePasswordStrength } from '../utils/passwordPolicy.js';

const DEMO_EMAIL = (process.env.SEED_DEMO_EMAIL || 'demo@jobpilot.dev').trim().toLowerCase();
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD || '';

const SAMPLE_RESUME_TEXT = `Aarav Sharma
Bengaluru, India | aarav.sharma@example.com | +91 98765 43210
https://linkedin.com/in/aaravsharma | https://github.com/aaravsharma

Summary
Full-Stack Software Engineer with 4 years of experience building scalable MERN applications, REST APIs, and internal developer platforms.

Skills
JavaScript, TypeScript, React, Node.js, Express, MongoDB, PostgreSQL, Docker, Tailwind CSS, Redis

Experience
Software Engineer II, FinStack Technologies (2023 - Present)
- Built Node.js and Express billing microservices processing 120k daily events with MongoDB and Redis.
- Migrated legacy React dashboard to TanStack Query, reducing redundant API calls by 45%.

Software Engineer, CloudCraft Labs (2021 - 2023)
- Implemented role-based authentication and PDF reporting workflows using Express and React.

Education
B.Tech in Computer Science, NIT Surathkal (2021)`;

async function seed() {
  if (!DEMO_PASSWORD) {
    throw new Error(
      'SEED_DEMO_PASSWORD must be set in your local .env or environment before running seed.'
    );
  }
  const strength = await validatePasswordStrength(DEMO_PASSWORD, {
    email: DEMO_EMAIL,
    checkHibp: false,
  });
  if (!strength.valid) {
    throw new Error(`SEED_DEMO_PASSWORD rejected by password policy: ${strength.reason}`);
  }

  await connectDB(env.mongodbUri);
  await ensureStorageIndexes();

  const emailHash = computeBlindIndex(DEMO_EMAIL);
  let user = await User.findOne({ emailHash }).select('+dataKeyCiphertext');
  let dek;

  if (!user) {
    dek = generateDataKey();
    const passwordHash = await User.hashPassword(DEMO_PASSWORD);
    user = await User.create({
      name: 'Aarav Sharma',
      emailHash,
      emailEncrypted: encryptField(DEMO_EMAIL, dek),
      passwordHash,
      emailVerified: true,
      dataKeyCiphertext: encryptDataKey(dek),
      dataKeyVersion: env.activeMasterKeyVersion,
      privacyMode: true,
    });
    console.log('[seed] Created encrypted demo user.');
  } else {
    dek = decryptDataKey(user.dataKeyCiphertext);
    console.log('[seed] Demo user already exists; refreshing sample records.');
  }

  const encryptedProfile = encryptProfileFields(
    {
      email: DEMO_EMAIL,
      phone: '+91 98765 43210',
      city: 'Bengaluru',
      state: 'Karnataka',
      country: 'India',
      pin: '560001',
      linkedin: 'https://linkedin.com/in/aaravsharma',
      github: 'https://github.com/aaravsharma',
      portfolio: 'https://aaravsharma.dev',
      currentCTC: '24 LPA',
      expectedCTC: '32 LPA',
      workAuthorization: 'Authorized to work in India',
    },
    dek
  );

  await Profile.findOneAndUpdate(
    { userId: user._id },
    {
      $set: {
        userId: user._id,
        name: 'Aarav Sharma',
        currentCompany: 'FinStack Technologies',
        currentTitle: 'Software Engineer II',
        totalExperience: 4,
        noticePeriod: '30 days',
        education: 'B.Tech in Computer Science',
        college: 'NIT Surathkal',
        graduationYear: 2021,
        skills: ['JavaScript', 'TypeScript', 'React', 'Node.js', 'Express', 'MongoDB', 'Docker'],
        willingToRelocate: true,
        ...encryptedProfile,
      },
    },
    { upsert: true, new: true }
  );

  const structured = parseResumeSections(SAMPLE_RESUME_TEXT);
  const encryptedResume = encryptResumeFields(
    {
      originalFileName: 'aarav_sharma_resume.pdf',
      rawText: SAMPLE_RESUME_TEXT,
      structured,
    },
    dek
  );

  const masterResume = await Resume.findOneAndUpdate(
    { userId: user._id, isMaster: true },
    {
      $set: {
        userId: user._id,
        isMaster: true,
        baseCategory: 'Full-Stack',
        title: 'Master Resume (Full-Stack)',
        mimeType: 'application/pdf',
        ...encryptedResume,
      },
    },
    { upsert: true, new: true }
  );

  const existingAnswers = await SavedAnswer.countDocuments({ userId: user._id });
  if (existingAnswers === 0) {
    await SavedAnswer.insertMany([
      {
        userId: user._id,
        category: 'logistics',
        ...encryptSavedAnswerFields(
          {
            keyword: 'notice period',
            aliases: ['how soon can you join', 'earliest start date'],
            answer: 'My official notice period is 30 days, with flexibility for early buyout.',
          },
          dek
        ),
      },
      {
        userId: user._id,
        category: 'authorization',
        ...encryptSavedAnswerFields(
          {
            keyword: 'work authorization',
            aliases: ['require visa sponsorship', 'legally authorized'],
            answer: 'Authorized to work in India without sponsorship.',
          },
          dek
        ),
      },
    ]);
  }

  const existingJobs = await Job.countDocuments({ userId: user._id });
  if (existingJobs === 0) {
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    const sampleJobs = [
      {
        company: 'LinearFlow',
        title: 'Senior Full-Stack Engineer',
        link: 'https://jobs.example.com/linearflow-fullstack',
        source: 'Greenhouse',
        location: 'Remote',
        status: 'Interview',
        appliedAt: new Date(now - 5 * dayMs),
        followUpDate: new Date(now - 2 * dayMs),
        matchScore: 86,
        linkedResumeVersionId: masterResume._id,
        emailStyleUsed: 'Concise engineering outreach',
        notes: 'Completed technical screen; follow up with Sarah on system design slot.',
        jdText: 'Looking for React, Node.js, TypeScript, MongoDB, and REST API expertise.',
      },
      {
        company: 'StripeScale',
        title: 'Backend Engineer (Node.js)',
        link: 'https://jobs.example.com/stripescale-backend',
        source: 'Lever',
        location: 'Bengaluru, India',
        status: 'Applied',
        appliedAt: new Date(now - 1 * dayMs),
        followUpDate: new Date(now + 4 * dayMs),
        matchScore: 81,
        linkedResumeVersionId: masterResume._id,
        emailStyleUsed: 'Direct cold email',
        notes: 'Applied via company careers page.',
        jdText: 'Node.js, distributed systems, MongoDB, Redis, Docker.',
      },
      {
        company: 'DevPulse',
        title: 'Product Engineer',
        link: 'https://jobs.example.com/devpulse-product',
        source: 'Ashby',
        location: 'Hybrid - Bengaluru',
        status: 'Saved',
        followUpDate: null,
        matchScore: null,
        notes: 'Tailor resume before applying.',
        jdText: 'Full-stack TypeScript, React, Tailwind CSS, API design.',
      },
    ];

    for (let i = 0; i < sampleJobs.length; i += 1) {
      const item = sampleJobs[i];
      const encryptedJob = encryptJobFields(item, dek);
      const job = await Job.create({
        userId: user._id,
        company: item.company,
        title: item.title,
        source: item.source,
        status: item.status,
        followUpDate: item.followUpDate,
        matchScore: item.matchScore,
        linkedResumeVersionId: item.linkedResumeVersionId || null,
        emailStyleUsed: item.emailStyleUsed || '',
        appliedAt: item.appliedAt || null,
        order: i,
        ...encryptedJob,
      });

      const history = [
        {
          fromStatus: null,
          toStatus: 'Saved',
          noteEncrypted: encryptHistoryNote('Saved job', dek),
          source: 'seed',
        },
      ];
      if (job.status === 'Applied' || job.status === 'Interview') {
        history.push({
          fromStatus: 'Saved',
          toStatus: 'Applied',
          noteEncrypted: encryptHistoryNote('Submitted application', dek),
          source: 'seed',
          changedAt: job.appliedAt,
        });
      }
      if (job.status === 'Interview') {
        history.push({
          fromStatus: 'Applied',
          toStatus: 'Interview',
          noteEncrypted: encryptHistoryNote('Invited to technical interview', dek),
          source: 'seed',
          changedAt: new Date(now - 3 * dayMs),
        });
      }

      await Application.create({
        userId: user._id,
        jobId: job._id,
        currentStatus: job.status,
        history,
      });
    }
    console.log(`[seed] Inserted ${sampleJobs.length} encrypted sample jobs.`);
  }

  // Also seed normalized shared public jobs (`jobs`) + user_jobs when collection is empty
  const existingSharedCount = await PublicJob.countDocuments();
  if (existingSharedCount === 0) {
    const seededPublic = await saveJobsBatch(
      [
        {
          title: 'Backend Software Engineer (Node.js & MongoDB)',
          company: 'Postman',
          applyUrl: 'https://boards.greenhouse.io/postman/jobs/900101',
          source: 'greenhouse',
          sourceJobId: '900101',
          location: 'Bengaluru, India',
          salaryRangeText: '20-28 LPA',
          employmentType: 'full_time',
          seniority: 'mid',
          skills: ['Node.js', 'MongoDB', 'TypeScript', 'Redis', 'Docker'],
          descriptionText: 'Design and scale API microservices with Node.js, MongoDB, Redis, and Docker in Bengaluru.',
          postedAt: new Date(Date.now() - 2 * 86400_000),
          confidence: 0.95,
        },
        {
          title: 'Full-Stack Developer (React & Node)',
          company: 'Linear',
          applyUrl: 'https://jobs.ashbyhq.com/linear/seed-102',
          source: 'ashby',
          sourceJobId: 'seed-102',
          location: 'Remote',
          remoteType: 'remote',
          salaryMin: 120000,
          salaryMax: 160000,
          currency: 'USD',
          salaryPeriod: 'year',
          employmentType: 'full_time',
          skills: ['React', 'TypeScript', 'Node.js', 'PostgreSQL'],
          descriptionText: 'Build collaborative engineering workflows in TypeScript, React, and Node.js.',
          postedAt: new Date(Date.now() - 1 * 86400_000),
          confidence: 0.95,
        },
      ],
      { sourceName: 'seed' }
    );

    for (const pubJob of seededPublic.jobs) {
      await upsertUserJobForSharedJob({
        userId: user._id,
        jobId: pubJob._id,
        matchScore: 84,
        verdict: 'yes',
        whyMatched: ['Seeded strong full-stack skills overlap'],
        whatsMissing: [],
        source: 'seed',
      });
    }
    console.log(`[seed] Inserted ${seededPublic.jobs.length} shared public job(s) & linked user_jobs.`);
  }

  console.log('[seed] Completed successfully using SEED_DEMO_EMAIL / SEED_DEMO_PASSWORD from env.');
  await disconnectDB();
}

seed().catch(async (err) => {
  console.error('[seed] Failed:', err.message);
  await disconnectDB();
  process.exit(1);
});
