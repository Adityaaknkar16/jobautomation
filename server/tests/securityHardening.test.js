import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { containsDangerousOperators } from '../src/middleware/sanitize.js';
import { scrubPIIForAI } from '../src/utils/privacy.js';
import { redactSensitiveText } from '../src/utils/logger.js';

describe('application hardening (NoSQL injection, privacy scrubber, CSRF, headers)', () => {
  let server;
  let baseUrl;

  before(async () => {
    const app = createApp();
    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(() => {
    server?.close();
  });

  it('detects MongoDB operator keys ($) and dotted injection paths', () => {
    assert.equal(containsDangerousOperators({ email: { $ne: '' } }), true);
    assert.equal(containsDangerousOperators({ nested: [{ 'user.role': 'admin' }] }), true);
    assert.equal(containsDangerousOperators({ company: 'Acme', skills: ['Node.js'] }), false);
  });

  it('scrubs PII (email, phone, DOB, address/PIN) in Privacy Mode without stripping skills', () => {
    const resume = `Aarav Sharma
Email: aarav@example.com | Phone: +91 98765 43210
DOB: 1998-04-12
Address: 14 MG Road, Bengaluru 560001
Skills: Node.js, MongoDB, React`;

    const scrubbed = scrubPIIForAI(resume, {
      email: 'aarav@example.com',
      phone: '+91 98765 43210',
      pin: '560001',
    });

    assert.ok(!scrubbed.includes('aarav@example.com'));
    assert.ok(!scrubbed.includes('98765'));
    assert.ok(!scrubbed.includes('1998-04-12'));
    assert.ok(!scrubbed.includes('560001'));
    assert.ok(scrubbed.includes('Node.js, MongoDB, React'));
  });

  it('serves health check with Helmet CSP headers and blocks unauthenticated protected routes', async () => {
    const healthRes = await fetch(`${baseUrl}/api/v1/health`);
    assert.equal(healthRes.status, 200);
    assert.ok(healthRes.headers.get('content-security-policy'));
    assert.equal(healthRes.headers.get('x-powered-by'), null);

    const unauthRes = await fetch(`${baseUrl}/api/v1/jobs`);
    assert.equal(unauthRes.status, 401);
  });

  it('blocks NoSQL operator payloads before reaching route logic', async () => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: { $ne: '' }, password: 'abc' }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error.code, 'UNSAFE_INPUT');
  });

  it('enforces double-submit CSRF token when cookie credentials are present', async () => {
    const csrfRes = await fetch(`${baseUrl}/api/v1/auth/csrf`);
    assert.equal(csrfRes.status, 200);
    const csrfJson = await csrfRes.json();
    const csrfToken = csrfJson.data.csrfToken;
    assert.ok(csrfToken.length >= 20);

    const blocked = await fetch(`${baseUrl}/api/v1/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jobpilot_access=dummy; jobpilot_csrf=${csrfToken}`,
      },
      body: JSON.stringify({ name: 'Test' }),
    });
    assert.equal(blocked.status, 403);
    const blockedJson = await blocked.json();
    assert.equal(blockedJson.error.code, 'CSRF_MISSING');

    const mismatch = await fetch(`${baseUrl}/api/v1/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `jobpilot_access=dummy; jobpilot_csrf=${csrfToken}`,
        'X-CSRF-Token': 'wrong-token',
      },
      body: JSON.stringify({ name: 'Test' }),
    });
    assert.equal(mismatch.status, 403);
    const mismatchJson = await mismatch.json();
    assert.equal(mismatchJson.error.code, 'CSRF_INVALID');
  });

  it('redacts connection string credentials and does not expose dev-outbox over HTTP', async () => {
    const scrubbed = redactSensitiveText(
      'Failed connecting to mongodb://jobpilot_app:SuperSecretPass@127.0.0.1:27017/jobpilot with Bearer tok_123'
    );
    assert.ok(!scrubbed.includes('SuperSecretPass'));
    assert.ok(!scrubbed.includes('tok_123'));
    assert.ok(scrubbed.includes('[REDACTED]'));

    const res = await fetch(`${baseUrl}/api/v1/auth/dev-outbox`);
    assert.equal(res.status, 404);
  });

  it('handles Vercel CORS origins and preflight cleanly when ALLOW_VERCEL_PREVIEWS=true without VERCEL_PREVIEW_SCOPE', async () => {
    const { env } = await import('../src/config/env.js');
    const prevAllow = env.allowVercelPreviews;
    const prevScope = env.vercelPreviewScope;
    env.allowVercelPreviews = true;
    env.vercelPreviewScope = '';

    let corsServer;
    try {
      const corsApp = createApp();
      const corsBaseUrl = await new Promise((resolve) => {
        corsServer = http.createServer(corsApp);
        corsServer.listen(0, '127.0.0.1', () => {
          resolve(`http://127.0.0.1:${corsServer.address().port}`);
        });
      });

      const previewOrigin = 'https://jobpilot-two-green.vercel.app';
      const preflight = await fetch(`${corsBaseUrl}/api/v1/resumes/master`, {
        method: 'OPTIONS',
        headers: {
          Origin: previewOrigin,
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'Content-Type, X-CSRF-Token',
        },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), previewOrigin);
      assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
    } finally {
      corsServer?.close();
      env.allowVercelPreviews = prevAllow;
      env.vercelPreviewScope = prevScope;
    }
  });
});
