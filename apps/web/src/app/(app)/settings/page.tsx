'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ImageUp, Trash2 } from 'lucide-react';
import { LANGUAGES, LOCALE_META } from '@670pass/i18n';
import {
  VERIFICATION_MODE_VALUES,
  isValidIdNumberFormat,
  systemSettingsPatchSchema,
} from '@670pass/shared';
import {
  Alert,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Checkbox, Field, Input, Label, NativeSelect } from '@/components/ui/form-controls';
import {
  ErrorState,
  LoadingBlock,
  PageHeader,
  useEnumLabel,
  AuthImage,
} from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { ColorField } from '@/features/designer/editor-panels';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import type { SettingsDto } from '@/lib/types';

const TIMEZONES = [
  'Asia/Dili',
  'Asia/Jakarta',
  'Asia/Makassar',
  'Asia/Jayapura',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Darwin',
  'Europe/Lisbon',
  'UTC',
];

function AssetUpload({
  kind,
  url,
  canEdit,
}: {
  kind: 'logo' | 'favicon';
  url: string | null;
  canEdit: boolean;
}) {
  const t = useTranslations();
  const router = useRouter();
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [stamp, setStamp] = useState(0);
  const refresh = () => {
    setStamp(Date.now());
    void queryClient.invalidateQueries({ queryKey: ['settings'] });
    void queryClient.invalidateQueries({ queryKey: ['branding'] });
    router.refresh();
  };
  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return api.upload('PUT', `/settings/${kind}`, form);
    },
    onSuccess: () => {
      refresh();
      toast.success(t('settings.saved'));
    },
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
  });
  const clear = useMutation({
    mutationFn: () => api.delete(`/settings/${kind}`),
    onSuccess: refresh,
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
  });

  return (
    <div className="grid gap-2">
      <Label>{kind === 'logo' ? t('settings.logo') : t('settings.favicon')}</Label>
      <div className="flex items-center gap-3">
        <div className="flex size-20 items-center justify-center overflow-hidden rounded-lg border bg-white">
          {url ? (
            <AuthImage
              path={`/branding/${kind}?v=${stamp}`}
              alt={kind}
              className="size-full object-contain p-1"
            />
          ) : (
            <ImageUp className="size-6 text-muted-foreground" />
          )}
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              aria-label={kind}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) upload.mutate(f);
              }}
            />
            <Button
              size="sm"
              variant="outline"
              onClick={() => fileRef.current?.click()}
              loading={upload.isPending}
            >
              <ImageUp /> {t('common.upload')}
            </Button>
            {url && (
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive"
                onClick={() => clear.mutate()}
                loading={clear.isPending}
                aria-label={t('common.delete')}
              >
                {!clear.isPending && <Trash2 />}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function SettingsForm({ settings }: { settings: SettingsDto }) {
  const t = useTranslations();
  const router = useRouter();
  const queryClient = useQueryClient();
  const enumLabel = useEnumLabel();
  const { can } = useAuth();
  const canEdit = can('settings:update');
  const [form, setForm] = useState(() => ({ ...settings, hybridApiKey: '' }));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setForm({ ...settings, hybridApiKey: '' }), [settings]);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const save = useMutation({
    mutationFn: () => {
      const patch: Record<string, unknown> = {};
      const keys = [
        'orgName',
        'orgShortName',
        'primaryColor',
        'secondaryColor',
        'idNumberPrefix',
        'idNumberFormat',
        'defaultLanguage',
        'timezone',
        'verificationMode',
        'enforceStrictMakerChecker',
      ] as const;
      for (const k of keys) if (form[k] !== settings[k]) patch[k] = form[k];
      const norm = (v: string | null) => (v && v.trim() ? v.trim() : null);
      if (norm(form.verificationBaseUrl) !== settings.verificationBaseUrl)
        patch.verificationBaseUrl = norm(form.verificationBaseUrl);
      if (norm(form.hybridPublicEndpoint) !== settings.hybridPublicEndpoint)
        patch.hybridPublicEndpoint = norm(form.hybridPublicEndpoint);
      if (form.hybridApiKey) patch.hybridApiKey = form.hybridApiKey;
      const parsed = systemSettingsPatchSchema.safeParse(patch);
      if (!parsed.success) {
        const key = parsed.error.issues[0]?.message ?? 'validation.invalidValue';
        throw new Error(t.has(key as never) ? t(key as never) : key);
      }
      if (Object.keys(patch).length === 0) return Promise.resolve(settings);
      return api.patch<SettingsDto>('/settings', parsed.data);
    },
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: ['branding'] });
      router.refresh();
      toast.success(t('settings.saved'));
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });

  const formatInvalid = !isValidIdNumberFormat(form.idNumberFormat);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      className="grid max-w-4xl gap-6"
    >
      <fieldset disabled={!canEdit} className="grid gap-6">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.branding')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('settings.orgName')} htmlFor="s-org" required>
                <Input
                  id="s-org"
                  value={form.orgName}
                  onChange={(e) => set('orgName', e.target.value)}
                />
              </Field>
              <Field label={t('settings.orgShortName')} htmlFor="s-short" required>
                <Input
                  id="s-short"
                  value={form.orgShortName}
                  maxLength={24}
                  onChange={(e) => set('orgShortName', e.target.value)}
                />
              </Field>
              <ColorField
                label={t('settings.primaryColor')}
                value={form.primaryColor}
                onChange={(v) => v && set('primaryColor', v)}
              />
              <ColorField
                label={t('settings.secondaryColor')}
                value={form.secondaryColor}
                onChange={(v) => v && set('secondaryColor', v)}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <AssetUpload kind="logo" url={settings.logoUrl} canEdit={canEdit} />
              <AssetUpload kind="favicon" url={settings.faviconUrl} canEdit={canEdit} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('settings.numbering')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label={t('settings.idPrefix')} htmlFor="s-prefix">
              <Input
                id="s-prefix"
                value={form.idNumberPrefix}
                maxLength={10}
                className="font-mono uppercase"
                onChange={(e) => set('idNumberPrefix', e.target.value.toUpperCase())}
              />
            </Field>
            <Field
              label={t('settings.idFormat')}
              htmlFor="s-format"
              hint={t('settings.idFormatHelp', { tokens: '{PREFIX} {YYYY} {YY} {MM} {SEQ:6}' })}
              error={formatInvalid ? t('validation.invalidIdFormat') : null}
            >
              <Input
                id="s-format"
                value={form.idNumberFormat}
                className="font-mono"
                onChange={(e) => set('idNumberFormat', e.target.value)}
              />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('settings.localization')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label={t('settings.defaultLanguage')} htmlFor="s-lang">
              <NativeSelect
                id="s-lang"
                value={form.defaultLanguage}
                onChange={(e) =>
                  set('defaultLanguage', e.target.value as typeof form.defaultLanguage)
                }
              >
                {LANGUAGES.map((l) => (
                  <option key={l} value={l}>
                    {LOCALE_META[l].native}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label={t('settings.timezone')} htmlFor="s-tz">
              <Input
                id="s-tz"
                list="tz-list"
                value={form.timezone}
                onChange={(e) => set('timezone', e.target.value)}
              />
              <datalist id="tz-list">
                {TIMEZONES.map((z) => (
                  <option key={z} value={z} />
                ))}
              </datalist>
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('settings.verification')}</CardTitle>
            <CardDescription>{t('settings.verificationHelp')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <Field label={t('settings.verificationMode')} htmlFor="s-vmode">
              <NativeSelect
                id="s-vmode"
                value={form.verificationMode}
                onChange={(e) =>
                  set('verificationMode', e.target.value as typeof form.verificationMode)
                }
                className="max-w-sm"
              >
                {VERIFICATION_MODE_VALUES.map((m) => (
                  <option key={m} value={m}>
                    {enumLabel('verificationMode', m)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            {form.verificationMode === 'LAN_ONLY' && (
              <Field
                label={t('settings.verificationBaseUrl')}
                htmlFor="s-vurl"
                hint="https://670pass.example.org"
              >
                <Input
                  id="s-vurl"
                  type="url"
                  value={form.verificationBaseUrl ?? ''}
                  onChange={(e) => set('verificationBaseUrl', e.target.value)}
                />
              </Field>
            )}
            {form.verificationMode === 'HYBRID_PUBLIC' && (
              <>
                <Alert tone="info">{t('settings.hybridHelp')}</Alert>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label={t('settings.hybridEndpoint')}
                    htmlFor="s-hurl"
                    hint="https://verify.example.org"
                  >
                    <Input
                      id="s-hurl"
                      type="url"
                      value={form.hybridPublicEndpoint ?? ''}
                      onChange={(e) => set('hybridPublicEndpoint', e.target.value)}
                    />
                  </Field>
                  <Field
                    label={t('settings.hybridApiKey')}
                    htmlFor="s-hkey"
                    hint={settings.hybridApiKeyConfigured ? t('settings.keyConfigured') : undefined}
                  >
                    <Input
                      id="s-hkey"
                      type="password"
                      autoComplete="new-password"
                      placeholder={settings.hybridApiKeyConfigured ? '••••••••••••••••' : ''}
                      value={form.hybridApiKey}
                      onChange={(e) => set('hybridApiKey', e.target.value)}
                    />
                  </Field>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('settings.workflow')}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-start gap-3">
              <Checkbox
                id="s-mc"
                className="mt-0.5"
                checked={form.enforceStrictMakerChecker}
                onCheckedChange={(v) => set('enforceStrictMakerChecker', v === true)}
              />
              <Label htmlFor="s-mc" className="grid gap-0.5 font-normal">
                <span className="font-medium">{t('settings.strictMakerChecker')}</span>
                <span className="text-xs text-muted-foreground">
                  {t('settings.strictMakerCheckerHelp')}
                </span>
              </Label>
            </div>
          </CardContent>
        </Card>
      </fieldset>

      {error && <Alert tone="danger">{error}</Alert>}
      {canEdit && (
        <div>
          <Button
            type="submit"
            size="lg"
            loading={save.isPending}
            disabled={formatInvalid || !form.orgName.trim() || !form.orgShortName.trim()}
          >
            {t('common.save')}
          </Button>
        </div>
      )}
    </form>
  );
}

function SettingsView() {
  const t = useTranslations();
  const query = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<SettingsDto>('/settings'),
  });
  return (
    <>
      <PageHeader title={t('settings.title')} />
      {query.isPending && <LoadingBlock />}
      {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
      {query.data && <SettingsForm settings={query.data} />}
    </>
  );
}

export default function SettingsPage() {
  return (
    <RequirePermission any={['settings:read']}>
      <SettingsView />
    </RequirePermission>
  );
}
