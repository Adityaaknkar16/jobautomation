import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { User } from '../src/models/User.js';
import { validatePasswordStrength } from '../src/utils/passwordPolicy.js';
import {
  buildOtpAuthUri,
  generateRecoveryCodes,
  generateTotpCode,
  generateTotpSecret,
  verifyTotpCode,
} from '../src/utils/totp.js';
import { generateOpaqueToken, hashOpaqueToken } from '../src/utils/encryption.js';

describe('auth security primitives (argon2id, password policy, TOTP 2FA)', () => {
  it('hashes and verifies passwords using argon2id', async () => {
    const hash = await User.hashPassword('Strong#Passphrase99');
    assert.ok(hash.startsWith('$argon2id$'));

    const instance = new User({ passwordHash: hash });
    assert.equal(await instance.comparePassword('Strong#Passphrase99'), true);
    assert.equal(await instance.comparePassword('WrongPassword123!'), false);
  });

  it('enforces minimum length, variety, and breach blocklist', async () => {
    const tooShort = await validatePasswordStrength('Abc123!');
    assert.equal(tooShort.valid, false);

    const breached = await validatePasswordStrength('password1234', { checkHibp: false });
    assert.equal(breached.valid, false);

    const containsEmail = await validatePasswordStrength('AaravSharma99!', {
      email: 'aaravsharma@example.com',
      checkHibp: false,
    });
    assert.equal(containsEmail.valid, false);

    const strong = await validatePasswordStrength('C0rrect!HorseBattery', {
      email: 'user@example.com',
      checkHibp: false,
    });
    assert.equal(strong.valid, true);
  });

  it('generates and verifies RFC 6238 TOTP codes across +/- 1 drift window', () => {
    const secret = generateTotpSecret();
    assert.ok(secret.length >= 26);

    const uri = buildOtpAuthUri({ secret, accountLabel: 'user@example.com' });
    assert.match(uri, /^otpauth:\/\/totp\/JobPilot:user%40example\.com/);

    const nowMs = 1_750_000_000_000;
    const currentCode = generateTotpCode(secret, { timestampMs: nowMs });
    assert.match(currentCode, /^\d{6}$/);

    assert.equal(verifyTotpCode(secret, currentCode, { timestampMs: nowMs }), true);
    // Still valid 30 seconds later (within +/- 1 step window)
    assert.equal(verifyTotpCode(secret, currentCode, { timestampMs: nowMs + 30_000 }), true);
    // Rejected 90 seconds later (outside window)
    assert.equal(verifyTotpCode(secret, currentCode, { timestampMs: nowMs + 90_000 }), false);
    assert.equal(verifyTotpCode(secret, '000000', { timestampMs: nowMs }), false);
  });

  it('generates single-use recovery codes and opaque token hashes', () => {
    const codes = generateRecoveryCodes(8);
    assert.equal(codes.length, 8);
    for (const c of codes) {
      assert.match(c, /^[0-9A-F]{4}-[0-9A-F]{4}$/);
    }

    const { raw, hash } = generateOpaqueToken(32);
    assert.equal(hashOpaqueToken(raw), hash);
    assert.notEqual(raw, hash);
  });
});
