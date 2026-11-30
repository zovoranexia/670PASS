'use client';

import { useTranslations } from 'next-intl';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { ImportTab } from '@/features/integrations/import-tab';
import { KeysTab, LogsTab } from '@/features/integrations/keys-logs-tabs';
import { LdapTab } from '@/features/integrations/ldap-tab';
import { useAuth } from '@/lib/auth';

function IntegrationsView() {
  const t = useTranslations('integrations.ui');
  const { can } = useAuth();
  const importAllowed = can('person:import');
  return (
    <>
      <PageHeader title={t('title')} />
      <Tabs defaultValue={importAllowed ? 'import' : 'ldap'}>
        <TabsList className="h-auto flex-wrap">
          {importAllowed && <TabsTrigger value="import">{t('import')}</TabsTrigger>}
          <TabsTrigger value="ldap">{t('ldap')}</TabsTrigger>
          <TabsTrigger value="api">{t('api')}</TabsTrigger>
          <TabsTrigger value="logs">{t('syncLog')}</TabsTrigger>
        </TabsList>
        {importAllowed && (
          <TabsContent value="import">
            <ImportTab />
          </TabsContent>
        )}
        <TabsContent value="ldap">
          <LdapTab />
        </TabsContent>
        <TabsContent value="api">
          <KeysTab />
        </TabsContent>
        <TabsContent value="logs">
          <LogsTab />
        </TabsContent>
      </Tabs>
    </>
  );
}

export default function IntegrationsPage() {
  return (
    <RequirePermission any={['integration:read']}>
      <IntegrationsView />
    </RequirePermission>
  );
}
