'use client';

import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ShieldCheck } from 'lucide-react';
import { loginSchema, type LoginInput } from '@670pass/shared';
import { BrandMark, useBranding } from '@/components/shell/app-shell';
import { LanguageSwitcher, ThemeToggle } from '@/components/shell/topbar-widgets';
import { firstAllowedHref } from '@/components/shell/nav';
import { Alert } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form-controls';
import { isApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage, useFieldError } from '@/lib/forms';

function LoginForm() {
  const t = useTranslations();
  const fieldError = useFieldError();
  const router = useRouter();
  const params = useSearchParams();
  const { login, status, user } = useAuth();
  const [needsCode, setNeedsCode] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const form = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: { username: '', password: '', totpCode: undefined },
  });
  const { errors, isSubmitting } = form.formState;

  // Already signed in (silent refresh succeeded): skip the form.
  useEffect(() => {
    if (status === 'authenticated' && user) {
      const next = params.get('next');
      router.replace(
        next && next.startsWith('/') && !next.startsWith('//')
          ? next
          : firstAllowedHref(user.permissions),
      );
    }
  }, [status, user, params, router]);

  const submit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      await login({
        username: values.username,
        password: values.password,
        totpCode: values.totpCode || undefined,
      });
    } catch (e) {
      if (isApiError(e, 'MFA_REQUIRED')) {
        setNeedsCode(true);
        setError(null);
        return;
      }
      setError(errorMessage(e, t('auth.invalidCredentials')));
      if (needsCode) form.setValue('totpCode', '');
    }
  });

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      {!needsCode ? (
        <>
          <Field label={t('auth.username')} htmlFor="username" error={fieldError(errors.username)}>
            <Input
              id="username"
              autoComplete="username"
              autoFocus
              aria-invalid={!!errors.username}
              {...form.register('username')}
            />
          </Field>
          <Field label={t('auth.password')} htmlFor="password" error={fieldError(errors.password)}>
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              aria-invalid={!!errors.password}
              {...form.register('password')}
            />
          </Field>
        </>
      ) : (
        <Field
          label={t('auth.mfaCode')}
          htmlFor="totp"
          hint={t('auth.mfaHint')}
          error={fieldError(errors.totpCode)}
        >
          <Input
            id="totp"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            autoFocus
            className="text-center text-lg tracking-[0.5em]"
            aria-invalid={!!errors.totpCode}
            {...form.register('totpCode')}
          />
        </Field>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      <Button type="submit" size="lg" loading={isSubmitting}>
        {isSubmitting ? t('auth.signingIn') : t('auth.login')}
      </Button>
      {needsCode && (
        <Button
          type="button"
          variant="link"
          onClick={() => {
            setNeedsCode(false);
            setError(null);
            form.setValue('totpCode', undefined);
          }}
        >
          {t('common.back')}
        </Button>
      )}
    </form>
  );
}

export default function LoginPage() {
  const t = useTranslations();
  const { data: branding } = useBranding();

  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-primary p-10 text-primary-foreground lg:flex">
        <div className="absolute -end-24 -top-24 size-96 rounded-full bg-white/5" aria-hidden />
        <div
          className="absolute -start-16 bottom-10 size-72 rounded-full bg-brand-accent/20"
          aria-hidden
        />
        <div className="relative">
          <BrandMark reversed className="h-12" />
        </div>
        <div className="relative max-w-md">
          <ShieldCheck className="mb-4 size-10 opacity-80" strokeWidth={1.4} />
          <h2 className="text-3xl leading-tight font-semibold">
            {branding?.orgName ?? t('app.name')}
          </h2>
          <p className="mt-3 text-base opacity-80">{t('app.tagline')}</p>
        </div>
        <p className="relative text-xs opacity-60">{t('app.poweredBy')}</p>
      </aside>

      <main className="flex flex-col bg-background">
        <div className="flex items-center justify-end gap-2 p-4">
          <LanguageSwitcher />
          <ThemeToggle />
        </div>
        <div className="flex flex-1 items-center justify-center px-6 pb-16">
          <div className="w-full max-w-sm">
            <div className="mb-8 lg:hidden">
              <BrandMark className="h-11" />
            </div>
            <h1 className="mb-1 text-2xl font-semibold tracking-tight">{t('auth.login')}</h1>
            <p className="mb-6 text-sm text-muted-foreground">{t('app.tagline')}</p>
            <Suspense>
              <LoginForm />
            </Suspense>
          </div>
        </div>
      </main>
    </div>
  );
}
