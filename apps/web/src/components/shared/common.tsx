'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { AlertTriangle, ChevronLeft, ChevronRight, Inbox, Loader2, UserRound } from 'lucide-react';
import { enumLabel, type EnumGroup, type Locale } from '@670pass/i18n';
import { Badge } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/form-controls';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('mb-6 flex flex-wrap items-start justify-between gap-3', className)}>
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  icon,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-center">
      <div className="text-muted-foreground">
        {icon ?? <Inbox className="size-10" strokeWidth={1.4} />}
      </div>
      <p className="font-medium">{title}</p>
      {description && <p className="max-w-sm text-sm text-muted-foreground">{description}</p>}
      {action}
    </div>
  );
}

export function LoadingBlock({ className }: { className?: string }) {
  const t = useTranslations('app');
  return (
    <div
      className={cn(
        'flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground',
        className,
      )}
      role="status"
    >
      <Loader2 className="size-4 animate-spin" aria-hidden />
      {t('loading')}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const t = useTranslations('common');
  const message = error instanceof Error ? error.message : t('error');
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-10 text-center" role="alert">
      <AlertTriangle className="size-8 text-destructive" strokeWidth={1.6} />
      <p className="max-w-md text-sm">{message}</p>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          {t('retry')}
        </Button>
      )}
    </div>
  );
}

/** Localised label for a shared enum value (card status, person category, …). */
export function useEnumLabel() {
  const locale = useLocale() as Locale;
  return (group: EnumGroup, value: string | null | undefined) =>
    value ? enumLabel(locale, group, value) : '—';
}

const CARD_TONES: Record<string, 'neutral' | 'primary' | 'success' | 'warning' | 'danger'> = {
  DRAFT: 'neutral',
  PENDING_APPROVAL: 'warning',
  APPROVED: 'primary',
  REJECTED: 'danger',
  QUEUED_PRINT: 'primary',
  PRINTING: 'primary',
  PRINTED: 'primary',
  ISSUED: 'success',
  EXPIRED: 'danger',
  REVOKED: 'danger',
};
const PERSON_TONES: Record<string, 'neutral' | 'success' | 'warning' | 'danger'> = {
  ACTIVE: 'success',
  SUSPENDED: 'warning',
  RESIGNED: 'neutral',
  RETIRED: 'neutral',
  EXPIRED: 'danger',
};

export function CardStatusBadge({ status }: { status: string }) {
  const label = useEnumLabel();
  return <Badge tone={CARD_TONES[status] ?? 'neutral'}>{label('cardStatus', status)}</Badge>;
}
export function PersonStatusBadge({ status }: { status: string }) {
  const label = useEnumLabel();
  return <Badge tone={PERSON_TONES[status] ?? 'neutral'}>{label('personStatus', status)}</Badge>;
}

/** Previous / next with a "page X of Y" label. */
export function Pagination({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const t = useTranslations('common');
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex items-center justify-between gap-3 border-t px-3 py-2.5 text-sm text-muted-foreground">
      <span>{t('totalCount', { count: total })}</span>
      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
          aria-label={t('previous')}
        >
          <ChevronLeft className="rtl:rotate-180" />
        </Button>
        <span className="min-w-16 text-center tabular-nums">{t('pageOf', { page, pages })}</span>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={page >= pages}
          onClick={() => onPage(page + 1)}
          aria-label={t('next')}
        >
          <ChevronRight className="rtl:rotate-180" />
        </Button>
      </div>
    </div>
  );
}

export function useDebounced<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(id);
  }, [value, delay]);
  return debounced;
}

/** <img> for endpoints that need the Authorization header (photos, signatures, handover proofs). */
export function AuthImage({
  path,
  alt,
  className,
  fallback,
}: {
  path: string | null | undefined;
  alt: string;
  className?: string;
  fallback?: ReactNode;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!path) return;
    let revoked = false;
    let url: string | null = null;
    setFailed(false);
    api
      .blob(path)
      .then(({ blob }) => {
        if (revoked) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch(() => !revoked && setFailed(true));
    return () => {
      revoked = true;
      if (url) URL.revokeObjectURL(url);
      setSrc(null);
    };
  }, [path]);

  if (!path || failed || !src) {
    return (
      <div
        className={cn('flex items-center justify-center bg-muted text-muted-foreground', className)}
        role="img"
        aria-label={alt}
      >
        {fallback ?? <UserRound className="size-1/2" strokeWidth={1.3} />}
      </div>
    );
  }
  return <img src={src} alt={alt} className={className} />;
}

/** Confirmation dialog, optionally collecting a reason (reject / revoke / reprint…). */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  destructive,
  reason,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  destructive?: boolean;
  /** When set, a reason text area is shown and required (min length) */
  reason?: { label: string; minLength?: number };
  pending?: boolean;
  onConfirm: (reason?: string) => void | Promise<void>;
}) {
  const t = useTranslations('common');
  const [text, setText] = useState('');
  useEffect(() => {
    if (open) setText('');
  }, [open]);
  const min = reason?.minLength ?? 3;
  const invalid = !!reason && text.trim().length < min;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {reason && (
          <div className="grid gap-1.5">
            <label className="text-sm font-medium" htmlFor="confirm-reason">
              {reason.label}
            </label>
            <Textarea
              id="confirm-reason"
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={3}
              autoFocus
            />
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            {t('cancel')}
          </Button>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            loading={pending}
            disabled={invalid}
            onClick={() => onConfirm(reason ? text.trim() : undefined)}
          >
            {confirmLabel ?? t('confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
