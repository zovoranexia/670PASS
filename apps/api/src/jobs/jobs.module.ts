import { Global, Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module.js';
import { APP_CONFIG, type AppConfig } from '../config/env.js';
import { BullJobDispatcher } from './bull-dispatcher.js';
import { JOB_DISPATCHER, RecordingJobDispatcher, type JobDispatcher } from './job-dispatcher.js';
import { JobsService } from './jobs.service.js';
import { MaintenanceService } from './maintenance.service.js';

@Global()
@Module({
  imports: [MailModule],
  providers: [
    {
      provide: JOB_DISPATCHER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): JobDispatcher =>
        config.jobsEnabled ? new BullJobDispatcher(config.redisUrl) : new RecordingJobDispatcher(),
    },
    MaintenanceService,
    JobsService,
  ],
  exports: [JOB_DISPATCHER, MaintenanceService, JobsService],
})
export class JobsModule {}
