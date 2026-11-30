import { sha256Hex } from '../common/crypto/aes-gcm.js';

/** `prevHash` of the very first record. */
export const GENESIS_HASH = '0'.repeat(64);

/** Bump when the hashed field set changes; old records keep verifying under their own version. */
const HASH_VERSION = 1;

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * Converts any value into the exact JSON we store and hash: Dates → ISO strings, bigint →
 * string, `toJSON()` honoured (Prisma Decimal), undefined properties dropped.
 */
export function toJsonSafe(value: unknown): Json {
  if (value === undefined || value === null) return null;
  return JSON.parse(
    JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
  ) as Json;
}

/** Deterministic JSON: object keys sorted recursively, no whitespace. */
export function canonicalJson(value: Json): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k] as Json)}`).join(',')}}`;
}

export interface AuditHashInput {
  sequenceNo: bigint | number | string;
  prevHash: string;
  actorUserId: string | null;
  actorUsername: string | null;
  actorIp: string | null;
  userAgent: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  beforeJson: Json;
  afterJson: Json;
  createdAt: Date;
}

export function computeRecordHash(input: AuditHashInput): string {
  const body: Json = {
    v: HASH_VERSION,
    seq: String(input.sequenceNo),
    prev: input.prevHash,
    actorUserId: input.actorUserId,
    actorUsername: input.actorUsername,
    actorIp: input.actorIp,
    userAgent: input.userAgent,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    before: input.beforeJson,
    after: input.afterJson,
    createdAt: input.createdAt.toISOString(),
  };
  return sha256Hex(canonicalJson(body));
}

export interface AuditChainRecord extends AuditHashInput {
  recordHash: string;
}

export type ChainBreakReason = 'SEQUENCE_GAP' | 'PREV_HASH_MISMATCH' | 'RECORD_HASH_MISMATCH';

export interface ChainVerification {
  valid: boolean;
  /** Records verified before the chain broke (or in total when valid) */
  count: number;
  lastSequenceNo: string | null;
  /** Hash of the newest verified record — anchor it externally (print/sign) to also detect tail truncation */
  lastHash: string;
  brokenAt?: { sequenceNo: string; reason: ChainBreakReason };
}

/** Incremental verifier so very large chains can be checked page by page. */
export class ChainVerifier {
  private prevHash = GENESIS_HASH;
  private nextSequence = 1n;
  private count = 0;
  private lastSequenceNo: string | null = null;
  private broken: ChainVerification['brokenAt'];

  /** Returns false (and stops accepting records) at the first inconsistency. */
  push(record: AuditChainRecord): boolean {
    if (this.broken) return false;
    const seq = BigInt(record.sequenceNo);
    const fail = (reason: ChainBreakReason) => {
      this.broken = { sequenceNo: seq.toString(), reason };
      return false;
    };
    if (seq !== this.nextSequence) return fail('SEQUENCE_GAP');
    if (record.prevHash !== this.prevHash) return fail('PREV_HASH_MISMATCH');
    if (computeRecordHash(record) !== record.recordHash) return fail('RECORD_HASH_MISMATCH');
    this.prevHash = record.recordHash;
    this.nextSequence = seq + 1n;
    this.lastSequenceNo = seq.toString();
    this.count++;
    return true;
  }

  get isBroken(): boolean {
    return this.broken !== undefined;
  }

  result(): ChainVerification {
    return {
      valid: !this.broken,
      count: this.count,
      lastSequenceNo: this.lastSequenceNo,
      lastHash: this.prevHash,
      ...(this.broken ? { brokenAt: this.broken } : {}),
    };
  }
}

export function verifyChain(records: Iterable<AuditChainRecord>): ChainVerification {
  const verifier = new ChainVerifier();
  for (const record of records) if (!verifier.push(record)) break;
  return verifier.result();
}
