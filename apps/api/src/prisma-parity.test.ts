import { readFileSync } from 'node:fs';
import {
  AUDIT_ACTION_VALUES,
  BLOOD_TYPE_VALUES,
  CARD_ORIENTATIONS,
  CARD_STATUS_VALUES,
  CONSUMABLE_LEDGER_REASON_VALUES,
  CONSUMABLE_TYPE_VALUES,
  INTEGRATION_CONNECTOR_TYPE_VALUES,
  LANGUAGES,
  LICENSE_STATUS_VALUES,
  PERMISSION_VALUES,
  PERSON_CATEGORY_VALUES,
  PERSON_STATUS_VALUES,
  PRINT_AGENT_STATUS_VALUES,
  PRINT_JOB_STATUS_VALUES,
  REPRINT_REASON_VALUES,
  ROLE_PERMISSIONS,
  SYNC_RUN_STATUS_VALUES,
  SYNC_SOURCE_VALUES,
  SYSTEM_ROLE_VALUES,
  VERIFICATION_MODE_VALUES,
} from '@670pass/shared';
import { describe, expect, it } from 'vitest';

const schema = readFileSync(new URL('../prisma/schema.prisma', import.meta.url), 'utf8');

function prismaEnum(name: string): string[] {
  const body = new RegExp(`enum ${name} \\{([^}]*)\\}`).exec(schema)?.[1];
  if (!body) throw new Error(`enum ${name} missing from schema.prisma`);
  return body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('//'));
}

describe('schema.prisma enums mirror @670pass/shared exactly', () => {
  const cases: Array<[string, readonly string[]]> = [
    ['Language', LANGUAGES],
    ['VerificationMode', VERIFICATION_MODE_VALUES],
    ['LicenseStatus', LICENSE_STATUS_VALUES],
    ['PersonCategory', PERSON_CATEGORY_VALUES],
    ['PersonStatus', PERSON_STATUS_VALUES],
    ['SyncSource', SYNC_SOURCE_VALUES],
    ['CardOrientation', CARD_ORIENTATIONS],
    ['CardStatus', CARD_STATUS_VALUES],
    ['ReprintReason', REPRINT_REASON_VALUES],
    ['PrintJobStatus', PRINT_JOB_STATUS_VALUES],
    ['PrintAgentStatus', PRINT_AGENT_STATUS_VALUES],
    ['ConsumableType', CONSUMABLE_TYPE_VALUES],
    ['ConsumableLedgerReason', CONSUMABLE_LEDGER_REASON_VALUES],
    ['IntegrationConnectorType', INTEGRATION_CONNECTOR_TYPE_VALUES],
    ['SyncRunStatus', SYNC_RUN_STATUS_VALUES],
    ['AuditAction', AUDIT_ACTION_VALUES],
  ];
  it.each(cases)('%s', (name, values) => {
    expect(prismaEnum(name)).toEqual([...values]);
  });
});

describe('RBAC matrix integrity', () => {
  it('has six built-in roles and a SUPER_ADMIN with every permission', () => {
    expect([...SYSTEM_ROLE_VALUES]).toHaveLength(6);
    expect(new Set(ROLE_PERMISSIONS.SUPER_ADMIN)).toEqual(new Set(PERMISSION_VALUES));
  });
  it('blood types stay a closed list', () => {
    expect(BLOOD_TYPE_VALUES).toHaveLength(8);
  });
});
