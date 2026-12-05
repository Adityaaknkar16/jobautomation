/**
 * Redact personal identifiers (email, phone, address/PIN, date of birth)
 * before sending resume or profile text to an external AI provider when Privacy Mode is enabled.
 */
export function scrubPIIForAI(text, profile = {}) {
  if (!text || typeof text !== 'string') return '';

  let scrubbed = text;

  // Redact explicit profile values if provided
  const exactValues = [
    profile.email,
    profile.phone,
    profile.pin,
    profile.city && profile.state ? `${profile.city}, ${profile.state}` : '',
  ].filter((v) => typeof v === 'string' && v.trim().length >= 4);

  for (const val of exactValues) {
    const escaped = val.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    scrubbed = scrubbed.replace(new RegExp(escaped, 'gi'), '[REDACTED_CONTACT]');
  }

  // Emails
  scrubbed = scrubbed.replace(
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
    '[REDACTED_EMAIL]'
  );

  // Phone numbers (international and domestic formats)
  scrubbed = scrubbed.replace(
    /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)\d{3,5}[\s.-]?\d{4}/g,
    '[REDACTED_PHONE]'
  );

  // Explicit Date of Birth lines/mentions
  scrubbed = scrubbed.replace(
    /\b(?:DOB|Date of Birth|Birth\s*Date)\s*[:\-]?\s*[^\n,;]+/gi,
    'DOB: [REDACTED_DOB]'
  );

  // Explicit Address / PIN / Postal lines
  scrubbed = scrubbed.replace(
    /\b(?:Address|Residential Address|Permanent Address|Pin\s*Code|Postal\s*Code)\s*[:\-]?\s*[^\n]+/gi,
    'Address: [REDACTED_ADDRESS]'
  );

  return scrubbed;
}
