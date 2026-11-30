'use client';

import { useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, BadgeCheck, Copy, Upload } from 'lucide-react';
import { formatDateTime, formatIsoDate, type Locale } from '@670pass/i18n';
import { licenseFileSchema } from '@670pass/shared';
import {
  Alert,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ErrorState, LoadingBlock, PageHeader } from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import type { LicenseState } from '@/lib/types';
import { cn } from '@/lib/utils';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5 sm:grid-cols-[14rem_1fr] sm:gap-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium break-words">{children || '—'}</dd>
    </div>
  );
}

function LicenseView() {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  const state = useQuery({
    queryKey: ['license'],
    queryFn: () => api.get<LicenseState>('/license'),
  });
  const fingerprint = useQuery({
    queryKey: ['license', 'fingerprint'],
    queryFn: () => api.get<{ hardwareFingerprint: string }>('/license/fingerprint'),
  });

  const upload = useMutation({
    mutationFn: async (file: File) => {
      let json: unknown;
      try {
        json = JSON.parse(await file.text());
      } catch {
        throw new Error(t('license.invalidFile'));
      }
      const parsed = licenseFileSchema.safeParse(json);
      if (!parsed.success) throw new Error(t('license.invalidFile'));
      return api.post('/license', parsed.data);
    },
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['license'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(t('license.uploaded'));
    },
    onError: (e) => setError(errorMessage(e, t('license.invalidFile'))),
  });

  const copy = () => {
    const fp = fingerprint.data?.hardwareFingerprint;
    if (fp) void navigator.clipboard.writeText(fp).then(() => toast.success(t('common.copied')));
  };

  if (state.isPending) return <LoadingBlock />;
  if (state.isError) return <ErrorState error={state.error} onRetry={() => void state.refetch()} />;
  const s = state.data;
  const pct =
    s.maxActiveProfiles > 0 ? Math.min(100, (s.activeProfiles / s.maxActiveProfiles) * 100) : 0;

  return (
    <>
      <PageHeader title={t('license.title')} />
      <div className="grid max-w-3xl gap-6">
        {s.bannerRequired && s.slaExpiresAt && (
          <Alert tone="warning">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />{' '}
            {t('dashboard.licenseBanner.slaExpired', {
              date: formatIsoDate(s.slaExpiresAt.slice(0, 10), locale, 'long'),
            })}
          </Alert>
        )}
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle className="flex items-center gap-2">
              <BadgeCheck className="size-5 text-primary" /> {t('license.status')}
            </CardTitle>
            <Badge
              tone={
                s.status === 'VALID' ? 'success' : s.status === 'INVALID' ? 'danger' : 'warning'
              }
            >
              {t(`enums.licenseStatus.${s.status}`)}
            </Badge>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-3">
              <Row label={t('license.organization')}>
                {s.licensedOrgName ?? (s.evaluationMode ? t('license.evaluation') : null)}
              </Row>
              <Row label={t('license.supportUntil')}>
                {s.slaExpiresAt ? formatIsoDate(s.slaExpiresAt.slice(0, 10), locale, 'long') : null}
              </Row>
              <Row label={t('license.usedProfiles')}>
                <div className="grid max-w-xs gap-1.5">
                  <span className="tabular-nums">
                    {s.activeProfiles} / {s.maxActiveProfiles}
                  </span>
                  <span
                    className="h-2 overflow-hidden rounded-full bg-muted"
                    role="progressbar"
                    aria-valuenow={Math.round(pct)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <span
                      className={cn(
                        'block h-full rounded-full',
                        pct >= 90 ? 'bg-warning' : 'bg-primary',
                      )}
                      style={{ width: `${pct}%` }}
                    />
                  </span>
                </div>
              </Row>
              <Row label={t('license.features')}>
                <span className="flex flex-wrap gap-1.5">
                  {s.features.length === 0
                    ? '—'
                    : s.features.map((f) => (
                        <Badge key={f} tone="primary">
                          {f}
                        </Badge>
                      ))}
                </span>
              </Row>
              <Row label={t('license.lastVerified')}>
                {s.lastVerifiedAt
                  ? formatDateTime(s.lastVerifiedAt, locale, { withZone: true })
                  : null}
              </Row>
              {s.failure && <Row label={t('common.error')}>{s.failure}</Row>}
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('license.fingerprint')}</CardTitle>
            <CardDescription>{t('license.fingerprintHint')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            <div className="flex items-center gap-2 rounded-md border bg-muted/50 p-2">
              <code className="min-w-0 flex-1 font-mono text-xs break-all select-all">
                {fingerprint.data?.hardwareFingerprint ?? '…'}
              </code>
              <Button size="sm" variant="outline" onClick={copy} disabled={!fingerprint.data}>
                <Copy /> {t('license.copyFingerprint')}
              </Button>
            </div>
          </CardContent>
        </Card>

        {can('license:upload') && (
          <Card>
            <CardHeader>
              <CardTitle>{t('license.upload')}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3">
              <input
                ref={fileRef}
                type="file"
                accept=".lic,application/json"
                className="sr-only"
                aria-label={t('license.upload')}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) upload.mutate(f);
                }}
              />
              <div>
                <Button onClick={() => fileRef.current?.click()} loading={upload.isPending}>
                  <Upload /> {t('license.upload')}
                </Button>
              </div>
              {error && <Alert tone="danger">{error}</Alert>}
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}

export default function LicensePage() {
  return (
    <RequirePermission any={['license:read']}>
      <LicenseView />
    </RequirePermission>
  );
}
