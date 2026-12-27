/**
 * Thin HTTP API Client Adapter for `/frontend/src/care/`.
 *
 * Designed as a clean seam so Member 5 can delegate requests or configure
 * base URL / headers directly from `/frontend/src/shared/` via
 * `configureCareApiClient(...)` without rewriting any Care component.
 */

import { getCareAccessToken, notifyCareUnauthorized } from './authAdapter';

export class ApiError extends Error {
  /**
   * @param {number} status
   * @param {string} detail
   * @param {unknown} [body]
   */
  constructor(status, detail, body = null) {
    super(detail);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
    this.body = body;
  }

  get isConflict() {
    return this.status === 409;
  }
}

function readEnvBaseUrl() {
  try {
    const configured = import.meta?.env?.VITE_API_BASE_URL;
    if (typeof configured === 'string') {
      return configured.replace(/\/+$/, '');
    }
  } catch {
    // Environments without import.meta.env fall back to same-origin relative URLs
  }
  return '';
}

let clientConfig = {
  baseUrl: readEnvBaseUrl(),
  timeoutMs: 12_000,
};

/**
 * Wire base URL, custom fetcher, or shared headers from `/frontend/src/shared/`.
 * @param {{ baseUrl?: string, fetcher?: typeof fetch, timeoutMs?: number, getHeaders?: () => Record<string, string> }} config
 */
export function configureCareApiClient(config) {
  clientConfig = {
    ...clientConfig,
    ...config,
    baseUrl:
      config.baseUrl !== undefined
        ? config.baseUrl.replace(/\/+$/, '')
        : clientConfig.baseUrl,
  };
}

function buildUrl(path, query) {
  const base = clientConfig.baseUrl ?? '';
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const full = `${base}${normalizedPath}`;

  if (!query) return full;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') {
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  return qs ? `${full}?${qs}` : full;
}

function extractErrorDetail(status, body) {
  if (body && typeof body === 'object') {
    if (typeof body.detail === 'string' && body.detail.trim()) {
      return body.detail;
    }
    if (Array.isArray(body.detail) && body.detail.length > 0) {
      const messages = body.detail
        .map((item) => {
          if (item && typeof item === 'object' && 'msg' in item) {
            return String(item.msg);
          }
          return String(item);
        })
        .filter(Boolean);
      if (messages.length > 0) return messages.join('; ');
    }
    if (typeof body.message === 'string' && body.message.trim()) {
      return body.message;
    }
  }
  if (typeof body === 'string' && body.trim()) {
    return body.slice(0, 240);
  }
  return `Request failed with status ${status}`;
}

/**
 * Perform an HTTP JSON request against the HealthSync backend API.
 * @param {string} path
 * @param {{ method?: string, query?: Record<string, unknown>, body?: unknown, signal?: AbortSignal, headers?: Record<string, string>, timeoutMs?: number }} [options]
 */
export async function apiRequest(path, options = {}) {
  const {
    method = 'GET',
    query,
    body,
    signal: externalSignal,
    headers: extraHeaders,
    timeoutMs = clientConfig.timeoutMs ?? 12_000,
  } = options;

  const url = buildUrl(path, query);
  const fetcher = clientConfig.fetcher ?? fetch;
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new DOMException('Request aborted', 'AbortError');
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const headers = {
    Accept: 'application/json',
    ...(clientConfig.getHeaders ? clientConfig.getHeaders() : {}),
    ...(extraHeaders ?? {}),
  };

  const token = getCareAccessToken();
  if (token && !headers.Authorization) {
    headers.Authorization = `Bearer ${token}`;
  }

  const init = {
    method,
    headers,
    signal: controller.signal,
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  try {
    const response = await fetcher(url, init);
    const contentType = response.headers.get('content-type') ?? '';
    let parsed = null;

    if (response.status !== 204) {
      if (contentType.includes('application/json')) {
        parsed = await response.json().catch(() => null);
      } else {
        const text = await response.text().catch(() => '');
        parsed = text || null;
      }
    }

    if (!response.ok) {
      if (response.status === 401) {
        notifyCareUnauthorized();
      }
      throw new ApiError(
        response.status,
        extractErrorDetail(response.status, parsed),
        parsed,
      );
    }

    return parsed;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (timedOut) {
      throw new ApiError(504, 'The request timed out. Please try again.');
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    const message =
      err instanceof Error
        ? err.message
        : 'Unable to reach the server. Check your connection and try again.';
    throw new ApiError(0, message);
  } finally {
    globalThis.clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}
