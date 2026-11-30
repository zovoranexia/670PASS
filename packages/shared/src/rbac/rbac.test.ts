import { describe, expect, it } from 'vitest';
import { PERMISSION_VALUES, groupPermissionsByResource } from './permissions';
import {
  ROLE_PERMISSIONS,
  SYSTEM_ROLE_VALUES,
  hasAllPermissions,
  hasAnyPermission,
  hasPermission,
} from './roles';

describe('RBAC matrix', () => {
  it('only references catalogued permissions and has no duplicates', () => {
    for (const role of SYSTEM_ROLE_VALUES) {
      const perms = ROLE_PERMISSIONS[role];
      expect(new Set(perms).size).toBe(perms.length);
      for (const p of perms) expect(PERMISSION_VALUES).toContain(p);
    }
  });

  it('SUPER_ADMIN holds every permission', () => {
    expect(new Set(ROLE_PERMISSIONS.SUPER_ADMIN)).toEqual(new Set(PERMISSION_VALUES));
  });

  it('enforces separation of duties', () => {
    const hr = ROLE_PERMISSIONS.HR_DATA_ENTRY;
    expect(hr).not.toContain('card:approve');
    expect(hr).not.toContain('print:execute');

    const approver = ROLE_PERMISSIONS.APPROVER;
    expect(approver).toContain('card:approve');
    expect(approver).toContain('card:revoke');
    expect(approver).not.toContain('person:update');
    expect(approver).not.toContain('print:execute');

    const op = ROLE_PERMISSIONS.PRINT_OPERATOR;
    expect(op).toContain('print:execute');
    expect(op).toContain('consumable:manage');
    expect(op).not.toContain('person:update');
    expect(op).not.toContain('person:create');
    expect(op).not.toContain('card:approve');
  });

  it('SECURITY_VERIFIER can only scan; AUDITOR is strictly read-only', () => {
    expect(ROLE_PERMISSIONS.SECURITY_VERIFIER).toEqual(['verify:scan']);
    const writeActions =
      /:(create|update|delete|manage|approve|reject|revoke|execute|upload|import|issue|submit|reprint|capture_media|record_rfid)$/;
    for (const p of ROLE_PERMISSIONS.AUDITOR) expect(p).not.toMatch(writeActions);
    expect(ROLE_PERMISSIONS.AUDITOR).toContain('audit:verify_chain');
  });

  it('permission helpers work with arrays and sets', () => {
    const set = new Set(['card:read', 'card:approve'] as const);
    expect(hasPermission(set, 'card:read')).toBe(true);
    expect(hasPermission(['card:read'], 'card:approve')).toBe(false);
    expect(hasAllPermissions(set, ['card:read', 'card:approve'])).toBe(true);
    expect(hasAnyPermission(set, ['print:execute', 'card:approve'])).toBe(true);
  });

  it('groups permissions by resource', () => {
    const groups = groupPermissionsByResource();
    expect(groups.card).toContain('card:approve');
    expect(groups.print).toContain('print:execute');
  });
});
