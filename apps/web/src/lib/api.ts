import type { AuthResponse } from './types';

/**
 * Browser API client.
 *  - The access token lives in memory only (never localStorage); the refresh token is an HttpOnly cookie.
 *  - On a 401 the client refreshes ONCE (single-flight, serialised across tabs with the Web Locks
 *    API so two tabs never rotate the same refresh token at the same time) and retries the request.
 */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const BASE = '/api/v1';

let accessToken: string | null = null;
export const tokenStore = {
  get: () => accessToken,
  set: (token: string | null) => {
    accessToken = token;
  },
};

type UnauthenticatedHandler = () => void;
let onUnauthenticated: UnauthenticatedHandler | null = null;
export function setUnauthenticatedHandler(handler: UnauthenticatedHandler | null): void {
  onUnauthenticated = handler;
}

async function toError(res: Response): Promise<ApiError> {
  let body: { code?: string; message?: string; details?: unknown } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    /* non-JSON error body */
  }
  return new ApiError(
    res.status,
    body.code ?? 'HTTP_ERROR',
    body.message ?? res.statusText,
    body.details,
  );
}

let refreshInFlight: Promise<AuthResponse | null> | null = null;

const REUSE_RETRY_DELAY_MS = 700;

async function doRefresh(retry = true): Promise<AuthResponse | null> {
  const res = await fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'same-origin' });
  if (!res.ok) {
    // Two tabs (or a fast reload) can present the same refresh cookie within the server's rotation
    // grace window. The other tab's response is about to install the new cookie, so try once more.
    if (retry && res.status === 401) {
      const body = (await res.json().catch(() => ({}))) as { code?: string };
      if (body.code === 'TOKEN_REUSED') {
        await new Promise((resolve) => setTimeout(resolve, REUSE_RETRY_DELAY_MS));
        return doRefresh(false);
      }
    }
    accessToken = null;
    return null;
  }
  const data = (await res.json()) as AuthResponse;
  accessToken = data.accessToken;
  return data;
}

/** Exchanges the refresh cookie for a new access token. Resolves null when the session is gone. */
export function refreshSession(): Promise<AuthResponse | null> {
  refreshInFlight ??= (async () => {
    try {
      const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
      return locks ? await locks.request('670pass-refresh', () => doRefresh()) : await doRefresh();
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

export interface RequestOptions {
  body?: unknown;
  form?: FormData;
  signal?: AbortSignal;
  /** Return the raw Response (downloads) instead of parsed JSON */
  raw?: boolean;
  /** Do not attempt a token refresh on 401 (login / refresh themselves) */
  noRefresh?: boolean;
}

async function send(method: string, path: string, options: RequestOptions): Promise<Response> {
  const attempt = () => {
    const headers: Record<string, string> = {};
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    let body: BodyInit | undefined;
    if (options.form) body = options.form;
    else if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    return fetch(`${BASE}${path}`, {
      method,
      headers,
      body,
      signal: options.signal,
      credentials: 'same-origin',
    });
  };

  let res = await attempt();
  if (res.status === 401 && !options.noRefresh) {
    const refreshed = await refreshSession();
    if (refreshed) res = await attempt();
    else onUnauthenticated?.();
  }
  return res;
}

async function request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
  const res = await send(method, path, options);
  if (!res.ok) throw await toError(res);
  if (options.raw) return res as unknown as T;
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const api = {
  get: <T>(path: string, options?: RequestOptions) => request<T>('GET', path, options),
  post: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>('POST', path, { ...options, body }),
  patch: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>('PATCH', path, { ...options, body }),
  put: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>('PUT', path, { ...options, body }),
  delete: <T>(path: string, options?: RequestOptions) => request<T>('DELETE', path, options),
  /** Multipart upload (photos, spreadsheets, ZIPs) */
  upload: <T>(method: 'POST' | 'PUT', path: string, form: FormData, options?: RequestOptions) =>
    request<T>(method, path, { ...options, form }),
  /** Authenticated binary download (images are served with Authorization, so <img src> cannot be used) */
  blob: async (
    path: string,
    options?: RequestOptions,
  ): Promise<{ blob: Blob; response: Response }> => {
    const response = await request<Response>('GET', path, { ...options, raw: true });
    return { blob: await response.blob(), response };
  },
};

export async function loginRequest(body: {
  username: string;
  password: string;
  totpCode?: string;
}): Promise<AuthResponse> {
  const data = await request<AuthResponse>('POST', '/auth/login', { body, noRefresh: true });
  accessToken = data.accessToken;
  return data;
}

export async function logoutRequest(): Promise<void> {
  try {
    await request<void>('POST', '/auth/logout', { noRefresh: true });
  } finally {
    accessToken = null;
  }
}

/** i18n key for an API error: validation details are already localised by the server. */
export function isApiError(error: unknown, code?: string): error is ApiError {
  return error instanceof ApiError && (code === undefined || error.code === code);
}
