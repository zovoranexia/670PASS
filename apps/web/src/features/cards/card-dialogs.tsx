'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2 } from 'lucide-react';
import { REPRINT_ONLY_REASON_VALUES } from '@670pass/shared';
import { Alert } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, Input, NativeSelect, Textarea } from '@/components/ui/form-controls';
import { ConfirmDialog, useEnumLabel } from '@/components/shared/common';
import { SignaturePad } from '@/components/capture/signature-pad';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/forms';
import { useTemplates } from '@/lib/queries';
import type { CardDto } from '@/lib/types';

export function useInvalidateCards() {
  const queryClient = useQueryClient();
  return (cardId?: string) => {
    void queryClient.invalidateQueries({ queryKey: ['cards'] });
    void queryClient.invalidateQueries({ queryKey: ['persons'] });
    void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    void queryClient.invalidateQueries({ queryKey: ['print-queue'] });
    if (cardId) {
      void queryClient.invalidateQueries({ queryKey: ['card', cardId] });
      void queryClient.invalidateQueries({ queryKey: ['card-history', cardId] });
    }
  };
}

/** Reject (from the approval queue or card page) — a reason is mandatory. */
export function RejectDialog({
  card,
  open,
  onOpenChange,
}: {
  card: Pick<CardDto, 'id' | 'cardSerialNo'>;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations();
  const invalidate = useInvalidateCards();
  const reject = useMutation({
    mutationFn: (reason: string) => api.post<CardDto>(`/cards/${card.id}/reject`, { reason }),
    onSuccess: () => {
      invalidate(card.id);
      toast.success(t('approvals.rejected'));
      onOpenChange(false);
    },
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
  });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('approvals.reject')}
      description={card.cardSerialNo}
      confirmLabel={t('approvals.reject')}
      destructive
      reason={{ label: t('cards.rejectionReason'), minLength: 5 }}
      pending={reject.isPending}
      onConfirm={(reason) => {
        if (reason) reject.mutate(reason);
      }}
    />
  );
}

export function RevokeDialog({
  card,
  open,
  onOpenChange,
}: {
  card: Pick<CardDto, 'id' | 'cardSerialNo'>;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations();
  const invalidate = useInvalidateCards();
  const revoke = useMutation({
    mutationFn: (reason: string) => api.post<CardDto>(`/cards/${card.id}/revoke`, { reason }),
    onSuccess: () => {
      invalidate(card.id);
      toast.success(t('cards.revoked'));
      onOpenChange(false);
    },
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
  });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('cards.revoke')}
      description={card.cardSerialNo}
      confirmLabel={t('cards.revoke')}
      destructive
      reason={{ label: t('cards.revocationReason'), minLength: 5 }}
      pending={revoke.isPending}
      onConfirm={(reason) => {
        if (reason) revoke.mutate(reason);
      }}
    />
  );
}

/** Replace a card: the previous serial is revoked automatically, reason is mandatory. */
export function ReprintDialog({
  card,
  open,
  onOpenChange,
}: {
  card: CardDto;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations();
  const router = useRouter();
  const enumLabel = useEnumLabel();
  const invalidate = useInvalidateCards();
  const templates = useTemplates();
  const [reason, setReason] = useState<string>(REPRINT_ONLY_REASON_VALUES[0]);
  const [note, setNote] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [error, setError] = useState<string | null>(null);

  const reprint = useMutation({
    mutationFn: () =>
      api.post<CardDto>('/cards/reprint', {
        previousCardId: card.id,
        reason,
        note: note.trim() || undefined,
        templateId: templateId || undefined,
      }),
    onSuccess: (created) => {
      invalidate(card.id);
      onOpenChange(false);
      router.push(`/cards/${created.id}`);
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t('cards.reprint')}</DialogTitle>
          <DialogDescription>{card.person.fullName}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Alert tone="warning">{t('cards.reprintWarning', { serial: card.cardSerialNo })}</Alert>
          <Field label={t('cards.reprintReason')} htmlFor="rp-reason" required>
            <NativeSelect id="rp-reason" value={reason} onChange={(e) => setReason(e.target.value)}>
              {REPRINT_ONLY_REASON_VALUES.map((r) => (
                <option key={r} value={r}>
                  {enumLabel('reprintReason', r)}
                </option>
              ))}
            </NativeSelect>
          </Field>
          {templates.data && (
            <Field label={t('cards.selectTemplate')} htmlFor="rp-template">
              <NativeSelect
                id="rp-template"
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
              >
                <option value="">{t('cards.sameTemplate')}</option>
                {templates.data
                  .filter((x) => x.isActive)
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
              </NativeSelect>
            </Field>
          )}
          <Field label={t('common.notes')} htmlFor="rp-note">
            <Textarea
              id="rp-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
            />
          </Field>
          {error && <Alert tone="danger">{error}</Alert>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => reprint.mutate()} loading={reprint.isPending}>
            {t('cards.reprint')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Handover: capture the recipient's signature as proof, then mark the card as issued. */
export function IssueDialog({
  card,
  open,
  onOpenChange,
}: {
  card: CardDto;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations();
  const invalidate = useInvalidateCards();
  const [proof, setProof] = useState<Blob | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const issue = useMutation({
    mutationFn: () => {
      const form = new FormData();
      if (proof) form.append('file', proof, 'handover.png');
      if (note.trim()) form.append('note', note.trim());
      return api.upload<CardDto>('POST', `/cards/${card.id}/issue`, form);
    },
    onSuccess: () => {
      invalidate(card.id);
      toast.success(t('cards.handover.issued'));
      onOpenChange(false);
      setProof(null);
      setNote('');
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{t('cards.handover.title')}</DialogTitle>
          <DialogDescription>
            {card.person.fullName} · {card.cardSerialNo}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <p className="text-sm font-medium">{t('cards.handover.recipientSignature')}</p>
          {proof ? (
            <Alert tone="success" className="items-center justify-between">
              <span className="flex items-center gap-2">
                <CheckCircle2 className="size-4" /> {t('cards.handover.signatureCaptured')}
              </span>
              <Button size="sm" variant="ghost" onClick={() => setProof(null)}>
                {t('capture.retake')}
              </Button>
            </Alert>
          ) : (
            <SignaturePad onUse={(blob) => setProof(blob)} />
          )}
          <Field label={t('common.notes')} htmlFor="is-note">
            <Textarea
              id="is-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
            />
          </Field>
          {error && <Alert tone="danger">{error}</Alert>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => issue.mutate()} loading={issue.isPending}>
            {t('cards.handover.markIssued')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RfidDialog({
  card,
  open,
  onOpenChange,
}: {
  card: Pick<CardDto, 'id' | 'cardSerialNo'>;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations();
  const invalidate = useInvalidateCards();
  const [uid, setUid] = useState('');
  const [error, setError] = useState<string | null>(null);
  const record = useMutation({
    mutationFn: () => api.post<CardDto>(`/cards/${card.id}/rfid`, { rfidUid: uid.trim() }),
    onSuccess: () => {
      invalidate(card.id);
      toast.success(t('common.saved'));
      onOpenChange(false);
      setUid('');
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t('print.recordRfid')}</DialogTitle>
          <DialogDescription>{card.cardSerialNo}</DialogDescription>
        </DialogHeader>
        <Field label={t('cards.rfidUid')} htmlFor="rfid-uid" hint="04A1B2C3D4E5F6" error={error}>
          <Input
            id="rfid-uid"
            value={uid}
            onChange={(e) => setUid(e.target.value.toUpperCase())}
            className="font-mono"
            autoFocus
          />
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            onClick={() => record.mutate()}
            loading={record.isPending}
            disabled={uid.trim().length < 8}
          >
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
