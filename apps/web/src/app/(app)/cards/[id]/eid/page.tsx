'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer, RefreshCw } from 'lucide-react';
import { formatIsoDate, type Locale } from '@670pass/i18n';
import { Alert } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  AuthImage,
  CardStatusBadge,
  ErrorState,
  LoadingBlock,
  useEnumLabel,
} from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { QrImage } from '@/components/shared/qr-image';
import { api } from '@/lib/api';
import { readableForeground } from '@/lib/utils';
import type { DigitalId } from '@/lib/types';

/** Mobile-first digital e-ID: organisation colours, photo, details and a live verification QR. */
function EidView({ id }: { id: string }) {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const enumLabel = useEnumLabel();
  const query = useQuery({
    queryKey: ['eid', id],
    queryFn: () => api.get<DigitalId>(`/cards/${id}/eid`),
    // the QR payload can rotate (hybrid tokens), so it is refreshed every minute
    refetchInterval: 60_000,
  });

  if (query.isPending) return <LoadingBlock />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const d = query.data;
  const primary = /^#[0-9a-f]{6}$/i.test(d.organisation.primaryColor)
    ? d.organisation.primaryColor
    : '#0b4f5c';
  const accent = /^#[0-9a-f]{6}$/i.test(d.organisation.secondaryColor)
    ? d.organisation.secondaryColor
    : '#e6511a';
  const fg = readableForeground(primary);
  const photoPath = d.holder.photoPath.replace(/^\/api\/v1/, '');
  const expiring = d.daysUntilExpiry !== null && d.daysUntilExpiry <= 30;

  return (
    <>
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-2">
        <Button asChild variant="ghost" size="sm" className="-ms-2">
          <Link href={`/cards/${d.card.id}`}>
            <ArrowLeft className="rtl:rotate-180" /> {d.card.serial}
          </Link>
        </Button>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void query.refetch()}
            loading={query.isFetching}
          >
            {!query.isFetching && <RefreshCw />} {t('common.refresh')}
          </Button>
          <Button variant="outline" size="sm" onClick={() => window.print()}>
            <Printer /> {t('cards.eid.export')}
          </Button>
        </div>
      </div>

      <article
        className="mx-auto w-full max-w-sm overflow-hidden rounded-3xl border bg-card shadow-lg"
        aria-label={t('cards.eid.title')}
      >
        <header
          className="flex items-center gap-3 px-5 py-4"
          style={{ background: primary, color: fg }}
        >
          {d.organisation.logoUrl && (
            <img
              src={d.organisation.logoUrl}
              alt=""
              className="h-9 w-auto rounded bg-white/90 p-1"
            />
          )}
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{d.organisation.name}</p>
            <p className="text-xs opacity-80">{t('cards.eid.title')}</p>
          </div>
        </header>
        <div className="h-1.5" style={{ background: accent }} />

        <div className="grid justify-items-center gap-4 p-6 text-center">
          <AuthImage
            path={photoPath}
            alt={d.holder.fullName}
            className="aspect-[3/4] w-40 rounded-2xl object-cover shadow-md ring-4 ring-card"
          />
          <div>
            <h1 className="text-xl font-semibold">{d.holder.fullName}</h1>
            {d.holder.titleOrRank && (
              <p className="text-sm text-muted-foreground">{d.holder.titleOrRank}</p>
            )}
            <p className="text-sm text-muted-foreground">{d.holder.department}</p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <CardStatusBadge status={d.card.status} />
            <span className="rounded-full border px-2 py-0.5 text-xs">
              {enumLabel('personCategory', d.holder.category)}
            </span>
          </div>

          <dl className="grid w-full grid-cols-2 gap-3 rounded-xl bg-muted/60 p-3 text-start text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">
                {t('persons.fields.employeeOrMemberNo')}
              </dt>
              <dd className="font-mono font-medium">{d.holder.employeeOrMemberNo}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t('cards.serialNo')}</dt>
              <dd className="font-mono font-medium">{d.card.serial}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t('cards.issueDate')}</dt>
              <dd className="font-medium">
                {d.card.issueDate ? formatIsoDate(d.card.issueDate, locale) : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t('cards.expiryDate')}</dt>
              <dd className="font-medium">
                {d.card.expiryDate ? formatIsoDate(d.card.expiryDate, locale) : '—'}
              </dd>
            </div>
          </dl>

          {expiring && d.daysUntilExpiry !== null && (
            <Alert tone="warning" className="w-full text-start">
              {t('notifications.cardExpiring.title', { days: Math.max(d.daysUntilExpiry, 0) })}
            </Alert>
          )}

          <div className="grid justify-items-center gap-1.5">
            <QrImage
              value={d.qr.content}
              size={176}
              alt={t('cards.eid.liveQr')}
              errorCorrection="M"
              className="border"
            />
            <p className="text-xs text-muted-foreground">{t('cards.eid.liveQr')}</p>
          </div>
        </div>
      </article>
    </>
  );
}

export default function EidPage() {
  const params = useParams<{ id: string }>();
  return (
    <RequirePermission any={['card:view_eid']}>
      <EidView id={params.id} />
    </RequirePermission>
  );
}
