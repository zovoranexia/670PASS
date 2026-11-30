'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, Camera, CreditCard, Pencil, Trash2, UserCog } from 'lucide-react';
import { formatDateTime, formatIsoDate, type Locale } from '@670pass/i18n';
import { PERSON_STATUS_VALUES, type PersonStatus } from '@670pass/shared';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, NativeSelect, Textarea } from '@/components/ui/form-controls';
import {
  AuthImage,
  CardStatusBadge,
  ConfirmDialog,
  ErrorState,
  LoadingBlock,
  PageHeader,
  PersonStatusBadge,
  useEnumLabel,
} from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { PersonFormDialog } from '@/features/persons/person-form-dialog';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import type { CardDto, Paginated, PersonDto } from '@/lib/types';

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium break-words">
        {children || <span className="text-muted-foreground">—</span>}
      </dd>
    </div>
  );
}

function StatusDialog({
  person,
  open,
  onOpenChange,
}: {
  person: PersonDto;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations();
  const enumLabel = useEnumLabel();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<PersonStatus>(person.status);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const revoking = status !== 'ACTIVE' && person.status === 'ACTIVE' && !!person.activeCard;

  const change = useMutation({
    mutationFn: () =>
      api.post<{ person: PersonDto; revokedCardIds: string[] }>(`/persons/${person.id}/status`, {
        status,
        reason: reason.trim() || undefined,
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['persons'] });
      void queryClient.invalidateQueries({ queryKey: ['person', person.id] });
      void queryClient.invalidateQueries({ queryKey: ['cards'] });
      toast.success(
        t('persons.statusChanged', { status: enumLabel('personStatus', res.person.status) }),
      );
      if (res.revokedCardIds.length)
        toast.info(t('persons.cardsRevoked', { count: res.revokedCardIds.length }));
      onOpenChange(false);
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t('persons.changeStatus')}</DialogTitle>
          <DialogDescription>{person.fullName}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Field label={t('persons.fields.status')} htmlFor="st-status">
            <NativeSelect
              id="st-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as PersonStatus)}
            >
              {PERSON_STATUS_VALUES.map((s) => (
                <option key={s} value={s}>
                  {enumLabel('personStatus', s)}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label={t('persons.statusReason')} htmlFor="st-reason">
            <Textarea
              id="st-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
            />
          </Field>
          {revoking && <Alert tone="warning">{t('persons.cardsRevoked', { count: 1 })}</Alert>}
          {error && <Alert tone="danger">{error}</Alert>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            onClick={() => change.mutate()}
            loading={change.isPending}
            disabled={status === person.status}
          >
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PersonView({ id }: { id: string }) {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const router = useRouter();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const enumLabel = useEnumLabel();
  const [editing, setEditing] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const query = useQuery({
    queryKey: ['person', id],
    queryFn: () => api.get<PersonDto>(`/persons/${id}`),
  });
  const cards = useQuery({
    queryKey: ['cards', { personId: id }],
    queryFn: () =>
      api.get<Paginated<CardDto>>(
        `/cards?personId=${id}&pageSize=20&sortBy=createdAt&sortDir=desc`,
      ),
    enabled: can('card:read'),
  });

  const remove = useMutation({
    mutationFn: () => api.delete(`/persons/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['persons'] });
      router.replace('/persons');
    },
    onError: (e) => {
      setDeleting(false);
      toast.error(errorMessage(e, t('common.error')));
    },
  });

  if (query.isPending) return <LoadingBlock />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const p = query.data;
  const version = encodeURIComponent(p.updatedAt);

  return (
    <>
      <Button asChild variant="ghost" size="sm" className="mb-2 -ms-2">
        <Link href="/persons">
          <ArrowLeft className="rtl:rotate-180" /> {t('persons.title')}
        </Link>
      </Button>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            {p.fullName} <PersonStatusBadge status={p.status} />
          </span>
        }
        description={`${p.employeeOrMemberNo} · ${p.department.name}`}
        actions={
          <>
            {can('person:capture_media') && (
              <Button asChild variant="outline">
                <Link href={`/capture?person=${p.id}`}>
                  <Camera /> {t('capture.title')}
                </Link>
              </Button>
            )}
            {can('card:create') && p.status === 'ACTIVE' && (
              <Button asChild variant="accent">
                <Link href={`/cards/new?person=${p.id}`}>
                  <CreditCard /> {t('cards.create')}
                </Link>
              </Button>
            )}
            {can('person:update') && (
              <>
                <Button variant="outline" onClick={() => setStatusOpen(true)}>
                  <UserCog /> {t('persons.changeStatus')}
                </Button>
                <Button variant="outline" onClick={() => setEditing(true)}>
                  <Pencil /> {t('common.edit')}
                </Button>
              </>
            )}
            {can('person:delete') && (
              <Button
                variant="ghost"
                className="text-destructive"
                onClick={() => setDeleting(true)}
                aria-label={t('common.delete')}
              >
                <Trash2 />
              </Button>
            )}
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
        <div className="grid content-start gap-6">
          <Card>
            <CardContent className="p-4">
              <AuthImage
                path={p.hasPhoto ? `/persons/${p.id}/photo?size=full&v=${version}` : null}
                alt={t('persons.fields.photo')}
                className="aspect-[3/4] w-full rounded-lg object-cover"
              />
              <p className="mt-3 text-center text-xs text-muted-foreground">
                {p.hasPhoto
                  ? t('persons.fields.photo')
                  : `${t('persons.fields.photo')} — ${t('common.noData')}`}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle>{t('persons.fields.signature')}</CardTitle>
            </CardHeader>
            <CardContent>
              {p.hasSignature ? (
                <AuthImage
                  path={`/persons/${p.id}/signature?v=${version}`}
                  alt={t('persons.fields.signature')}
                  className="h-24 w-full rounded-md bg-white object-contain p-2"
                />
              ) : (
                <p className="text-sm text-muted-foreground">{t('common.noData')}</p>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="grid content-start gap-6">
          <Card>
            <CardContent className="p-5">
              <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
                <Detail label={t('persons.fields.employeeOrMemberNo')}>
                  {p.employeeOrMemberNo}
                </Detail>
                <Detail label={t('persons.fields.titleOrRank')}>{p.titleOrRank}</Detail>
                <Detail label={t('persons.fields.department')}>{p.department.name}</Detail>
                <Detail label={t('persons.fields.category')}>
                  {enumLabel('personCategory', p.category)}
                </Detail>
                <Detail label={t('persons.fields.email')}>{p.email}</Detail>
                <Detail label={t('persons.fields.phone')}>{p.phone}</Detail>
                <Detail label={t('persons.fields.nationalIdNo')}>
                  {p.nationalIdNo !== undefined ? (
                    p.nationalIdNo
                  ) : p.hasNationalId ? (
                    <span className="text-muted-foreground">{t('persons.sensitiveHidden')}</span>
                  ) : null}
                </Detail>
                <Detail label={t('persons.fields.bloodType')}>{p.bloodType}</Detail>
                <Detail label={t('persons.fields.emergencyContact')}>{p.emergencyContact}</Detail>
                <Detail label={t('persons.fields.joinDate')}>
                  {p.joinDate ? formatIsoDate(p.joinDate, locale) : null}
                </Detail>
                <Detail label={t('persons.fields.contractEndDate')}>
                  {p.contractEndDate ? formatIsoDate(p.contractEndDate, locale) : null}
                </Detail>
                <Detail label={t('persons.fields.syncSource')}>
                  {enumLabel('syncSource', p.syncSource)}
                </Detail>
                {p.externalId && (
                  <Detail label={t('persons.fields.externalId')}>{p.externalId}</Detail>
                )}
              </dl>
              <p className="mt-5 text-xs text-muted-foreground">
                {formatDateTime(p.updatedAt, locale)}
              </p>
            </CardContent>
          </Card>

          {can('card:read') && (
            <Card>
              <CardHeader>
                <CardTitle>{t('nav.cards')}</CardTitle>
              </CardHeader>
              <CardContent>
                {cards.isPending && <LoadingBlock className="py-4" />}
                {cards.data && cards.data.items.length === 0 && (
                  <p className="text-sm text-muted-foreground">{t('cards.empty')}</p>
                )}
                <ul className="divide-y">
                  {cards.data?.items.map((c) => (
                    <li key={c.id}>
                      <Link
                        href={`/cards/${c.id}`}
                        className="flex flex-wrap items-center gap-3 py-2.5 hover:bg-accent/50"
                      >
                        <span className="font-mono text-sm">{c.cardSerialNo}</span>
                        <CardStatusBadge status={c.status} />
                        {c.reprintReason !== 'NEW_ISSUE' && (
                          <Badge tone="outline">
                            {enumLabel('reprintReason', c.reprintReason)}
                          </Badge>
                        )}
                        <span className="ms-auto text-xs text-muted-foreground">
                          {c.expiryDate
                            ? `${t('cards.expiryDate')}: ${formatIsoDate(c.expiryDate, locale)}`
                            : formatDateTime(c.createdAt, locale)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      <PersonFormDialog open={editing} onOpenChange={setEditing} person={p} />
      {statusOpen && <StatusDialog person={p} open={statusOpen} onOpenChange={setStatusOpen} />}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t('common.confirmDelete')}
        description={p.fullName}
        destructive
        confirmLabel={t('common.delete')}
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
      />
    </>
  );
}

export default function PersonDetailPage() {
  const params = useParams<{ id: string }>();
  return (
    <RequirePermission any={['person:read']}>
      <PersonView id={params.id} />
    </RequirePermission>
  );
}
