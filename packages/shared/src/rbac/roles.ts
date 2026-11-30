import { PERMISSION_VALUES, type Permission } from './permissions';

export const SYSTEM_ROLE_VALUES = [
  'SUPER_ADMIN',
  'HR_DATA_ENTRY',
  'APPROVER',
  'PRINT_OPERATOR',
  'SECURITY_VERIFIER',
  'AUDITOR',
] as const;
export type SystemRole = (typeof SYSTEM_ROLE_VALUES)[number];

/**
 * Default permission matrix for the six built-in roles. These are seeded into the database
 * (Phase 2); Super Admins may afterwards create custom roles from any subset of permissions.
 *
 * Separation of duties is encoded here:
 *  - HR_DATA_ENTRY can draft/submit but never approve or print.
 *  - APPROVER can approve/reject/revoke but never edits master data or prints.
 *  - PRINT_OPERATOR can only print what is already approved (enforced again in the service layer)
 *    and cannot touch personnel master data.
 */
export const ROLE_PERMISSIONS: Readonly<Record<SystemRole, readonly Permission[]>> = {
  SUPER_ADMIN: PERMISSION_VALUES,

  HR_DATA_ENTRY: [
    'dashboard:read',
    'department:read',
    'person:read',
    'person:read_sensitive',
    'person:create',
    'person:update',
    'person:import',
    'person:capture_media',
    'template:read',
    'card:read',
    'card:create',
    'card:submit',
    'card:reprint',
    'card:view_eid',
  ],

  APPROVER: [
    'dashboard:read',
    'department:read',
    'person:read',
    'template:read',
    'card:read',
    'card:approve',
    'card:reject',
    'card:revoke',
    'card:view_eid',
  ],

  PRINT_OPERATOR: [
    'dashboard:read',
    'department:read',
    'person:read',
    'template:read',
    'card:read',
    'card:issue',
    'print:view',
    'print:execute',
    'print:record_rfid',
    'print:manage_agents',
    'consumable:read',
    'consumable:manage',
  ],

  SECURITY_VERIFIER: ['verify:scan'],

  AUDITOR: [
    'dashboard:read',
    'backup:read',
    'settings:read',
    'license:read',
    'user:read',
    'role:read',
    'department:read',
    'person:read',
    'template:read',
    'card:read',
    'print:view',
    'consumable:read',
    'integration:read',
    'audit:read',
    'audit:verify_chain',
    'report:read',
    'report:export',
  ],
};

export function isSystemRole(value: unknown): value is SystemRole {
  return typeof value === 'string' && (SYSTEM_ROLE_VALUES as readonly string[]).includes(value);
}

export function hasPermission(
  granted: readonly Permission[] | ReadonlySet<Permission>,
  required: Permission,
): boolean {
  return Array.isArray(granted)
    ? (granted as readonly Permission[]).includes(required)
    : (granted as ReadonlySet<Permission>).has(required);
}

export function hasAllPermissions(
  granted: readonly Permission[] | ReadonlySet<Permission>,
  required: readonly Permission[],
): boolean {
  return required.every((permission) => hasPermission(granted, permission));
}

export function hasAnyPermission(
  granted: readonly Permission[] | ReadonlySet<Permission>,
  required: readonly Permission[],
): boolean {
  return required.some((permission) => hasPermission(granted, permission));
}
