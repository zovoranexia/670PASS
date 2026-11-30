'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Building2, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { LANGUAGES, LOCALE_META } from '@670pass/i18n';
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
import { Field, Input, NativeSelect } from '@/components/ui/form-controls';
import {
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingBlock,
  PageHeader,
} from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import { useDepartmentLabel } from '@/lib/queries';
import type { DepartmentNode } from '@/lib/types';

function flatten(
  nodes: DepartmentNode[],
  depth = 0,
): Array<{ node: DepartmentNode; depth: number }> {
  return nodes.flatMap((n) => [{ node: n, depth }, ...flatten(n.children, depth + 1)]);
}
function descendantIds(node: DepartmentNode): Set<string> {
  const ids = new Set<string>([node.id]);
  for (const c of node.children) for (const id of descendantIds(c)) ids.add(id);
  return ids;
}

function DeptDialog({
  open,
  onOpenChange,
  dept,
  rows,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  dept: DepartmentNode | null;
  rows: Array<{ node: DepartmentNode; depth: number }>;
}) {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const editing = !!dept;
  const [code, setCode] = useState(dept?.code ?? '');
  const [name, setName] = useState(dept?.name ?? '');
  const [names, setNames] = useState<Record<string, string>>(dept?.names ?? {});
  const [parentId, setParentId] = useState(dept?.parentId ?? '');
  const [error, setError] = useState<string | null>(null);
  const blocked = useMemo(() => (dept ? descendantIds(dept) : new Set<string>()), [dept]);

  const save = useMutation({
    mutationFn: () => {
      const cleanNames = Object.fromEntries(
        Object.entries(names)
          .filter(([, v]) => v.trim())
          .map(([k, v]) => [k, v.trim()]),
      );
      const body = {
        code: code.trim(),
        name: name.trim(),
        names: cleanNames,
        parentId: parentId || null,
      };
      return editing ? api.patch(`/departments/${dept!.id}`, body) : api.post('/departments', body);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['departments'] });
      toast.success(t('common.saved'));
      onOpenChange(false);
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{editing ? t('common.edit') : t('departments.add')}</DialogTitle>
          <DialogDescription>{t('departments.title')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('departments.code')} htmlFor="dp-code" required>
            <Input
              id="dp-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="font-mono uppercase"
            />
          </Field>
          <Field label={t('common.name')} htmlFor="dp-name" required>
            <Input id="dp-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t('departments.parent')} htmlFor="dp-parent" className="sm:col-span-2">
            <NativeSelect
              id="dp-parent"
              value={parentId}
              onChange={(e) => setParentId(e.target.value)}
            >
              <option value="">—</option>
              {rows
                .filter(({ node }) => !blocked.has(node.id))
                .map(({ node, depth }) => (
                  <option key={node.id} value={node.id}>
                    {'— '.repeat(depth)}
                    {node.code} · {node.name}
                  </option>
                ))}
            </NativeSelect>
          </Field>
          <fieldset className="grid gap-3 rounded-lg border p-3 sm:col-span-2">
            <legend className="px-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {t('departments.localizedNames')}
            </legend>
            <div className="grid gap-3 sm:grid-cols-2">
              {LANGUAGES.map((l) => (
                <Field key={l} label={LOCALE_META[l].native} htmlFor={`dp-n-${l}`}>
                  <Input
                    id={`dp-n-${l}`}
                    lang={LOCALE_META[l].htmlLang}
                    value={names[l] ?? ''}
                    onChange={(e) => setNames((n) => ({ ...n, [l]: e.target.value }))}
                  />
                </Field>
              ))}
            </div>
          </fieldset>
        </div>
        {error && <Alert tone="danger">{error}</Alert>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            onClick={() => save.mutate()}
            loading={save.isPending}
            disabled={!code.trim() || !name.trim()}
          >
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DepartmentsView() {
  const t = useTranslations();
  const { can } = useAuth();
  const label = useDepartmentLabel();
  const queryClient = useQueryClient();
  const manage = can('department:manage');
  const [editing, setEditing] = useState<DepartmentNode | null | 'new'>(null);
  const [deleting, setDeleting] = useState<DepartmentNode | null>(null);

  const query = useQuery({
    queryKey: ['departments', 'tree'],
    queryFn: () => api.get<DepartmentNode[]>('/departments/tree'),
  });
  const rows = useMemo(() => flatten(query.data ?? []), [query.data]);

  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/departments/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['departments'] });
      setDeleting(null);
    },
    onError: (e) => {
      setDeleting(null);
      toast.error(errorMessage(e, t('common.error')));
    },
  });

  return (
    <>
      <PageHeader
        title={t('departments.title')}
        actions={
          manage && (
            <Button onClick={() => setEditing('new')}>
              <Plus /> {t('departments.add')}
            </Button>
          )
        }
      />
      <Card>
        {query.isPending && <LoadingBlock />}
        {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
        {query.data && rows.length === 0 && (
          <EmptyState
            icon={<Building2 className="size-10" strokeWidth={1.4} />}
            title={t('common.noData')}
          />
        )}
        <ul className="divide-y">
          {rows.map(({ node, depth }) => (
            <li
              key={node.id}
              className="flex items-center gap-3 px-4 py-2.5"
              style={{ paddingInlineStart: `${1 + depth * 1.5}rem` }}
            >
              {depth > 0 && (
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground rtl:rotate-180" />
              )}
              <Badge tone="outline" className="font-mono">
                {node.code}
              </Badge>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{label(node)}</span>
                {node.names && label(node) !== node.name && (
                  <span className="block truncate text-xs text-muted-foreground">{node.name}</span>
                )}
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {node.personCount ?? 0}
              </span>
              {manage && (
                <div className="flex gap-1">
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    onClick={() => setEditing(node)}
                    aria-label={t('common.edit')}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="text-destructive"
                    onClick={() => setDeleting(node)}
                    aria-label={t('common.delete')}
                  >
                    <Trash2 />
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>
      {editing && (
        <DeptDialog
          open
          onOpenChange={(o) => !o && setEditing(null)}
          dept={editing === 'new' ? null : editing}
          rows={rows}
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t('common.confirmDelete')}
        description={deleting?.name}
        destructive
        confirmLabel={t('common.delete')}
        pending={remove.isPending}
        onConfirm={() => {
          if (deleting) remove.mutate(deleting.id);
        }}
      />
    </>
  );
}

export default function DepartmentsPage() {
  return (
    <RequirePermission any={['department:read']}>
      <DepartmentsView />
    </RequirePermission>
  );
}
