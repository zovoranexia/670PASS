'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { Menu, WifiOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { BrandingDto } from '@/lib/types';
import { cn } from '@/lib/utils';
import { LiveUpdates } from '@/lib/live';
import { NAV } from './nav';
import { LanguageSwitcher, NotificationBell, ThemeToggle, UserMenu } from './topbar-widgets';

export function useBranding() {
  return useQuery({
    queryKey: ['branding'],
    queryFn: () => api.get<BrandingDto>('/branding'),
    staleTime: 5 * 60_000,
  });
}

export function BrandMark({ className, reversed }: { className?: string; reversed?: boolean }) {
  const { data } = useBranding();
  const t = useTranslations('app');
  if (data?.logoUrl)
    return (
      <img
        src={data.logoUrl}
        alt={data.orgName}
        className={cn('h-9 w-auto object-contain', className)}
      />
    );
  return (
    <img
      src={reversed ? '/brand/logo-reversed.svg' : '/brand/logo.svg'}
      alt={t('name')}
      className={cn('h-9 w-auto', className)}
    />
  );
}

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const t = useTranslations('nav');
  const { canAny } = useAuth();

  return (
    <nav aria-label="Main" className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
      {NAV.map((group, gi) => {
        const items = group.items.filter((item) => canAny(...item.permissions));
        if (items.length === 0) return null;
        return (
          <div key={gi}>
            {group.heading && (
              <p className="mb-1.5 px-3 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                {t(group.heading)}
              </p>
            )}
            <ul className="space-y-0.5">
              {items.map((item) => {
                const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                        active
                          ? 'bg-primary text-primary-foreground shadow-xs'
                          : 'text-foreground/75 hover:bg-accent hover:text-foreground',
                      )}
                    >
                      <item.icon className="size-4 shrink-0" />
                      <span className="truncate">{t(item.label)}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const t = useTranslations('app');
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-16 shrink-0 items-center border-b px-5">
        <Link href="/dashboard" onClick={onNavigate} aria-label={t('name')}>
          <BrandMark />
        </Link>
      </div>
      <NavLinks onNavigate={onNavigate} />
      <p className="border-t px-5 py-3 text-[11px] text-muted-foreground">{t('poweredBy')}</p>
    </div>
  );
}

function OfflineBanner() {
  const t = useTranslations('app');
  const [online, setOnline] = useState(true);
  // navigator.onLine is only a hint, but it is enough to warn staff that saves will fail
  useEffect(() => {
    setOnline(navigator.onLine);
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  if (online) return null;
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 bg-warning/15 px-4 py-1.5 text-xs font-medium text-warning"
    >
      <WifiOff className="size-3.5" /> {t('offline')}
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const [drawer, setDrawer] = useState(false);
  const t = useTranslations('common');

  return (
    <div className="flex min-h-dvh">
      <aside className="no-print sticky top-0 hidden h-dvh w-64 shrink-0 border-e bg-card lg:block">
        <SidebarContent />
      </aside>

      <DialogPrimitive.Root open={drawer} onOpenChange={setDrawer}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50 lg:hidden" />
          <DialogPrimitive.Content className="fixed inset-y-0 start-0 z-50 w-72 max-w-[85vw] border-e bg-card shadow-xl outline-none lg:hidden">
            <DialogPrimitive.Title className="sr-only">Menu</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">
              Navigation
            </DialogPrimitive.Description>
            <SidebarContent onNavigate={() => setDrawer(false)} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      <div className="flex min-w-0 flex-1 flex-col">
        <LiveUpdates />
        <OfflineBanner />
        <header className="no-print sticky top-0 z-30 flex h-16 items-center gap-2 border-b bg-card/90 px-3 backdrop-blur sm:px-5">
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden"
            onClick={() => setDrawer(true)}
            aria-label={t('menu')}
          >
            <Menu />
          </Button>
          <div className="ms-auto flex items-center gap-1 sm:gap-2">
            <LanguageSwitcher />
            <ThemeToggle />
            <NotificationBell />
            <UserMenu />
          </div>
        </header>
        <main id="main" className="min-w-0 flex-1 p-4 sm:p-6 lg:p-8">
          {children}
        </main>
      </div>
    </div>
  );
}
