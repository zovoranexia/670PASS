import { Inject, Injectable } from '@nestjs/common';
import type { ApiKeyCreateInput } from '@670pass/shared';
import { AuditService } from '../audit/audit.service.js';
import { randomToken, safeEqualHex, sha256Hex } from '../common/crypto/aes-gcm.js';
import { CryptoContext, CryptoService } from '../common/crypto/crypto.service.js';
import { AppException } from '../common/errors/app-exception.js';
import type { RequestContext } from '../common/http/request-context.js';
import { KV_STORE, type KeyValueStore } from '../common/kv/kv-store.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface ApiKeyPrincipal {
  id: string;
  prefix: string;
  scopes: string[];
  /** Per-key HMAC secret used to verify request signatures */
  signingSecret: string;
}

export interface ApiKeyDto {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

/** `p670_<8 char prefix>_<secret>` — the prefix is the lookup handle and is safe to display. */
const KEY_PATTERN = /^p670_([A-Za-z0-9_-]{8})_([A-Za-z0-9_-]{20,})$/;
const LAST_USED_WRITE_INTERVAL_SECONDS = 60;

@Injectable()
export class ApiKeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    @Inject(KV_STORE) private readonly kv: KeyValueStore,
  ) {}

  /**
   * Creates a key. BOTH secrets (the API key and the HMAC signing secret) are returned exactly once;
   * afterwards only the key's SHA-256 and the encrypted signing secret exist.
   */
  async create(
    input: ApiKeyCreateInput,
    actor: { id: string; username: string },
    ctx: RequestContext,
  ) {
    const prefix = randomToken(6)
      .replace(/[^A-Za-z0-9]/g, 'x')
      .slice(0, 8)
      .padEnd(8, 'k');
    const apiKey = `p670_${prefix}_${randomToken(24)}`;
    const signingSecret = randomToken(32);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.apiKey.create({
        data: {
          name: input.name,
          prefix,
          keyHash: sha256Hex(apiKey),
          secretEncrypted: this.crypto.encrypt(signingSecret, CryptoContext.apiKeySecret),
          scopes: input.scopes,
          createdById: actor.id,
        },
      });
      await this.audit.record(
        {
          action: 'INTEGRATION_UPDATED',
          entityType: 'ApiKey',
          entityId: created.id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: { event: 'API_KEY_CREATED', name: input.name, prefix, scopes: input.scopes },
        },
        tx,
      );
      return created;
    });
    return { ...this.toDto(row), apiKey, signingSecret };
  }

  private toDto(row: {
    id: string;
    name: string;
    prefix: string;
    scopes: string[];
    lastUsedAt: Date | null;
    revokedAt: Date | null;
    createdAt: Date;
  }): ApiKeyDto {
    return {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      scopes: row.scopes,
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
      revokedAt: row.revokedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async list(): Promise<ApiKeyDto[]> {
    const rows = await this.prisma.apiKey.findMany({ orderBy: { createdAt: 'desc' } });
    return rows.map((r) => this.toDto(r));
  }

  async revoke(
    id: string,
    actor: { id: string; username: string },
    ctx: RequestContext,
  ): Promise<void> {
    const key = await this.prisma.apiKey.findUnique({ where: { id } });
    if (!key) throw AppException.notFound('API_KEY_NOT_FOUND', 'errors.notFound');
    if (key.revokedAt) return;
    await this.prisma.$transaction(async (tx) => {
      await tx.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
      await this.audit.record(
        {
          action: 'INTEGRATION_UPDATED',
          entityType: 'ApiKey',
          entityId: id,
          actor: { userId: actor.id, username: actor.username },
          ctx,
          after: { event: 'API_KEY_REVOKED', prefix: key.prefix },
        },
        tx,
      );
    });
  }

  /** Looks the key up by prefix and compares its hash in constant time. Null when invalid / revoked. */
  async authenticate(presented: string | undefined): Promise<ApiKeyPrincipal | null> {
    const match = presented ? KEY_PATTERN.exec(presented) : null;
    if (!match) return null;
    const row = await this.prisma.apiKey.findUnique({ where: { prefix: match[1]! } });
    if (!row || row.revokedAt || !safeEqualHex(row.keyHash, sha256Hex(presented!))) return null;

    // lastUsedAt is informational — at most one write per minute per key.
    if ((await this.kv.incr(`apikey:used:${row.id}`, LAST_USED_WRITE_INTERVAL_SECONDS)) === 1) {
      await this.prisma.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
    }
    return {
      id: row.id,
      prefix: row.prefix,
      scopes: row.scopes,
      signingSecret: this.crypto.decrypt(row.secretEncrypted, CryptoContext.apiKeySecret),
    };
  }
}
