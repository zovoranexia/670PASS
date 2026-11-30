import {
  BadgeCheck,
  Boxes,
  Building2,
  Camera,
  ClipboardCheck,
  CreditCard,
  FileBarChart,
  KeyRound,
  LayoutDashboard,
  LayoutTemplate,
  Plug,
  Printer,
  ScanLine,
  ScrollText,
  Settings,
  ShieldCheck,
  Users,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import type { Permission } from '@670pass/shared';

export interface NavItem {
  /** key under `nav.*` */
  label:
    | 'dashboard'
    | 'persons'
    | 'capture'
    | 'cards'
    | 'approvals'
    | 'printQueue'
    | 'verification'
    | 'designer'
    | 'consumables'
    | 'integrations'
    | 'audit'
    | 'reports'
    | 'users'
    | 'roles'
    | 'departments'
    | 'settings'
    | 'license';
  href: string;
  icon: LucideIcon;
  /** Visible when the user holds ANY of these */
  permissions: Permission[];
}

export interface NavGroup {
  heading: 'operations' | 'administration' | null;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  {
    heading: null,
    items: [
      {
        label: 'dashboard',
        href: '/dashboard',
        icon: LayoutDashboard,
        permissions: ['dashboard:read'],
      },
    ],
  },
  {
    heading: 'operations',
    items: [
      { label: 'persons', href: '/persons', icon: Users, permissions: ['person:read'] },
      { label: 'capture', href: '/capture', icon: Camera, permissions: ['person:capture_media'] },
      { label: 'cards', href: '/cards', icon: CreditCard, permissions: ['card:read'] },
      {
        label: 'approvals',
        href: '/approvals',
        icon: ClipboardCheck,
        permissions: ['card:approve', 'card:reject'],
      },
      { label: 'printQueue', href: '/print', icon: Printer, permissions: ['print:view'] },
      {
        label: 'designer',
        href: '/designer',
        icon: LayoutTemplate,
        permissions: ['template:read'],
      },
      { label: 'verification', href: '/verify', icon: ScanLine, permissions: ['verify:scan'] },
      { label: 'consumables', href: '/consumables', icon: Boxes, permissions: ['consumable:read'] },
    ],
  },
  {
    heading: 'administration',
    items: [
      {
        label: 'integrations',
        href: '/integrations',
        icon: Plug,
        permissions: ['integration:read'],
      },
      {
        label: 'reports',
        href: '/reports',
        icon: FileBarChart,
        permissions: ['report:read', 'report:export'],
      },
      { label: 'audit', href: '/audit', icon: ScrollText, permissions: ['audit:read'] },
      {
        label: 'departments',
        href: '/departments',
        icon: Building2,
        permissions: ['department:read'],
      },
      { label: 'users', href: '/users', icon: UsersRound, permissions: ['user:read'] },
      { label: 'roles', href: '/roles', icon: ShieldCheck, permissions: ['role:read'] },
      { label: 'settings', href: '/settings', icon: Settings, permissions: ['settings:read'] },
      { label: 'license', href: '/license', icon: BadgeCheck, permissions: ['license:read'] },
    ],
  },
];

export const ICON_FALLBACK = KeyRound;

/** First page the signed-in user may open (landing target after login). */
export function firstAllowedHref(permissions: readonly Permission[]): string {
  for (const group of NAV) {
    for (const item of group.items) {
      if (item.permissions.some((p) => permissions.includes(p))) return item.href;
    }
  }
  return '/profile';
}
