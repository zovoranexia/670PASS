/**
 * Minimal key-value contract used for brute-force counters, TOTP replay guards and (later) the
 * verification cache. Production uses Redis; tests use the in-memory implementation.
 */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  /** ttlSeconds omitted = no expiry */
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  /** Atomically increments (creating at 1). The TTL is applied only when the key is created. */
  incr(key: string, ttlSeconds: number): Promise<number>;
  del(...keys: string[]): Promise<void>;
  /** Remaining seconds; -1 = no expiry, -2 = missing */
  ttl(key: string): Promise<number>;
  ping(): Promise<boolean>;
}

export const KV_STORE = Symbol('KV_STORE');
