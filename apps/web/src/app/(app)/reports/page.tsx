'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation } from '@tanstack/react-query';
import { formatDateTime, type Locale } from '@670pass/i18n';
import { toast } from 'sonner';
import { Download, FileSpreadsheet, ScrollText, Printer, Boxes, RotateCw } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form-controls';
import { PageHeader } from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/forms';
import { downloadBlob, filenameFromDisposition, qs } from '@/lib/utils';

const REPORTS = [
  { kind: 'issued-cards', label: 'issuedCards', icon: FileSpreadsheet },
  { kind: 'reprint-log', label: 'reprintLog', icon: RotateCw },
  { kind: 'consumable-usage', label: 'consumableUsage', icon: Boxes },
  { kind: 'audit-trail', label: 'auditTrail', icon: ScrollText },
] as const;

function ReportsView() {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const download = useMutation({
    mutationFn: async (kind: string) => {
      setBusy(kind);
      const { blob, response } = await api.blob(`/reports/${kind}${qs({ from, to })}`);
      downloadBlob(
        blob,
        filenameFromDisposition(response.headers.get('content-disposition'), `${kind}.csv`),
      );
      return Number(response.headers.get('x-row-count') ?? 0);
    },
    onSuccess: (rows) =>
      toast.success(
        `${t('reports.generatedAt', { time: formatDateTime(new Date(), locale, { withZone: true }) })} · ${rows}`,
      ),
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
    onSettled: () => setBusy(null),
  });

  return (
    <>
      <PageHeader title={t('reports.title')} description={t('reports.subtitle')} />
      <Card className="mb-6 max-w-2xl">
        <CardContent className="grid gap-4 p-5 sm:grid-cols-2">
          <Field label={`${t('reports.period')} — ${t('common.from')}`} htmlFor="rp-from">
            <Input
              id="rp-from"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </Field>
          <Field
            label={`${t('reports.period')} — ${t('common.to')}`}
            htmlFor="rp-to"
            error={from && to && to < from ? t('validation.endBeforeStart') : null}
          >
            <Input id="rp-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </CardContent>
      </Card>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {REPORTS.map(({ kind, label, icon: Icon }) => (
          <Card key={kind}>
            <CardContent className="grid gap-4 p-5">
              <span className="flex size-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Icon className="size-5" />
              </span>
              <h3 className="font-semibold">{t(`reports.${label}`)}</h3>
              <Button
                variant="outline"
                onClick={() => download.mutate(kind)}
                loading={busy === kind}
                disabled={!!(from && to && to < from)}
              >
                {busy !== kind && <Download />} {t('reports.exportCsv')}
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>
      <p className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
        <Printer className="size-3.5" /> {t('reports.auditedNote')}
      </p>
    </>
  );
}

export default function ReportsPage() {
  return (
    <RequirePermission any={['report:export', 'report:read']}>
      <ReportsView />
    </RequirePermission>
  );
}
