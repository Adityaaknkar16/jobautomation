import express from 'express';
import authRoutes from './auth.routes.js';
import passkeyRoutes from './passkeys.routes.js';
import profileRoutes from './profile.routes.js';
import resumesRoutes from './resumes.routes.js';
import jobsRoutes from './jobs.routes.js';
import applicationsRoutes from './applications.routes.js';
import accountRoutes from './account.routes.js';
import aiSpendingRoutes from './aiSpending.routes.js';
import aiRoutes from './ai.routes.js';
import exportRoutes from './export.routes.js';
import draftsRoutes from './drafts.routes.js';
import snippetsRoutes from './snippets.routes.js';
import sourcesRoutes from './sources.routes.js';
import sourceRegistryRoutes from './sourceRegistry.routes.js';
import discoverRoutes from './discover.routes.js';
import discoveryRunsRoutes from './discoveryRuns.routes.js';
import roleProfileRoutes from './roleProfile.routes.js';
import alertsRoutes from './alerts.routes.js';
import inboundEmailRoutes from './inboundEmail.routes.js';
import telegramRoutes from './telegram.routes.js';
import internalRoutes from './internal.routes.js';
import extensionTokensRoutes from './extensionTokens.routes.js';
import extensionRoutes from './extension.routes.js';
import interviewPrepRoutes from './interviewPrep.routes.js';
import mockInterviewsRoutes from './mockInterviews.routes.js';
import debriefsRoutes from './debriefs.routes.js';
import offersRoutes from './offers.routes.js';
import contactsRoutes from './contacts.routes.js';
import growthRoutes from './growth.routes.js';
import googleOAuthRoutes from './googleOAuth.routes.js';

const router = express.Router();

const healthPayload = () => ({
  success: true,
  data: {
    status: 'ok',
    service: 'jobpilot-api',
    version: 'v1',
    timestamp: new Date().toISOString(),
  },
});

router.get('/health', (_req, res) => res.json(healthPayload()));
router.get('/healthz', (_req, res) => res.json(healthPayload()));

router.use('/auth', authRoutes);
router.use('/passkeys', passkeyRoutes);
router.use('/profile', profileRoutes);
router.use('/resumes', resumesRoutes);
router.use('/jobs', jobsRoutes);
router.use('/applications', applicationsRoutes);
router.use('/account', accountRoutes);
router.use('/ai/spending', aiSpendingRoutes);
router.use('/ai', aiRoutes);
router.use('/export', exportRoutes);
router.use('/drafts', draftsRoutes);
router.use('/snippets', snippetsRoutes);
router.use('/sources', sourcesRoutes);
router.use('/source-registry', sourceRegistryRoutes);
router.use('/discover', discoverRoutes);
router.use('/discovery', discoveryRunsRoutes);
router.use('/role-profile', roleProfileRoutes);
router.use('/alerts', alertsRoutes);
router.use('/inbound-email', inboundEmailRoutes);
router.use('/telegram', telegramRoutes);
router.use('/internal', internalRoutes);
router.use('/extension-tokens', extensionTokensRoutes);
router.use('/extension', extensionRoutes);
router.use('/interview-prep', interviewPrepRoutes);
router.use('/mock-interviews', mockInterviewsRoutes);
router.use('/debriefs', debriefsRoutes);
router.use('/offers', offersRoutes);
router.use('/contacts', contactsRoutes);
router.use('/growth', growthRoutes);
router.use('/google', googleOAuthRoutes);
// Alias supporting default GOOGLE_REDIRECT_URI in .env.example (/api/v1/gmail/callback)
router.get('/gmail/callback', (req, res) => {
  const qs = new URLSearchParams(req.query).toString();
  return res.redirect(307, `/api/v1/google/callback${qs ? `?${qs}` : ''}`);
});

export default router;
