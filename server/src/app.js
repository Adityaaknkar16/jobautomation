import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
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
          connectSrc: ["'self'", env.clientOrigin],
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

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (allowedOrigins.has(origin)) {
          return callback(null, true);
        }
        return callback(new Error(`Origin ${origin} is not allowed by CORS.`));
      },
      credentials: true,
    })
  );

  app.use(requestLoggerMiddleware);
  app.use(express.json({ limit: '2mb' }));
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
