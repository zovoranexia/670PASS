import { Controller, Get, Inject } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/decorators.js';
import { KV_STORE, type KeyValueStore } from '../common/kv/kv-store.js';
import { PrismaService } from '../prisma/prisma.service.js';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(KV_STORE) private readonly kv: KeyValueStore,
  ) {}

  /** Liveness + dependency check for Docker healthchecks. Exposes no internal detail. */
  @Public()
  @SkipThrottle()
  @Get()
  async check() {
    const [database, cache] = await Promise.all([
      this.prisma.$queryRaw`SELECT 1`.then(
        () => true,
        () => false,
      ),
      this.kv.ping(),
    ]);
    return { status: database && cache ? 'ok' : 'degraded', database, cache };
  }
}
