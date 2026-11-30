import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { KvModule } from './common/kv/kv.module.js';
import { ConfigModule } from './config/config.module.js';
import { APP_CONFIG, type AppConfig } from './config/env.js';
import { HealthController } from './health/health.controller.js';
import { LicensingModule } from './licensing/licensing.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { CardsModule } from './cards/cards.module.js';
import { ConsumablesModule } from './consumables/consumables.module.js';
import { DepartmentsModule } from './departments/departments.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { PersonsModule } from './persons/persons.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { StorageModule } from './storage/storage.module.js';
import { TemplatesModule } from './templates/templates.module.js';
import { UsersModule } from './users/users.module.js';
import { VerificationModule } from './verification/verification.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { ImportsModule } from './imports/imports.module.js';
import { IntegrationsModule } from './integrations/integrations.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { PrintModule } from './print/print.module.js';
import { HttpOnlyThrottlerGuard } from './common/http/http-only-throttler.guard.js';

@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    KvModule,
    ThrottlerModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({
        throttlers: [{ name: 'default', ttl: 60_000, limit: 120 }],
        // Rate limits are exercised by dedicated tests; other suites run unthrottled.
        skipIf: () => config.nodeEnv === 'test',
      }),
    }),
    AuditModule,
    AuthModule,
    LicensingModule,
    StorageModule,
    JobsModule,
    NotificationsModule,
    SettingsModule,
    DepartmentsModule,
    TemplatesModule,
    ConsumablesModule,
    VerificationModule,
    CardsModule,
    PersonsModule,
    ImportsModule,
    IntegrationsModule,
    DashboardModule,
    ReportsModule,
    UsersModule,
    PrintModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: HttpOnlyThrottlerGuard }],
})
export class AppModule {}
