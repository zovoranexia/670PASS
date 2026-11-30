import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config/env.js';
import { FilesystemObjectStore } from './object-store.js';
import { StorageService, createObjectStore } from './storage.service.js';

describe('FilesystemObjectStore', () => {
  let dir: string;
  let store: FilesystemObjectStore;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), '670pass-objects-'));
    store = new FilesystemObjectStore(join(dir, 'objects'));
    await store.init();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('round-trips bytes under nested keys and reports existence', async () => {
    const data = randomBytes(2048);
    await store.put('persons/abc/photo.jpg', data);

    expect(await store.get('persons/abc/photo.jpg')).toEqual(data);
    expect(await store.exists('persons/abc/photo.jpg')).toBe(true);
    expect(await store.exists('persons/abc/other.jpg')).toBe(false);
    expect(await store.get('persons/abc/other.jpg')).toBeNull();
  });

  it('overwrites atomically and leaves no temp files behind', async () => {
    await store.put('a/b.bin', Buffer.from('one'));
    await store.put('a/b.bin', Buffer.from('two'));

    expect((await store.get('a/b.bin'))!.toString()).toBe('two');
    expect(readdirSync(join(dir, 'objects', 'a'))).toEqual(['b.bin']);
  });

  it('keeps files private to the owner', async () => {
    await store.put('secret/x.bin', Buffer.from('x'));
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'objects', 'secret', 'x.bin')).mode & 0o077).toBe(0);
    }
  });

  it('deletes objects, tolerates missing ones and prunes empty directories (but never the root)', async () => {
    await store.put('print/job-1/front.png', Buffer.from('f'));
    await store.put('print/job-1/back.png', Buffer.from('b'));

    await store.delete('print/job-1/front.png');
    expect(existsSync(join(dir, 'objects', 'print', 'job-1'))).toBe(true); // back.png still there
    await store.delete('print/job-1/back.png');
    expect(existsSync(join(dir, 'objects', 'print'))).toBe(false); // pruned bottom-up
    expect(existsSync(join(dir, 'objects'))).toBe(true);
    await expect(store.delete('print/job-1/back.png')).resolves.toBeUndefined();
  });

  it.each([
    '../escape.bin',
    'a/../../escape.bin',
    '/etc/passwd',
    'a//b',
    'a/./b',
    '',
    'a\\b',
    'C:/windows',
    'a/\0b',
  ])('refuses the unsafe key %j', async (key) => {
    await expect(store.put(key, Buffer.from('x'))).rejects.toThrow(/Invalid object key/);
    await expect(store.get(key)).rejects.toThrow(/Invalid object key/);
    expect(existsSync(join(dir, 'escape.bin'))).toBe(false);
  });

  it('does not treat a directory as an object', async () => {
    await store.put('dir/file.bin', Buffer.from('x'));
    expect(await store.exists('dir')).toBe(false);
  });

  it('init creates a missing root and ping reflects its health', async () => {
    const fresh = new FilesystemObjectStore(join(dir, 'new', 'deeper'));
    expect(await fresh.ping()).toBe(false);
    await fresh.init();
    expect(await fresh.ping()).toBe(true);
  });

  it('ping is false when the root has been removed', async () => {
    rmSync(join(dir, 'objects'), { recursive: true, force: true });
    expect(await store.ping()).toBe(false);
  });

  it('a stray non-object file in the root does not break lookups', async () => {
    writeFileSync(join(dir, 'objects', 'note.txt'), 'hi');
    expect(await store.exists('note.txt')).toBe(true);
    expect(await store.exists('nope.txt')).toBe(false);
  });
});

describe('fs driver wiring', () => {
  const base = {
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    MASTER_KEY: randomBytes(32).toString('base64'),
    JWT_ACCESS_SECRET: 'x'.repeat(40),
    NODE_ENV: 'development',
  };

  it('is selected by STORAGE_DRIVER=fs and honours STORAGE_PATH', () => {
    const dir = mkdtempSync(join(tmpdir(), '670pass-wire-'));
    try {
      const config = loadConfig({ ...base, STORAGE_DRIVER: 'fs', STORAGE_PATH: dir });
      expect(config.storage).toMatchObject({ driver: 'fs', path: dir });
      expect(createObjectStore(config)).toBeInstanceOf(FilesystemObjectStore);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('defaults to /var/lib/670pass/objects and rejects unknown drivers', () => {
    expect(loadConfig({ ...base, STORAGE_DRIVER: 'fs' }).storage.path).toBe(
      '/var/lib/670pass/objects',
    );
    expect(() => loadConfig({ ...base, STORAGE_DRIVER: 'ftp' })).toThrow(/STORAGE_DRIVER/);
  });

  it('encrypted objects on disk are ciphertext and bound to their key', async () => {
    const dir = mkdtempSync(join(tmpdir(), '670pass-enc-'));
    try {
      const config = loadConfig({ ...base, STORAGE_DRIVER: 'fs', STORAGE_PATH: dir });
      const raw = createObjectStore(config);
      const storage = new StorageService(raw, config);
      await storage.onModuleInit();
      const secret = Buffer.from('NATIONAL-ID-PHOTO-BYTES');
      await storage.put('persons/p1/photo.jpg', secret);

      const onDisk = (await raw.get('persons/p1/photo.jpg'))!;
      expect(onDisk.includes(secret)).toBe(false);
      expect((await storage.get('persons/p1/photo.jpg'))!.data).toEqual(secret);

      await raw.put('persons/p2/photo.jpg', onDisk); // copied to another key
      await expect(storage.get('persons/p2/photo.jpg')).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
