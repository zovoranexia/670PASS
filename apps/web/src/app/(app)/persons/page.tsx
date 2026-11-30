'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Camera, CreditCard, Plus, Search, X } from 'lucide-react';
import { PERSON_CATEGORY_VALUES, PERSON_STATUS_VALUES } from '@670pass/shared';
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
  PersonStatusBadge,
  useDebounced,
  useEnumLabel,
} from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { PersonFormDialog } from '@/features/persons/person-form-dialog';
import { PersonAvatar } from '@/features/persons/person-picker';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useDepartmentLabel, useDepartments } from '@/lib/queries';
import type { Paginated, PersonDto } from '@/lib/types';
import { qs } from '@/lib/utils';

const PAGE_SIZE = 25;

function PersonsView() {
  const t = useTranslations();
  const router = useRouter();
  const { can } = useAuth();
  const enumLabel = useEnumLabel();
  const deptLabel = useDepartmentLabel();
  const departments = useDepartments();
  const [text, setText] = useState('');
  const [page, setPage] = useState(1);
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [creating, setCreating] = useState(false);
  const search = useDebounced(text.trim());

  const query = useQuery({
    queryKey: ['persons', { search, page, category, status, departmentId }],
    queryFn: () =>
      api.get<Paginated<PersonDto>>(
        `/persons${qs({ search, page, pageSize: PAGE_SIZE, category, status, departmentId })}`,
      ),
    placeholderData: keepPreviousData,
  });

  const filtered = !!(search || category || status || departmentId);
  const reset = () => {
    setText('');
    setCategory('');
    setStatus('');
    setDepartmentId('');
    setPage(1);
  };

  return (
    <>
      <PageHeader
        title={t('persons.title')}
        actions={
          can('person:create') && (
            <Button onClick={() => setCreating(true)}>
              <Plus /> {t('persons.add')}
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
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setPage(1);
            }}
            className="w-44"
            aria-label={t('persons.fields.category')}
          >
            <option value="">
              {t('persons.fields.category')}: {t('common.all')}
            </option>
            {PERSON_CATEGORY_VALUES.map((c) => (
              <option key={c} value={c}>
                {enumLabel('personCategory', c)}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            className="w-40"
            aria-label={t('persons.fields.status')}
          >
            <option value="">
              {t('persons.fields.status')}: {t('common.all')}
            </option>
            {PERSON_STATUS_VALUES.map((s) => (
              <option key={s} value={s}>
                {enumLabel('personStatus', s)}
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
          {filtered && (
            <Button variant="ghost" size="sm" onClick={reset}>
              <X /> {t('common.reset')}
            </Button>
          )}
        </div>

        {query.isPending && <LoadingBlock />}
        {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
        {query.data && query.data.items.length === 0 && (
          <EmptyState
            title={t('persons.empty')}
            action={
              !filtered &&
              can('person:create') && (
                <Button size="sm" onClick={() => setCreating(true)}>
                  <Plus /> {t('persons.add')}
                </Button>
              )
            }
          />
        )}
        {query.data && query.data.items.length > 0 && (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('persons.fields.fullName')}</TableHead>
                  <TableHead>{t('persons.fields.employeeOrMemberNo')}</TableHead>
                  <TableHead>{t('persons.fields.department')}</TableHead>
                  <TableHead>{t('persons.fields.category')}</TableHead>
                  <TableHead>{t('persons.fields.status')}</TableHead>
                  <TableHead>{t('nav.cards')}</TableHead>
                  <TableHead className="w-px" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {query.data.items.map((p) => (
                  <TableRow
                    key={p.id}
                    className="cursor-pointer"
                    onClick={() => router.push(`/persons/${p.id}`)}
                  >
                    <TableCell>
                      <Link
                        href={`/persons/${p.id}`}
                        className="flex items-center gap-3 font-medium hover:underline"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <PersonAvatar person={p} />
                        <span className="min-w-0">
                          <span className="block truncate">{p.fullName}</span>
                          {p.titleOrRank && (
                            <span className="block truncate text-xs font-normal text-muted-foreground">
                              {p.titleOrRank}
                            </span>
                          )}
                        </span>
                      </Link>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{p.employeeOrMemberNo}</TableCell>
                    <TableCell>{p.department.name}</TableCell>
                    <TableCell>
                      <Badge tone="outline">{enumLabel('personCategory', p.category)}</Badge>
                    </TableCell>
                    <TableCell>
                      <PersonStatusBadge status={p.status} />
                    </TableCell>
                    <TableCell>
                      {p.activeCard ? (
                        <span className="flex items-center gap-2">
                          <CardStatusBadge status={p.activeCard.status} />
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <div className="flex justify-end gap-1">
                        {can('person:capture_media') && (
                          <Button
                            asChild
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t('capture.title')}
                          >
                            <Link href={`/capture?person=${p.id}`}>
                              <Camera />
                            </Link>
                          </Button>
                        )}
                        {can('card:create') && p.status === 'ACTIVE' && (
                          <Button
                            asChild
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t('cards.create')}
                          >
                            <Link href={`/cards/new?person=${p.id}`}>
                              <CreditCard />
                            </Link>
                          </Button>
                        )}
                      </div>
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

      <PersonFormDialog
        open={creating}
        onOpenChange={setCreating}
        onSaved={(p) => router.push(`/persons/${p.id}`)}
      />
    </>
  );
}

export default function PersonsPage() {
  return (
    <RequirePermission any={['person:read']}>
      <PersonsView />
    </RequirePermission>
  );
}
