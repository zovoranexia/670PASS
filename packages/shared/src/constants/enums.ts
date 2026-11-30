/**
 * Domain enums. Each enum is declared once as a readonly tuple and exposed as:
 *   - `FOO_VALUES`  — the tuple (usable with `z.enum`)
 *   - `type Foo`    — the string-literal union
 *   - `const Foo`   — a lookup object (`Foo.ACTIVE === 'ACTIVE'`)
 * The Prisma schema (Phase 2) mirrors these values 1:1.
 */

function makeEnum<const T extends readonly string[]>(values: T): { readonly [K in T[number]]: K } {
  return Object.freeze(Object.fromEntries(values.map((v) => [v, v]))) as {
    readonly [K in T[number]]: K;
  };
}

export const VERIFICATION_MODE_VALUES = ['LAN_ONLY', 'OFFLINE_ED25519', 'HYBRID_PUBLIC'] as const;
export type VerificationMode = (typeof VERIFICATION_MODE_VALUES)[number];
export const VerificationMode = makeEnum(VERIFICATION_MODE_VALUES);

export const LICENSE_STATUS_VALUES = ['VALID', 'SLA_EXPIRED_GRACE', 'INVALID'] as const;
export type LicenseStatus = (typeof LICENSE_STATUS_VALUES)[number];
export const LicenseStatus = makeEnum(LICENSE_STATUS_VALUES);

export const PERSON_CATEGORY_VALUES = [
  'PERMANENT_STAFF',
  'CONTRACT',
  'MEMBER',
  'VIP',
  'VISITOR',
] as const;
export type PersonCategory = (typeof PERSON_CATEGORY_VALUES)[number];
export const PersonCategory = makeEnum(PERSON_CATEGORY_VALUES);

export const PERSON_STATUS_VALUES = [
  'ACTIVE',
  'SUSPENDED',
  'RESIGNED',
  'RETIRED',
  'EXPIRED',
] as const;
export type PersonStatus = (typeof PERSON_STATUS_VALUES)[number];
export const PersonStatus = makeEnum(PERSON_STATUS_VALUES);

/** A person moving to any of these statuses automatically revokes all of their active cards. */
export const REVOCATION_TRIGGER_PERSON_STATUSES = [
  'SUSPENDED',
  'RESIGNED',
  'RETIRED',
  'EXPIRED',
] as const satisfies readonly PersonStatus[];

export function isRevocationTriggerStatus(status: PersonStatus): boolean {
  return (REVOCATION_TRIGGER_PERSON_STATUSES as readonly PersonStatus[]).includes(status);
}

export const SYNC_SOURCE_VALUES = ['MANUAL', 'CSV', 'LDAP', 'API_WEBHOOK'] as const;
export type SyncSource = (typeof SYNC_SOURCE_VALUES)[number];
export const SyncSource = makeEnum(SYNC_SOURCE_VALUES);

export const BLOOD_TYPE_VALUES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;
export type BloodType = (typeof BLOOD_TYPE_VALUES)[number];

export const CARD_STATUS_VALUES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'QUEUED_PRINT',
  'PRINTING',
  'PRINTED',
  'ISSUED',
  'REVOKED',
  'EXPIRED',
] as const;
export type CardStatus = (typeof CARD_STATUS_VALUES)[number];
export const CardStatus = makeEnum(CARD_STATUS_VALUES);

export const REPRINT_REASON_VALUES = [
  'NEW_ISSUE',
  'LOST',
  'DAMAGED',
  'ROLE_CHANGE',
  'EXPIRED',
  'DATA_CORRECTION',
] as const;
export type ReprintReason = (typeof REPRINT_REASON_VALUES)[number];
export const ReprintReason = makeEnum(REPRINT_REASON_VALUES);

/** Reasons that are valid when reprinting over an existing card (everything except NEW_ISSUE). */
export const REPRINT_ONLY_REASON_VALUES = [
  'LOST',
  'DAMAGED',
  'ROLE_CHANGE',
  'EXPIRED',
  'DATA_CORRECTION',
] as const satisfies readonly ReprintReason[];

export const PRINT_JOB_STATUS_VALUES = [
  'PENDING',
  'DISPATCHED',
  'PRINTING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;
export type PrintJobStatus = (typeof PRINT_JOB_STATUS_VALUES)[number];
export const PrintJobStatus = makeEnum(PRINT_JOB_STATUS_VALUES);

export const PRINT_AGENT_STATUS_VALUES = [
  'PENDING_PAIRING',
  'ONLINE',
  'OFFLINE',
  'REVOKED',
] as const;
export type PrintAgentStatus = (typeof PRINT_AGENT_STATUS_VALUES)[number];
export const PrintAgentStatus = makeEnum(PRINT_AGENT_STATUS_VALUES);

export const CONSUMABLE_TYPE_VALUES = [
  'BLANK_CARD',
  'RIBBON_YMCKO',
  'RIBBON_YMCKK',
  'RETRANSFER_FILM',
  'LANYARD',
  'CARD_HOLDER',
  'OTHER',
] as const;
export type ConsumableType = (typeof CONSUMABLE_TYPE_VALUES)[number];
export const ConsumableType = makeEnum(CONSUMABLE_TYPE_VALUES);

export const CONSUMABLE_LEDGER_REASON_VALUES = [
  'STOCK_IN',
  'PRINT_JOB',
  'ADJUSTMENT',
  'WASTE',
] as const;
export type ConsumableLedgerReason = (typeof CONSUMABLE_LEDGER_REASON_VALUES)[number];
export const ConsumableLedgerReason = makeEnum(CONSUMABLE_LEDGER_REASON_VALUES);

export const INTEGRATION_CONNECTOR_TYPE_VALUES = ['LDAP', 'REST_API', 'WEBHOOK', 'CSV'] as const;
export type IntegrationConnectorType = (typeof INTEGRATION_CONNECTOR_TYPE_VALUES)[number];
export const IntegrationConnectorType = makeEnum(INTEGRATION_CONNECTOR_TYPE_VALUES);

export const SYNC_RUN_STATUS_VALUES = [
  'RUNNING',
  'SUCCESS',
  'PARTIAL',
  'FAILED',
  'DRY_RUN',
] as const;
export type SyncRunStatus = (typeof SYNC_RUN_STATUS_VALUES)[number];
export const SyncRunStatus = makeEnum(SYNC_RUN_STATUS_VALUES);

export const AUDIT_ACTION_VALUES = [
  'AUTH_LOGIN',
  'AUTH_LOGIN_FAILED',
  'AUTH_LOGOUT',
  'AUTH_MFA_ENABLED',
  'PERSON_CREATED',
  'PERSON_UPDATED',
  'PERSON_STATUS_CHANGED',
  'PERSON_IMPORTED',
  'PERSON_SYNCED',
  'PERSON_MEDIA_UPDATED',
  'CARD_CREATED',
  'CARD_SUBMITTED',
  'CARD_APPROVED',
  'CARD_REJECTED',
  'CARD_QUEUED',
  'CARD_PRINTED',
  'CARD_REPRINTED',
  'CARD_ISSUED',
  'CARD_REVOKED',
  'CARD_EXPIRED',
  'TEMPLATE_CREATED',
  'TEMPLATE_UPDATED',
  'SETTINGS_UPDATED',
  'LICENSE_UPLOADED',
  'USER_CREATED',
  'USER_UPDATED',
  'ROLE_UPDATED',
  'INTEGRATION_UPDATED',
  'PRINT_AGENT_PAIRED',
  'PRINT_AGENT_REVOKED',
  'PRINT_AGENT_CREATED',
  'PRINT_JOB_CREATED',
  'PRINT_JOB_FAILED',
  'PRINT_JOB_CANCELLED',
  'CONSUMABLE_ADJUSTED',
  'REPORT_EXPORTED',
] as const;
export type AuditAction = (typeof AUDIT_ACTION_VALUES)[number];
export const AuditAction = makeEnum(AUDIT_ACTION_VALUES);

export const VERIFICATION_OUTCOME_VALUES = [
  'VALID',
  'REVOKED',
  'EXPIRED',
  'NOT_ISSUED',
  'NOT_FOUND',
  'SIGNATURE_INVALID',
] as const;
export type VerificationOutcome = (typeof VERIFICATION_OUTCOME_VALUES)[number];
export const VerificationOutcome = makeEnum(VERIFICATION_OUTCOME_VALUES);
