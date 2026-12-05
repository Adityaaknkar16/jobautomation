import rateLimit from 'express-rate-limit';

function buildLimiter(windowMs, max, message) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMITED',
          message,
        },
      });
    },
  });
}

export const authLimiter = buildLimiter(
  15 * 60 * 1000,
  30,
  'Too many authentication attempts. Please try again in 15 minutes.'
);

export const aiLimiter = buildLimiter(
  15 * 60 * 1000,
  60,
  'AI request rate limit reached. Please wait before trying again.'
);

export const apiLimiter = buildLimiter(
  15 * 60 * 1000,
  600,
  'Too many requests. Please slow down.'
);
