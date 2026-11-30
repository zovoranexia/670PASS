'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ShieldAlert } from 'lucide-react';
import type { Permission } from '@670pass/shared';
import { useAuth } from '@/lib/auth';
import { EmptyState } from './common';

/** Page-level guard (the API enforces the same permissions; this just avoids a wall of 403 toasts). */
export function RequirePermission({ any, children }: { any: Permission[]; children: ReactNode }) {
  const { canAny } = useAuth();
  const t = useTranslations('errors');
  if (!canAny(...any)) {
    return (
      <EmptyState
        icon={<ShieldAlert className="size-10" strokeWidth={1.4} />}
        title={t('forbidden')}
      />
    );
  }
  return <>{children}</>;
}

export function Can({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { can } = useAuth();
  return can(permission) ? <>{children}</> : null;
}
