import pino from 'pino';
import { env } from '../config/env.js';

export function redactSensitiveText(input = '') {
  return String(input || '')
    .replace(/(mongodb(?:\+srv)?:\/\/[^:\s/]+:)([^@\s]+)(@)/gi, '$1[REDACTED]$3')
    .replace(/(rediss?:\/\/[^:\s]*:)([^@\s]+)(@)/gi, '$1[REDACTED]$3')
    .replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]+/gi, '$1[REDACTED]');
}

export const logger = pino({
  level: env.nodeEnv === 'test' ? 'silent' : process.env.LOG_LEVEL || 'info',
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-csrf-token"]',
      'res.headers["set-cookie"]',
      '*.password',
      '*.passwordHash',
      '*.token',
      '*.csrfToken',
      '*.verifyToken',
      '*.resetToken',
      '*.panicToken',
      '*.accessToken',
      '*.refreshToken',
      '*.tempToken',
      '*.secret',
      '*.apiKey',
      '*.apiKeyEncrypted',
      '*.publicKeyEncrypted',
      '*.rawText',
      '*.jdText',
      '*.notes',
      '*.email',
      '*.phone',
      '*.pin',
      '*.currentCTC',
      '*.expectedCTC',
      '*.dataKeyCiphertext',
      '*.twoFactorSecretEncrypted',
      '*.twoFactorPendingSecretEncrypted',
      '*.twoFactorRecoveryCodeHashes',
      '*.recoveryCodes',
      '*.MONGODB_URI',
      '*.REDIS_URL',
      '*.ENCRYPTION_MASTER_KEYS',
    ],
    censor: '[REDACTED]',
  },
});

/**
 * Minimal HTTP request logger that avoids logging query strings, bodies, cookies, or PII.
 */
export function requestLoggerMiddleware(req, res, next) {
  const start = Date.now();
  res.on('finish', () => {
    const reqPath = req.baseUrl + req.path;
    if ((reqPath === '/healthz' || reqPath === '/api/v1/healthz') && res.statusCode < 400) {
      return;
    }
    logger.info({
      method: req.method,
      path: reqPath,
      statusCode: res.statusCode,
      durationMs: Date.now() - start,
    });
  });
  next();
}
