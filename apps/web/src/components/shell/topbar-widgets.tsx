'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { Bell, CheckCheck, KeyRound, LogOut, Monitor, Moon, Sun, UserRound } from 'lucide-react';
import { LANGUAGES, LOCALE_META, formatDateTime, type Locale } from '@670pass/i18n';
import { LOCALE_COOKIE_NAME } from '@670pass/shared';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tip } from '@/components/ui/tooltip';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useTheme, type Theme } from '@/lib/theme';
import type { NotificationDto, Paginated } from '@/lib/types';
import { cn, initials } from '@/lib/utils';

/** EN | TET | PT | ID — persisted in the user's profile (when signed in) and in the NEXT_LOCALE cookie. */
export function LanguageSwitcher({ className }: { className?: string }) {
  const locale = useLocale() as Locale;
  const router = useRouter();
  const { status } = useAuth();
  const t = useTranslations('common');

  const change = async (next: Locale) => {
    if (next === locale) return;
    document.cookie = `${LOCALE_COOKIE_NAME}=${next}; Path=/; Max-Age=31536000; SameSite=Lax`;
    if (status === 'authenticated') {
      try {
        await api.patch('/auth/profile', { language: next });
      } catch {
        /* the cookie still switches the UI; the profile syncs on the next change */
      }
    }
    router.refresh();
  };

  return (
    <div
      role="group"
      aria-label={t('language')}
      className={cn(
        'inline-flex items-center rounded-lg border bg-card p-0.5 text-xs font-semibold',
        className,
      )}
    >
      {LANGUAGES.map((code) => (
        <Tip key={code} label={LOCALE_META[code].native}>
          <button
            type="button"
            onClick={() => void change(code)}
            aria-pressed={code === locale}
            lang={LOCALE_META[code].htmlLang}
            className={cn(
              'rounded-md px-2 py-1 transition-colors',
              code === locale
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            {LOCALE_META[code].short}
          </button>
        </Tip>
      ))}
    </div>
  );
}

export function ThemeToggle() {
  const { theme, resolved, setTheme } = useTheme();
  const t = useTranslations('common');
  const Icon = resolved === 'dark' ? Moon : Sun;
  return (
    <DropdownMenu>
      <Tip label={t('theme')}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={t('theme')}>
            <Icon />
          </Button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as Theme)}>
          <DropdownMenuRadioItem value="light">
            <Sun /> {t('themeLight')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">
            <Moon /> {t('themeDark')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system">
            <Monitor /> {t('themeSystem')}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type NotificationPage = Paginated<NotificationDto> & { unread: number };

export function NotificationBell() {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);

  const query = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api.get<NotificationPage>('/notifications?pageSize=15'),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['notifications'] });
  const readAll = useMutation({
    mutationFn: () => api.post('/notifications/read-all'),
    onSuccess: invalidate,
  });
  const readOne = useMutation({
    mutationFn: (id: string) => api.post(`/notifications/${id}/read`),
    onSuccess: invalidate,
  });

  const unread = query.data?.unread ?? 0;
  const translate = (key: string, params: NotificationDto['params']) => {
    const clean = Object.fromEntries(Object.entries(params ?? {}).map(([k, v]) => [k, v ?? '']));
    return t.has(key as never) ? t(key as never, clean as never) : key;
  };

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <Tip label={t('notifications.title')}>
        <PopoverPrimitive.Trigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="relative"
            aria-label={t('notifications.title')}
          >
            <Bell />
            {unread > 0 && (
              <span className="absolute end-1 top-1 flex min-w-4 items-center justify-center rounded-full bg-brand-accent px-1 text-[10px] leading-4 font-bold text-white">
                {unread > 99 ? '99+' : unread}
              </span>
            )}
          </Button>
        </PopoverPrimitive.Trigger>
      </Tip>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="end"
          sideOffset={8}
          className="z-50 w-[min(24rem,calc(100vw-1.5rem))] rounded-xl border bg-popover text-popover-foreground shadow-xl data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <div className="flex items-center justify-between border-b px-4 py-3">
            <p className="text-sm font-semibold">{t('notifications.title')}</p>
            <Button
              variant="ghost"
              size="sm"
              disabled={unread === 0 || readAll.isPending}
              onClick={() => readAll.mutate()}
            >
              <CheckCheck /> {t('notifications.markAllRead')}
            </Button>
          </div>
          <ul className="max-h-96 overflow-y-auto">
            {query.data?.items.length === 0 && (
              <li className="px-4 py-10 text-center text-sm text-muted-foreground">
                {t('notifications.empty')}
              </li>
            )}
            {query.data?.items.map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => !n.read && readOne.mutate(n.id)}
                  className={cn(
                    'flex w-full gap-3 border-b px-4 py-3 text-start last:border-0 hover:bg-accent/60',
                    !n.read && 'bg-primary/5',
                  )}
                >
                  <span
                    className={cn(
                      'mt-1.5 size-2 shrink-0 rounded-full',
                      n.read ? 'bg-transparent' : 'bg-brand-accent',
                    )}
                    aria-hidden
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">
                      {translate(n.titleKey, n.params)}
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {translate(n.bodyKey, n.params)}
                    </span>
                    <span className="mt-1 block text-[11px] text-muted-foreground/80">
                      {formatDateTime(n.createdAt, locale)}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export function UserMenu() {
  const { user, logout } = useAuth();
  const t = useTranslations();
  if (!user) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex items-center gap-2 rounded-lg p-1 pe-2 hover:bg-accent"
          aria-label={user.fullName}
        >
          <span className="flex size-8 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
            {initials(user.fullName)}
          </span>
          <span className="hidden text-start leading-tight md:block">
            <span className="block max-w-36 truncate text-sm font-medium">{user.fullName}</span>
            <span className="block max-w-36 truncate text-[11px] text-muted-foreground">
              {user.roles
                .map((r) => (t.has(`roles.${r}` as never) ? t(`roles.${r}` as never) : r))
                .join(', ')}
            </span>
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>@{user.username}</DropdownMenuLabel>
        <DropdownMenuItem asChild>
          <Link href="/profile">
            <UserRound /> {t('nav.profile')}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/profile#security">
            <KeyRound /> {t('auth.changePassword')}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem destructive onSelect={() => void logout()}>
          <LogOut /> {t('nav.logout')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
