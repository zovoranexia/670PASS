'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, ExternalLink, X } from 'lucide-react';
import { formatDateTime, formatIsoDate, type Locale } from '@670pass/i18n';
import { Alert, Badge, Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Checkbox, Label } from '@/components/ui/form-controls';
import {
  AuthImage,
  EmptyState,
  ErrorState,
  LoadingBlock,
  PageHeader,
  useEnumLabel,
} from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { RejectDialog, useInvalidateCards } from '@/features/cards/card-dialogs';
import { api, isApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import type { CardDto, Paginated } from '@/lib/types';

const CHECKS = ['checkPhoto', 'checkSpelling', 'checkExpiry'] as const;

function ApprovalCard({ card }: { card: CardDto }) {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const enumLabel = useEnumLabel();
  const { user, can } = useAuth();
  const invalidate = useInvalidateCards();
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [rejecting, setRejecting] = useState(false);
  const allChecked = CHECKS.every((k) => checked[k]);
  // The server enforces maker-checker according to the organisation setting; we only explain a rejection.
  const [blocked, setBlocked] = useState(false);
  const ownCard = user?.id === card.createdBy.id;

  const approve = useMutation({
    mutationFn: () => api.post<CardDto>(`/cards/${card.id}/approve`, {}),
    onSuccess: () => {
      invalidate(card.id);
      toast.success(t('approvals.approved'));
    },
    onError: (e) => {
      if (isApiError(e, 'MAKER_CHECKER_VIOLATION')) setBlocked(true);
      else toast.error(errorMessage(e, t('common.error')));
    },
  });

  return (
    <Card>
      <CardContent className="grid gap-5 p-5 sm:grid-cols-[9rem_1fr]">
        <AuthImage
          path={`/persons/${card.person.id}/photo?size=full`}
          alt={card.person.fullName}
          className="aspect-[3/4] w-36 rounded-lg object-cover"
        />
        <div className="grid content-start gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Link href={`/cards/${card.id}`} className="text-lg font-semibold hover:underline">
                {card.person.fullName}
              </Link>
              <Badge tone="outline">{enumLabel('personCategory', card.person.category)}</Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              {card.person.employeeOrMemberNo} · {card.person.department.name} ·{' '}
              {card.template.name}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {t('approvals.submittedBy', { name: card.createdBy.fullName })}
              {card.submittedAt ? ` · ${formatDateTime(card.submittedAt, locale)}` : ''}
              {card.expiryDate
                ? ` · ${t('cards.expiryDate')}: ${formatIsoDate(card.expiryDate, locale)}`
                : ''}
            </p>
          </div>

          <fieldset className="grid gap-2 rounded-lg border bg-muted/40 p-3">
            <legend className="px-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {t('approvals.checklist')}
            </legend>
            {CHECKS.map((key) => (
              <div key={key} className="flex items-center gap-2">
                <Checkbox
                  id={`${card.id}-${key}`}
                  checked={!!checked[key]}
                  onCheckedChange={(v) => setChecked((c) => ({ ...c, [key]: v === true }))}
                />
                <Label htmlFor={`${card.id}-${key}`} className="font-normal">
                  {t(`approvals.${key}`)}
                </Label>
              </div>
            ))}
          </fieldset>

          {blocked && <Alert tone="warning">{t('approvals.makerCheckerBlocked')}</Alert>}

          <div className="flex flex-wrap gap-2">
            {can('card:approve') && (
              <Button
                onClick={() => approve.mutate()}
                loading={approve.isPending}
                disabled={!allChecked || (blocked && ownCard)}
              >
                <Check /> {t('approvals.approve')}
              </Button>
            )}
            {can('card:reject') && (
              <Button variant="outline" onClick={() => setRejecting(true)}>
                <X /> {t('approvals.reject')}
              </Button>
            )}
            <Button asChild variant="ghost">
              <Link href={`/cards/${card.id}`}>
                <ExternalLink /> {t('common.details')}
              </Link>
            </Button>
          </div>
        </div>
      </CardContent>
      {rejecting && (
        <RejectDialog card={card} open onOpenChange={(o) => !o && setRejecting(false)} />
      )}
    </Card>
  );
}

function ApprovalsView() {
  const t = useTranslations();
  const query = useQuery({
    queryKey: ['cards', { status: 'PENDING_APPROVAL', queue: true }],
    queryFn: () =>
      api.get<Paginated<CardDto>>('/cards?status=PENDING_APPROVAL&pageSize=50&sortBy=submittedAt'),
    refetchInterval: 30_000,
  });
  return (
    <>
      <PageHeader title={t('approvals.title')} />
      {query.isPending && <LoadingBlock />}
      {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
      {query.data && query.data.items.length === 0 && (
        <Card>
          <EmptyState title={t('approvals.empty')} />
        </Card>
      )}
      <div className="grid gap-4">
        {query.data?.items.map((card) => (
          <ApprovalCard key={card.id} card={card} />
        ))}
      </div>
    </>
  );
}

export default function ApprovalsPage() {
  return (
    <RequirePermission any={['card:approve', 'card:reject']}>
      <ApprovalsView />
    </RequirePermission>
  );
}
