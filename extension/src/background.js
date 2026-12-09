import { normalizeApiBaseUrl } from './shared/atsExtractors.js';

const STORAGE_KEYS = {
  apiBaseUrl: 'jobpilot_api_base_url',
  extensionToken: 'jobpilot_extension_token',
  autoOverlay: 'jobpilot_auto_overlay',
};

const DEFAULT_API_BASE = 'http://localhost:5000';

export async function getExtensionConfig() {
  const raw = await chrome.storage.local.get([
    STORAGE_KEYS.apiBaseUrl,
    STORAGE_KEYS.extensionToken,
    STORAGE_KEYS.autoOverlay,
  ]);
  return {
    apiBaseUrl: raw[STORAGE_KEYS.apiBaseUrl] || DEFAULT_API_BASE,
    extensionToken: raw[STORAGE_KEYS.extensionToken] || '',
    autoOverlay: raw[STORAGE_KEYS.autoOverlay] !== false,
  };
}

async function extensionApiFetch(path, { method = 'GET', body = null, responseType = 'json' } = {}) {
  const { apiBaseUrl, extensionToken } = await getExtensionConfig();
  if (!extensionToken) {
    const err = new Error('Extension token not configured. Open Options to connect JobPilot.');
    err.code = 'EXT_NOT_CONFIGURED';
    err.status = 401;
    throw err;
  }

  const base = normalizeApiBaseUrl(apiBaseUrl);
  const headers = {
    Authorization: `Bearer ${extensionToken}`,
  };
  if (body !== null && method !== 'GET') {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers,
    body: body !== null && method !== 'GET' ? JSON.stringify(body) : undefined,
  });

  if (responseType === 'blob') {
    if (!res.ok) {
      const errJson = await res.json().catch(() => null);
      const err = new Error(errJson?.error?.message || `Request failed (${res.status})`);
      err.status = res.status;
      err.code = errJson?.error?.code || 'API_ERROR';
      throw err;
    }
    const contentType = res.headers.get('content-type') || 'application/pdf';
    const disposition = res.headers.get('content-disposition') || '';
    const nameMatch = disposition.match(/filename="([^"]+)"/i);
    const arrayBuffer = await res.arrayBuffer();
    const bytes = Array.from(new Uint8Array(arrayBuffer));
    return {
      ok: true,
      filename: nameMatch ? nameMatch[1] : 'resume.pdf',
      contentType,
      bytes,
    };
  }

  const payload = await res.json().catch(() => null);
  if (!res.ok || payload?.success === false) {
    const err = new Error(payload?.error?.message || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = payload?.error?.code || 'API_ERROR';
    err.details = payload?.error?.details || null;
    throw err;
  }

  return payload?.data ?? payload;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (sender?.id !== chrome.runtime.id) {
      return { ok: false, error: 'Untrusted sender' };
    }
    // Config-mutating messages must come from the extension's own page, never a content-script tab
    const CONFIG_MUTATING = new Set(['SAVE_CONFIG', 'CLEAR_TOKEN']);
    if (CONFIG_MUTATING.has(message?.type) && sender?.tab) {
      return { ok: false, error: 'Config changes must originate from extension pages' };
    }
    switch (message?.type) {
      case 'GET_CONFIG': {
        const cfg = await getExtensionConfig();
        return {
          ok: true,
          apiBaseUrl: cfg.apiBaseUrl,
          hasToken: Boolean(cfg.extensionToken),
          autoOverlay: cfg.autoOverlay,
        };
      }

      case 'SAVE_CONFIG': {
        const normalizedUrl = normalizeApiBaseUrl(message.apiBaseUrl);
        const updates = {
          [STORAGE_KEYS.apiBaseUrl]: normalizedUrl,
          [STORAGE_KEYS.autoOverlay]: Boolean(message.autoOverlay),
        };
        if (typeof message.extensionToken === 'string' && message.extensionToken.trim()) {
          updates[STORAGE_KEYS.extensionToken] = message.extensionToken.trim();
        }
        await chrome.storage.local.set(updates);
        return { ok: true };
      }

      case 'CLEAR_TOKEN': {
        await chrome.storage.local.remove(STORAGE_KEYS.extensionToken);
        return { ok: true };
      }

      case 'CHECK_STATUS': {
        const data = await extensionApiFetch('/extension/status');
        return { ok: true, data };
      }

      case 'ANALYZE_JOB': {
        const cfg = await getExtensionConfig();
        if (message.isAutoOverlay && !cfg.autoOverlay) {
          return { ok: false, skipped: true };
        }
        const data = await extensionApiFetch('/extension/jobs/analyze', {
          method: 'POST',
          body: message.job,
        });
        return { ok: true, data };
      }

      case 'SAVE_JOB': {
        const data = await extensionApiFetch('/extension/jobs/save', {
          method: 'POST',
          body: message.job,
        });
        return { ok: true, data };
      }

      case 'GET_AUTOFILL_BUNDLE': {
        const data = await extensionApiFetch('/extension/autofill-bundle');
        return { ok: true, data };
      }

      case 'DOWNLOAD_RESUME_BYTES': {
        const data = await extensionApiFetch(`/extension/resumes/${encodeURIComponent(message.resumeId)}/file`, {
          responseType: 'blob',
        });
        return data;
      }

      case 'SUGGEST_ANSWER': {
        const data = await extensionApiFetch('/extension/answers/suggest', {
          method: 'POST',
          body: message.payload,
        });
        return { ok: true, data };
      }

      case 'RECORD_ANSWER_HISTORY': {
        const data = await extensionApiFetch('/extension/answer-history', {
          method: 'POST',
          body: message.payload,
        });
        return { ok: true, data };
      }

      case 'OPEN_SIDE_PANEL': {
        const tabId = message.tabId || sender?.tab?.id;
        if (tabId && chrome.sidePanel?.open) {
          await chrome.sidePanel.open({ tabId });
        }
        return { ok: true };
      }

      default:
        return { ok: false, error: 'Unknown message type' };
    }
  })()
    .then((result) => sendResponse(result))
    .catch((err) => {
      sendResponse({
        ok: false,
        status: err.status || 500,
        code: err.code || 'INTERNAL_ERROR',
        error: err.message || 'Extension request failed',
        details: err.details || null,
      });
    });

  return true; // keep message channel open for async response
});
