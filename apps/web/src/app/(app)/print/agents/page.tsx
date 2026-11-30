'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, Copy, KeyRound, Monitor, Plus, Printer, Trash2 } from 'lucide-react';
import { formatDateTime, type Locale } from '@670pass/i18n';
import { Alert, Badge, Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form-controls';
import {
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingBlock,
  PageHeader,
  useEnumLabel,
} from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import type { AgentDto } from '@/lib/types';

interface Pairing {
  agent: AgentDto;
  pairingCode: string;
  expiresAt: string;
}

function PairingDialog({ pairing, onClose }: { pairing: Pairing; onClose: () => void }) {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="size-5 text-primary" /> {t('print.agents.pairingCode')}
          </DialogTitle>
          <DialogDescription>{pairing.agent.name}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 text-center">
          <p className="rounded-xl border bg-muted/50 py-5 font-mono text-3xl font-semibold tracking-[0.18em] select-all">
            {pairing.pairingCode}
          </p>
          <Button
            variant="outline"
            onClick={() =>
              void navigator.clipboard
                .writeText(pairing.pairingCode)
                .then(() => toast.success(t('common.copied')))
            }
          >
            <Copy /> {t('common.copy')}
          </Button>
          <p className="text-sm text-muted-foreground">{t('print.agents.pairingInstructions')}</p>
          <p className="text-xs text-muted-foreground">
            {t('print.agents.expiresAt', { time: formatDateTime(pairing.expiresAt, locale) })}
          </p>
        </div>
        <DialogFooter>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AgentCard({
  agent,
  manage,
  onRepair,
  onRevoke,
}: {
  agent: AgentDto;
  manage: boolean;
  onRepair: () => void;
  onRevoke: () => void;
}) {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const enumLabel = useEnumLabel();
  const tone = agent.online
    ? 'success'
    : agent.status === 'PENDING_PAIRING'
      ? 'warning'
      : 'neutral';
  const label = agent.online ? 'ONLINE' : agent.status === 'ONLINE' ? 'OFFLINE' : agent.status;
  const caps = agent.capabilities;
  const rt = agent.runtime;
  return (
    <Card>
      <CardContent className="grid gap-4 p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Printer className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 className="truncate font-semibold">{agent.name}</h3>
              <p className="truncate text-xs text-muted-foreground">
                {agent.printerModel ?? t('print.agents.noPrinter')}
              </p>
            </div>
          </div>
          <Badge tone={tone}>{enumLabel('printAgentStatus', label)}</Badge>
        </div>

        <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="text-muted-foreground">{t('print.agents.machine')}</dt>
          <dd className="flex items-center gap-1.5">
            <Monitor className="size-3.5 text-muted-foreground" /> {agent.machineName ?? '—'}
            {agent.agentVersion && (
              <span className="text-xs text-muted-foreground">v{agent.agentVersion}</span>
            )}
          </dd>
          <dt className="text-muted-foreground">{t('print.agents.lastHeartbeat')}</dt>
          <dd>
            {agent.lastHeartbeatAt
              ? formatDateTime(agent.lastHeartbeatAt, locale, { withSeconds: true })
              : '—'}
          </dd>
          {rt?.ribbonRemainingPercent !== undefined && (
            <>
              <dt className="text-muted-foreground">{t('print.agents.ribbonLevel')}</dt>
              <dd className="flex items-center gap-2">
                <span className="h-2 w-28 overflow-hidden rounded-full bg-muted">
                  <span
                    className={
                      rt.ribbonRemainingPercent < 15
                        ? 'block h-full bg-warning'
                        : 'block h-full bg-primary'
                    }
                    style={{ width: `${rt.ribbonRemainingPercent}%` }}
                  />
                </span>
                <span className="text-xs tabular-nums">
                  {Math.round(rt.ribbonRemainingPercent)}%
                </span>
              </dd>
            </>
          )}
          {rt?.cardsRemaining !== undefined && (
            <>
              <dt className="text-muted-foreground">{t('print.agents.cardsRemaining')}</dt>
              <dd className="tabular-nums">{rt.cardsRemaining}</dd>
            </>
          )}
          {rt && !rt.printerReady && (
            <>
              <dt className="text-muted-foreground">{t('print.agents.printerStatus')}</dt>
              <dd className="text-warning">{rt.printerStatus ?? t('print.agents.notReady')}</dd>
            </>
          )}
        </dl>

        {caps && (
          <div className="flex flex-wrap gap-1.5">
            <Badge tone={caps.duplex ? 'primary' : 'outline'}>{t('print.agents.duplex')}</Badge>
            <Badge tone={caps.uvPanel ? 'primary' : 'outline'}>UV</Badge>
            <Badge tone={caps.rfidEncoder ? 'primary' : 'outline'}>RFID</Badge>
            <Badge tone="outline">{caps.driver}</Badge>
          </div>
        )}

        {agent.pairingPending && <Alert tone="warning">{t('print.agents.awaitingPairing')}</Alert>}

        {manage && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={onRepair}>
              <KeyRound /> {t('print.agents.repair')}
            </Button>
            <Button size="sm" variant="ghost" className="text-destructive" onClick={onRevoke}>
              <Trash2 /> {t('print.agents.revoke')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AgentsView() {
  const t = useTranslations();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const manage = can('print:manage_agents');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [revoking, setRevoking] = useState<AgentDto | null>(null);

  const query = useQuery({
    queryKey: ['print-agents'],
    queryFn: () => api.get<AgentDto[]>('/print/agents'),
    refetchInterval: 15_000,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['print-agents'] });

  const create = useMutation({
    mutationFn: () => api.post<Pairing>('/print/agents', { name: name.trim() }),
    onSuccess: (p) => {
      void refresh();
      setCreating(false);
      setName('');
      setPairing(p);
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });
  const repair = useMutation({
    mutationFn: (id: string) => api.post<Pairing>(`/print/agents/${id}/pairing-code`),
    onSuccess: (p) => {
      void refresh();
      setPairing(p);
    },
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/print/agents/${id}`),
    onSuccess: () => {
      void refresh();
      void queryClient.invalidateQueries({ queryKey: ['print-queue'] });
      setRevoking(null);
    },
    onError: (e) => {
      setRevoking(null);
      toast.error(errorMessage(e, t('common.error')));
    },
  });

  return (
    <>
      <Button asChild variant="ghost" size="sm" className="mb-2 -ms-2">
        <Link href="/print">
          <ArrowLeft className="rtl:rotate-180" /> {t('print.queueTitle')}
        </Link>
      </Button>
      <PageHeader
        title={t('print.agents.title')}
        description={t('print.agents.subtitle')}
        actions={
          manage && (
            <Button
              onClick={() => {
                setError(null);
                setCreating(true);
              }}
            >
              <Plus /> {t('print.agents.pair')}
            </Button>
          )
        }
      />
      {query.isPending && <LoadingBlock />}
      {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
      {query.data && query.data.length === 0 && (
        <Card>
          <EmptyState
            icon={<Printer className="size-10" strokeWidth={1.4} />}
            title={t('print.agents.none')}
          />
        </Card>
      )}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {query.data?.map((a) => (
          <AgentCard
            key={a.id}
            agent={a}
            manage={manage}
            onRepair={() => repair.mutate(a.id)}
            onRevoke={() => setRevoking(a)}
          />
        ))}
      </div>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t('print.agents.pair')}</DialogTitle>
            <DialogDescription>{t('print.agents.pairingInstructions')}</DialogDescription>
          </DialogHeader>
          <Field label={t('print.agents.name')} htmlFor="ag-name" required>
            <Input
              id="ag-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Front desk printer"
              autoFocus
            />
          </Field>
          {error && <Alert tone="danger">{error}</Alert>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreating(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              onClick={() => create.mutate()}
              loading={create.isPending}
              disabled={name.trim().length < 2}
            >
              {t('common.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {pairing && <PairingDialog pairing={pairing} onClose={() => setPairing(null)} />}
      <ConfirmDialog
        open={!!revoking}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={t('print.agents.revoke')}
        description={t('print.agents.revokeWarning', { name: revoking?.name ?? '' })}
        destructive
        confirmLabel={t('print.agents.revoke')}
        pending={revoke.isPending}
        onConfirm={() => {
          if (revoking) revoke.mutate(revoking.id);
        }}
      />
    </>
  );
}

export default function PrintAgentsPage() {
  return (
    <RequirePermission any={['print:view']}>
      <AgentsView />
    </RequirePermission>
  );
}
