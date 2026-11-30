'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, ShieldCheck, ShieldOff } from 'lucide-react';
import { LANGUAGES, LOCALE_META } from '@670pass/i18n';
import { updateProfileSchema, totpCodeSchema, type UpdateProfileInput } from '@670pass/shared';
import { z } from 'zod';
import { ChangePasswordForm } from '@/components/shell/forced-password-change';
import { PageHeader } from '@/components/shared/common';
import { QrImage } from '@/components/shared/qr-image';
import {
  Alert,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, NativeSelect } from '@/components/ui/form-controls';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage, useFieldError } from '@/lib/forms';
import type { UserDto } from '@/lib/types';

function ProfileForm() {
  const t = useTranslations();
  const fieldError = useFieldError();
  const { user, setUser } = useAuth();
  const form = useForm<UpdateProfileInput>({
    resolver: zodResolver(updateProfileSchema),
    defaultValues: { fullName: user?.fullName, language: user?.language },
  });
  const save = useMutation({
    mutationFn: (values: UpdateProfileInput) => api.patch<UserDto>('/auth/profile', values),
    onSuccess: (dto) => {
      setUser(dto);
      toast.success(t('common.saved'));
    },
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
  });

  return (
    <form
      onSubmit={form.handleSubmit((v) => save.mutate(v))}
      className="grid max-w-md gap-4"
      noValidate
    >
      <Field
        label={t('users.fullName')}
        htmlFor="pf-name"
        error={fieldError(form.formState.errors.fullName)}
      >
        <Input id="pf-name" {...form.register('fullName')} />
      </Field>
      <Field label={t('users.language')} htmlFor="pf-lang">
        <NativeSelect id="pf-lang" {...form.register('language')}>
          {LANGUAGES.map((code) => (
            <option key={code} value={code}>
              {LOCALE_META[code].native}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Button type="submit" loading={save.isPending} className="justify-self-start">
        {t('common.save')}
      </Button>
    </form>
  );
}

const codeSchema = z.object({ code: totpCodeSchema });
const disableSchema = z.object({
  password: z.string().min(1, { message: 'validation.required' }),
  code: totpCodeSchema,
});

function EnableMfaDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations();
  const fieldError = useFieldError();
  const { reloadUser } = useAuth();
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const form = useForm<z.infer<typeof codeSchema>>({
    resolver: zodResolver(codeSchema),
    defaultValues: { code: '' },
  });

  const start = useMutation({
    mutationFn: () => api.post<{ secret: string; otpauthUri: string }>('/auth/mfa/setup'),
    onSuccess: setSetup,
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });
  const enable = useMutation({
    mutationFn: (code: string) => api.post('/auth/mfa/enable', { code }),
    onSuccess: async () => {
      await reloadUser();
      toast.success(t('auth.mfaEnabled'));
      onOpenChange(false);
    },
    onError: (e) => setError(errorMessage(e, t('errors.mfaInvalid'))),
  });

  // Each time the dialog opens, generate a fresh secret.
  const { mutate: startSetup } = start;
  const { reset: resetForm } = form;
  useEffect(() => {
    if (!open) return;
    setSetup(null);
    setError(null);
    resetForm();
    startSetup();
  }, [open, startSetup, resetForm]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t('auth.mfaEnable')}</DialogTitle>
          <DialogDescription>{t('profile.mfaScan')}</DialogDescription>
        </DialogHeader>
        {setup && (
          <form
            onSubmit={form.handleSubmit((v) => enable.mutate(v.code))}
            className="grid gap-4"
            noValidate
          >
            <div className="flex justify-center">
              <QrImage value={setup.otpauthUri} alt={t('profile.mfaQrAlt')} />
            </div>
            <div className="rounded-md border bg-muted/50 p-2 text-center">
              <p className="text-xs text-muted-foreground">{t('profile.mfaManualKey')}</p>
              <p className="mt-0.5 flex items-center justify-center gap-2 font-mono text-sm tracking-wider break-all select-all">
                {setup.secret}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('common.copy')}
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(setup.secret)
                      .then(() => toast.success(t('common.copied')))
                  }
                >
                  <Copy />
                </Button>
              </p>
            </div>
            <Field
              label={t('auth.mfaCode')}
              htmlFor="mfa-code"
              hint={t('auth.mfaHint')}
              error={fieldError(form.formState.errors.code)}
            >
              <Input
                id="mfa-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                className="text-center text-lg tracking-[0.5em]"
                {...form.register('code')}
              />
            </Field>
            {error && <Alert tone="danger">{error}</Alert>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" loading={enable.isPending}>
                {t('profile.mfaVerify')}
              </Button>
            </DialogFooter>
          </form>
        )}
        {!setup && error && <Alert tone="danger">{error}</Alert>}
      </DialogContent>
    </Dialog>
  );
}

function DisableMfaDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations();
  const fieldError = useFieldError();
  const { reloadUser } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<z.infer<typeof disableSchema>>({
    resolver: zodResolver(disableSchema),
    defaultValues: { password: '', code: '' },
  });
  const disable = useMutation({
    mutationFn: (v: z.infer<typeof disableSchema>) => api.post('/auth/mfa/disable', v),
    onSuccess: async () => {
      await reloadUser();
      toast.success(t('common.saved'));
      form.reset();
      onOpenChange(false);
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t('profile.mfaDisable')}</DialogTitle>
          <DialogDescription>{t('profile.mfaDisableHint')}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={form.handleSubmit((v) => disable.mutate(v))}
          className="grid gap-4"
          noValidate
        >
          <Field
            label={t('auth.password')}
            htmlFor="dm-pw"
            error={fieldError(form.formState.errors.password)}
          >
            <Input
              id="dm-pw"
              type="password"
              autoComplete="current-password"
              {...form.register('password')}
            />
          </Field>
          <Field
            label={t('auth.mfaCode')}
            htmlFor="dm-code"
            error={fieldError(form.formState.errors.code)}
          >
            <Input
              id="dm-code"
              inputMode="numeric"
              maxLength={6}
              className="text-center tracking-[0.4em]"
              {...form.register('code')}
            />
          </Field>
          {error && <Alert tone="danger">{error}</Alert>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="destructive" loading={disable.isPending}>
              {t('profile.mfaDisable')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function ProfilePage() {
  const t = useTranslations();
  const { user } = useAuth();
  const [enableOpen, setEnableOpen] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  if (!user) return null;

  return (
    <>
      <PageHeader title={t('nav.profile')} description={`@${user.username} · ${user.email}`} />
      <div className="grid max-w-4xl gap-6">
        <Card>
          <CardHeader>
            <CardTitle>{t('profile.account')}</CardTitle>
          </CardHeader>
          <CardContent>
            <ProfileForm />
          </CardContent>
        </Card>

        <Card id="security">
          <CardHeader>
            <CardTitle>{t('profile.security')}</CardTitle>
            <CardDescription>{t('auth.passwordPolicy')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-8 md:grid-cols-2">
            <div>
              <h3 className="mb-3 text-sm font-semibold">{t('auth.changePassword')}</h3>
              <ChangePasswordForm />
            </div>
            <div>
              <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold">
                {user.mfaEnabled ? (
                  <ShieldCheck className="size-4 text-success" />
                ) : (
                  <ShieldOff className="size-4 text-muted-foreground" />
                )}
                {t('profile.mfa')}
                <Badge tone={user.mfaEnabled ? 'success' : 'neutral'}>
                  {user.mfaEnabled ? t('profile.on') : t('profile.off')}
                </Badge>
              </h3>
              <p className="mb-4 text-sm text-muted-foreground">{t('profile.mfaDescription')}</p>
              {user.mfaEnabled ? (
                <Button variant="outline" onClick={() => setDisableOpen(true)}>
                  {t('profile.mfaDisable')}
                </Button>
              ) : (
                <Button onClick={() => setEnableOpen(true)}>{t('auth.mfaEnable')}</Button>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
      <EnableMfaDialog open={enableOpen} onOpenChange={setEnableOpen} />
      <DisableMfaDialog open={disableOpen} onOpenChange={setDisableOpen} />
    </>
  );
}
