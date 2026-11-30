'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  BadgeCheck,
  Check,
  Nfc,
  RefreshCcw,
  Send,
  Smartphone,
  X,
  Ban,
} from 'lucide-react';
import { enumLabel, formatDate, formatDateTime, formatIsoDate, type Locale } from '@670pass/i18n';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  AuthImage,
  CardStatusBadge,
  ErrorState,
  LoadingBlock,
  PageHeader,
} from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { CardPreviewPanel } from '@/features/cards/card-preview-panel';
import {
  IssueDialog,
  RejectDialog,
  ReprintDialog,
  RevokeDialog,
  RfidDialog,
  useInvalidateCards,
} from '@/features/cards/card-dialogs';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import type { CardDto, CardHistoryEntry } from '@/lib/types';

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium">
        {children || <span className="text-muted-foreground">—</span>}
      </dd>
    </div>
  );
}

function CardView({ id }: { id: string }) {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const { can } = useAuth();
  const invalidate = useInvalidateCards();
  const [dialog, setDialog] = useState<null | 'reject' | 'revoke' | 'reprint' | 'issue' | 'rfid'>(
    null,
  );

  const query = useQuery({
    queryKey: ['card', id],
    queryFn: () => api.get<CardDto>(`/cards/${id}`),
  });
  const history = useQuery({
    queryKey: ['card-history', id],
    queryFn: () => api.get<CardHistoryEntry[]>(`/cards/${id}/history`),
  });

  const transition = useMutation({
    mutationFn: (action: 'submit' | 'approve') =>
      api.post<CardDto>(`/cards/${id}/${action}`, action === 'approve' ? {} : undefined),
    onSuccess: (_card, action) => {
      invalidate(id);
      toast.success(action === 'submit' ? t('cards.submitted') : t('approvals.approved'));
    },
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
  });

  if (query.isPending) return <LoadingBlock />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const c = query.data;
  const s = c.status;

  const canSubmit = can('card:submit') && (s === 'DRAFT' || s === 'REJECTED');
  const canDecide = s === 'PENDING_APPROVAL';
  const canIssue = can('card:issue') && s === 'PRINTED';
  const canRfid = can('print:record_rfid') && (s === 'PRINTED' || s === 'ISSUED');
  const canRevoke = can('card:revoke') && (s === 'ISSUED' || s === 'PRINTED' || s === 'APPROVED');
  const canReprint = can('card:reprint') && ['ISSUED', 'PRINTED', 'REVOKED', 'EXPIRED'].includes(s);
  const canEid = can('card:view_eid') && (s === 'ISSUED' || s === 'PRINTED');

  return (
    <>
      <Button asChild variant="ghost" size="sm" className="mb-2 -ms-2">
        <Link href="/cards">
          <ArrowLeft className="rtl:rotate-180" /> {t('cards.title')}
        </Link>
      </Button>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span className="font-mono">{c.cardSerialNo}</span> <CardStatusBadge status={s} />
          </span>
        }
        description={
          <Link href={`/persons/${c.person.id}`} className="hover:underline">
            {c.person.fullName} · {c.person.employeeOrMemberNo}
          </Link>
        }
        actions={
          <>
            {canSubmit && (
              <Button onClick={() => transition.mutate('submit')} loading={transition.isPending}>
                <Send /> {t('cards.submit')}
              </Button>
            )}
            {canDecide && can('card:approve') && (
              <Button onClick={() => transition.mutate('approve')} loading={transition.isPending}>
                <Check /> {t('approvals.approve')}
              </Button>
            )}
            {canDecide && can('card:reject') && (
              <Button variant="outline" onClick={() => setDialog('reject')}>
                <X /> {t('approvals.reject')}
              </Button>
            )}
            {canIssue && (
              <Button variant="accent" onClick={() => setDialog('issue')}>
                <BadgeCheck /> {t('cards.handover.markIssued')}
              </Button>
            )}
            {canRfid && (
              <Button variant="outline" onClick={() => setDialog('rfid')}>
                <Nfc /> {t('print.recordRfid')}
              </Button>
            )}
            {canEid && (
              <Button asChild variant="outline">
                <Link href={`/cards/${c.id}/eid`}>
                  <Smartphone /> {t('cards.eid.title')}
                </Link>
              </Button>
            )}
            {canReprint && (
              <Button variant="outline" onClick={() => setDialog('reprint')}>
                <RefreshCcw /> {t('cards.reprint')}
              </Button>
            )}
            {canRevoke && (
              <Button
                variant="ghost"
                className="text-destructive"
                onClick={() => setDialog('revoke')}
              >
                <Ban /> {t('cards.revoke')}
              </Button>
            )}
          </>
        }
      />

      {s === 'REJECTED' && c.rejectionReason && (
        <Alert tone="danger" className="mb-4">
          <span>
            <strong>{t('cards.rejectionReason')}:</strong> {c.rejectionReason}
          </span>
        </Alert>
      )}
      {s === 'REVOKED' && c.revocationReason && (
        <Alert tone="danger" className="mb-4">
          <span>
            <strong>{t('cards.revocationReason')}:</strong> {c.revocationReason}
          </span>
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-[16rem_1fr]">
        <Card className="self-start">
          <CardContent className="p-4">
            <AuthImage
              path={`/persons/${c.person.id}/photo?size=full`}
              alt={c.person.fullName}
              className="aspect-[3/4] w-full rounded-lg object-cover"
            />
          </CardContent>
        </Card>

        <div className="grid content-start gap-6">
          <CardPreviewPanel card={c} />
          <Card>
            <CardContent className="p-5">
              <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
                <Detail label={t('persons.fields.fullName')}>{c.person.fullName}</Detail>
                <Detail label={t('persons.fields.department')}>{c.person.department.name}</Detail>
                <Detail label={t('persons.fields.category')}>
                  {enumLabel(locale, 'personCategory', c.person.category)}
                </Detail>
                <Detail label={t('cards.selectTemplate')}>{c.template.name}</Detail>
                <Detail label={t('cards.issueDate')}>
                  {c.issueDate ? formatIsoDate(c.issueDate, locale) : null}
                </Detail>
                <Detail label={t('cards.expiryDate')}>
                  {c.expiryDate ? formatIsoDate(c.expiryDate, locale) : null}
                </Detail>
                <Detail label={t('cards.reprintReason')}>
                  {enumLabel(locale, 'reprintReason', c.reprintReason)}
                </Detail>
                {c.previousCardId && (
                  <Detail label={t('cards.previousCard')}>
                    <Link
                      href={`/cards/${c.previousCardId}`}
                      className="text-primary hover:underline"
                    >
                      {t('common.view')}
                    </Link>
                  </Detail>
                )}
                <Detail label={t('cards.rfidUid')}>
                  {c.rfidUid ? <span className="font-mono">{c.rfidUid}</span> : null}
                </Detail>
                <Detail label={t('cards.createdBy')}>{c.createdBy.fullName}</Detail>
                <Detail label={t('cards.approvedBy')}>{c.approvedBy?.fullName}</Detail>
                <Detail label={t('cards.printedBy')}>{c.printedBy?.fullName}</Detail>
                <Detail label={t('cards.issuedAt')}>
                  {c.issuedAt ? formatDate(c.issuedAt, locale) : null}
                </Detail>
              </dl>
            </CardContent>
          </Card>

          {c.hasHandoverProof && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle>{t('cards.handover.receipt')}</CardTitle>
              </CardHeader>
              <CardContent>
                <AuthImage
                  path={`/cards/${c.id}/handover-proof`}
                  alt={t('cards.handover.recipientSignature')}
                  className="h-28 w-full max-w-sm rounded-md bg-white object-contain p-2"
                />
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader className="pb-2">
              <CardTitle>{t('cards.history')}</CardTitle>
            </CardHeader>
            <CardContent>
              {history.isPending && <LoadingBlock className="py-4" />}
              <ol className="relative grid gap-4 border-s ps-5">
                {history.data?.map((h) => (
                  <li key={h.sequenceNo} className="relative">
                    <span
                      className="absolute -start-[1.6rem] top-1.5 size-2.5 rounded-full border-2 border-card bg-primary"
                      aria-hidden
                    />
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      <Badge tone="neutral">{enumLabel(locale, 'auditAction', h.action)}</Badge>
                      {h.actorUsername && (
                        <span className="text-muted-foreground">@{h.actorUsername}</span>
                      )}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {formatDateTime(h.at, locale, { withSeconds: true })}
                    </p>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>
      </div>

      {dialog === 'reject' && (
        <RejectDialog card={c} open onOpenChange={(o) => !o && setDialog(null)} />
      )}
      {dialog === 'revoke' && (
        <RevokeDialog card={c} open onOpenChange={(o) => !o && setDialog(null)} />
      )}
      {dialog === 'reprint' && (
        <ReprintDialog card={c} open onOpenChange={(o) => !o && setDialog(null)} />
      )}
      {dialog === 'issue' && (
        <IssueDialog card={c} open onOpenChange={(o) => !o && setDialog(null)} />
      )}
      {dialog === 'rfid' && (
        <RfidDialog card={c} open onOpenChange={(o) => !o && setDialog(null)} />
      )}
    </>
  );
}

export default function CardDetailPage() {
  const params = useParams<{ id: string }>();
  return (
    <RequirePermission any={['card:read']}>
      <CardView id={params.id} />
    </RequirePermission>
  );
}
