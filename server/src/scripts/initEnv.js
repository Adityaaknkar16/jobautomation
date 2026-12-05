import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../../..');
const targetEnvPath = path.join(repoRoot, '.env');

const force = process.argv.includes('--force');

if (fs.existsSync(targetEnvPath) && !force) {
  console.log('[setup:env] .env already exists. Pass --force to regenerate.');
  process.exit(0);
}

const randomHex = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');
const randomPass = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');

const mongoUser = 'jobpilot_app';
const mongoPassword = randomPass(24);
const redisPassword = randomPass(24);
const masterKeyHex = randomHex(32);

const content = `# Generated locally by npm run setup:env — NEVER commit this file.
NODE_ENV=development
PORT=5000
CLIENT_ORIGIN=http://localhost:5173
EXTRA_ALLOWED_ORIGINS=
WEBAUTHN_RP_ID=localhost
WEBAUTHN_RP_NAME=JobPilot

MONGO_ROOT_USER=${mongoUser}
MONGO_ROOT_PASSWORD=${mongoPassword}
REDIS_PASSWORD=${redisPassword}

MONGODB_URI=mongodb://${mongoUser}:${encodeURIComponent(mongoPassword)}@127.0.0.1:27017/jobpilot?authSource=admin
REDIS_URL=redis://:${encodeURIComponent(redisPassword)}@127.0.0.1:6379

JWT_ACCESS_SECRET=${randomHex(48)}
JWT_REFRESH_SECRET=${randomHex(48)}
ACCESS_TOKEN_EXPIRES_IN=15m
REFRESH_TOKEN_EXPIRES_DAYS=30
FILE_SIGNING_SECRET=${randomHex(32)}
EMAIL_HASH_SECRET=${randomHex(32)}

ENCRYPTION_ACTIVE_KEY_VERSION=k1
ENCRYPTION_MASTER_KEYS=k1:${masterKeyHex}

REQUIRE_EMAIL_VERIFICATION=false
SMTP_HOST=
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=
SMTP_PASS=
MAIL_FROM=JobPilot <no-reply@jobpilot.local>

OPENROUTER_API_KEY=
GEMINI_API_KEY=

INBOUND_EMAIL_DOMAIN=inbox.jobpilot.local
INBOUND_WEBHOOK_SECRET=${randomHex(32)}
TELEGRAM_BOT_TOKEN=
TELEGRAM_WEBHOOK_SECRET=${randomHex(32)}
CRON_SECRET=${randomHex(32)}

SEED_DEMO_EMAIL=demo@jobpilot.dev
SEED_DEMO_PASSWORD=

GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REDIRECT_URI=http://localhost:5000/api/v1/gmail/callback

VITE_API_URL=http://localhost:5000/api/v1
`;

fs.writeFileSync(targetEnvPath, content, { mode: 0o600 });
console.log('[setup:env] Created .env with fresh random secrets (mode 0600).');
console.log('[setup:env] Note: Set SEED_DEMO_PASSWORD in .env before running `npm run seed`.');
