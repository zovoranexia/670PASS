import { Queue, type ConnectionOptions } from 'bullmq';
import { DEFAULT_TIMEZONE } from '@670pass/shared';
import type { JobDispatcher, JobName, JobOptions, ScheduleOptions } from './job-dispatcher.js';

export const JOB_NAMES: readonly JobName[] = ['hybrid-push', 'ldap-sync', 'maintenance'];

/** `redis://:password@host:6379/0` (or `rediss://`) → BullMQ connection options. */
export function redisConnectionFromUrl(url: string): ConnectionOptions {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: u.port ? Number(u.port) : 6379,
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname.length > 1 ? Number(u.pathname.slice(1)) : undefined,
    tls: u.protocol === 'rediss:' ? {} : undefined,
    // Required by BullMQ: blocking commands must never be cut short by the client
    maxRetriesPerRequest: null,
  };
}

/** Redis-backed dispatcher: retries with exponential back-off, repeatables in Asia/Dili time. */
export class BullJobDispatcher implements JobDispatcher {
  private readonly queues = new Map<JobName, Queue>();

  constructor(readonly redisUrl: string) {
    for (const name of JOB_NAMES) {
      this.queues.set(
        name,
        new Queue(name, { connection: redisConnectionFromUrl(redisUrl), prefix: '670pass' }),
      );
    }
  }

  queue(name: JobName): Queue {
    return this.queues.get(name)!;
  }

  async enqueue(name: JobName, data: unknown, options: JobOptions = {}): Promise<void> {
    await this.queue(name).add(name, data as object, {
      jobId: options.jobId,
      attempts: options.attempts ?? 5,
      delay: options.delayMs,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: { age: 24 * 3600, count: 1000 },
      removeOnFail: { age: 7 * 24 * 3600 },
    });
  }

  async schedule(
    scheduleId: string,
    name: JobName,
    data: unknown,
    options: ScheduleOptions,
  ): Promise<void> {
    await this.queue(name).upsertJobScheduler(
      scheduleId,
      { pattern: options.cron, tz: options.timezone ?? DEFAULT_TIMEZONE },
      {
        name,
        data: data as object,
        opts: { removeOnComplete: { count: 100 }, removeOnFail: { count: 500 } },
      },
    );
  }

  async unschedule(scheduleId: string): Promise<void> {
    for (const queue of this.queues.values()) await queue.removeJobScheduler(scheduleId);
  }

  async close(): Promise<void> {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }
}
