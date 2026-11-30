'use client';

import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { enumLabel, formatIsoDate, type Locale } from '@670pass/i18n';
import { Card, CardContent, CardHeader, CardTitle, Skeleton } from '@/components/ui/card';
import { useBranding } from '@/components/shell/app-shell';
import { CardPreview } from '@/features/designer/card-preview';
import type { CardRenderData } from '@/features/designer/card-canvas';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { CardDto, PersonDto, QrContent, TemplateDto } from '@/lib/types';

/** Renders the card exactly as designed, filled with the holder's real data. */
export function CardPreviewPanel({ card }: { card: CardDto }) {
  const t = useTranslations('cards');
  const locale = useLocale() as Locale;
  const { can } = useAuth();
  const branding = useBranding();

  const template = useQuery({
    queryKey: ['template', card.template.id],
    queryFn: () => api.get<TemplateDto>(`/templates/${card.template.id}`),
    enabled: can('template:read'),
    staleTime: 60_000,
  });
  const person = useQuery({
    queryKey: ['person', card.person.id],
    queryFn: () => api.get<PersonDto>(`/persons/${card.person.id}`),
    enabled: can('person:read'),
  });
  const qr = useQuery({
    queryKey: ['card-qr', card.id, card.status],
    queryFn: () => api.get<QrContent>(`/cards/${card.id}/qr`),
    enabled: card.status === 'ISSUED' || card.status === 'PRINTED',
  });

  const data: CardRenderData | null = useMemo(() => {
    const p = person.data;
    return {
      values: {
        fullName: card.person.fullName,
        employeeOrMemberNo: card.person.employeeOrMemberNo,
        titleOrRank: p?.titleOrRank ?? '',
        department: card.person.department.name,
        issueDate: card.issueDate ? formatIsoDate(card.issueDate, locale) : '',
        expiryDate: card.expiryDate ? formatIsoDate(card.expiryDate, locale) : '',
        cardSerialNo: card.cardSerialNo,
        category: enumLabel(locale, 'personCategory', card.person.category),
        bloodType: p?.bloodType ?? '',
        orgName: branding.data?.orgName ?? '',
      },
      photoPath: `/persons/${card.person.id}/photo?size=full`,
      signaturePath: p?.hasSignature ? `/persons/${card.person.id}/signature` : null,
      // before issue there is no signed payload yet — preview with the serial so the layout is visible
      qrContent: qr.data?.content ?? card.cardSerialNo,
    };
  }, [card, person.data, qr.data, branding.data, locale]);

  if (!can('template:read')) return null;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle>{t('preview')}</CardTitle>
      </CardHeader>
      <CardContent>
        {template.data && data ? (
          <CardPreview template={template.data} data={data} className="max-w-md" />
        ) : (
          <Skeleton className="aspect-[1.586] w-full max-w-md" />
        )}
      </CardContent>
    </Card>
  );
}
