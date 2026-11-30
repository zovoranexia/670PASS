'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Ban, Eye, Printer, RotateCcw, Settings2 } from 'lucide-react';
import { formatDateTime, type Locale } from '@670pass/i18n';
import { Alert, Badge, Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Checkbox, Field, Label, NativeSelect } from '@/components/ui/form-controls';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  AuthImage,
  CardStatusBadge,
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
import type { AgentDto, Paginated, PrintJobDto, PrintQueueItem } from '@/lib/types';

const JOB_TONE: Record<PrintJobDto['status'], 'neutral' | 'primary' | 'success' | 'danger'> = {
  PENDING: 'neutral',
  DISPATCHED: 'primary',
  PRINTING: 'primary',
  COMPLETED: 'success',
  FAILED: 'danger',
  CANCELLED: 'neutral',
};

/** The exact 300 DPI artwork the printer will receive (same engine as the print jobs). */
function RenderPreview({ item, onClose }: { item: PrintQueueItem; onClose: () => void }) {
  const t = useTranslations();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{t('print.preview')}</DialogTitle>
          <DialogDescription>
            {item.cardSerialNo} · {item.person.fullName}
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="front">
          <TabsList>
            <TabsTrigger value="front">{t('cards.front')}</TabsTrigger>
            <TabsTrigger value="back">{t('cards.back')}</TabsTrigger>
          </TabsList>
          {(['front', 'back'] as const).map((side) => (
            <TabsContent key={side} value={side}>
              <AuthImage
                path={`/print/render/${item.id}/${side}`}
                alt={`${item.cardSerialNo} ${side}`}
                className="mx-auto max-h-[60dvh] w-full max-w-xl rounded-xl border bg-white object-contain shadow-sm"
              />
            </TabsContent>
          ))}
        </Tabs>
        <p className="text-xs text-muted-foreground">{t('print.previewHint')}</p>
      </DialogContent>
    </Dialog>
  );
}

function JobsTable() {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const enumLabel = useEnumLabel();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['print-jobs'],
    queryFn: () => api.get<Paginated<PrintJobDto>>('/print/jobs?pageSize=15'),
    refetchInterval: 10_000,
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['print-jobs'] });
    void queryClient.invalidateQueries({ queryKey: ['print-queue'] });
  };
  const cancel = useMutation({
    mutationFn: (id: string) => api.post(`/print/jobs/${id}/cancel`),
    onSuccess: refresh,
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
  });
  const retry = useMutation({
    mutationFn: (id: string) => api.post(`/print/jobs/${id}/retry`),
    onSuccess: () => {
      refresh();
      toast.success(t('print.retried'));
    },
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
  });

  return (
    <Card className="mt-6">
      <div className="border-b px-4 py-3">
        <h2 className="text-base font-semibold">{t('print.jobs')}</h2>
      </div>
      {query.isPending && <LoadingBlock />}
      {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
      {query.data && query.data.items.length === 0 && <EmptyState title={t('print.noJobs')} />}
      {query.data && query.data.items.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('cards.serialNo')}</TableHead>
              <TableHead>{t('persons.fields.fullName')}</TableHead>
              <TableHead>{t('print.agents.title')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead>{t('common.date')}</TableHead>
              <TableHead className="w-px" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {query.data.items.map((j) => (
              <TableRow key={j.id}>
                <TableCell className="font-mono text-xs">
                  <Link href={`/cards/${j.card.id}`} className="hover:underline">
                    {j.card.cardSerialNo}
                  </Link>
                </TableCell>
                <TableCell className="font-medium">{j.card.personName}</TableCell>
                <TableCell>{j.agent.name}</TableCell>
                <TableCell>
                  <div className="grid gap-0.5">
                    <Badge tone={JOB_TONE[j.status]} className="w-fit">
                      {enumLabel('printJobStatus', j.status)}
                      {j.retryCount > 0 && j.status !== 'COMPLETED' ? ` · ${j.retryCount}` : ''}
                    </Badge>
                    {j.errorMessage && (
                      <span
                        className="max-w-64 truncate text-xs text-muted-foreground"
                        title={j.errorMessage}
                      >
                        {j.errorMessage}
                      </span>
                    )}
                  </div>
                </TableCell>
                <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                  {formatDateTime(j.createdAt, locale)}
                </TableCell>
                <TableCell>
                  {can('print:execute') && (
                    <div className="flex justify-end gap-1">
                      {(j.status === 'PENDING' || j.status === 'DISPATCHED') && (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => cancel.mutate(j.id)}
                          aria-label={t('print.cancel')}
                          disabled={cancel.isPending}
                        >
                          <Ban />
                        </Button>
                      )}
                      {j.status === 'FAILED' && (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => retry.mutate(j.id)}
                          aria-label={t('print.retry')}
                          disabled={retry.isPending}
                        >
                          <RotateCcw />
                        </Button>
                      )}
                    </div>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

function PrintView() {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const [department, setDepartment] = useState('');
  const [template, setTemplate] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [agentId, setAgentId] = useState('');
  const [duplex, setDuplex] = useState(true);
  const [applyUv, setApplyUv] = useState(false);
  const [encodeRfid, setEncodeRfid] = useState(false);
  const [priority, setPriority] = useState('5');
  const [previewing, setPreviewing] = useState<PrintQueueItem | null>(null);

  const query = useQuery({
    queryKey: ['print-queue'],
    queryFn: () => api.get<PrintQueueItem[]>('/print/queue'),
    refetchInterval: 15_000,
  });
  const agents = useQuery({
    queryKey: ['print-agents'],
    queryFn: () => api.get<AgentDto[]>('/print/agents'),
    refetchInterval: 15_000,
  });

  const online = (agents.data ?? []).filter((a) => a.online);
  const agent = online.find((a) => a.id === agentId) ?? online[0];
  const caps = agent?.capabilities;

  const departments = useMemo(() => {
    const map = new Map<string, string>();
    query.data?.forEach((i) => map.set(i.person.department.id, i.person.department.name));
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [query.data]);
  const templates = useMemo(() => {
    const map = new Map<string, string>();
    query.data?.forEach((i) => map.set(i.template.id, i.template.name));
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [query.data]);

  const rows = (query.data ?? []).filter(
    (i) =>
      (!department || i.person.department.id === department) &&
      (!template || i.template.id === template),
  );
  // cards already handed to a job (QUEUED_PRINT) cannot be sent again
  const printable = rows.filter((r) => r.status === 'APPROVED');
  const allSelected = printable.length > 0 && printable.every((r) => selected.has(r.id));

  const toggleAll = (on: boolean) =>
    setSelected(on ? new Set(printable.map((r) => r.id)) : new Set());
  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const send = useMutation({
    mutationFn: () =>
      api.post<PrintJobDto[]>('/print/jobs', {
        cardIds: [...selected],
        agentId: agent!.id,
        priority: Number(priority),
        duplex: duplex && !!caps?.duplex,
        applyUv: applyUv && !!caps?.uvPanel,
        encodeRfid: encodeRfid && !!caps?.rfidEncoder,
      }),
    onSuccess: (jobs) => {
      toast.success(`${t('print.jobDispatched', { agent: agent!.name })} (${jobs.length})`);
      setSelected(new Set());
      void queryClient.invalidateQueries({ queryKey: ['print-queue'] });
      void queryClient.invalidateQueries({ queryKey: ['print-jobs'] });
    },
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
  });

  const canPrint = can('print:execute');
  const options = [
    ['duplex', duplex, setDuplex, caps?.duplex, t('print.duplex')],
    ['uv', applyUv, setApplyUv, caps?.uvPanel, t('print.applyUv')],
    ['rfid', encodeRfid, setEncodeRfid, caps?.rfidEncoder, t('print.encodeRfid')],
  ] as const;

  return (
    <>
      <PageHeader
        title={t('print.queueTitle')}
        description={t('print.onlyApproved')}
        actions={
          <>
            {can('print:view') && (
              <Button asChild variant="outline">
                <Link href="/print/agents">
                  <Settings2 /> {t('print.agents.title')}
                </Link>
              </Button>
            )}
            {canPrint && (
              <Button
                onClick={() => send.mutate()}
                loading={send.isPending}
                disabled={selected.size === 0 || !agent}
              >
                <Printer /> {t('print.printSelected', { count: selected.size })}
              </Button>
            )}
          </>
        }
      />

      {canPrint && agents.data && online.length === 0 && (
        <Alert tone="warning" className="mb-4">
          {t('print.noAgents')}
        </Alert>
      )}

      {canPrint && agent && (
        <Card className="mb-4">
          <div className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-[1.4fr_auto_auto_auto_0.7fr]">
            <Field label={t('print.selectAgent')} htmlFor="pa-agent">
              <NativeSelect
                id="pa-agent"
                value={agent.id}
                onChange={(e) => setAgentId(e.target.value)}
              >
                {online.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.printerModel ? ` · ${a.printerModel}` : ''}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            {options.map(([key, value, set, supported, label]) => (
              <div key={key} className="flex items-end gap-2 pb-2">
                <Checkbox
                  id={`pa-${key}`}
                  checked={value && !!supported}
                  disabled={!supported}
                  onCheckedChange={(v) => set(v === true)}
                />
                <Label
                  htmlFor={`pa-${key}`}
                  className={supported ? 'font-normal' : 'font-normal text-muted-foreground'}
                >
                  {label}
                </Label>
              </div>
            ))}
            <Field label={t('print.priority')} htmlFor="pa-priority">
              <NativeSelect
                id="pa-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              >
                <option value="8">{t('print.priorityHigh')}</option>
                <option value="5">{t('print.priorityNormal')}</option>
                <option value="2">{t('print.priorityLow')}</option>
              </NativeSelect>
            </Field>
          </div>
        </Card>
      )}

      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <NativeSelect
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            className="w-56"
            aria-label={t('print.filterByDepartment')}
          >
            <option value="">{t('print.filterByDepartment')}</option>
            {departments.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            className="w-56"
            aria-label={t('print.filterByTemplate')}
          >
            <option value="">{t('print.filterByTemplate')}</option>
            {templates.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </NativeSelect>
        </div>

        {query.isPending && <LoadingBlock />}
        {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
        {query.data && rows.length === 0 && <EmptyState title={t('print.emptyQueue')} />}
        {rows.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    checked={allSelected}
                    onCheckedChange={(v) => toggleAll(v === true)}
                    aria-label={t('common.selectAll')}
                    disabled={!canPrint}
                  />
                </TableHead>
                <TableHead>{t('cards.serialNo')}</TableHead>
                <TableHead>{t('persons.fields.fullName')}</TableHead>
                <TableHead>{t('persons.fields.department')}</TableHead>
                <TableHead>{t('cards.selectTemplate')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead>{t('common.date')}</TableHead>
                <TableHead className="w-px" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id} data-state={selected.has(r.id) ? 'selected' : undefined}>
                  <TableCell>
                    <Checkbox
                      checked={selected.has(r.id)}
                      onCheckedChange={(v) => toggle(r.id, v === true)}
                      aria-label={r.cardSerialNo}
                      disabled={!canPrint || r.status !== 'APPROVED'}
                    />
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    <Link href={`/cards/${r.id}`} className="hover:underline">
                      {r.cardSerialNo}
                    </Link>
                  </TableCell>
                  <TableCell className="font-medium">{r.person.fullName}</TableCell>
                  <TableCell>{r.person.department.name}</TableCell>
                  <TableCell>{r.template.name}</TableCell>
                  <TableCell>
                    <CardStatusBadge status={r.status} />
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                    {r.approvedAt ? formatDateTime(r.approvedAt, locale) : '—'}
                  </TableCell>
                  <TableCell>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      onClick={() => setPreviewing(r)}
                      aria-label={t('print.preview')}
                    >
                      <Eye />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <JobsTable />
      {previewing && <RenderPreview item={previewing} onClose={() => setPreviewing(null)} />}
    </>
  );
}

export default function PrintPage() {
  return (
    <RequirePermission any={['print:view']}>
      <PrintView />
    </RequirePermission>
  );
}
