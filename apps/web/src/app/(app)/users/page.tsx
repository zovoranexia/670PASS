'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  KeyRound,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  ShieldOff,
  UserCheck,
  UserX,
  Unlock,
} from 'lucide-react';
import { LANGUAGES, LOCALE_META, formatDateTime, type Locale } from '@670pass/i18n';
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Checkbox, Field, Input, Label, NativeSelect } from '@/components/ui/form-controls';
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
  useDebounced,
} from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { SecretDialog, type RevealedSecret } from '@/components/shared/secret-dialog';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import type { Paginated, RoleDto, UserAdminDto } from '@/lib/types';
import { qs } from '@/lib/utils';

const PAGE_SIZE = 25;

function useRoles() {
  const { can } = useAuth();
  return useQuery({
    queryKey: ['roles'],
    queryFn: () => api.get<RoleDto[]>('/roles'),
    enabled: can('role:read') || can('user:manage'),
    staleTime: 60_000,
  });
}

function UserDialog({
  user,
  onClose,
  onSecret,
}: {
  user: UserAdminDto | null;
  onClose: () => void;
  onSecret: (s: RevealedSecret[]) => void;
}) {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const roles = useRoles();
  const editing = !!user;
  const [username, setUsername] = useState(user?.username ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [fullName, setFullName] = useState(user?.fullName ?? '');
  const [language, setLanguage] = useState<string>(user?.language ?? 'en');
  const [roleIds, setRoleIds] = useState<string[]>(user?.roles.map((r) => r.id) ?? []);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation<unknown, Error, void>({
    mutationFn: () =>
      editing
        ? api.patch<UserAdminDto>(`/users/${user!.id}`, {
            email: email.trim(),
            fullName: fullName.trim(),
            language,
            roleIds,
          })
        : api.post<{ user: UserAdminDto; temporaryPassword?: string }>('/users', {
            username: username.trim(),
            email: email.trim(),
            fullName: fullName.trim(),
            language,
            roleIds,
          }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      toast.success(t('common.saved'));
      onClose();
      const created = res as { user?: UserAdminDto; temporaryPassword?: string };
      if (!editing && created.temporaryPassword && created.user) {
        onSecret([
          { label: t('auth.username'), value: created.user.username },
          { label: t('users.temporaryPassword'), value: created.temporaryPassword },
        ]);
      }
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });

  const toggle = (id: string, on: boolean) =>
    setRoleIds((cur) => (on ? [...cur, id] : cur.filter((x) => x !== id)));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{editing ? t('common.edit') : t('users.add')}</DialogTitle>
          <DialogDescription>
            {editing ? `@${user!.username}` : t('users.createHint')}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          {!editing && (
            <Field label={t('users.username')} htmlFor="u-username" required>
              <Input
                id="u-username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="off"
              />
            </Field>
          )}
          <Field label={t('users.fullName')} htmlFor="u-name" required>
            <Input id="u-name" value={fullName} onChange={(e) => setFullName(e.target.value)} />
          </Field>
          <Field label={t('users.email')} htmlFor="u-email" required>
            <Input
              id="u-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="off"
            />
          </Field>
          <Field label={t('users.language')} htmlFor="u-lang">
            <NativeSelect
              id="u-lang"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
            >
              {LANGUAGES.map((l) => (
                <option key={l} value={l}>
                  {LOCALE_META[l].native}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <fieldset className="grid gap-2 rounded-lg border p-3 sm:col-span-2">
            <legend className="px-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {t('users.roles')}
            </legend>
            {roles.isPending && <p className="text-sm text-muted-foreground">{t('app.loading')}</p>}
            <div className="grid gap-2 sm:grid-cols-2">
              {roles.data?.map((r) => (
                <div key={r.id} className="flex items-start gap-2">
                  <Checkbox
                    id={`ur-${r.id}`}
                    className="mt-0.5"
                    checked={roleIds.includes(r.id)}
                    onCheckedChange={(v) => toggle(r.id, v === true)}
                  />
                  <Label htmlFor={`ur-${r.id}`} className="grid gap-0.5 font-normal">
                    <span className="font-medium">{r.displayName}</span>
                    {r.description && (
                      <span className="text-xs text-muted-foreground">{r.description}</span>
                    )}
                  </Label>
                </div>
              ))}
            </div>
          </fieldset>
        </div>
        {error && <Alert tone="danger">{error}</Alert>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            onClick={() => save.mutate()}
            loading={save.isPending}
            disabled={
              !fullName.trim() ||
              !email.trim() ||
              roleIds.length === 0 ||
              (!editing && !username.trim())
            }
          >
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function UsersView() {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const { can, user: me } = useAuth();
  const queryClient = useQueryClient();
  const roles = useRoles();
  const manage = can('user:manage');
  const [text, setText] = useState('');
  const [page, setPage] = useState(1);
  const [roleId, setRoleId] = useState('');
  const [active, setActive] = useState('');
  const [editing, setEditing] = useState<UserAdminDto | null | 'new'>(null);
  const [secret, setSecret] = useState<{ title: string; secrets: RevealedSecret[] } | null>(null);
  const search = useDebounced(text.trim());

  const query = useQuery({
    queryKey: ['users', { search, page, roleId, active }],
    queryFn: () =>
      api.get<Paginated<UserAdminDto>>(
        `/users${qs({ search, page, pageSize: PAGE_SIZE, roleId, active })}`,
      ),
    placeholderData: keepPreviousData,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['users'] });
  const act = useMutation({
    mutationFn: async ({
      user,
      action,
    }: {
      user: UserAdminDto;
      action: 'reset-password' | 'reset-mfa' | 'unlock' | 'toggle';
    }) => {
      if (action === 'toggle') return api.patch(`/users/${user.id}`, { isActive: !user.isActive });
      if (action === 'reset-password') {
        const res = await api.post<{ temporaryPassword: string }>(
          `/users/${user.id}/reset-password`,
        );
        setSecret({
          title: t('users.resetPassword'),
          secrets: [
            { label: t('auth.username'), value: user.username },
            { label: t('users.temporaryPassword'), value: res.temporaryPassword },
          ],
        });
        return res;
      }
      return api.post(`/users/${user.id}/${action}`);
    },
    onSuccess: () => {
      void invalidate();
      toast.success(t('common.saved'));
    },
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
  });

  return (
    <>
      <PageHeader
        title={t('users.title')}
        actions={
          manage && (
            <Button onClick={() => setEditing('new')}>
              <Plus /> {t('users.add')}
            </Button>
          )
        }
      />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <div className="relative min-w-52 flex-1">
            <Search className="pointer-events-none absolute start-3 top-2.5 size-4 text-muted-foreground" />
            <Input
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setPage(1);
              }}
              placeholder={t('common.searchPlaceholder')}
              className="ps-9"
              aria-label={t('common.search')}
            />
          </div>
          <NativeSelect
            value={roleId}
            onChange={(e) => {
              setRoleId(e.target.value);
              setPage(1);
            }}
            className="w-52"
            aria-label={t('users.roles')}
          >
            <option value="">
              {t('users.roles')}: {t('common.all')}
            </option>
            {roles.data?.map((r) => (
              <option key={r.id} value={r.id}>
                {r.displayName}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            value={active}
            onChange={(e) => {
              setActive(e.target.value);
              setPage(1);
            }}
            className="w-40"
            aria-label={t('common.status')}
          >
            <option value="">
              {t('common.status')}: {t('common.all')}
            </option>
            <option value="true">{t('designer.active')}</option>
            <option value="false">{t('designer.inactive')}</option>
          </NativeSelect>
        </div>
        {query.isPending && <LoadingBlock />}
        {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
        {query.data && query.data.items.length === 0 && <EmptyState title={t('common.noData')} />}
        {query.data && query.data.items.length > 0 && (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('users.fullName')}</TableHead>
                  <TableHead>{t('users.roles')}</TableHead>
                  <TableHead>{t('users.mfa')}</TableHead>
                  <TableHead>{t('users.lastLogin')}</TableHead>
                  <TableHead>{t('common.status')}</TableHead>
                  <TableHead className="w-px" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {query.data.items.map((u) => (
                  <TableRow key={u.id} className={u.isActive ? undefined : 'opacity-60'}>
                    <TableCell>
                      <span className="block font-medium">{u.fullName}</span>
                      <span className="block text-xs text-muted-foreground">
                        @{u.username} · {u.email}
                      </span>
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-wrap gap-1">
                        {u.roles.map((r) => (
                          <Badge key={r.id} tone="primary">
                            {r.displayName}
                          </Badge>
                        ))}
                      </span>
                    </TableCell>
                    <TableCell>
                      {u.mfaEnabled ? (
                        <Badge tone="success">{t('profile.on')}</Badge>
                      ) : (
                        <Badge tone="neutral">{t('profile.off')}</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                      {u.lastLoginAt ? formatDateTime(u.lastLoginAt, locale) : '—'}
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-wrap gap-1">
                        <Badge tone={u.isActive ? 'success' : 'neutral'}>
                          {u.isActive ? t('designer.active') : t('designer.inactive')}
                        </Badge>
                        {u.mustChangePassword && (
                          <Badge tone="warning">{t('users.mustChange')}</Badge>
                        )}
                      </span>
                    </TableCell>
                    <TableCell>
                      {manage && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button size="icon-sm" variant="ghost" aria-label={t('common.actions')}>
                              <MoreHorizontal />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-56">
                            <DropdownMenuItem onSelect={() => setEditing(u)}>
                              <Pencil /> {t('common.edit')}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() => act.mutate({ user: u, action: 'reset-password' })}
                            >
                              <KeyRound /> {t('users.resetPassword')}
                            </DropdownMenuItem>
                            {u.mfaEnabled && (
                              <DropdownMenuItem
                                onSelect={() => act.mutate({ user: u, action: 'reset-mfa' })}
                              >
                                <ShieldOff /> {t('users.resetMfa')}
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem
                              onSelect={() => act.mutate({ user: u, action: 'unlock' })}
                            >
                              <Unlock /> {t('users.unlock')}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              destructive={u.isActive}
                              disabled={u.id === me?.id}
                              onSelect={() => act.mutate({ user: u, action: 'toggle' })}
                            >
                              {u.isActive ? <UserX /> : <UserCheck />}{' '}
                              {u.isActive ? t('users.deactivate') : t('users.activate')}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pagination
              page={query.data.page}
              pageSize={PAGE_SIZE}
              total={query.data.total}
              onPage={setPage}
            />
          </>
        )}
      </Card>
      {editing && (
        <UserDialog
          user={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSecret={(secrets) => setSecret({ title: t('users.add'), secrets })}
        />
      )}
      {secret && (
        <SecretDialog
          title={secret.title}
          description={t('users.temporaryPasswordHint')}
          secrets={secret.secrets}
          onClose={() => setSecret(null)}
        />
      )}
    </>
  );
}

export default function UsersPage() {
  return (
    <RequirePermission any={['user:read']}>
      <UsersView />
    </RequirePermission>
  );
}
