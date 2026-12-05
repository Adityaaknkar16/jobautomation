/**
 * Self-contained DOM functions executed via chrome.scripting.executeScript on the active tab.
 * Keep every function zero-dependency (no imports/closures) so Chrome serializes them cleanly.
 */

export function pageExtractRawJobData() {
  const jsonLdScripts = Array.from(
    document.querySelectorAll('script[type="application/ld+json"]')
  ).map((el) => el.textContent || '');

  const getText = (selList) => {
    for (const sel of selList) {
      const el = document.querySelector(sel);
      if (el && el.textContent && el.textContent.trim()) {
        return el.textContent.trim();
      }
    }
    return '';
  };

  const title = getText([
    'h1.app-title',
    '.posting-headline h2',
    'h1[data-automation-id="jobPostingHeader"]',
    'h1',
  ]) || document.title || '';

  const companyMeta = document.querySelector('meta[property="og:site_name"]')?.getAttribute('content') || '';
  const company = getText([
    '.company-name',
    '[data-automation-id="companyName"]',
    '.posting-categories .company',
  ]) || companyMeta;

  const location = getText([
    '.location',
    '.posting-categories .location',
    '[data-automation-id="locations"]',
  ]);

  const jdText = getText([
    '#content',
    '.posting-page .content',
    '[data-automation-id="jobPostingDescription"]',
    '[data-testid="job-description"]',
    '.job-description',
    'main',
  ]) || (document.body ? document.body.innerText.slice(0, 25000) : '');

  return {
    url: window.location.href,
    jsonLdStrings: jsonLdScripts,
    title,
    company,
    location,
    jdText,
  };
}

export function pageScanFormFields() {
  const elements = Array.from(document.querySelectorAll('input, textarea, select'));
  const fields = [];

  elements.forEach((el, index) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || el.disabled) {
      return;
    }

    const fieldKey = `jp-field-${index}`;
    el.setAttribute('data-jobpilot-field-key', fieldKey);

    let labelText = '';
    if (el.id) {
      const explicitLabel = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (explicitLabel) labelText = explicitLabel.textContent?.trim() || '';
    }
    if (!labelText) {
      const parentLabel = el.closest('label');
      if (parentLabel) labelText = parentLabel.textContent?.trim() || '';
    }
    if (!labelText && el.closest('div, li, fieldset')) {
      const containerLabel = el.closest('div, li, fieldset').querySelector('label, .label, legend');
      if (containerLabel) labelText = containerLabel.textContent?.trim() || '';
    }

    fields.push({
      fieldKey,
      tagName: el.tagName.toLowerCase(),
      type: (el.getAttribute('type') || (el.tagName === 'TEXTAREA' ? 'textarea' : el.tagName === 'SELECT' ? 'select' : 'text')).toLowerCase(),
      name: el.getAttribute('name') || '',
      id: el.id || '',
      autocomplete: el.getAttribute('autocomplete') || '',
      placeholder: el.getAttribute('placeholder') || '',
      ariaLabel: el.getAttribute('aria-label') || '',
      labelText: labelText.replace(/\s+/g, ' ').trim().slice(0, 300),
      currentValue: el.value || '',
      options:
        el.tagName === 'SELECT'
          ? Array.from(el.options).map((o) => ({ value: o.value, text: o.text.trim() }))
          : undefined,
    });
  });

  return fields;
}

export function pageFillFormFields(assignments = []) {
  const blockedTypes = new Set(['password', 'hidden', 'file', 'submit', 'button', 'reset', 'image']);
  let filledCount = 0;

  for (const item of assignments) {
    if (!item || !item.fieldKey) continue;
    const el = document.querySelector(`[data-jobpilot-field-key="${CSS.escape(item.fieldKey)}"]`);
    if (!el || el.disabled || el.readOnly) continue;

    const type = (el.getAttribute('type') || '').toLowerCase();
    if (blockedTypes.has(type)) continue;

    const val = String(item.value ?? '');

    if (el.tagName === 'SELECT') {
      const valLower = val.toLowerCase();
      const matchedOpt = Array.from(el.options).find(
        (o) =>
          o.value.toLowerCase() === valLower ||
          o.text.trim().toLowerCase() === valLower ||
          o.text.trim().toLowerCase().includes(valLower)
      );
      if (matchedOpt) {
        el.value = matchedOpt.value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        filledCount += 1;
      }
      continue;
    }

    const proto =
      el.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (nativeSetter) {
      nativeSetter.call(el, val);
    } else {
      el.value = val;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    filledCount += 1;
  }

  return { filledCount };
}
