'use client';

import { Fragment, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, ShieldCheck, ShieldX, X } from 'lucide-react';
import { enumLabel, formatDateTime, type Locale } from '@670pass/i18n';
import { AUDIT_ACTION_VALUES } from '@670pass/shared';
import { Alert, Badge, Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/form-controls';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  EmptyState,
  ErrorState,
  LoadingBlock,
  PageHeader,
  Pagination,
  useDebounced,
} from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import type { AuditLogDto, ChainVerification, Paginated } from '@/lib/types';
import { qs } from '@/lib/utils';

const PAGE_SIZE = 25;

function Json({ label, value }: { label: string; value: unknown }) {
  if (value === null || value === undefined) return null;
  return (
    <div className="min-w-0">
      <p className="mb-1 text-xs font-semibold text-muted-foreground">{label}</p>
      <pre className="max-h-64 overflow-auto rounded-md border bg-muted/50 p-2 text-xs">
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

function ChainVerifier() {
  const t = useTranslations('audit');
  const locale = useLocale() as Locale;
  const { can } = useAuth();
  const verify = useMutation({ mutationFn: () => api.get<ChainVerification>('/audit/verify') });
  if (!can('audit:verify_chain')) return null;
  const r = verify.data;
  return (
    <div className="mb-4 grid gap-3">
      <div>
        <Button variant="outline" onClick={() => verify.mutate()} loading={verify.isPending}>
          {!verify.isPending && <ShieldCheck />}{' '}
          {verify.isPending ? t('verifying') : t('verifyChain')}
        </Button>
      </div>
      {verify.isError && <Alert tone="danger">{errorMessage(verify.error, '')}</Alert>}
      {r && (
        <Alert tone={r.valid ? 'success' : 'danger'} className="items-start">
          {r.valid ? (
            <ShieldCheck className="mt-0.5 size-5 shrink-0" />
          ) : (
            <ShieldX className="mt-0.5 size-5 shrink-0" />
          )}
          <div className="min-w-0">
            <p className="font-semibold">
              {r.valid
                ? t('chainValid', { count: r.count })
                : t('chainBroken', { sequence: r.brokenAt?.sequenceNo ?? '?' })}
            </p>
            {r.lastHash && (
              <p className="mt-1 font-mono text-[11px] break-all text-muted-foreground">
                {r.lastHash}
              </p>
            )}
            {r.brokenAt && (
              <p className="mt-1 text-sm font-medium">
                #{r.brokenAt.sequenceNo} — {r.brokenAt.reason}
              </p>
            )}
            <p className="mt-1 text-xs text-muted-foreground">
              {formatDateTime(new Date(), locale, { withZone: true })}
            </p>
          </div>
        </Alert>
      )}
    </div>
  );
}

function AuditView() {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const [page, setPage] = useState(1);
  const [action, setAction] = useState('');
  const [entityType, setEntityType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const entity = useDebounced(entityType.trim());

  const query = useQuery({
    queryKey: ['audit', { page, action, entity, from, to }],
    queryFn: () =>
      api.get<Paginated<AuditLogDto>>(
        `/audit${qs({ page, pageSize: PAGE_SIZE, action, entityType: entity, from, to, sortDir: 'desc', sortBy: 'sequenceNo' })}`,
      ),
    placeholderData: keepPreviousData,
  });
  const filtered = !!(action || entity || from || to);

  return (
    <>
      <PageHeader title={t('audit.title')} />
      <ChainVerifier />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <NativeSelect
            value={action}
            onChange={(e) => {
              setAction(e.target.value);
              setPage(1);
            }}
            className="w-60"
            aria-label={t('audit.action')}
          >
            <option value="">
              {t('audit.action')}: {t('common.all')}
            </option>
            {AUDIT_ACTION_VALUES.map((a) => (
              <option key={a} value={a}>
                {enumLabel(locale, 'auditAction', a)}
              </option>
            ))}
          </NativeSelect>
          <Input
            value={entityType}
            onChange={(e) => {
              setEntityType(e.target.value);
              setPage(1);
            }}
            placeholder={t('audit.entity')}
            className="w-44"
            aria-label={t('audit.entity')}
          />
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {t('common.from')}
            <Input
              type="date"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                setPage(1);
              }}
              className="h-9 w-40"
            />
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {t('common.to')}
            <Input
              type="date"
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                setPage(1);
              }}
              className="h-9 w-40"
            />
          </label>
          {filtered && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setAction('');
                setEntityType('');
                setFrom('');
                setTo('');
                setPage(1);
              }}
            >
              <X /> {t('common.reset')}
            </Button>
          )}
        </div>

        {query.isPending && <LoadingBlock />}
        {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
        {query.data && query.data.items.length === 0 && <EmptyState title={t('common.noData')} />}
        {query.data && query.data.items.length > 0 && (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8" />
                  <TableHead>{t('audit.sequence')}</TableHead>
                  <TableHead>{t('audit.time')}</TableHead>
                  <TableHead>{t('audit.actor')}</TableHead>
                  <TableHead>{t('audit.action')}</TableHead>
                  <TableHead>{t('audit.entity')}</TableHead>
                  <TableHead>{t('audit.ip')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {query.data.items.map((row) => {
                  const expanded = open === row.id;
                  return (
                    <Fragment key={row.id}>
                      <TableRow
                        className="cursor-pointer"
                        onClick={() => setOpen(expanded ? null : row.id)}
                        aria-expanded={expanded}
                      >
                        <TableCell>
                          {expanded ? (
                            <ChevronDown className="size-4" />
                          ) : (
                            <ChevronRight className="size-4 rtl:rotate-180" />
                          )}
                        </TableCell>
                        <TableCell className="font-mono text-xs">{row.sequenceNo}</TableCell>
                        <TableCell className="text-xs whitespace-nowrap">
                          {formatDateTime(row.createdAt, locale, {
                            withSeconds: true,
                            withZone: true,
                          })}
                        </TableCell>
                        <TableCell>
                          {row.actorUsername ? (
                            `@${row.actorUsername}`
                          ) : (
                            <span className="text-muted-foreground">system</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge tone="neutral">
                            {enumLabel(locale, 'auditAction', row.action)}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs">
                          {row.entityType}
                          {row.entityId && (
                            <span className="block font-mono text-[11px] text-muted-foreground">
                              {row.entityId.slice(0, 8)}…
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {row.actorIp ?? '—'}
                        </TableCell>
                      </TableRow>
                      {expanded && (
                        <TableRow className="bg-muted/30 hover:bg-muted/30">
                          <TableCell />
                          <TableCell colSpan={6}>
                            <div className="grid gap-3 py-2 md:grid-cols-2">
                              <Json label={t('audit.before')} value={row.beforeJson} />
                              <Json label={t('audit.after')} value={row.afterJson} />
                              <div className="grid gap-1 text-[11px] md:col-span-2">
                                <p>
                                  <span className="font-semibold">{t('audit.hash')}:</span>{' '}
                                  <span className="font-mono break-all text-muted-foreground">
                                    {row.recordHash}
                                  </span>
                                </p>
                                <p>
                                  <span className="font-semibold">prev:</span>{' '}
                                  <span className="font-mono break-all text-muted-foreground">
                                    {row.prevHash}
                                  </span>
                                </p>
                              </div>
                            </div>
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
            <Pagination
              page={query.data.page}
              pageSize={PAGE_SIZE}
              total={query.data.total}
              onPage={setPage}
            />
          </>
        )}
      </Card>
    </>
  );
}

export default function AuditPage() {
  return (
    <RequirePermission any={['audit:read']}>
      <AuditView />
    </RequirePermission>
  );
}
