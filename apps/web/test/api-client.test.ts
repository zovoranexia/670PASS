import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  api,
  loginRequest,
  refreshSession,
  setUnauthenticatedHandler,
  tokenStore,
} from '@/lib/api';

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

function mockFetch(handler: Handler) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return handler(url, init);
    }),
  );
  return calls;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const authUser = { id: 'u1', username: 'admin' };

beforeEach(() => {
  tokenStore.set(null);
  setUnauthenticatedHandler(null);
});
afterEach(() => vi.unstubAllGlobals());

describe('api client', () => {
  it('sends the in-memory bearer token and parses JSON', async () => {
    tokenStore.set('tok-1');
    const calls = mockFetch(() => json(200, { ok: true }));
    await expect(api.get('/persons')).resolves.toEqual({ ok: true });
    expect(calls[0]!.url).toBe('/api/v1/persons');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer tok-1');
  });

  it('throws a typed ApiError carrying the localised server message and code', async () => {
    mockFetch(() =>
      json(409, {
        code: 'DUPLICATE_EMPLOYEE_NO',
        message: 'Número duplicado',
        details: [{ path: ['employeeOrMemberNo'], message: 'x' }],
      }),
    );
    const error = await api.post('/persons', {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(409);
    expect((error as ApiError).code).toBe('DUPLICATE_EMPLOYEE_NO');
    expect((error as ApiError).message).toBe('Número duplicado');
  });

  it('refreshes ONCE for concurrent 401s (single flight) and retries each request', async () => {
    tokenStore.set('expired');
    let refreshes = 0;
    const calls = mockFetch((url, init) => {
      if (url.endsWith('/auth/refresh')) {
        refreshes++;
        return json(200, { accessToken: 'fresh', expiresIn: 900, user: authUser });
      }
      const auth = (init.headers as Record<string, string>).Authorization;
      return auth === 'Bearer fresh'
        ? json(200, { url })
        : json(401, { code: 'UNAUTHORIZED', message: 'no' });
    });

    const results = await Promise.all([api.get('/a'), api.get('/b'), api.get('/c')]);
    expect(results).toHaveLength(3);
    expect(refreshes).toBe(1);
    expect(tokenStore.get()).toBe('fresh');
    // 3 failed + 1 refresh + 3 retries
    expect(calls).toHaveLength(7);
  });

  it('signs the user out when the refresh token is rejected', async () => {
    tokenStore.set('expired');
    const onUnauth = vi.fn();
    setUnauthenticatedHandler(onUnauth);
    mockFetch((url) =>
      url.endsWith('/auth/refresh')
        ? json(401, { code: 'INVALID_TOKEN', message: 'x' })
        : json(401, { code: 'UNAUTHORIZED', message: 'x' }),
    );

    await expect(api.get('/persons')).rejects.toBeInstanceOf(ApiError);
    expect(onUnauth).toHaveBeenCalledTimes(1);
    expect(tokenStore.get()).toBeNull();
  });

  it('retries once when the refresh token was just rotated by another tab', async () => {
    vi.useFakeTimers();
    try {
      let attempts = 0;
      mockFetch((url) => {
        if (!url.endsWith('/auth/refresh'))
          return json(401, { code: 'UNAUTHORIZED', message: 'x' });
        attempts++;
        return attempts === 1
          ? json(401, { code: 'TOKEN_REUSED', message: 'x' })
          : json(200, { accessToken: 'recovered', expiresIn: 900, user: authUser });
      });
      const pending = refreshSession();
      await vi.advanceTimersByTimeAsync(1000);
      await expect(pending).resolves.toMatchObject({ accessToken: 'recovered' });
      expect(attempts).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not try to refresh a failed login', async () => {
    const calls = mockFetch(() =>
      json(401, { code: 'INVALID_CREDENTIALS', message: 'Invalid username or password.' }),
    );
    const error = await loginRequest({ username: 'a', password: 'b' }).catch((e: unknown) => e);
    expect((error as ApiError).code).toBe('INVALID_CREDENTIALS');
    expect(calls).toHaveLength(1);
  });

  it('stores the access token after a successful login', async () => {
    mockFetch(() => json(200, { accessToken: 'new-token', expiresIn: 900, user: authUser }));
    await loginRequest({ username: 'admin', password: 'pw' });
    expect(tokenStore.get()).toBe('new-token');
  });

  it('uploads multipart bodies without forcing a JSON content type', async () => {
    const calls = mockFetch(() => new Response(null, { status: 204 }));
    const form = new FormData();
    form.append('file', new Blob(['x']), 'x.png');
    await api.upload('PUT', '/persons/1/photo', form);
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBeUndefined();
    expect(calls[0]!.init.body).toBe(form);
  });
});
