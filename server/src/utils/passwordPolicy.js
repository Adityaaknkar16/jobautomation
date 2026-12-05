import crypto from 'node:crypto';
import { safeFetch } from './ssrf.js';

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;

// Built-in offline blocklist of common breached passwords
const COMMON_BREACHED_PASSWORDS = new Set([
  '1234567890',
  '12345678901',
  '123456789012',
  'password123',
  'password1234',
  'qwerty12345',
  'admin123456',
  'letmein1234',
  'welcome1234',
  'iloveyou123',
  'abc12345678',
  '0000000000',
  '1111111111',
  'jobpilot123',
  'changeme123',
  'passw0rd123',
]);

/**
 * Validate password minimum length, character variety, and check against common breached passwords.
 * Optionally queries HaveIBeenPwned k-anonymity range API if enabled via env.
 */
export async function validatePasswordStrength(
  password,
  { email = '', checkHibp = process.env.ENABLE_HIBP_CHECK === 'true' } = {}
) {
  if (typeof password !== 'string') {
    return { valid: false, reason: 'Password must be a string.' };
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      valid: false,
      reason: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
    };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      valid: false,
      reason: `Password cannot exceed ${MAX_PASSWORD_LENGTH} characters.`,
    };
  }

  const lower = password.toLowerCase();
  if (COMMON_BREACHED_PASSWORDS.has(lower)) {
    return {
      valid: false,
      reason: 'This password appears in common breach lists. Choose a stronger passphrase.',
    };
  }

  if (email) {
    const emailLocal = email.split('@')[0]?.toLowerCase();
    if (emailLocal && emailLocal.length >= 4 && lower.includes(emailLocal)) {
      return {
        valid: false,
        reason: 'Password should not contain your email username.',
      };
    }
  }

  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasDigit = /\d/.test(password);
  const hasSymbol = /[^a-zA-Z0-9]/.test(password);
  const categories = [hasLower, hasUpper, hasDigit, hasSymbol].filter(Boolean).length;

  if (categories < 3) {
    return {
      valid: false,
      reason: 'Use at least 3 of: uppercase letters, lowercase letters, numbers, or symbols.',
    };
  }

  if (checkHibp) {
    try {
      const sha1 = crypto.createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
      const prefix = sha1.slice(0, 5);
      const suffix = sha1.slice(5);
      const res = await safeFetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
        allowedHosts: ['api.pwnedpasswords.com'],
        timeoutMs: 3000,
        maxBytes: 256 * 1024,
      });
      if (res.ok && res.text.includes(`${suffix}:`)) {
        return {
          valid: false,
          reason: 'This password was found in a public data breach. Choose a different password.',
        };
      }
    } catch {
      // Fail open on external network timeout while still enforcing local policy
    }
  }

  return { valid: true };
}
