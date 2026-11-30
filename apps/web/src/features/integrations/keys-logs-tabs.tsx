'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import { formatDateTime, type Locale } from '@670pass/i18n';
import { Alert, Badge, Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Checkbox, Field, Input, Label } from '@/components/ui/form-controls';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ConfirmDialog, EmptyState, ErrorState, LoadingBlock } from '@/components/shared/common';
import { SecretDialog, type RevealedSecret } from '@/components/shared/secret-dialog';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import type { ApiKeyDto, SyncLogDto } from '@/lib/types';

const SCOPES = ['persons:upsert', 'persons:status'] as const;

export function KeysTab() {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const manage = can('integration:manage');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>([...SCOPES]);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<RevealedSecret[] | null>(null);
  const [revoking, setRevoking] = useState<ApiKeyDto | null>(null);

  const query = useQuery({
    queryKey: ['api-keys'],
    queryFn: () => api.get<ApiKeyDto[]>('/integrations/api-keys'),
  });

  const create = useMutation({
    mutationFn: () =>
      api.post<ApiKeyDto & { apiKey: string; signingSecret: string }>('/integrations/api-keys', {
        name: name.trim(),
        scopes,
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['api-keys'] });
      setCreating(false);
      setName('');
      setSecret([
        { label: 'API key (x-api-key)', value: res.apiKey },
        { label: 'Signing secret (HMAC-SHA256)', value: res.signingSecret },
      ]);
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/integrations/api-keys/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['api-keys'] });
      setRevoking(null);
    },
    onError: (e) => {
      setRevoking(null);
      toast.error(errorMessage(e, t('common.error')));
    },
  });

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t('integrations.ui.apiKeysHint')}
        </p>
        {manage && (
          <Button
            onClick={() => {
              setError(null);
              setCreating(true);
            }}
          >
            <Plus /> {t('integrations.ui.newKey')}
          </Button>
        )}
      </div>
      <Card>
        {query.isPending && <LoadingBlock />}
        {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
        {query.data && query.data.length === 0 && (
          <EmptyState
            icon={<KeyRound className="size-10" strokeWidth={1.4} />}
            title={t('common.noData')}
          />
        )}
        {query.data && query.data.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('integrations.ui.prefix')}</TableHead>
                <TableHead>{t('integrations.ui.scopes')}</TableHead>
                <TableHead>{t('integrations.ui.lastUsed')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead className="w-px" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data.map((k) => (
                <TableRow key={k.id} className={k.revokedAt ? 'opacity-55' : undefined}>
                  <TableCell className="font-medium">{k.name}</TableCell>
                  <TableCell className="font-mono text-xs">{k.prefix}…</TableCell>
                  <TableCell>
                    <span className="flex flex-wrap gap-1">
                      {k.scopes.map((s) => (
                        <Badge key={s} tone="outline">
                          {s}
                        </Badge>
                      ))}
                    </span>
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                    {k.lastUsedAt ? formatDateTime(k.lastUsedAt, locale) : '—'}
                  </TableCell>
                  <TableCell>
                    {k.revokedAt ? (
                      <Badge tone="danger">{t('integrations.ui.revoked')}</Badge>
                    ) : (
                      <Badge tone="success">{t('designer.active')}</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    {manage && !k.revokedAt && (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        className="text-destructive"
                        onClick={() => setRevoking(k)}
                        aria-label={t('integrations.ui.revoke')}
                      >
                        <Trash2 />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t('integrations.ui.newKey')}</DialogTitle>
            <DialogDescription>{t('integrations.ui.apiKeysHint')}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <Field label={t('common.name')} htmlFor="k-name" required>
              <Input
                id="k-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="HR system"
                autoFocus
              />
            </Field>
            <fieldset className="grid gap-2 rounded-lg border p-3">
              <legend className="px-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                {t('integrations.ui.scopes')}
              </legend>
              {SCOPES.map((s) => (
                <div key={s} className="flex items-center gap-2">
                  <Checkbox
                    id={`k-${s}`}
                    checked={scopes.includes(s)}
                    onCheckedChange={(v) =>
                      setScopes((cur) => (v === true ? [...cur, s] : cur.filter((x) => x !== s)))
                    }
                  />
                  <Label htmlFor={`k-${s}`} className="font-mono text-xs font-normal">
                    {s}
                  </Label>
                </div>
              ))}
            </fieldset>
            {error && <Alert tone="danger">{error}</Alert>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreating(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              onClick={() => create.mutate()}
              loading={create.isPending}
              disabled={!name.trim() || scopes.length === 0}
            >
              {t('common.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {secret && (
        <SecretDialog
          title={t('integrations.ui.newKey')}
          description={t('integrations.ui.keyCreatedHint')}
          secrets={secret}
          onClose={() => setSecret(null)}
        />
      )}
      <ConfirmDialog
        open={!!revoking}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={t('integrations.ui.revoke')}
        description={revoking?.name}
        destructive
        confirmLabel={t('integrations.ui.revoke')}
        pending={revoke.isPending}
        onConfirm={() => {
          if (revoking) revoke.mutate(revoking.id);
        }}
      />
    </div>
  );
}

export function LogsTab() {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const query = useQuery({
    queryKey: ['sync-logs'],
    queryFn: () => api.get<SyncLogDto[]>('/integrations/sync-logs?limit=100'),
    refetchInterval: 30_000,
  });
  return (
    <Card>
      {query.isPending && <LoadingBlock />}
      {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
      {query.data && query.data.length === 0 && <EmptyState title={t('common.noData')} />}
      {query.data && query.data.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('common.date')}</TableHead>
              <TableHead>{t('persons.fields.syncSource')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead className="text-end">{t('integrations.ui.created')}</TableHead>
              <TableHead className="text-end">{t('integrations.ui.updated')}</TableHead>
              <TableHead className="text-end">{t('integrations.ui.skipped')}</TableHead>
              <TableHead className="text-end">{t('integrations.ui.failed')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {query.data.map((l) => (
              <TableRow key={l.id}>
                <TableCell className="text-xs whitespace-nowrap">
                  {formatDateTime(l.startedAt, locale, { withSeconds: true })}
                </TableCell>
                <TableCell>
                  <span className="flex items-center gap-1.5">
                    {t.has(`enums.syncSource.${l.source}` as never)
                      ? t(`enums.syncSource.${l.source}` as never)
                      : l.source}
                    {l.dryRun && <Badge tone="outline">{t('integrations.ui.dryRun')}</Badge>}
                  </span>
                </TableCell>
                <TableCell>
                  <Badge
                    tone={
                      l.status === 'SUCCESS'
                        ? 'success'
                        : l.status === 'RUNNING'
                          ? 'primary'
                          : 'danger'
                    }
                  >
                    {t.has(`enums.syncRunStatus.${l.status}` as never)
                      ? t(`enums.syncRunStatus.${l.status}` as never)
                      : l.status}
                  </Badge>
                </TableCell>
                <TableCell className="text-end tabular-nums">{l.created}</TableCell>
                <TableCell className="text-end tabular-nums">{l.updated}</TableCell>
                <TableCell className="text-end tabular-nums">{l.skipped}</TableCell>
                <TableCell className="text-end tabular-nums">{l.failed}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}
