'use client';

import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Copy, KeyRound } from 'lucide-react';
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

export interface RevealedSecret {
  label: string;
  value: string;
}

/** Shows credentials that the server will never display again (temporary passwords, API keys). */
export function SecretDialog({
  title,
  description,
  secrets,
  onClose,
}: {
  title: string;
  description?: string;
  secrets: RevealedSecret[];
  onClose: () => void;
}) {
  const t = useTranslations('common');
  const copy = (value: string) =>
    navigator.clipboard.writeText(value).then(
      () => toast.success(t('copied')),
      () => toast.error(t('error')),
    );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="size-5 text-primary" /> {title}
          </DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <Alert tone="warning">{t('shownOnce')}</Alert>
        <div className="grid gap-3">
          {secrets.map((s) => (
            <div key={s.label} className="grid gap-1">
              <span className="text-xs text-muted-foreground">{s.label}</span>
              <div className="flex items-center gap-2 rounded-md border bg-muted/50 p-2">
                <code className="min-w-0 flex-1 font-mono text-sm break-all select-all">
                  {s.value}
                </code>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => void copy(s.value)}
                  aria-label={t('copy')}
                >
                  <Copy />
                </Button>
              </div>
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button onClick={onClose}>{t('close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
