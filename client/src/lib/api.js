const API_BASE = import.meta.env.VITE_API_URL || '/api/v1';

export class ApiClientError extends Error {
  constructor(status, code, message, details = null) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function getCookie(name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : '';
}

let refreshInFlight = null;

async function ensureCsrfToken() {
  let token = getCookie('jobpilot_csrf');
  if (token) return token;
  const res = await fetch(`${API_BASE}/auth/csrf`, {
    method: 'GET',
    credentials: 'include',
  });
  const data = await res.json().catch(() => null);
  token = getCookie('jobpilot_csrf') || data?.data?.csrfToken || '';
  return token;
}

async function refreshSession() {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      const csrf = await ensureCsrfToken();
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        },
        body: '{}',
      });
      if (!res.ok) {
        throw new Error('Refresh failed');
      }
      return true;
    })().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

async function request(path, options = {}, allowRetry = true) {
  const method = (options.method || 'GET').toUpperCase();
  const isMutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  const isFormData = options.body instanceof FormData;

  const headers = new Headers(options.headers || {});
  if (!isFormData && options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (isMutating) {
    const csrf = await ensureCsrfToken();
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
    }
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    method,
    headers,
    credentials: 'include',
  });

  const contentType = res.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await res.json() : null;

  if (
    res.status === 401 &&
    allowRetry &&
    payload?.error?.code === 'TOKEN_EXPIRED' &&
    !path.startsWith('/auth/refresh') &&
    !path.startsWith('/auth/login')
  ) {
    try {
      await refreshSession();
      return request(path, options, false);
    } catch {
      // Fall through to throw original 401
    }
  }

  if (!res.ok || payload?.success === false) {
    const err = payload?.error || {};
    const fallbackMessage =
      res.status >= 500 && !payload
        ? 'Backend API unreachable or returned 500. Ensure MongoDB is running and `npm run dev:server` is active on port 5000.'
        : `Request failed with status ${res.status}`;
    throw new ApiClientError(
      res.status,
      err.code || 'REQUEST_FAILED',
      err.message || fallbackMessage,
      err.details || null
    );
  }

  return payload?.data ?? payload;
}

export const api = {
  baseUrl: API_BASE,
  get: (path) => request(path, { method: 'GET' }),
  post: (path, body) =>
    request(path, {
      method: 'POST',
      body: body instanceof FormData ? body : JSON.stringify(body ?? {}),
    }),
  put: (path, body) =>
    request(path, {
      method: 'PUT',
      body: JSON.stringify(body ?? {}),
    }),
  patch: (path, body) =>
    request(path, {
      method: 'PATCH',
      body: JSON.stringify(body ?? {}),
    }),
  delete: (path, body) =>
    request(path, {
      method: 'DELETE',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  download: async (path, body, filename) => {
    const csrf = await ensureCsrfToken();
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      },
      body: JSON.stringify(body ?? {}),
    });

    if (!res.ok) {
      const json = await res.json().catch(() => null);
      throw new ApiClientError(
        res.status,
        json?.error?.code || 'DOWNLOAD_FAILED',
        json?.error?.message || `Download failed (${res.status})`
      );
    }

    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
