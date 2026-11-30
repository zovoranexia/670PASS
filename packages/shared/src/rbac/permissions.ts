/**
 * Granular permission catalogue. Guards on the API (`@RequirePermissions(...)`) and UI
 * visibility checks both use these exact strings. Format: `<resource>:<action>`.
 */
export const PERMISSION_VALUES = [
  // dashboard & monitoring
  'dashboard:read',
  'backup:read',
  // white-label settings & licensing
  'settings:read',
  'settings:update',
  'license:read',
  'license:upload',
  // identity & access
  'user:read',
  'user:manage',
  'role:read',
  'role:manage',
  // organisation structure
  'department:read',
  'department:manage',
  // personnel / member master data
  'person:read',
  'person:read_sensitive',
  'person:create',
  'person:update',
  'person:delete',
  'person:import',
  'person:capture_media',
  // card templates & designer
  'template:read',
  'template:manage',
  // card lifecycle
  'card:read',
  'card:create',
  'card:submit',
  'card:approve',
  'card:reject',
  'card:revoke',
  'card:reprint',
  'card:issue',
  'card:view_eid',
  // printing
  'print:view',
  'print:execute',
  'print:record_rfid',
  'print:manage_agents',
  // consumables
  'consumable:read',
  'consumable:manage',
  // integrations
  'integration:read',
  'integration:manage',
  // verification
  'verify:scan',
  // audit & reporting
  'audit:read',
  'audit:verify_chain',
  'report:read',
  'report:export',
] as const;

export type Permission = (typeof PERMISSION_VALUES)[number];

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && (PERMISSION_VALUES as readonly string[]).includes(value);
}

/** Permissions grouped by resource, handy for the role-management matrix UI. */
export function groupPermissionsByResource(
  permissions: readonly Permission[] = PERMISSION_VALUES,
): Record<string, Permission[]> {
  const groups: Record<string, Permission[]> = {};
  for (const permission of permissions) {
    const resource = permission.split(':')[0] ?? permission;
    (groups[resource] ??= []).push(permission);
  }
  return groups;
}
