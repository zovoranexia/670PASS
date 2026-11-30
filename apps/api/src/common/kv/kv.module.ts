import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/env.js';
import { KV_STORE, type KeyValueStore } from './kv-store.js';
import { RedisKeyValueStore } from './redis-kv.js';

@Global()
@Module({
  providers: [
    {
      provide: KV_STORE,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): KeyValueStore => new RedisKeyValueStore(config.redisUrl),
    },
  ],
  exports: [KV_STORE],
})
export class KvModule implements OnApplicationShutdown {
  constructor(@Inject(KV_STORE) private readonly kv: KeyValueStore) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.kv instanceof RedisKeyValueStore) await this.kv.close();
  }
}
