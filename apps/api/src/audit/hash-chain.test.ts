import { describe, expect, it } from 'vitest';
import {
  ChainVerifier,
  GENESIS_HASH,
  canonicalJson,
  computeRecordHash,
  toJsonSafe,
  verifyChain,
  type AuditChainRecord,
} from './hash-chain.js';

function buildChain(length: number): AuditChainRecord[] {
  const chain: AuditChainRecord[] = [];
  let prevHash = GENESIS_HASH;
  for (let i = 1; i <= length; i++) {
    const base = {
      sequenceNo: BigInt(i),
      prevHash,
      actorUserId: i % 2 ? 'user-1' : null,
      actorUsername: 'alice',
      actorIp: '10.0.0.5',
      userAgent: 'vitest',
      action: 'CARD_APPROVED',
      entityType: 'IdCard',
      entityId: `card-${i}`,
      beforeJson: toJsonSafe({ status: 'PENDING_APPROVAL' }),
      afterJson: toJsonSafe({ status: 'APPROVED', at: new Date('2026-12-01T00:00:00Z') }),
      createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, i)),
    };
    const recordHash = computeRecordHash(base);
    chain.push({ ...base, recordHash });
    prevHash = recordHash;
  }
  return chain;
}

describe('canonical JSON', () => {
  it('is independent of key order and whitespace (survives a JSONB round-trip)', () => {
    const a = canonicalJson(toJsonSafe({ b: 1, a: { d: [3, { y: 1, x: 2 }], c: null } }));
    const b = canonicalJson(toJsonSafe({ a: { c: null, d: [3, { x: 2, y: 1 }] }, b: 1 }));
    expect(a).toBe(b);
    expect(a).toBe('{"a":{"c":null,"d":[3,{"x":2,"y":1}]},"b":1}');
  });

  it('normalises Dates, bigint, undefined and toJSON values', () => {
    expect(
      toJsonSafe({
        d: new Date('2026-01-02T03:04:05.678Z'),
        n: 12n,
        u: undefined,
        x: { toJSON: () => 'dec' },
      }),
    ).toEqual({
      d: '2026-01-02T03:04:05.678Z',
      n: '12',
      x: 'dec',
    });
    expect(toJsonSafe(undefined)).toBeNull();
  });
});

describe('record hash', () => {
  it('is a deterministic SHA-256 hex and changes with every field', () => {
    const [rec] = buildChain(1);
    const { recordHash, ...input } = rec!;
    expect(computeRecordHash(input)).toBe(recordHash);
    expect(recordHash).toMatch(/^[0-9a-f]{64}$/);
    for (const mutated of [
      { ...input, action: 'CARD_REVOKED' },
      { ...input, entityId: 'other' },
      { ...input, actorIp: '10.0.0.6' },
      { ...input, prevHash: 'f'.repeat(64) },
      { ...input, sequenceNo: 2n },
      { ...input, afterJson: toJsonSafe({ status: 'REJECTED' }) },
      { ...input, createdAt: new Date(input.createdAt.getTime() + 1) },
    ]) {
      expect(computeRecordHash(mutated)).not.toBe(recordHash);
    }
  });
});

describe('chain verification', () => {
  it('accepts an intact chain and reports its tip', () => {
    const chain = buildChain(50);
    const result = verifyChain(chain);
    expect(result).toMatchObject({
      valid: true,
      count: 50,
      lastSequenceNo: '50',
      lastHash: chain[49]!.recordHash,
    });
    expect(verifyChain([])).toMatchObject({ valid: true, count: 0, lastHash: GENESIS_HASH });
  });

  it('detects an edited record', () => {
    const chain = buildChain(10);
    chain[4] = { ...chain[4]!, afterJson: toJsonSafe({ status: 'FORGED' }) };
    expect(verifyChain(chain)).toMatchObject({
      valid: false,
      count: 4,
      brokenAt: { sequenceNo: '5', reason: 'RECORD_HASH_MISMATCH' },
    });
  });

  it('detects an edited record even when its own hash is recomputed (next link breaks)', () => {
    const chain = buildChain(10);
    const { recordHash: _old, ...input } = chain[4]!;
    const forged = { ...input, afterJson: toJsonSafe({ status: 'FORGED' }) };
    chain[4] = { ...forged, recordHash: computeRecordHash(forged) };
    expect(verifyChain(chain).brokenAt).toEqual({ sequenceNo: '6', reason: 'PREV_HASH_MISMATCH' });
  });

  it('detects a deleted record and a reordered chain', () => {
    const chain = buildChain(10);
    expect(verifyChain([...chain.slice(0, 3), ...chain.slice(4)]).brokenAt).toEqual({
      sequenceNo: '5',
      reason: 'SEQUENCE_GAP',
    });
    expect(verifyChain([chain[1]!, chain[0]!, ...chain.slice(2)]).brokenAt?.reason).toBe(
      'SEQUENCE_GAP',
    );
  });

  it('detects a deleted head (chain must start at sequence 1 from genesis)', () => {
    expect(verifyChain(buildChain(5).slice(1)).brokenAt).toEqual({
      sequenceNo: '2',
      reason: 'SEQUENCE_GAP',
    });
  });

  it('verifies page by page and stops accepting after the first break', () => {
    const chain = buildChain(6);
    const verifier = new ChainVerifier();
    for (const r of chain.slice(0, 3)) expect(verifier.push(r)).toBe(true);
    for (const r of chain.slice(3)) expect(verifier.push(r)).toBe(true);
    expect(verifier.result().valid).toBe(true);

    const broken = new ChainVerifier();
    broken.push(chain[0]!);
    expect(broken.push(chain[2]!)).toBe(false);
    expect(broken.push(chain[1]!)).toBe(false);
    expect(broken.isBroken).toBe(true);
  });
});
