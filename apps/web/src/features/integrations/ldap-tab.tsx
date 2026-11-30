'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, Play, PlugZap, Save } from 'lucide-react';
import { PERSON_CATEGORY_VALUES, ldapConfigSchema } from '@670pass/shared';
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
import { ErrorState, LoadingBlock, useEnumLabel } from '@/components/shared/common';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import type { LdapConfig, LdapSyncSummary } from '@/lib/types';

const DEFAULT_MAPPING = {
  externalId: 'objectGUID',
  employeeOrMemberNo: 'employeeID',
  fullName: 'displayName',
  titleOrRank: 'title',
  department: 'department',
  email: 'mail',
  phone: 'telephoneNumber',
};
const MAPPING_FIELDS = Object.keys(DEFAULT_MAPPING) as Array<keyof typeof DEFAULT_MAPPING>;

const DEFAULTS: LdapConfig = {
  host: '',
  port: 636,
  useLdaps: true,
  verifyCertificate: true,
  baseDn: '',
  bindDn: '',
  bindPasswordConfigured: false,
  userFilter: '(&(objectClass=user)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))',
  attributeMapping: DEFAULT_MAPPING,
  schedule: null,
  enabled: false,
  defaultCategory: 'PERMANENT_STAFF',
  autoCreateDepartments: true,
  missingPolicy: 'IGNORE',
};

function SyncResult({ r }: { r: LdapSyncSummary }) {
  const t = useTranslations('integrations.ui');
  const items: Array<[string, number]> = [
    [t('fetched'), r.fetched],
    [t('created'), r.created],
    [t('updated'), r.updated],
    [t('unchanged'), r.unchanged],
    [t('skipped'), r.skipped],
    [t('failed'), r.failed],
    [t('suspended'), r.suspended],
  ];
  return (
    <div className="grid gap-3">
      <Alert tone={r.dryRun ? 'info' : r.failed ? 'warning' : 'success'}>
        {r.dryRun ? t('dryRunNotice') : t('importDone')}
      </Alert>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-7">
        {items.map(([label, value]) => (
          <div key={label} className="rounded-lg border bg-card p-2 text-center">
            <p className="text-xl font-semibold tabular-nums">{value}</p>
            <p className="text-[11px] text-muted-foreground">{label}</p>
          </div>
        ))}
      </div>
      {r.safetyBrake && <Alert tone="danger">{t('safetyBrake')}</Alert>}
      {r.errors.length > 0 && (
        <ul className="max-h-40 overflow-auto rounded-md border p-2 text-xs">
          {r.errors.map((e, i) => (
            <li key={i}>
              <span className="font-mono">{e.identifier}</span>: {e.key}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function LdapTab() {
  const t = useTranslations();
  const enumLabel = useEnumLabel();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const manage = can('integration:manage');
  // The API answers with an empty body until the connector has been configured; React Query forbids `undefined`.
  const query = useQuery({
    queryKey: ['ldap'],
    queryFn: async () =>
      (await api.get<LdapConfig | null | undefined>('/integrations/ldap')) ?? null,
  });

  const [form, setForm] = useState<LdapConfig>(DEFAULTS);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [sync, setSync] = useState<LdapSyncSummary | null>(null);
  useEffect(() => {
    if (query.data)
      setForm({
        ...DEFAULTS,
        ...query.data,
        attributeMapping: { ...DEFAULT_MAPPING, ...query.data.attributeMapping },
      });
  }, [query.data]);
  const set = <K extends keyof LdapConfig>(key: K, value: LdapConfig[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const payload = () => ({
    host: form.host.trim(),
    port: Number(form.port),
    useLdaps: form.useLdaps,
    verifyCertificate: form.verifyCertificate,
    baseDn: form.baseDn.trim(),
    bindDn: form.bindDn.trim(),
    ...(password ? { bindPassword: password } : {}),
    userFilter: form.userFilter,
    attributeMapping: form.attributeMapping,
    schedule: form.schedule?.trim() || null,
    enabled: form.enabled,
    defaultCategory: form.defaultCategory,
    autoCreateDepartments: form.autoCreateDepartments,
    missingPolicy: form.missingPolicy,
  });

  const save = useMutation({
    mutationFn: () => {
      const parsed = ldapConfigSchema.safeParse(payload());
      if (!parsed.success) {
        const key = parsed.error.issues[0]?.message ?? 'validation.invalidValue';
        throw new Error(t.has(key as never) ? t(key as never) : key);
      }
      return api.put<LdapConfig>('/integrations/ldap', parsed.data);
    },
    onSuccess: () => {
      setError(null);
      setPassword('');
      void queryClient.invalidateQueries({ queryKey: ['ldap'] });
      toast.success(t('common.saved'));
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });

  const test = useMutation({
    mutationFn: () =>
      api.post<{ ok: true; [k: string]: unknown }>('/integrations/ldap/test', {
        host: form.host.trim() || undefined,
        port: Number(form.port),
        useLdaps: form.useLdaps,
        verifyCertificate: form.verifyCertificate,
        baseDn: form.baseDn.trim() || undefined,
        bindDn: form.bindDn.trim() || undefined,
        ...(password ? { bindPassword: password } : {}),
        userFilter: form.userFilter,
      }),
    onSuccess: (res) => {
      setError(null);
      setTestResult(
        t('integrations.ui.connectionOk', {
          count: Number(
            (res as { sampleCount?: number; count?: number }).sampleCount ??
              (res as { count?: number }).count ??
              0,
          ),
        }),
      );
    },
    onError: (e) => {
      setTestResult(null);
      setError(errorMessage(e, t('common.error')));
    },
  });

  const run = useMutation({
    mutationFn: (dryRun: boolean) =>
      api.post<LdapSyncSummary>('/integrations/ldap/sync', { dryRun }),
    onSuccess: (res) => {
      setError(null);
      setSync(res);
      void queryClient.invalidateQueries({ queryKey: ['sync-logs'] });
      if (!res.dryRun) {
        void queryClient.invalidateQueries({ queryKey: ['persons'] });
        void queryClient.invalidateQueries({ queryKey: ['departments'] });
      }
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });

  if (query.isPending) return <LoadingBlock />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;

  const configured = query.data !== null;

  return (
    <fieldset disabled={!manage} className="grid max-w-4xl gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t('integrations.ui.ldap')}</CardTitle>
          <CardDescription>{t('integrations.ui.ldapHint')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field
              label={t('integrations.ui.host')}
              htmlFor="l-host"
              className="sm:col-span-2"
              required
            >
              <Input
                id="l-host"
                value={form.host}
                onChange={(e) => set('host', e.target.value)}
                placeholder="dc01.example.local"
              />
            </Field>
            <Field label={t('integrations.ui.port')} htmlFor="l-port">
              <Input
                id="l-port"
                type="number"
                value={form.port}
                onChange={(e) => set('port', Number(e.target.value))}
              />
            </Field>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <div className="flex items-center gap-2">
              <Checkbox
                id="l-ssl"
                checked={form.useLdaps}
                onCheckedChange={(v) => set('useLdaps', v === true)}
              />
              <Label htmlFor="l-ssl" className="font-normal">
                LDAPS (TLS)
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="l-cert"
                checked={form.verifyCertificate}
                onCheckedChange={(v) => set('verifyCertificate', v === true)}
              />
              <Label htmlFor="l-cert" className="font-normal">
                {t('integrations.ui.verifyCertificate')}
              </Label>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Base DN" htmlFor="l-base" required>
              <Input
                id="l-base"
                value={form.baseDn}
                onChange={(e) => set('baseDn', e.target.value)}
                placeholder="DC=example,DC=local"
                className="font-mono text-xs"
              />
            </Field>
            <Field label="Bind DN" htmlFor="l-bind" required>
              <Input
                id="l-bind"
                value={form.bindDn}
                onChange={(e) => set('bindDn', e.target.value)}
                className="font-mono text-xs"
              />
            </Field>
            <Field
              label={t('integrations.ui.bindPassword')}
              htmlFor="l-pw"
              hint={form.bindPasswordConfigured ? t('settings.keyConfigured') : undefined}
            >
              <Input
                id="l-pw"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={form.bindPasswordConfigured ? '••••••••••••' : ''}
              />
            </Field>
            <Field
              label={t('integrations.ui.schedule')}
              htmlFor="l-cron"
              hint={t('integrations.ui.scheduleHint')}
            >
              <Input
                id="l-cron"
                value={form.schedule ?? ''}
                onChange={(e) => set('schedule', e.target.value)}
                placeholder="0 2 * * *"
                className="font-mono text-xs"
              />
            </Field>
          </div>
          <Field label={t('integrations.ui.userFilter')} htmlFor="l-filter">
            <Input
              id="l-filter"
              value={form.userFilter}
              onChange={(e) => set('userFilter', e.target.value)}
              className="font-mono text-xs"
            />
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('integrations.ui.attributeMapping')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {MAPPING_FIELDS.map((k) => (
            <Field
              key={k}
              label={
                k === 'externalId'
                  ? t('persons.fields.externalId')
                  : k === 'department'
                    ? t('persons.fields.department')
                    : t(`persons.fields.${k}`)
              }
              htmlFor={`l-m-${k}`}
            >
              <Input
                id={`l-m-${k}`}
                value={form.attributeMapping[k] ?? ''}
                onChange={(e) =>
                  set('attributeMapping', { ...form.attributeMapping, [k]: e.target.value })
                }
                className="font-mono text-xs"
              />
            </Field>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('integrations.ui.syncBehaviour')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('integrations.ui.defaultCategory')} htmlFor="l-cat">
              <NativeSelect
                id="l-cat"
                value={form.defaultCategory}
                onChange={(e) =>
                  set('defaultCategory', e.target.value as LdapConfig['defaultCategory'])
                }
              >
                {PERSON_CATEGORY_VALUES.map((c) => (
                  <option key={c} value={c}>
                    {enumLabel('personCategory', c)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field
              label={t('integrations.ui.missingPolicy')}
              htmlFor="l-miss"
              hint={
                form.missingPolicy === 'SUSPEND'
                  ? t('integrations.ui.missingSuspendHint')
                  : undefined
              }
            >
              <NativeSelect
                id="l-miss"
                value={form.missingPolicy}
                onChange={(e) =>
                  set('missingPolicy', e.target.value as LdapConfig['missingPolicy'])
                }
              >
                <option value="IGNORE">{t('integrations.ui.missingIgnore')}</option>
                <option value="SUSPEND">{t('integrations.ui.missingSuspend')}</option>
              </NativeSelect>
            </Field>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <div className="flex items-center gap-2">
              <Checkbox
                id="l-auto"
                checked={form.autoCreateDepartments}
                onCheckedChange={(v) => set('autoCreateDepartments', v === true)}
              />
              <Label htmlFor="l-auto" className="font-normal">
                {t('integrations.ui.autoDepartments')}
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="l-en"
                checked={form.enabled}
                onCheckedChange={(v) => set('enabled', v === true)}
              />
              <Label htmlFor="l-en" className="font-normal">
                {t('integrations.ui.enabledSchedule')}
              </Label>
            </div>
          </div>
        </CardContent>
      </Card>

      {error && <Alert tone="danger">{error}</Alert>}
      {testResult && (
        <Alert tone="success">
          <CheckCircle2 className="mt-0.5 size-4" /> {testResult}
        </Alert>
      )}
      {manage && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            onClick={() => save.mutate()}
            loading={save.isPending}
            disabled={!form.host.trim() || !form.baseDn.trim() || !form.bindDn.trim()}
          >
            <Save /> {t('common.save')}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => test.mutate()}
            loading={test.isPending}
          >
            {!test.isPending && <PlugZap />} {t('integrations.ui.testConnection')}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => run.mutate(true)}
            loading={run.isPending && run.variables === true}
            disabled={!configured || run.isPending}
          >
            <Play /> {t('integrations.ui.dryRunSync')}
          </Button>
          <Button
            type="button"
            variant="accent"
            onClick={() => run.mutate(false)}
            loading={run.isPending && run.variables === false}
            disabled={!configured || run.isPending}
          >
            {t('integrations.ui.runSync')}
          </Button>
        </div>
      )}
      {sync && <SyncResult r={sync} />}
    </fieldset>
  );
}
