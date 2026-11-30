import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import { DEFAULT_TIMEZONE } from '@670pass/shared';
import { z } from 'zod';
import { LdapService } from '../integrations/ldap/ldap.service.js';
import { HybridPublisher } from '../verification/hybrid-publisher.service.js';
import { BullJobDispatcher, redisConnectionFromUrl } from './bull-dispatcher.js';
import { JOB_DISPATCHER, type JobDispatcher, type JobName } from './job-dispatcher.js';
import { MaintenanceService } from './maintenance.service.js';

const SYSTEM = { id: null, username: 'system:ldap-schedule' } as const;

/** Cron expressions are evaluated in Asia/Dili. */
export const MAINTENANCE_SCHEDULES = {
  /** Right after midnight: expire what ended yesterday */
  expiry: { id: 'maintenance-expiry', cron: '5 0 * * *' },
  /** Start of the working day: alerts + e-mail digest */
  alerts: { id: 'maintenance-alerts', cron: '0 8 * * *' },
} as const;

const maintenancePayload = z.object({ task: z.enum(['expiry', 'alerts']) });
const hybridPayload = z.object({ cardId: z.uuid() });

/**
 * Starts the BullMQ workers and registers the repeatable jobs. Does nothing when jobs are
 * disabled (tests, or deployments without Redis) — the dispatcher is then a recording stub.
 */
@Injectable()
export class JobsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(JobsService.name);
  private workers: Worker[] = [];

  constructor(
    @Inject(JOB_DISPATCHER) private readonly dispatcher: JobDispatcher,
    private readonly maintenance: MaintenanceService,
    private readonly hybrid: HybridPublisher,
    private readonly ldap: LdapService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!(this.dispatcher instanceof BullJobDispatcher)) return;
    await this.registerSchedules();
    this.startWorkers(this.dispatcher.redisUrl);
  }

  /** Idempotent: schedules are keyed by id, so restarts never create duplicates. */
  async registerSchedules(): Promise<void> {
    for (const s of Object.values(MAINTENANCE_SCHEDULES)) {
      const task = s === MAINTENANCE_SCHEDULES.expiry ? 'expiry' : 'alerts';
      await this.dispatcher.schedule(
        s.id,
        'maintenance',
        { task },
        { cron: s.cron, timezone: DEFAULT_TIMEZONE },
      );
    }
    await this.ldap.restoreSchedule();
  }

  /** The work each job performs (also called directly by tests). */
  async process(name: JobName, data: unknown): Promise<unknown> {
    switch (name) {
      case 'maintenance': {
        const { task } = maintenancePayload.parse(data);
        return task === 'expiry' ? this.maintenance.runExpiry() : this.maintenance.runAlerts();
      }
      case 'hybrid-push': {
        const { cardId } = hybridPayload.parse(data);
        const result = await this.hybrid.push(cardId);
        // Throwing makes BullMQ retry with back-off; permanent failures are not retried.
        if (!result.ok && result.retry) throw new Error(`hybrid push failed: ${result.reason}`);
        return result;
      }
      case 'ldap-sync':
        return this.ldap.sync({ dryRun: false, scheduled: true }, SYSTEM, null);
    }
  }

  private startWorkers(redisUrl: string): void {
    const connection = redisConnectionFromUrl(redisUrl);
    const make = (name: JobName, concurrency: number) => {
      const worker = new Worker(name, (job: Job) => this.process(name, job.data), {
        connection,
        concurrency,
        prefix: '670pass',
      });
      worker.on('failed', (job, error) =>
        this.logger.warn(`${name} job ${job?.id} failed: ${error.message}`),
      );
      worker.on('error', (error) => this.logger.error(`${name} worker error: ${error.message}`));
      return worker;
    };
    this.workers = [make('hybrid-push', 4), make('ldap-sync', 1), make('maintenance', 1)];
    this.logger.log('Background workers started (hybrid-push, ldap-sync, maintenance)');
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.close()));
    if (this.dispatcher instanceof BullJobDispatcher) await this.dispatcher.close();
  }
}
