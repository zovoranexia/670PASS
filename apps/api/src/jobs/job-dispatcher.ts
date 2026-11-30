/**
 * Background work is described by a tiny contract so domain services never depend on BullMQ.
 * Production binds `BullJobDispatcher` (Redis); tests and `JOBS_ENABLED=false` bind the recording
 * implementation below, which lets assertions inspect what would have been queued or scheduled.
 */
export type JobName = 'hybrid-push' | 'ldap-sync' | 'maintenance';

export interface JobOptions {
  /** Same id = same job: duplicates are collapsed while the first is still pending */
  jobId?: string;
  attempts?: number;
  delayMs?: number;
}

export interface ScheduleOptions {
  /** Cron expression evaluated in `timezone` (default Asia/Dili) */
  cron: string;
  timezone?: string;
}

export interface JobDispatcher {
  enqueue(name: JobName, data: unknown, options?: JobOptions): Promise<void>;
  /** Creates or replaces a repeatable job. `scheduleId` is stable, so re-registering is idempotent. */
  schedule(
    scheduleId: string,
    name: JobName,
    data: unknown,
    options: ScheduleOptions,
  ): Promise<void>;
  unschedule(scheduleId: string): Promise<void>;
}

export const JOB_DISPATCHER = Symbol('JOB_DISPATCHER');

export interface RecordedJob {
  name: JobName;
  data: unknown;
  options?: JobOptions;
}

export interface RecordedSchedule {
  scheduleId: string;
  name: JobName;
  data: unknown;
  options: ScheduleOptions;
}

export class RecordingJobDispatcher implements JobDispatcher {
  readonly jobs: RecordedJob[] = [];
  readonly schedules = new Map<string, RecordedSchedule>();

  async enqueue(name: JobName, data: unknown, options?: JobOptions): Promise<void> {
    this.jobs.push({ name, data, options });
  }

  async schedule(
    scheduleId: string,
    name: JobName,
    data: unknown,
    options: ScheduleOptions,
  ): Promise<void> {
    this.schedules.set(scheduleId, { scheduleId, name, data, options });
  }

  async unschedule(scheduleId: string): Promise<void> {
    this.schedules.delete(scheduleId);
  }

  take(name: JobName): RecordedJob[] {
    return this.jobs.filter((j) => j.name === name);
  }

  clear(): void {
    this.jobs.length = 0;
    this.schedules.clear();
  }
}
