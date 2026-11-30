import { Redis } from 'ioredis';
import type { KeyValueStore } from './kv-store.js';

// INCR + EXPIRE-on-create in one atomic round trip.
const INCR_WITH_TTL = `
local v = redis.call('INCR', KEYS[1])
if v == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return v
`;

export class RedisKeyValueStore implements KeyValueStore {
  readonly client: Redis;

  constructor(url: string) {
    this.client = new Redis(url, { maxRetriesPerRequest: 2, enableReadyCheck: true });
    this.client.on('error', () => {
      /* connection errors surface through the failing command; avoid unhandled 'error' events */
    });
  }

  get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (ttlSeconds) await this.client.set(key, value, 'EX', ttlSeconds);
    else await this.client.set(key, value);
  }

  async incr(key: string, ttlSeconds: number): Promise<number> {
    return Number(await this.client.eval(INCR_WITH_TTL, 1, key, String(ttlSeconds)));
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length) await this.client.del(...keys);
  }

  ttl(key: string): Promise<number> {
    return this.client.ttl(key);
  }

  async ping(): Promise<boolean> {
    try {
      return (await this.client.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.client.quit().catch(() => undefined);
  }
}
