const API_BASE = (import.meta.env.VITE_API_URL || '/api/v1').replace(/\/+$/, '');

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
let cachedCsrfToken = '';

async function ensureCsrfToken(forceRefresh = false) {
  if (!forceRefresh) {
    const cookieToken = getCookie('jobpilot_csrf');
    if (cookieToken) {
      cachedCsrfToken = cookieToken;
      return cookieToken;
    }
    if (cachedCsrfToken) return cachedCsrfToken;
  }
  const res = await fetch(`${API_BASE}/auth/csrf`, {
    method: 'GET',
    credentials: 'include',
  });
  const data = await res.json().catch(() => null);
  const token = getCookie('jobpilot_csrf') || data?.data?.csrfToken || '';
  cachedCsrfToken = token;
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
      const data = await res.json().catch(() => null);
      if (data?.data?.csrfToken) {
        cachedCsrfToken = data.data.csrfToken;
      }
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

  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...options,
      method,
      headers,
      credentials: 'include',
    });
  } catch {
    throw new ApiClientError(
      0,
      'NETWORK_ERROR',
      'Unable to reach the backend server. Check your connection/CORS settings or wait ~30s if the server is waking up.'
    );
  }

  const contentType = res.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await res.json() : null;

  if (payload?.data?.csrfToken) {
    cachedCsrfToken = payload.data.csrfToken;
  }
  if (path.startsWith('/auth/logout') && res.ok) {
    cachedCsrfToken = '';
  }

  if (
    res.status === 403 &&
    allowRetry &&
    (payload?.error?.code === 'CSRF_MISSING' || payload?.error?.code === 'CSRF_INVALID')
  ) {
    cachedCsrfToken = '';
    await ensureCsrfToken(true);
    return request(path, options, false);
  }

  const shouldAttemptRefresh =
    res.status === 401 &&
    allowRetry &&
    !path.startsWith('/auth/refresh') &&
    !path.startsWith('/auth/login') &&
    !path.startsWith('/auth/register') &&
    (payload?.error?.code === 'TOKEN_EXPIRED' ||
      (payload?.error?.code === 'UNAUTHORIZED' && Boolean(getCookie('jobpilot_csrf') || cachedCsrfToken)));

  if (shouldAttemptRefresh) {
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
        ? 'Backend API unreachable or waking up. If deployed on Render free tier, wait 15–30 seconds and retry.'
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

async function downloadFile(path, { method = 'POST', body } = {}, filename, allowRetry = true) {
  const upperMethod = method.toUpperCase();
  const isMutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(upperMethod);
  const headers = {};
  if (isMutating) {
    headers['Content-Type'] = 'application/json';
    const csrf = await ensureCsrfToken();
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }

  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: upperMethod,
      credentials: 'include',
      headers,
      ...(isMutating ? { body: JSON.stringify(body ?? {}) } : {}),
    });
  } catch {
    throw new ApiClientError(
      0,
      'NETWORK_ERROR',
      'Unable to reach the backend server for file download.'
    );
  }

  if (!res.ok) {
    const json = await res.json().catch(() => null);
    if (
      res.status === 403 &&
      allowRetry &&
      (json?.error?.code === 'CSRF_MISSING' || json?.error?.code === 'CSRF_INVALID')
    ) {
      cachedCsrfToken = '';
      await ensureCsrfToken(true);
      return downloadFile(path, { method, body }, filename, false);
    }
    if (res.status === 401 && allowRetry && json?.error?.code === 'TOKEN_EXPIRED') {
      try {
        await refreshSession();
        return downloadFile(path, { method, body }, filename, false);
      } catch {
        // Fall through to throw original 401
      }
    }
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
  download: (path, body, filename) => downloadFile(path, { method: 'POST', body }, filename),
  downloadGet: (path, filename) => downloadFile(path, { method: 'GET' }, filename),
};
