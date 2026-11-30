'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { formatDateTime, type Locale } from '@670pass/i18n';
import { Alert, Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Checkbox, NativeSelect } from '@/components/ui/form-controls';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  CardStatusBadge,
  EmptyState,
  ErrorState,
  LoadingBlock,
  PageHeader,
} from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { PrintQueueItem } from '@/lib/types';

function PrintView() {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const { can } = useAuth();
  const [department, setDepartment] = useState('');
  const [template, setTemplate] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const query = useQuery({
    queryKey: ['print-queue'],
    queryFn: () => api.get<PrintQueueItem[]>('/print/queue'),
    refetchInterval: 15_000,
  });

  const departments = useMemo(() => {
    const map = new Map<string, string>();
    query.data?.forEach((i) => map.set(i.person.department.id, i.person.department.name));
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [query.data]);
  const templates = useMemo(() => {
    const map = new Map<string, string>();
    query.data?.forEach((i) => map.set(i.template.id, i.template.name));
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [query.data]);

  const rows = (query.data ?? []).filter(
    (i) =>
      (!department || i.person.department.id === department) &&
      (!template || i.template.id === template),
  );
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));

  const toggleAll = (on: boolean) => setSelected(on ? new Set(rows.map((r) => r.id)) : new Set());
  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <>
      <PageHeader
        title={t('print.queueTitle')}
        description={t('print.onlyApproved')}
        actions={
          can('print:execute') && (
            <Button disabled={selected.size === 0}>
              <Printer /> {t('print.printSelected', { count: selected.size })}
            </Button>
          )
        }
      />

      {can('print:execute') && (
        <Alert tone="info" className="mb-4">
          {t('print.noAgents')}
        </Alert>
      )}

      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <NativeSelect
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            className="w-56"
            aria-label={t('print.filterByDepartment')}
          >
            <option value="">{t('print.filterByDepartment')}</option>
            {departments.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            className="w-56"
            aria-label={t('print.filterByTemplate')}
          >
            <option value="">{t('print.filterByTemplate')}</option>
            {templates.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </NativeSelect>
        </div>

        {query.isPending && <LoadingBlock />}
        {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
        {query.data && rows.length === 0 && <EmptyState title={t('print.emptyQueue')} />}
        {rows.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    checked={allSelected}
                    onCheckedChange={(v) => toggleAll(v === true)}
                    aria-label={t('common.selectAll')}
                  />
                </TableHead>
                <TableHead>{t('cards.serialNo')}</TableHead>
                <TableHead>{t('persons.fields.fullName')}</TableHead>
                <TableHead>{t('persons.fields.department')}</TableHead>
                <TableHead>{t('cards.selectTemplate')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead>{t('common.date')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id} data-state={selected.has(r.id) ? 'selected' : undefined}>
                  <TableCell>
                    <Checkbox
                      checked={selected.has(r.id)}
                      onCheckedChange={(v) => toggle(r.id, v === true)}
                      aria-label={r.cardSerialNo}
                    />
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    <Link href={`/cards/${r.id}`} className="hover:underline">
                      {r.cardSerialNo}
                    </Link>
                  </TableCell>
                  <TableCell className="font-medium">{r.person.fullName}</TableCell>
                  <TableCell>{r.person.department.name}</TableCell>
                  <TableCell>{r.template.name}</TableCell>
                  <TableCell>
                    <CardStatusBadge status={r.status} />
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {r.approvedAt ? formatDateTime(r.approvedAt, locale) : '—'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}

export default function PrintPage() {
  return (
    <RequirePermission any={['print:view']}>
      <PrintView />
    </RequirePermission>
  );
}
