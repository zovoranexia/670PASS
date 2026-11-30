import { describe, expect, it } from 'vitest';
import { guidFromBuffer } from '../integrations/ldap/ldap-directory.js';
import { defaultExpiry } from './cards.service.js';
import { redisConnectionFromUrl } from '../jobs/bull-dispatcher.js';
import { RecordingJobDispatcher } from '../jobs/job-dispatcher.js';

describe('default card validity', () => {
  const today = '2026-12-01';
  it('gives each category a sensible default', () => {
    expect(defaultExpiry('PERMANENT_STAFF', today, null)).toBe('2029-12-01');
    expect(defaultExpiry('MEMBER', today, null)).toBe('2028-12-01');
    expect(defaultExpiry('VIP', today, null)).toBe('2027-12-01');
    expect(defaultExpiry('VISITOR', today, null)).toBe('2026-12-02');
  });

  it('never outlives a contract', () => {
    expect(defaultExpiry('CONTRACT', today, '2027-03-31')).toBe('2027-03-31');
    expect(defaultExpiry('CONTRACT', today, null)).toBe('2027-12-01');
    expect(defaultExpiry('CONTRACT', today, '2030-01-01')).toBe('2030-01-01'); // explicit contract date wins
  });
});

describe('infrastructure helpers', () => {
  it('converts Active Directory objectGUID bytes to the canonical GUID text', () => {
    const bytes = Buffer.from('33221100554477668899aabbccddeeff', 'hex');
    expect(guidFromBuffer(bytes)).toBe('00112233-4455-6677-8899-aabbccddeeff');
    expect(guidFromBuffer(Buffer.from('abcd', 'hex'))).toBe('abcd');
  });

  it('parses redis URLs for BullMQ (password, db, TLS) and disables request retries', () => {
    expect(redisConnectionFromUrl('redis://:p%40ss@cache:6380/2')).toMatchObject({
      host: 'cache',
      port: 6380,
      password: 'p@ss',
      db: 2,
      maxRetriesPerRequest: null,
    });
    expect(redisConnectionFromUrl('rediss://localhost')).toMatchObject({ port: 6379, tls: {} });
  });

  it('the recording dispatcher captures jobs and schedules for assertions', async () => {
    const d = new RecordingJobDispatcher();
    await d.enqueue('hybrid-push', { cardId: 'x' }, { attempts: 3 });
    await d.schedule('s1', 'maintenance', { task: 'alerts' }, { cron: '0 8 * * *' });
    expect(d.take('hybrid-push')).toHaveLength(1);
    expect(d.schedules.get('s1')?.options.cron).toBe('0 8 * * *');
    await d.unschedule('s1');
    expect(d.schedules.size).toBe(0);
  });
});
