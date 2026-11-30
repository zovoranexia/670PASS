'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Plus, Search, X } from 'lucide-react';
import { formatIsoDate, type Locale } from '@670pass/i18n';
import { CARD_STATUS_VALUES } from '@670pass/shared';
import { Badge, Card } from '@/components/ui/card';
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
  CardStatusBadge,
  EmptyState,
  ErrorState,
  LoadingBlock,
  PageHeader,
  Pagination,
  useDebounced,
  useEnumLabel,
} from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useDepartmentLabel, useDepartments } from '@/lib/queries';
import type { CardDto, Paginated } from '@/lib/types';
import { qs } from '@/lib/utils';

const PAGE_SIZE = 25;

function CardsView() {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const router = useRouter();
  const params = useSearchParams();
  const { can } = useAuth();
  const enumLabel = useEnumLabel();
  const deptLabel = useDepartmentLabel();
  const departments = useDepartments();

  const [text, setText] = useState('');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState(params.get('status') ?? '');
  const [departmentId, setDepartmentId] = useState('');
  const [expiring, setExpiring] = useState(params.get('expiring') ?? '');
  const search = useDebounced(text.trim());

  const query = useQuery({
    queryKey: ['cards', { search, page, status, departmentId, expiring }],
    queryFn: () =>
      api.get<Paginated<CardDto>>(
        `/cards${qs({ search, page, pageSize: PAGE_SIZE, status, departmentId, expiresWithinDays: expiring })}`,
      ),
    placeholderData: keepPreviousData,
  });

  const filtered = !!(search || status || departmentId || expiring);
  const reset = () => {
    setText('');
    setStatus('');
    setDepartmentId('');
    setExpiring('');
    setPage(1);
    router.replace('/cards');
  };

  return (
    <>
      <PageHeader
        title={t('cards.title')}
        actions={
          can('card:create') && (
            <Button asChild>
              <Link href="/cards/new">
                <Plus /> {t('cards.create')}
              </Link>
            </Button>
          )
        }
      />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <div className="relative min-w-52 flex-1">
            <Search className="pointer-events-none absolute start-3 top-2.5 size-4 text-muted-foreground" />
            <Input
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setPage(1);
              }}
              placeholder={t('common.searchPlaceholder')}
              className="ps-9"
              aria-label={t('common.search')}
            />
          </div>
          <NativeSelect
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            className="w-48"
            aria-label={t('common.status')}
          >
            <option value="">
              {t('common.status')}: {t('common.all')}
            </option>
            {CARD_STATUS_VALUES.map((s) => (
              <option key={s} value={s}>
                {enumLabel('cardStatus', s)}
              </option>
            ))}
          </NativeSelect>
          {departments.data && (
            <NativeSelect
              value={departmentId}
              onChange={(e) => {
                setDepartmentId(e.target.value);
                setPage(1);
              }}
              className="w-52"
              aria-label={t('persons.fields.department')}
            >
              <option value="">
                {t('persons.fields.department')}: {t('common.all')}
              </option>
              {departments.data.map((d) => (
                <option key={d.id} value={d.id}>
                  {deptLabel(d)}
                </option>
              ))}
            </NativeSelect>
          )}
          {expiring && (
            <Badge tone="warning" className="h-8 px-3">
              {t('cards.expiringWithin', { days: expiring })}
            </Badge>
          )}
          {filtered && (
            <Button variant="ghost" size="sm" onClick={reset}>
              <X /> {t('common.reset')}
            </Button>
          )}
        </div>

        {query.isPending && <LoadingBlock />}
        {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
        {query.data && query.data.items.length === 0 && <EmptyState title={t('cards.empty')} />}
        {query.data && query.data.items.length > 0 && (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('cards.serialNo')}</TableHead>
                  <TableHead>{t('persons.fields.fullName')}</TableHead>
                  <TableHead>{t('persons.fields.department')}</TableHead>
                  <TableHead>{t('cards.selectTemplate')}</TableHead>
                  <TableHead>{t('common.status')}</TableHead>
                  <TableHead>{t('cards.expiryDate')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {query.data.items.map((c) => (
                  <TableRow
                    key={c.id}
                    className="cursor-pointer"
                    onClick={() => router.push(`/cards/${c.id}`)}
                  >
                    <TableCell className="font-mono text-xs">
                      <Link
                        href={`/cards/${c.id}`}
                        className="hover:underline"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {c.cardSerialNo}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <span className="block font-medium">{c.person.fullName}</span>
                      <span className="block text-xs text-muted-foreground">
                        {c.person.employeeOrMemberNo}
                      </span>
                    </TableCell>
                    <TableCell>{c.person.department.name}</TableCell>
                    <TableCell>{c.template.name}</TableCell>
                    <TableCell>
                      <span className="flex flex-wrap items-center gap-1.5">
                        <CardStatusBadge status={c.status} />
                        {c.reprintReason !== 'NEW_ISSUE' && (
                          <Badge tone="outline">
                            {enumLabel('reprintReason', c.reprintReason)}
                          </Badge>
                        )}
                      </span>
                    </TableCell>
                    <TableCell>
                      {c.expiryDate ? formatIsoDate(c.expiryDate, locale) : '—'}
                    </TableCell>
                  </TableRow>
                ))}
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

export default function CardsPage() {
  return (
    <RequirePermission any={['card:read']}>
      <Suspense>
        <CardsView />
      </Suspense>
    </RequirePermission>
  );
}
