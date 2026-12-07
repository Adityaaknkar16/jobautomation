import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(serverDir, '..');

describe('Render + Vercel deployment readiness', () => {
  it('excludes parent file:.. self-references from packages/lockfiles and declares Node >= 20 engines', () => {
    const serverPkg = JSON.parse(fs.readFileSync(path.join(serverDir, 'package.json'), 'utf8'));
    const clientPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'client', 'package.json'), 'utf8')
    );
    const serverLock = JSON.parse(
      fs.readFileSync(path.join(serverDir, 'package-lock.json'), 'utf8')
    );
    const clientLock = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'client', 'package-lock.json'), 'utf8')
    );

    assert.equal(serverPkg.dependencies?.jobpilot, undefined);
    assert.equal(clientPkg.dependencies?.jobpilot, undefined);
    assert.equal(serverLock.packages?.['']?.dependencies?.jobpilot, undefined);
    assert.equal(clientLock.packages?.['']?.dependencies?.jobpilot, undefined);
    assert.equal(serverLock.packages?.['..'], undefined);
    assert.equal(clientLock.packages?.['..'], undefined);
    assert.equal(serverLock.packages?.['node_modules/jobpilot'], undefined);
    assert.equal(clientLock.packages?.['node_modules/jobpilot'], undefined);
    assert.ok(serverPkg.engines?.node, 'server/package.json must declare engines.node');
    assert.ok(clientPkg.engines?.node, 'client/package.json must declare engines.node');
  });

  it('includes valid Vercel SPA fallback rewrite and Render blueprint config', () => {
    const vercelConfig = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'client', 'vercel.json'), 'utf8')
    );
    assert.ok(
      vercelConfig.rewrites?.some((r) => r.source === '/(.*)' && r.destination === '/index.html'),
      'client/vercel.json must rewrite SPA routes to /index.html'
    );

    const renderYaml = fs.readFileSync(path.join(repoRoot, 'render.yaml'), 'utf8');
    assert.match(renderYaml, /rootDir:\s*server/);
    assert.match(renderYaml, /healthCheckPath:\s*\/healthz/);
  });

  it('boots production env without REDIS_URL or SMTP_HOST, normalizes origins, and enforces mailer strict flag', () => {
    const hex32 = () => crypto.randomBytes(32).toString('hex');
    const envUrl = pathToFileURL(path.join(serverDir, 'src', 'config', 'env.js')).href;
    const mailerUrl = pathToFileURL(path.join(serverDir, 'src', 'services', 'mailer.js')).href;

    const script = `
      import assert from 'node:assert/strict';
      const { env } = await import(${JSON.stringify(envUrl)});
      const { sendTransactionalEmail } = await import(${JSON.stringify(mailerUrl)});

      assert.equal(env.isProd, true);
      assert.equal(env.clientOrigin, 'https://jobpilot-ui.vercel.app');
      assert.deepEqual(env.extraAllowedOrigins, ['https://custom.jobpilot.dev']);
      assert.equal(env.allowVercelPreviews, true);
      assert.equal(env.webAuthnRpId, 'jobpilot-ui.vercel.app');
      assert.equal(env.redisUrl, '');
      assert.equal(env.requireEmailVerification, false);

      const nonStrict = await sendTransactionalEmail({
        to: 'candidate@example.com',
        subject: 'Hello',
        text: 'Body',
        meta: { kind: 'test' },
      });
      assert.equal(nonStrict.delivered, false);
      assert.equal(nonStrict.transport, 'unconfigured');

      await assert.rejects(
        () =>
          sendTransactionalEmail({
            to: 'candidate@example.com',
            subject: 'Hello',
            text: 'Body',
            meta: { kind: 'test' },
            strict: true,
          })
      );
      console.log('OK');
    `;

    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: os.tmpdir(),
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: '4000',
        CLIENT_ORIGIN: 'https://jobpilot-ui.vercel.app///',
        EXTRA_ALLOWED_ORIGINS: 'https://custom.jobpilot.dev/',
        ALLOW_VERCEL_PREVIEWS: 'true',
        WEBAUTHN_RP_ID: '',
        WEBAUTHN_RP_NAME: 'JobPilot',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/jobpilot_deploy_test',
        ENCRYPTION_ACTIVE_KEY_VERSION: 'k1',
        ENCRYPTION_MASTER_KEYS: `k1:${hex32()}`,
        JWT_ACCESS_SECRET: hex32(),
        JWT_REFRESH_SECRET: hex32(),
        FILE_SIGNING_SECRET: hex32(),
        EMAIL_HASH_SECRET: hex32(),
        INBOUND_WEBHOOK_SECRET: hex32(),
        TELEGRAM_WEBHOOK_SECRET: hex32(),
        CRON_SECRET: hex32(),
        REDIS_URL: '',
        SMTP_HOST: '',
        SMTP_PORT: '',
        SMTP_USER: '',
        SMTP_PASS: '',
        REQUIRE_EMAIL_VERIFICATION: '',
      },
    });

    assert.match(out, /OK/);
  });
});
