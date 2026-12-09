import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, '../..');
const repoRoot = path.resolve(serverRoot, '..');

for (const envPath of [path.join(repoRoot, '.env'), path.join(serverRoot, '.env')]) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false });
  }
}

const nodeEnv = process.env.NODE_ENV || 'development';
const isProd = nodeEnv === 'production';

function requireOrDevEphemeral(varName, fallbackBytes = 32) {
  const value = process.env[varName];
  if (value) return value;
  if (isProd) {
    throw new Error(`${varName} environment variable is required in production.`);
  }
  return crypto.randomBytes(fallbackBytes).toString('hex');
}

function parseMasterKeys() {
  const rawList = process.env.ENCRYPTION_MASTER_KEYS;
  const keys = new Map();

  if (rawList) {
    for (const pair of rawList.split(',')) {
      const trimmed = pair.trim();
      if (!trimmed) continue;
      const idx = trimmed.indexOf(':');
      if (idx <= 0) {
        throw new Error('ENCRYPTION_MASTER_KEYS entries must follow version:64hex format.');
      }
      const version = trimmed.slice(0, idx).trim();
      const hex = trimmed.slice(idx + 1).trim();
      if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
        throw new Error(`Master key "${version}" must be a 64-character hex string.`);
      }
      keys.set(version, Buffer.from(hex, 'hex'));
    }
  } else if (process.env.ENCRYPTION_KEY) {
    if (!/^[0-9a-fA-F]{64}$/.test(process.env.ENCRYPTION_KEY)) {
      throw new Error('ENCRYPTION_KEY must be a 64-character hex string.');
    }
    keys.set('k1', Buffer.from(process.env.ENCRYPTION_KEY, 'hex'));
  } else {
    if (isProd) {
      throw new Error('ENCRYPTION_MASTER_KEYS is required in production.');
    }
    // Deterministic dev/test ephemeral key per process if env is unset
    keys.set('k1', crypto.randomBytes(32));
  }

  const activeVersion =
    process.env.ENCRYPTION_ACTIVE_KEY_VERSION || Array.from(keys.keys()).slice(-1)[0];
  if (!keys.has(activeVersion)) {
    throw new Error(
      `ENCRYPTION_ACTIVE_KEY_VERSION "${activeVersion}" is missing from ENCRYPTION_MASTER_KEYS.`
    );
  }

  return { masterKeys: keys, activeMasterKeyVersion: activeVersion };
}

const { masterKeys, activeMasterKeyVersion } = parseMasterKeys();

const normalizeOriginUrl = (url) => String(url || '').trim().replace(/\/+$/, '');

const extraOrigins = (process.env.EXTRA_ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => normalizeOriginUrl(s))
  .filter(Boolean);

const clientOrigin = normalizeOriginUrl(process.env.CLIENT_ORIGIN || 'http://localhost:5173');
const derivedRpId = (() => {
  try {
    return new URL(clientOrigin).hostname;
  } catch {
    return 'localhost';
  }
})();

export const env = {
  nodeEnv,
  isProd,
  port: Number(process.env.PORT || 5000),
  clientOrigin,
  extraAllowedOrigins: extraOrigins,
  webAuthnRpId: process.env.WEBAUTHN_RP_ID || derivedRpId,
  webAuthnRpName: process.env.WEBAUTHN_RP_NAME || 'JobPilot',
  webAuthnOrigins: Array.from(
    new Set([
      clientOrigin,
      ...extraOrigins,
      ...(!isProd
        ? ['http://localhost:5173', 'http://localhost:5174', 'http://127.0.0.1:5173', 'http://127.0.0.1:5174']
        : []),
    ])
  ),
  mongodbUri: isProd
    ? requireOrDevEphemeral('MONGODB_URI', 16)
    : process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/jobpilot',
  redisUrl: process.env.REDIS_URL || '',
  allowVercelPreviews: process.env.ALLOW_VERCEL_PREVIEWS === 'true',
  vercelPreviewScope: process.env.VERCEL_PREVIEW_SCOPE || '',

  jwtAccessSecret: requireOrDevEphemeral('JWT_ACCESS_SECRET', 48),
  jwtRefreshSecret: requireOrDevEphemeral('JWT_REFRESH_SECRET', 48),
  fileSigningSecret: requireOrDevEphemeral('FILE_SIGNING_SECRET', 32),
  emailHashSecret: requireOrDevEphemeral('EMAIL_HASH_SECRET', 32),
  accessTokenExpiresIn: process.env.ACCESS_TOKEN_EXPIRES_IN || '15m',
  refreshTokenExpiresDays: Number(process.env.REFRESH_TOKEN_EXPIRES_DAYS || 30),

  accessCookieName: 'jobpilot_access',
  refreshCookieName: 'jobpilot_refresh',
  csrfCookieName: 'jobpilot_csrf',

  masterKeys,
  activeMasterKeyVersion,

  requireEmailVerification:
    process.env.REQUIRE_EMAIL_VERIFICATION === 'true' ||
    (isProd && Boolean(process.env.SMTP_HOST) && process.env.REQUIRE_EMAIL_VERIFICATION !== 'false'),

  smtp: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || 'JobPilot <no-reply@jobpilot.local>',
  },

  storageDir: path.join(serverRoot, 'storage', 'encrypted-resumes'),

  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
  googleRedirectUri:
    process.env.GOOGLE_REDIRECT_URI || 'http://localhost:5000/api/v1/gmail/callback',
  openrouterApiKey: process.env.OPENROUTER_API_KEY || '',
  geminiApiKey: process.env.GEMINI_API_KEY || '',

  inboundEmailDomain: process.env.INBOUND_EMAIL_DOMAIN || 'inbox.jobpilot.local',
  inboundWebhookSecret: requireOrDevEphemeral('INBOUND_WEBHOOK_SECRET', 32),
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramWebhookSecret: requireOrDevEphemeral('TELEGRAM_WEBHOOK_SECRET', 32),
  cronSecret: requireOrDevEphemeral('CRON_SECRET', 32),

  discoveryContactUrl: process.env.DISCOVERY_CONTACT_URL || clientOrigin,
  discoveryUserAgent:
    process.env.DISCOVERY_USER_AGENT ||
    `JobPilotBot/2.0 (+${process.env.DISCOVERY_CONTACT_URL || clientOrigin}; personal-job-search)`,
  braveSearchApiKey: process.env.BRAVE_SEARCH_API_KEY || '',
  googleSearchApiKey: process.env.GOOGLE_SEARCH_API_KEY || '',
  googleSearchCx: process.env.GOOGLE_SEARCH_CX || '',
  serpApiKey: process.env.SERPAPI_KEY || '',
  adzunaAppId: process.env.ADZUNA_APP_ID || '',
  adzunaAppKey: process.env.ADZUNA_APP_KEY || '',
  joobleApiKey: process.env.JOOBLE_API_KEY || '',
  enableHeadlessBrowser: process.env.ENABLE_HEADLESS_BROWSER === 'true',
};
