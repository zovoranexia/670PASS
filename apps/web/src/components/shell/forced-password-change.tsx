'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { KeyRound } from 'lucide-react';
import { changePasswordSchema, type ChangePasswordInput } from '@670pass/shared';
import {
  Alert,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form-controls';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage, useFieldError } from '@/lib/forms';
import { LanguageSwitcher } from './topbar-widgets';

/** Shown in place of the app until a user with a temporary password chooses their own. */
export function ChangePasswordForm({ onDone, forced }: { onDone?: () => void; forced?: boolean }) {
  const t = useTranslations();
  const fieldError = useFieldError();
  const { reloadUser } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<ChangePasswordInput>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: '', newPassword: '' },
  });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      await api.post('/auth/change-password', values);
      // other devices were signed out server-side; this session stays valid
      await reloadUser();
      toast.success(t('auth.passwordChanged'));
      form.reset();
      onDone?.();
    } catch (e) {
      setError(errorMessage(e, t('common.error')));
    }
  });

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      {forced && <Alert tone="warning">{t('errors.passwordChangeRequired')}</Alert>}
      <Field
        label={t('auth.currentPassword')}
        htmlFor="cp-current"
        error={fieldError(errors.currentPassword)}
        required
      >
        <Input
          id="cp-current"
          type="password"
          autoComplete="current-password"
          aria-invalid={!!errors.currentPassword}
          {...form.register('currentPassword')}
        />
      </Field>
      <Field
        label={t('auth.newPassword')}
        htmlFor="cp-new"
        hint={t('auth.passwordPolicy')}
        error={fieldError(errors.newPassword)}
        required
      >
        <Input
          id="cp-new"
          type="password"
          autoComplete="new-password"
          aria-invalid={!!errors.newPassword}
          {...form.register('newPassword')}
        />
      </Field>
      {error && <Alert tone="danger">{error}</Alert>}
      <Button type="submit" loading={isSubmitting} className="justify-self-start">
        {t('auth.changePassword')}
      </Button>
    </form>
  );
}

export function ForcedPasswordChange() {
  const t = useTranslations();
  const { logout } = useAuth();
  return (
    <div className="relative flex min-h-dvh items-center justify-center bg-background p-4">
      <div className="absolute end-4 top-4">
        <LanguageSwitcher />
      </div>
      <Card className="w-full max-w-md">
        <CardHeader>
          <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-primary/10 text-primary">
            <KeyRound className="size-5" />
          </div>
          <CardTitle className="text-xl">{t('auth.changePassword')}</CardTitle>
          <CardDescription>{t('auth.passwordPolicy')}</CardDescription>
        </CardHeader>
        <CardContent>
          <ChangePasswordForm forced />
          <Button variant="link" className="mt-3 px-0" onClick={() => void logout()}>
            {t('nav.logout')}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
