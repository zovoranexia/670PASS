import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/env.js';
import {
  decryptBytes,
  deriveKeys,
  encryptBytes,
  type DerivedKeys,
} from '../common/crypto/aes-gcm.js';
import {
  FilesystemObjectStore,
  MemoryObjectStore,
  MinioObjectStore,
  type ObjectStore,
} from './object-store.js';

export const OBJECT_STORE = Symbol('OBJECT_STORE');

export function createObjectStore(config: AppConfig): ObjectStore {
  if (config.storage.driver === 'memory') return new MemoryObjectStore();
  if (config.storage.driver === 'fs') return new FilesystemObjectStore(config.storage.path);
  return new MinioObjectStore(config.storage);
}

const CONTENT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
  json: 'application/json',
};

export function contentTypeForKey(key: string): string {
  return CONTENT_TYPES[key.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
}

/**
 * Every object (portraits, signatures, renders, handover proofs) is encrypted with AES-256-GCM
 * before it leaves the API process, using a key derived from MASTER_KEY and the object key as AAD.
 * The object store (files on disk, MinIO or any S3 server) therefore only ever holds ciphertext.
 */
@Injectable()
export class StorageService implements OnModuleInit {
  private readonly keys: DerivedKeys;

  constructor(
    @Inject(OBJECT_STORE) private readonly store: ObjectStore,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.keys = deriveKeys(config.masterKey);
  }

  async onModuleInit(): Promise<void> {
    await this.store.init();
  }

  async put(key: string, data: Buffer): Promise<void> {
    await this.store.put(key, encryptBytes(data, this.keys.fieldKey, `object:${key}`));
  }

  /** Returns null when the object does not exist; throws if it exists but fails authentication. */
  async get(key: string): Promise<{ data: Buffer; contentType: string } | null> {
    const blob = await this.store.get(key);
    if (!blob) return null;
    return {
      data: decryptBytes(blob, this.keys.fieldKey, `object:${key}`),
      contentType: contentTypeForKey(key),
    };
  }

  delete(key: string): Promise<void> {
    return this.store.delete(key);
  }

  exists(key: string): Promise<boolean> {
    return this.store.exists(key);
  }

  ping(): Promise<boolean> {
    return this.store.ping();
  }
}
