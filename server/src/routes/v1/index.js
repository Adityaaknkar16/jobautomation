import express from 'express';
import authRoutes from './auth.routes.js';
import passkeyRoutes from './passkeys.routes.js';
import profileRoutes from './profile.routes.js';
import resumesRoutes from './resumes.routes.js';
import jobsRoutes from './jobs.routes.js';
import applicationsRoutes from './applications.routes.js';
import accountRoutes from './account.routes.js';
import aiSpendingRoutes from './aiSpending.routes.js';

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

export default router;
