const BLOCKED_INPUT_TYPES = new Set([
  'password',
  'hidden',
  'file',
  'submit',
  'button',
  'reset',
  'image',
  'checkbox',
  'radio',
]);

const SENSITIVE_FIELD_HINTS =
  /\b(password|passcode|otp|pin\s*code|cvv|card\s*number|credit\s*card|ssn|social\s*security|aadhaar|pan\s*card|passport|bank\s*account)\b/i;

function splitFullName(fullName = '') {
  const parts = String(fullName || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return { firstName: '', lastName: '' };
  if (parts.length === 1) return { firstName: parts[0], lastName: '' };
  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(' '),
  };
}

function buildFieldRules(profile = {}) {
  const { firstName, lastName } = splitFullName(profile.name || '');

  return [
    {
      key: 'firstName',
      label: 'First Name',
      value: firstName,
      autocomplete: ['given-name'],
      regex: /\b(first[\s_-]*name|given[\s_-]*name|fname)\b/i,
    },
    {
      key: 'lastName',
      label: 'Last Name',
      value: lastName,
      autocomplete: ['family-name'],
      regex: /\b(last[\s_-]*name|family[\s_-]*name|surname|lname)\b/i,
    },
    {
      key: 'fullName',
      label: 'Full Name',
      value: profile.name || '',
      autocomplete: ['name'],
      regex: /\b(full[\s_-]*name|your[\s_-]*name|candidate[\s_-]*name|applicant[\s_-]*name|^name$)\b/i,
    },
    {
      key: 'email',
      label: 'Email',
      value: profile.email || '',
      autocomplete: ['email'],
      regex: /\b(e-?mail|email[\s_-]*address)\b/i,
    },
    {
      key: 'phone',
      label: 'Phone',
      value: profile.phone || '',
      autocomplete: ['tel', 'tel-national'],
      regex: /\b(phone|mobile|cell|telephone|contact[\s_-]*number)\b/i,
    },
    {
      key: 'linkedin',
      label: 'LinkedIn URL',
      value: profile.linkedin || '',
      autocomplete: [],
      regex: /\blinkedin\b/i,
    },
    {
      key: 'github',
      label: 'GitHub URL',
      value: profile.github || '',
      autocomplete: [],
      regex: /\bgithub\b/i,
    },
    {
      key: 'portfolio',
      label: 'Portfolio / Website',
      value: profile.portfolio || '',
      autocomplete: ['url'],
      regex: /\b(portfolio|personal[\s_-]*website|website[\s_-]*url|blog)\b/i,
    },
    {
      key: 'city',
      label: 'City',
      value: profile.city || '',
      autocomplete: ['address-level2'],
      regex: /\b(city|current[\s_-]*location|town)\b/i,
    },
    {
      key: 'state',
      label: 'State / Region',
      value: profile.state || '',
      autocomplete: ['address-level1'],
      regex: /\b(state|province|region)\b/i,
    },
    {
      key: 'country',
      label: 'Country',
      value: profile.country || '',
      autocomplete: ['country', 'country-name'],
      regex: /\bcountry\b/i,
    },
    {
      key: 'pin',
      label: 'Postal / ZIP Code',
      value: profile.pin || '',
      autocomplete: ['postal-code'],
      regex: /\b(zip|postal[\s_-]*code|pincode)\b/i,
    },
    {
      key: 'currentCompany',
      label: 'Current Company',
      value: profile.currentCompany || '',
      autocomplete: ['organization'],
      regex: /\b(current[\s_-]*company|employer|current[\s_-]*organization)\b/i,
    },
    {
      key: 'currentTitle',
      label: 'Current Title',
      value: profile.currentTitle || '',
      autocomplete: ['organization-title'],
      regex: /\b(current[\s_-]*title|current[\s_-]*role|job[\s_-]*title)\b/i,
    },
    {
      key: 'totalExperience',
      label: 'Years of Experience',
      value:
        profile.totalExperience !== undefined && profile.totalExperience !== null
          ? String(profile.totalExperience)
          : '',
      autocomplete: [],
      regex: /\b(years?[\s_-]*(?:of[\s_-]*)?experience|total[\s_-]*experience|yoe)\b/i,
    },
    {
      key: 'noticePeriod',
      label: 'Notice Period',
      value: profile.noticePeriod || '',
      autocomplete: [],
      regex: /\b(notice[\s_-]*period|availability|earliest[\s_-]*start|when[\s_-]*can[\s_-]*you[\s_-]*start)\b/i,
    },
    {
      key: 'currentCTC',
      label: 'Current Compensation',
      value: profile.currentCTC || '',
      autocomplete: [],
      regex: /\b(current[\s_-]*(?:ctc|salary|compensation|pay))\b/i,
    },
    {
      key: 'expectedCTC',
      label: 'Expected Compensation',
      value: profile.expectedCTC || '',
      autocomplete: [],
      regex: /\b(expected|desired)[\s_-]*(?:ctc|salary|compensation|pay)\b/i,
    },
    {
      key: 'education',
      label: 'Education / Degree',
      value: profile.education || '',
      autocomplete: [],
      regex: /\b(degree|education|qualification)\b/i,
    },
    {
      key: 'college',
      label: 'School / University',
      value: profile.college || '',
      autocomplete: [],
      regex: /\b(university|college|school|institution)\b/i,
    },
    {
      key: 'graduationYear',
      label: 'Graduation Year',
      value: profile.graduationYear ? String(profile.graduationYear) : '',
      autocomplete: [],
      regex: /\b(graduation[\s_-]*year|year[\s_-]*of[\s_-]*graduation)\b/i,
    },
    {
      key: 'workAuthorization',
      label: 'Work Authorization',
      value: profile.workAuthorization || '',
      autocomplete: [],
      regex: /\b(work[\s_-]*authori[sz]ation|visa|sponsorship|legally[\s_-]*authori[sz]ed)\b/i,
    },
    {
      key: 'willingToRelocate',
      label: 'Willing to Relocate',
      value:
        profile.willingToRelocate === true
          ? 'Yes'
          : profile.willingToRelocate === false
            ? 'No'
            : '',
      autocomplete: [],
      regex: /\brelocat/i,
    },
  ];
}

/**
 * Determine the best matching SavedAnswer for a form field descriptor.
 */
function findSavedAnswerMatch(descriptor, savedAnswers = []) {
  const hint = [
    descriptor.labelText,
    descriptor.ariaLabel,
    descriptor.placeholder,
    descriptor.name,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (!hint) return null;

  for (const sa of savedAnswers) {
    const terms = [sa.keyword, ...(sa.aliases || [])].filter(Boolean);
    for (const term of terms) {
      const t = term.toLowerCase().trim();
      if (t.length >= 3 && hint.includes(t)) {
        return {
          key: `saved:${sa._id || sa.keyword}`,
          label: `Saved Q&A: ${sa.keyword}`,
          value: sa.answer,
          confidence: 80,
        };
      }
    }
  }
  return null;
}

/**
 * Map inspected DOM form fields cleanly against decrypted Profile + Saved Q&As.
 * Skips passwords, hidden fields, files, and sensitive payment/ID fields.
 * Never alters submission buttons or auto-submits forms.
 */
export function mapFormFieldsToProfile({ fields = [], profile = {}, savedAnswers = [] }) {
  const rules = buildFieldRules(profile);
  const suggestions = [];

  for (const field of fields) {
    const type = String(field.type || 'text').toLowerCase();
    if (BLOCKED_INPUT_TYPES.has(type)) continue;

    const hintBlob = [
      field.labelText,
      field.ariaLabel,
      field.placeholder,
      field.name,
      field.id,
    ]
      .filter(Boolean)
      .join(' ')
      .trim();

    if (!hintBlob) continue;
    // Never touch payment, tax ID, password, or bank fields (note: exempt "pin" code vs PIN code only if postal/pin context absent)
    if (
      SENSITIVE_FIELD_HINTS.test(hintBlob) &&
      !/\b(postal|zip|pincode)\b/i.test(hintBlob)
    ) {
      continue;
    }

    const ac = String(field.autocomplete || '').toLowerCase().trim();
    let matched = null;

    for (const rule of rules) {
      if (!rule.value) continue;
      if (ac && rule.autocomplete.includes(ac)) {
        matched = { key: rule.key, label: rule.label, value: rule.value, confidence: 98 };
        break;
      }
      if (rule.regex.test(hintBlob)) {
        matched = { key: rule.key, label: rule.label, value: rule.value, confidence: 90 };
        break;
      }
    }

    if (!matched) {
      matched = findSavedAnswerMatch(field, savedAnswers);
    }

    if (matched) {
      suggestions.push({
        fieldKey: field.fieldKey,
        tagName: field.tagName || 'input',
        type,
        fieldLabel:
          field.labelText || field.ariaLabel || field.placeholder || field.name || field.id,
        currentValue: String(field.currentValue || ''),
        suggestedValue: String(matched.value),
        matchedProfileField: matched.label,
        confidence: matched.confidence,
        selected: !String(field.currentValue || '').trim(),
      });
    }
  }

  return suggestions;
}
