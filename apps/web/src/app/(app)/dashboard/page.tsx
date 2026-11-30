'use client';

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  CreditCard,
  DatabaseBackup,
  HardDrive,
  PackageMinus,
  Printer,
  RefreshCw,
  Users,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import {
  formatDateTime,
  formatFileSize,
  formatIsoDate,
  formatNumber,
  type Locale,
} from '@670pass/i18n';
import {
  Alert,
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Skeleton,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ErrorState, PageHeader } from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { BackupHealth, DashboardSummary } from '@/lib/types';
import { cn } from '@/lib/utils';

interface KpiDef {
  key:
    'activePersons' | 'activeCards' | 'pendingApprovals' | 'printQueue' | 'expiring30' | 'lowStock';
  icon: LucideIcon;
  href: string;
  tone?: 'warn';
}

const KPIS: KpiDef[] = [
  { key: 'activePersons', icon: Users, href: '/persons' },
  { key: 'activeCards', icon: CreditCard, href: '/cards?status=ISSUED' },
  { key: 'pendingApprovals', icon: ClipboardCheck, href: '/approvals', tone: 'warn' },
  { key: 'printQueue', icon: Printer, href: '/print' },
  { key: 'expiring30', icon: CalendarClock, href: '/cards?expiring=30', tone: 'warn' },
  { key: 'lowStock', icon: PackageMinus, href: '/consumables', tone: 'warn' },
];

function KpiTile({
  def,
  value,
  locale,
  label,
}: {
  def: KpiDef;
  value: number;
  locale: Locale;
  label: string;
}) {
  const attention = def.tone === 'warn' && value > 0;
  return (
    <Link href={def.href} className="group block rounded-xl outline-offset-2">
      <Card className="h-full transition-shadow group-hover:shadow-md">
        <CardContent className="flex items-start justify-between gap-3 p-5">
          <div>
            <p className="text-sm text-muted-foreground">{label}</p>
            <p
              className={cn(
                'mt-1 text-3xl font-semibold tracking-tight tabular-nums',
                attention && 'text-warning',
              )}
            >
              {formatNumber(value, locale)}
            </p>
          </div>
          <span
            className={cn(
              'flex size-10 items-center justify-center rounded-lg',
              attention ? 'bg-warning/15 text-warning' : 'bg-primary/10 text-primary',
            )}
          >
            <def.icon className="size-5" />
          </span>
        </CardContent>
      </Card>
    </Link>
  );
}

function BackupCard({ backup, locale }: { backup: BackupHealth; locale: Locale }) {
  const t = useTranslations('dashboard.backup');
  const ok = backup.status === 'ok' && !backup.stale;
  const Icon = backup.status === 'failed' ? XCircle : ok ? CheckCircle2 : AlertTriangle;
  const tone =
    backup.status === 'failed' ? 'text-destructive' : ok ? 'text-success' : 'text-warning';
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          <DatabaseBackup className="size-4 text-muted-foreground" /> {t('title')}
        </CardTitle>
        <Badge tone={backup.status === 'failed' ? 'danger' : ok ? 'success' : 'warning'}>
          <Icon className="size-3" />
          {backup.status === 'unknown'
            ? t('unknown')
            : backup.status === 'ok'
              ? t('ok')
              : t('failed')}
        </Badge>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {backup.status === 'unknown' ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <HardDrive className={cn('size-4', tone)} /> {t('unknown')}
          </p>
        ) : (
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
            <dt className="text-muted-foreground">{t('lastBackup')}</dt>
            <dd className="font-medium">
              {backup.lastBackupAt
                ? formatDateTime(backup.lastBackupAt, locale, { withZone: true })
                : '—'}
            </dd>
            <dt className="text-muted-foreground">{t('size')}</dt>
            <dd className="font-medium">
              {backup.sizeBytes != null ? formatFileSize(backup.sizeBytes, locale) : '—'}
            </dd>
            <dt className="text-muted-foreground">{t('integrity')}</dt>
            <dd className="font-medium">{backup.integrity ? t(backup.integrity) : '—'}</dd>
          </dl>
        )}
        {backup.stale && (
          <Alert tone="warning">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {t('stale')}
          </Alert>
        )}
        {backup.message && <p className="text-xs text-muted-foreground">{backup.message}</p>}
      </CardContent>
    </Card>
  );
}

function LicenseBanners({
  license,
  locale,
}: {
  license: NonNullable<DashboardSummary['license']>;
  locale: Locale;
}) {
  const t = useTranslations('dashboard.licenseBanner');
  const { can } = useAuth();
  const banners = [];
  if (license.status === 'INVALID' && !license.evaluationMode) {
    banners.push(
      <Alert key="invalid" tone="danger">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
        <span>{t('invalid')}</span>
      </Alert>,
    );
  }
  if (license.evaluationMode) {
    banners.push(
      <Alert key="eval" tone="info">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
        <span>{t('evaluation', { max: license.maxActiveProfiles })}</span>
      </Alert>,
    );
  }
  if (license.bannerRequired && license.slaExpiresAt) {
    banners.push(
      <Alert key="sla" tone="warning" className="items-center justify-between">
        <span className="flex gap-3">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          {t('slaExpired', {
            date: formatIsoDate(license.slaExpiresAt.slice(0, 10), locale, 'long'),
          })}
        </span>
        {can('license:read') && (
          <Button asChild size="sm" variant="outline">
            <Link href="/license">{t('renew')}</Link>
          </Button>
        )}
      </Alert>,
    );
  }
  if (license.nearLimit) {
    banners.push(
      <Alert key="limit" tone="warning">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
        <span>
          {t('nearLimit', { used: license.activeProfiles, max: license.maxActiveProfiles })}
        </span>
      </Alert>,
    );
  }
  return banners.length ? <div className="mb-6 grid gap-2">{banners}</div> : null;
}

function LicenseUsage({ license }: { license: NonNullable<DashboardSummary['license']> }) {
  const t = useTranslations();
  const pct =
    license.maxActiveProfiles > 0
      ? Math.min(100, (license.activeProfiles / license.maxActiveProfiles) * 100)
      : 0;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('license.title')}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">{t('license.status')}</span>
          <Badge
            tone={
              license.status === 'VALID'
                ? 'success'
                : license.status === 'INVALID'
                  ? 'danger'
                  : 'warning'
            }
          >
            {t(`enums.licenseStatus.${license.status}`)}
          </Badge>
        </div>
        <div>
          <div className="mb-1.5 flex justify-between text-xs text-muted-foreground">
            <span>
              {t('dashboard.licenseBanner.profileUsage', {
                used: license.activeProfiles,
                max: license.maxActiveProfiles,
              })}
            </span>
            <span className="tabular-nums">{Math.round(pct)}%</span>
          </div>
          <div
            className="h-2 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuenow={Math.round(pct)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={cn(
                'h-full rounded-full transition-all',
                pct >= 90 ? 'bg-warning' : 'bg-primary',
              )}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function AlertsCard({ data }: { data: DashboardSummary }) {
  const t = useTranslations('dashboard.alerts');
  const items: Array<{ key: string; text: string; href: string }> = [];
  if (data.kpi.expiring30 > 0)
    items.push({
      key: 'exp',
      text: t('expiringCards', { count: data.kpi.expiring30, days: 30 }),
      href: '/cards?expiring=30',
    });
  if (data.kpi.lowStock > 0)
    items.push({
      key: 'stock',
      text: t('lowStockSummary', { count: data.kpi.lowStock }),
      href: '/consumables',
    });
  if (data.kpi.pendingApprovals > 0)
    items.push({
      key: 'appr',
      text: t('pendingApprovals', { count: data.kpi.pendingApprovals }),
      href: '/approvals',
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <CheckCircle2 className="size-4 text-success" /> {t('none')}
          </p>
        ) : (
          <ul className="grid gap-2 text-sm">
            {items.map((i) => (
              <li key={i.key}>
                <Link
                  href={i.href}
                  className="flex items-center gap-2 rounded-md p-2 hover:bg-accent"
                >
                  <AlertTriangle className="size-4 shrink-0 text-warning" /> {i.text}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function DashboardView() {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const { user } = useAuth();
  const query = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api.get<DashboardSummary>('/dashboard/summary'),
    refetchInterval: 60_000,
  });

  return (
    <>
      <PageHeader
        title={t('dashboard.title')}
        description={user ? t('auth.welcome', { name: user.fullName }) : t('dashboard.subtitle')}
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void query.refetch()}
            loading={query.isFetching}
          >
            {!query.isFetching && <RefreshCw />} {t('common.refresh')}
          </Button>
        }
      />

      {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}

      {query.isPending && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      )}

      {query.data && (
        <>
          {query.data.license && <LicenseBanners license={query.data.license} locale={locale} />}

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {KPIS.map((def) => (
              <KpiTile
                key={def.key}
                def={def}
                value={query.data.kpi[def.key]}
                locale={locale}
                label={t(`dashboard.kpi.${def.key}`)}
              />
            ))}
          </div>

          <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
            <Printer className="size-3.5" />
            {t('dashboard.kpi.agents')}:{' '}
            <span className="font-medium tabular-nums">{query.data.kpi.agentsOnline}</span> /{' '}
            {query.data.kpi.agentsTotal}
          </p>

          <div className="mt-6 grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
            {query.data.backup && <BackupCard backup={query.data.backup} locale={locale} />}
            {query.data.license && <LicenseUsage license={query.data.license} />}
            <AlertsCard data={query.data} />
          </div>
        </>
      )}
    </>
  );
}

export default function DashboardPage() {
  return (
    <RequirePermission any={['dashboard:read']}>
      <DashboardView />
    </RequirePermission>
  );
}
