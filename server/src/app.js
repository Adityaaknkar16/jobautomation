import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import { ApiError } from './utils/apiError.js';
import { apiLimiter } from './middleware/rateLimit.js';
import { sanitizeNoSqlMiddleware } from './middleware/sanitize.js';
import { requireCsrfForCookies } from './middleware/csrf.js';
import { requestLoggerMiddleware } from './utils/logger.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import v1Router from './routes/v1/index.js';

/**
 * Create and configure the Express application without binding a network port.
 */
export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: [
            "'self'",
            env.clientOrigin,
            ...(!env.isProd ? ['http://localhost:*', 'http://127.0.0.1:*'] : []),
          ],
          frameAncestors: ["'none'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
        },
      },
      hsts: env.isProd
        ? { maxAge: 31536000, includeSubDomains: true, preload: true }
        : false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  const allowedOrigins = new Set([env.clientOrigin, ...env.extraAllowedOrigins]);
  const devLocalOriginRegex = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i;
  const devChromeExtensionRegex = /^chrome-extension:\/\/[a-p]{32}$/;
  // Scope Vercel previews to team slug when VERCEL_PREVIEW_SCOPE is set; otherwise allow *.vercel.app when ALLOW_VERCEL_PREVIEWS=true
  const vercelPreviewScope = String(env.vercelPreviewScope || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '');
  const vercelPreviewRegex = vercelPreviewScope
    ? new RegExp(`^https:\\/\\/[a-z0-9-]+-${vercelPreviewScope}\\.vercel\\.app$`, 'i')
    : /^https:\/\/[a-z0-9-]+\.vercel\.app$/i;

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (
          allowedOrigins.has(origin) ||
          (env.allowVercelPreviews && Boolean(vercelPreviewRegex?.test(origin))) ||
          (!env.isProd && (devLocalOriginRegex.test(origin) || devChromeExtensionRegex.test(origin)))
        ) {
          return callback(null, true);
        }
        return callback(ApiError.forbidden(`Origin ${origin} is not allowed by CORS.`, 'CORS_BLOCKED'));
      },
      credentials: true,
      exposedHeaders: ['Content-Disposition'],
    })
  );

  app.use(requestLoggerMiddleware);
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        if (req.originalUrl?.startsWith('/api/v1/inbound-email/webhook')) {
          req.rawBody = buf.toString('utf8');
        }
      },
    })
  );
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  app.use(cookieParser());
  app.use(sanitizeNoSqlMiddleware);
  app.use('/api', apiLimiter);
  app.use('/api', requireCsrfForCookies);

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true, service: 'jobpilot-api', timestamp: new Date().toISOString() });
  });

  app.use('/api/v1', v1Router);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
