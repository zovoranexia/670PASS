'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Camera, CreditCard } from 'lucide-react';
import { Alert, Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, NativeSelect } from '@/components/ui/form-controls';
import { PageHeader } from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { PersonPicker } from '@/features/persons/person-picker';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import { useTemplates } from '@/lib/queries';
import type { CardDto, PersonDto } from '@/lib/types';

function NewCardView() {
  const t = useTranslations();
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const templates = useTemplates();
  const presetId = params.get('person');

  const [person, setPerson] = useState<PersonDto | null>(null);
  const [templateId, setTemplateId] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [error, setError] = useState<string | null>(null);

  const preset = useQuery({
    queryKey: ['person', presetId],
    queryFn: () => api.get<PersonDto>(`/persons/${presetId}`),
    enabled: !!presetId,
  });
  useEffect(() => {
    if (preset.data) setPerson(preset.data);
  }, [preset.data]);

  const create = useMutation({
    mutationFn: () =>
      api.post<CardDto>('/cards', {
        personId: person!.id,
        templateId: templateId || undefined,
        expiryDate: expiryDate || undefined,
      }),
    onSuccess: (card) => {
      void queryClient.invalidateQueries({ queryKey: ['cards'] });
      void queryClient.invalidateQueries({ queryKey: ['person', card.person.id] });
      toast.success(t('cards.created'));
      router.replace(`/cards/${card.id}`);
    },
    onError: (e) => setError(errorMessage(e, t('common.error'))),
  });

  const usableTemplates = templates.data?.filter((tpl) => tpl.isActive) ?? [];

  return (
    <>
      <PageHeader title={t('cards.create')} />
      <Card className="max-w-2xl">
        <CardContent className="grid gap-5 p-5">
          <Field label={t('nav.persons')} required>
            <PersonPicker
              selected={person}
              statusFilter="ACTIVE"
              onSelect={setPerson}
              onClear={() => setPerson(null)}
              autoFocus={!presetId}
            />
          </Field>

          {person && !person.hasPhoto && (
            <Alert tone="warning" className="items-center justify-between">
              <span>{t('errors.photoRequired')}</span>
              {can('person:capture_media') && (
                <Button asChild size="sm" variant="outline">
                  <Link href={`/capture?person=${person.id}`}>
                    <Camera /> {t('capture.title')}
                  </Link>
                </Button>
              )}
            </Alert>
          )}
          {person?.activeCard && (
            <Alert tone="warning">
              <span>
                {t('errors.activeCardExists', { serial: person.activeCard.cardSerialNo })}
              </span>
              <Link className="font-medium underline" href={`/cards/${person.activeCard.id}`}>
                {t('common.view')}
              </Link>
            </Alert>
          )}

          {templates.data && (
            <Field label={t('cards.selectTemplate')} htmlFor="nc-template">
              <NativeSelect
                id="nc-template"
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
              >
                <option value="">{t('cards.autoTemplate')}</option>
                {usableTemplates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )}

          <Field label={t('cards.expiryDate')} htmlFor="nc-expiry" hint={t('cards.expiryHint')}>
            <Input
              id="nc-expiry"
              type="date"
              value={expiryDate}
              onChange={(e) => setExpiryDate(e.target.value)}
              className="max-w-48"
            />
          </Field>

          {error && <Alert tone="danger">{error}</Alert>}
          <div className="flex gap-2">
            <Button onClick={() => create.mutate()} disabled={!person} loading={create.isPending}>
              <CreditCard /> {t('cards.create')}
            </Button>
            <Button asChild variant="outline">
              <Link href="/cards">{t('common.cancel')}</Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </>
  );
}

export default function NewCardPage() {
  return (
    <RequirePermission any={['card:create']}>
      <Suspense>
        <NewCardView />
      </Suspense>
    </RequirePermission>
  );
}
