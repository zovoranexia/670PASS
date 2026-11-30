'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { LogIn } from 'lucide-react';
import { BrandMark } from '@/components/shell/app-shell';
import { LanguageSwitcher } from '@/components/shell/topbar-widgets';
import { Button } from '@/components/ui/button';
import { VerifierPanel } from '@/features/verify/verifier-panel';
import { useAuth } from '@/lib/auth';

/**
 * Stand-alone scanner (the installable PWA's start page). It deliberately lives outside the app
 * shell and does not require a session: signed offline codes are verified on the device using the
 * keys and revocation list cached during the last online visit.
 */
export default function ScanPage() {
  const t = useTranslations();
  const { status } = useAuth();
  return (
    <div className="min-h-dvh bg-background">
      <header className="flex items-center justify-between gap-2 border-b bg-card px-4 py-3">
        <BrandMark className="h-8" />
        <div className="flex items-center gap-2">
          <LanguageSwitcher />
          {status === 'anonymous' && (
            <Button asChild size="sm" variant="outline">
              <Link href="/login?next=/scan">
                <LogIn /> {t('auth.login')}
              </Link>
            </Button>
          )}
        </div>
      </header>
      <main className="p-4 pb-12 sm:p-6">
        <h1 className="mx-auto mb-4 max-w-lg text-xl font-semibold">{t('verify.title')}</h1>
        <VerifierPanel standalone />
      </main>
    </div>
  );
}
