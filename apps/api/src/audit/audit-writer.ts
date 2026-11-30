import type { AuditAction } from '@670pass/shared';
import { Prisma, type PrismaClient } from '../generated/prisma/client.js';
import {
  ChainVerifier,
  GENESIS_HASH,
  computeRecordHash,
  toJsonSafe,
  type AuditChainRecord,
  type ChainVerification,
  type Json,
} from './hash-chain.js';

/** Constant key of the Postgres advisory lock that serialises appends to the chain. */
const AUDIT_CHAIN_LOCK_KEY = 670_001;
const VERIFY_PAGE_SIZE = 1000;

export interface AuditEntry {
  action: AuditAction;
  entityType: string;
  entityId?: string | null;
  actor?: { userId?: string | null; username?: string | null } | null;
  ctx?: { ip?: string | null; userAgent?: string | null } | null;
  before?: unknown;
  after?: unknown;
}

type Db = Prisma.TransactionClient;
type AuditRow = Awaited<ReturnType<Db['auditLog']['findFirstOrThrow']>>;

function toChainRecord(row: AuditRow): AuditChainRecord {
  return {
    sequenceNo: row.sequenceNo,
    prevHash: row.prevHash,
    actorUserId: row.actorUserId,
    actorUsername: row.actorUsername,
    actorIp: row.actorIp,
    userAgent: row.userAgent,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    beforeJson: toJsonSafe(row.beforeJson),
    afterJson: toJsonSafe(row.afterJson),
    createdAt: row.createdAt,
    recordHash: row.recordHash,
  };
}

/**
 * Framework-free core of the audit log, shared by the Nest service and the seed script.
 * `append` MUST run inside a transaction: the advisory lock it takes is released at commit, which
 * guarantees gapless sequence numbers and a linear chain even under concurrent writers — and
 * lets callers make the audit entry atomic with the change it describes.
 */
export class AuditChainWriter {
  async append(db: Db, entry: AuditEntry): Promise<AuditRow> {
    // The subselect forces the lock call; selecting the void function directly would make the
    // driver fail to deserialise the result column.
    await db.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(${AUDIT_CHAIN_LOCK_KEY}::bigint)) AS audit_lock`;

    const last = await db.auditLog.findFirst({
      orderBy: { sequenceNo: 'desc' },
      select: { sequenceNo: true, recordHash: true },
    });
    const sequenceNo = (last?.sequenceNo ?? 0n) + 1n;
    const prevHash = last?.recordHash ?? GENESIS_HASH;

    const createdAt = new Date();
    const fields = {
      actorUserId: entry.actor?.userId ?? null,
      actorUsername: entry.actor?.username ?? null,
      actorIp: entry.ctx?.ip ?? null,
      userAgent: entry.ctx?.userAgent ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      beforeJson: toJsonSafe(entry.before),
      afterJson: toJsonSafe(entry.after),
    };
    const recordHash = computeRecordHash({ ...fields, sequenceNo, prevHash, createdAt });

    const asInput = (json: Json) =>
      json === null ? Prisma.DbNull : (json as Prisma.InputJsonValue);
    return db.auditLog.create({
      data: {
        ...fields,
        beforeJson: asInput(fields.beforeJson),
        afterJson: asInput(fields.afterJson),
        sequenceNo,
        prevHash,
        recordHash,
        createdAt,
      },
    });
  }

  /** Convenience for callers that are not already inside a transaction. */
  appendStandalone(client: PrismaClient, entry: AuditEntry): Promise<AuditRow> {
    return client.$transaction((tx) => this.append(tx, entry));
  }

  /** Walks the entire chain in pages and reports the first inconsistency, if any. */
  async verify(client: PrismaClient): Promise<ChainVerification> {
    const verifier = new ChainVerifier();
    let cursor = 0n;
    for (;;) {
      const page = await client.auditLog.findMany({
        where: { sequenceNo: { gt: cursor } },
        orderBy: { sequenceNo: 'asc' },
        take: VERIFY_PAGE_SIZE,
      });
      if (page.length === 0) break;
      for (const row of page) {
        if (!verifier.push(toChainRecord(row))) return verifier.result();
      }
      cursor = page[page.length - 1]!.sequenceNo;
    }
    return verifier.result();
  }
}
