'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Lock, Pencil, Plus, Trash2, Users } from 'lucide-react';
import { PERMISSION_VALUES, groupPermissionsByResource, type Permission } from '@670pass/shared';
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
import { Checkbox, Field, Input, Label, Textarea } from '@/components/ui/form-controls';
import { ConfirmDialog, ErrorState, LoadingBlock, PageHeader } from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import type { RoleDto } from '@/lib/types';

const GROUPS = groupPermissionsByResource();

function PermissionMatrix({
  value,
  onChange,
  disabled,
  grantable,
}: {
  value: Set<Permission>;
  onChange?: (next: Set<Permission>) => void;
  disabled?: boolean;
  grantable?: ReadonlySet<Permission>;
}) {
  const t = useTranslations('roles');
  const toggle = (p: Permission, on: boolean) => {
    if (!onChange) return;
    const next = new Set(value);
    if (on) next.add(p);
    else next.delete(p);
    onChange(next);
  };
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {Object.entries(GROUPS).map(([resource, perms]) => (
        <fieldset key={resource} className="grid content-start gap-1.5 rounded-lg border p-3">
          <legend className="px-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {t(`permissionGroups.${resource as 'user'}`)}
          </legend>
          {perms.map((p) => {
            const action = p.split(':')[1] as 'read';
            const locked = disabled || (grantable ? !grantable.has(p) : false);
            return (
              <div key={p} className="flex items-center gap-2">
                <Checkbox
                  id={`perm-${p}`}
                  checked={value.has(p)}
                  disabled={locked}
                  onCheckedChange={(v) => toggle(p, v === true)}
                />
                <Label htmlFor={`perm-${p}`} className="text-sm font-normal">
                  {t(`permissionActions.${action}`)}
                </Label>
              </div>
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}

function RoleDialog({ role, onClose }: { role: RoleDto | null; onClose: () => void }) {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const editing = !!role;
  const readOnly = !!role?.isSystem;
  const [name, setName] = useState(role?.name ?? '');
  const [displayName, setDisplayName] = useState(role?.displayName ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [perms, setPerms] = useState<Set<Permission>>(new Set(role?.permissions ?? []));
  const [error, setError] = useState<string | null>(null);
  // you can only grant what you hold yourself (the API enforces it too)
  const grantable = useMemo(() => new Set<Permission>(user?.permissions ?? []), [user]);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        displayName: displayName.trim(),
        description: description.trim() || null,
        permissions: [...perms],
      };
      return editing
        ? api.patch(`/roles/${role!.id}`, body)
        : api.post('/roles', { ...body, name: name.trim().toUpperCase() });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['roles'] });
      toast.success(t('common.saved'));
      onClose();
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="xl">
        <DialogHeader>
          <DialogTitle>{role ? role.displayName : t('roles.add')}</DialogTitle>
          <DialogDescription>
            {readOnly ? t('roles.systemReadOnly') : t('roles.permissionsHint')}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          {!editing && (
            <Field label={t('roles.code')} htmlFor="r-code" hint="KIOSK_OPERATOR" required>
              <Input
                id="r-code"
                value={name}
                onChange={(e) => setName(e.target.value.toUpperCase())}
                className="font-mono"
              />
            </Field>
          )}
          <Field label={t('common.name')} htmlFor="r-name" required>
            <Input
              id="r-name"
              value={displayName}
              disabled={readOnly}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </Field>
          <Field label={t('common.description')} htmlFor="r-desc" className="sm:col-span-2">
            <Textarea
              id="r-desc"
              rows={2}
              value={description}
              disabled={readOnly}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
        </div>
        <PermissionMatrix
          value={perms}
          onChange={setPerms}
          disabled={readOnly}
          grantable={readOnly ? undefined : grantable}
        />
        {error && <Alert tone="danger">{error}</Alert>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {readOnly ? t('common.close') : t('common.cancel')}
          </Button>
          {!readOnly && (
            <Button
              onClick={() => save.mutate()}
              loading={save.isPending}
              disabled={!displayName.trim() || (!editing && !name.trim()) || perms.size === 0}
            >
              {t('common.save')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RolesView() {
  const t = useTranslations();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const manage = can('role:manage');
  const [editing, setEditing] = useState<RoleDto | null | 'new'>(null);
  const [deleting, setDeleting] = useState<RoleDto | null>(null);

  const query = useQuery({ queryKey: ['roles'], queryFn: () => api.get<RoleDto[]>('/roles') });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/roles/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['roles'] });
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
        title={t('roles.title')}
        description={t('roles.subtitle')}
        actions={
          manage && (
            <Button onClick={() => setEditing('new')}>
              <Plus /> {t('roles.add')}
            </Button>
          )
        }
      />
      {query.isPending && <LoadingBlock />}
      {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {query.data?.map((r) => (
          <Card key={r.id}>
            <CardContent className="grid gap-3 p-5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="flex items-center gap-2 font-semibold">
                    {r.isSystem && (
                      <Lock
                        className="size-3.5 text-muted-foreground"
                        aria-label={t('roles.system')}
                      />
                    )}
                    <span className="truncate">{r.displayName}</span>
                  </h3>
                  <p className="font-mono text-xs text-muted-foreground">{r.name}</p>
                </div>
                <Badge tone={r.isSystem ? 'neutral' : 'primary'}>
                  {r.isSystem ? t('roles.system') : t('roles.custom')}
                </Badge>
              </div>
              <p className="min-h-10 text-sm text-muted-foreground">
                {r.description ??
                  (r.isSystem && t.has(`roles.descriptions.${r.name}` as never)
                    ? t(`roles.descriptions.${r.name}` as never)
                    : '')}
              </p>
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span className="flex items-center gap-1">
                  <Users className="size-3.5" /> {r.userCount}
                </span>
                <span>
                  {t('roles.permissionCount', {
                    count: r.permissions.length,
                    total: PERMISSION_VALUES.length,
                  })}
                </span>
              </div>
              <div className="flex gap-1.5">
                <Button size="sm" variant="outline" onClick={() => setEditing(r)}>
                  <Pencil /> {manage && !r.isSystem ? t('common.edit') : t('common.view')}
                </Button>
                {manage && !r.isSystem && (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="text-destructive"
                    onClick={() => setDeleting(r)}
                    aria-label={t('common.delete')}
                  >
                    <Trash2 />
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
      {editing && (
        <RoleDialog role={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      )}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t('common.confirmDelete')}
        description={deleting?.displayName}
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

export default function RolesPage() {
  return (
    <RequirePermission any={['role:read']}>
      <RolesView />
    </RequirePermission>
  );
}
