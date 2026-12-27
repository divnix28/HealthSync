/**
 * Thin HTTP API Client Adapter for `/frontend/src/care/`.
 *
 * Designed as a clean seam so that once `/frontend/src/shared/` is pushed by
 * Member 5, `configureCareApiClient(...)` can delegate requests directly to
 * the shared client without rewriting any Care module.
 */

import { getCareAccessToken, notifyCareUnauthorized } from './authAdapter';

export interface CareApiClientConfig {
  baseUrl?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  getHeaders?: () => Record<string, string>;
}

export class ApiError extends Error {
  readonly status: number;
  readonly detail: string;
  readonly body: unknown;

  constructor(status: number, detail: string, body: unknown = null) {
    super(detail);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
    this.body = body;
  }

  get isConflict(): boolean {
    return this.status === 409;
  }
}

function readEnvBaseUrl(): string {
  try {
    const meta = import.meta as ImportMeta & {
      env?: Record<string, string | undefined>;
    };
    const configured = meta?.env?.VITE_API_BASE_URL;
    if (typeof configured === 'string') {
      return configured.replace(/\/+$/, '');
    }
  } catch {
    // Environments without import.meta.env fall back to same-origin relative URLs
  }
  return '';
}

let clientConfig: CareApiClientConfig = {
  baseUrl: readEnvBaseUrl(),
  timeoutMs: 12_000,
};

/** Wire base URL, custom fetcher, or shared headers from `/frontend/src/shared/`. */
export function configureCareApiClient(config: CareApiClientConfig): void {
  clientConfig = {
    ...clientConfig,
    ...config,
    baseUrl:
      config.baseUrl !== undefined
        ? config.baseUrl.replace(/\/+$/, '')
        : clientConfig.baseUrl,
  };
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  query?: Record<string, string | number | boolean | null | undefined>;
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

function buildUrl(
  path: string,
  query?: RequestOptions['query'],
): string {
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

function extractErrorDetail(status: number, body: unknown): string {
  if (body && typeof body === 'object') {
    const rec = body as Record<string, unknown>;
    if (typeof rec.detail === 'string' && rec.detail.trim()) {
      return rec.detail;
    }
    if (Array.isArray(rec.detail) && rec.detail.length > 0) {
      const messages = rec.detail
        .map((item) => {
          if (item && typeof item === 'object' && 'msg' in item) {
            return String((item as Record<string, unknown>).msg);
          }
          return String(item);
        })
        .filter(Boolean);
      if (messages.length > 0) return messages.join('; ');
    }
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return rec.message;
    }
  }
  if (typeof body === 'string' && body.trim()) {
    return body.slice(0, 240);
  }
  return `Request failed with status ${status}`;
}

export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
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

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(clientConfig.getHeaders ? clientConfig.getHeaders() : {}),
    ...(extraHeaders ?? {}),
  };

  const token = getCareAccessToken();
  if (token && !headers.Authorization) {
    headers.Authorization = `Bearer ${token}`;
  }

  const init: RequestInit = {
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
    let parsed: unknown = null;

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

    return parsed as T;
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
