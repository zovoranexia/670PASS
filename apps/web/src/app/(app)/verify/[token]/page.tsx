'use client';

import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { PageHeader } from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { VerifierPanel } from '@/features/verify/verifier-panel';

/** Target of the LAN_ONLY QR code (`https://host/verify/<token>`): scanning with a phone camera lands here. */
export default function VerifyTokenPage() {
  const params = useParams<{ token: string }>();
  const t = useTranslations();
  return (
    <RequirePermission any={['verify:scan']}>
      <PageHeader title={t('verify.title')} />
      <VerifierPanel initialCode={decodeURIComponent(params.token)} />
    </RequirePermission>
  );
}
