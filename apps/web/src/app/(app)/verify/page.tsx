'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { VerifierPanel } from '@/features/verify/verifier-panel';

export default function VerifyPage() {
  const t = useTranslations();
  return (
    <RequirePermission any={['verify:scan']}>
      <PageHeader
        title={t('verify.title')}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/scan">
              <Smartphone /> {t('verify.openScanner')}
            </Link>
          </Button>
        }
      />
      <VerifierPanel />
    </RequirePermission>
  );
}
