'use client';

import { useEffect, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { AppShell } from '@/components/shell/app-shell';
import { ForcedPasswordChange } from '@/components/shell/forced-password-change';
import { useAuth } from '@/lib/auth';

/** Session gate for everything behind the login. */
export default function AppLayout({ children }: { children: ReactNode }) {
  const { status, user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const t = useTranslations('app');

  useEffect(() => {
    if (status === 'anonymous') {
      const next = pathname && pathname !== '/' ? `?next=${encodeURIComponent(pathname)}` : '';
      router.replace(`/login${next}`);
    }
  }, [status, pathname, router]);

  if (status !== 'authenticated' || !user) {
    return (
      <div
        className="flex min-h-dvh items-center justify-center gap-2 text-sm text-muted-foreground"
        role="status"
      >
        <Loader2 className="size-4 animate-spin" aria-hidden /> {t('loading')}
      </div>
    );
  }
  if (user.mustChangePassword) return <ForcedPasswordChange />;
  return <AppShell>{children}</AppShell>;
}
