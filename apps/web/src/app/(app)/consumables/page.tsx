'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowDownToLine, PackagePlus, Pencil, SlidersHorizontal } from 'lucide-react';
import { formatCurrency, formatDateTime, formatNumber, type Locale } from '@670pass/i18n';
import { CONSUMABLE_TYPE_VALUES } from '@670pass/shared';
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
import { Field, Input, NativeSelect, Textarea } from '@/components/ui/form-controls';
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
  EmptyState,
  ErrorState,
  LoadingBlock,
  PageHeader,
  Pagination,
  useEnumLabel,
} from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import type { ConsumableDto, LedgerEntry, Paginated } from '@/lib/types';

function useRefresh() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['consumables'] });
    void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };
}

function ItemDialog({
  open,
  onOpenChange,
  item,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  item?: ConsumableDto | null;
}) {
  const t = useTranslations();
  const enumLabel = useEnumLabel();
  const refresh = useRefresh();
  const editing = !!item;
  const [form, setForm] = useState(() => ({
    type: item?.type ?? CONSUMABLE_TYPE_VALUES[0],
    name: item?.name ?? '',
    sku: item?.sku ?? '',
    quantity: item?.quantity ?? 0,
    lowStockThreshold: item?.lowStockThreshold ?? 0,
    consumptionPerCard: item?.consumptionPerCard ?? 0,
    unitCostUsd: item?.unitCostUsd ?? ('' as number | ''),
    isActive: item?.isActive ?? true,
  }));
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const save = useMutation({
    mutationFn: () => {
      const cost = form.unitCostUsd === '' ? null : Number(form.unitCostUsd);
      if (editing) {
        return api.patch(`/consumables/${item!.id}`, {
          name: form.name.trim(),
          sku: form.sku.trim() || null,
          lowStockThreshold: Number(form.lowStockThreshold),
          consumptionPerCard: Number(form.consumptionPerCard),
          unitCostUsd: cost,
          isActive: form.isActive,
        });
      }
      return api.post('/consumables', {
        type: form.type,
        name: form.name.trim(),
        sku: form.sku.trim() || null,
        quantity: Number(form.quantity),
        lowStockThreshold: Number(form.lowStockThreshold),
        consumptionPerCard: Number(form.consumptionPerCard),
        unitCostUsd: cost,
      });
    },
    onSuccess: () => {
      refresh();
      toast.success(t('common.saved'));
      onOpenChange(false);
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{editing ? t('common.edit') : t('consumables.add')}</DialogTitle>
          <DialogDescription>{t('consumables.title')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('consumables.type')} htmlFor="ci-type">
            <NativeSelect
              id="ci-type"
              value={form.type}
              disabled={editing}
              onChange={(e) => set('type', e.target.value as typeof form.type)}
            >
              {CONSUMABLE_TYPE_VALUES.map((v) => (
                <option key={v} value={v}>
                  {enumLabel('consumableType', v)}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label={t('consumables.item')} htmlFor="ci-name" required>
            <Input id="ci-name" value={form.name} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label="SKU" htmlFor="ci-sku">
            <Input id="ci-sku" value={form.sku} onChange={(e) => set('sku', e.target.value)} />
          </Field>
          {!editing && (
            <Field label={t('consumables.quantity')} htmlFor="ci-qty">
              <Input
                id="ci-qty"
                type="number"
                min={0}
                value={form.quantity}
                onChange={(e) => set('quantity', Number(e.target.value))}
              />
            </Field>
          )}
          <Field label={t('consumables.threshold')} htmlFor="ci-th">
            <Input
              id="ci-th"
              type="number"
              min={0}
              value={form.lowStockThreshold}
              onChange={(e) => set('lowStockThreshold', Number(e.target.value))}
            />
          </Field>
          <Field
            label={t('consumables.perCard')}
            htmlFor="ci-pc"
            hint={t('consumables.perCardHint')}
          >
            <Input
              id="ci-pc"
              type="number"
              min={0}
              value={form.consumptionPerCard}
              onChange={(e) => set('consumptionPerCard', Number(e.target.value))}
            />
          </Field>
          <Field label={t('consumables.unitCost')} htmlFor="ci-cost">
            <Input
              id="ci-cost"
              type="number"
              min={0}
              step="0.01"
              value={form.unitCostUsd}
              onChange={(e) =>
                set('unitCostUsd', e.target.value === '' ? '' : Number(e.target.value))
              }
            />
          </Field>
          {editing && (
            <Field label={t('common.status')} htmlFor="ci-active">
              <NativeSelect
                id="ci-active"
                value={form.isActive ? '1' : '0'}
                onChange={(e) => set('isActive', e.target.value === '1')}
              >
                <option value="1">{t('designer.active')}</option>
                <option value="0">{t('designer.inactive')}</option>
              </NativeSelect>
            </Field>
          )}
        </div>
        {error && <Alert tone="danger">{error}</Alert>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            onClick={() => save.mutate()}
            loading={save.isPending}
            disabled={!form.name.trim()}
          >
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StockDialog({
  item,
  mode,
  onClose,
}: {
  item: ConsumableDto;
  mode: 'in' | 'adjust';
  onClose: () => void;
}) {
  const t = useTranslations();
  const refresh = useRefresh();
  const [qty, setQty] = useState<number | ''>('');
  const [reason, setReason] = useState<'ADJUSTMENT' | 'WASTE'>('ADJUSTMENT');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () =>
      mode === 'in'
        ? api.post(`/consumables/${item.id}/stock-in`, {
            quantity: Number(qty),
            note: note.trim() || undefined,
          })
        : api.post(`/consumables/${item.id}/adjust`, {
            delta: Number(qty),
            reason,
            note: note.trim(),
          }),
    onSuccess: () => {
      refresh();
      toast.success(t('common.saved'));
      onClose();
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });
  const valid =
    qty !== '' &&
    Number.isInteger(Number(qty)) &&
    Number(qty) !== 0 &&
    (mode === 'in' ? Number(qty) > 0 : note.trim().length >= 3);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>
            {mode === 'in' ? t('consumables.stockIn') : t('consumables.adjust')}
          </DialogTitle>
          <DialogDescription>
            {item.name} · {t('consumables.balance')}: {item.quantity}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Field
            label={mode === 'in' ? t('consumables.quantity') : t('consumables.change')}
            htmlFor="sd-qty"
            hint={mode === 'adjust' ? t('consumables.changeHint') : undefined}
          >
            <Input
              id="sd-qty"
              type="number"
              step={1}
              value={qty}
              onChange={(e) => setQty(e.target.value === '' ? '' : Number(e.target.value))}
              autoFocus
            />
          </Field>
          {mode === 'adjust' && (
            <Field label={t('common.reason')} htmlFor="sd-reason">
              <NativeSelect
                id="sd-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value as typeof reason)}
              >
                <option value="ADJUSTMENT">{t('enums.consumableLedgerReason.ADJUSTMENT')}</option>
                <option value="WASTE">{t('enums.consumableLedgerReason.WASTE')}</option>
              </NativeSelect>
            </Field>
          )}
          <Field label={t('common.notes')} htmlFor="sd-note" required={mode === 'adjust'}>
            <Textarea
              id="sd-note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          {error && <Alert tone="danger">{error}</Alert>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!valid}>
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Ledger() {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ['consumables', 'ledger', page],
    queryFn: () => api.get<Paginated<LedgerEntry>>(`/consumables/ledger?page=${page}&pageSize=25`),
    placeholderData: keepPreviousData,
  });
  if (query.isPending) return <LoadingBlock />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (query.data.items.length === 0) return <EmptyState title={t('common.noData')} />;
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('common.date')}</TableHead>
            <TableHead>{t('consumables.item')}</TableHead>
            <TableHead>{t('consumables.change')}</TableHead>
            <TableHead>{t('consumables.balance')}</TableHead>
            <TableHead>{t('common.reason')}</TableHead>
            <TableHead>{t('common.notes')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {query.data.items.map((e) => (
            <TableRow key={e.id}>
              <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                {formatDateTime(e.createdAt, locale)}
              </TableCell>
              <TableCell className="font-medium">{e.item}</TableCell>
              <TableCell
                className={
                  e.delta < 0 ? 'text-destructive tabular-nums' : 'text-success tabular-nums'
                }
              >
                {e.delta > 0 ? `+${e.delta}` : e.delta}
              </TableCell>
              <TableCell className="tabular-nums">{formatNumber(e.balanceAfter, locale)}</TableCell>
              <TableCell>
                <Badge tone="outline">
                  {t(`enums.consumableLedgerReason.${e.reason as 'STOCK_IN'}`)}
                </Badge>
              </TableCell>
              <TableCell className="text-xs text-muted-foreground">{e.note}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Pagination page={query.data.page} pageSize={25} total={query.data.total} onPage={setPage} />
    </>
  );
}

function ConsumablesView() {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const { can } = useAuth();
  const enumLabel = useEnumLabel();
  const [editing, setEditing] = useState<ConsumableDto | null | 'new'>(null);
  const [stock, setStock] = useState<{ item: ConsumableDto; mode: 'in' | 'adjust' } | null>(null);
  const manage = can('consumable:manage');

  const query = useQuery({
    queryKey: ['consumables', 'list'],
    queryFn: () => api.get<ConsumableDto[]>('/consumables?includeInactive=true'),
  });

  return (
    <>
      <PageHeader
        title={t('consumables.title')}
        actions={
          manage && (
            <Button onClick={() => setEditing('new')}>
              <PackagePlus /> {t('consumables.add')}
            </Button>
          )
        }
      />
      <Tabs defaultValue="stock">
        <TabsList>
          <TabsTrigger value="stock">{t('consumables.title')}</TabsTrigger>
          <TabsTrigger value="ledger">{t('consumables.ledger')}</TabsTrigger>
        </TabsList>
        <TabsContent value="stock">
          <Card>
            {query.isPending && <LoadingBlock />}
            {query.isError && (
              <ErrorState error={query.error} onRetry={() => void query.refetch()} />
            )}
            {query.data && query.data.length === 0 && <EmptyState title={t('common.noData')} />}
            {query.data && query.data.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('consumables.item')}</TableHead>
                    <TableHead>{t('consumables.type')}</TableHead>
                    <TableHead className="text-end">{t('consumables.quantity')}</TableHead>
                    <TableHead className="text-end">{t('consumables.threshold')}</TableHead>
                    <TableHead className="text-end">{t('consumables.perCard')}</TableHead>
                    <TableHead className="text-end">{t('consumables.unitCost')}</TableHead>
                    <TableHead className="w-px" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {query.data.map((c) => (
                    <TableRow key={c.id} className={c.isActive ? undefined : 'opacity-55'}>
                      <TableCell>
                        <span className="font-medium">{c.name}</span>
                        {c.sku && (
                          <span className="block font-mono text-xs text-muted-foreground">
                            {c.sku}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>{enumLabel('consumableType', c.type)}</TableCell>
                      <TableCell className="text-end">
                        <span className="inline-flex items-center gap-2">
                          {c.isLow && <Badge tone="warning">{t('consumables.lowStock')}</Badge>}
                          <span className="font-semibold tabular-nums">
                            {formatNumber(c.quantity, locale)}
                          </span>
                        </span>
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {c.lowStockThreshold || '—'}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {c.consumptionPerCard || '—'}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {c.unitCostUsd != null ? formatCurrency(c.unitCostUsd, locale) : '—'}
                      </TableCell>
                      <TableCell>
                        {manage && (
                          <div className="flex justify-end gap-1">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => setStock({ item: c, mode: 'in' })}
                            >
                              <ArrowDownToLine /> {t('consumables.stockIn')}
                            </Button>
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              onClick={() => setStock({ item: c, mode: 'adjust' })}
                              aria-label={t('consumables.adjust')}
                            >
                              <SlidersHorizontal />
                            </Button>
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              onClick={() => setEditing(c)}
                              aria-label={t('common.edit')}
                            >
                              <Pencil />
                            </Button>
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Card>
        </TabsContent>
        <TabsContent value="ledger">
          <Card>
            <Ledger />
          </Card>
        </TabsContent>
      </Tabs>

      {editing && (
        <ItemDialog
          open
          onOpenChange={(o) => !o && setEditing(null)}
          item={editing === 'new' ? null : editing}
        />
      )}
      {stock && <StockDialog item={stock.item} mode={stock.mode} onClose={() => setStock(null)} />}
    </>
  );
}

export default function ConsumablesPage() {
  return (
    <RequirePermission any={['consumable:read']}>
      <ConsumablesView />
    </RequirePermission>
  );
}
