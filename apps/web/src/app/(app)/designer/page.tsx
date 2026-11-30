'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, LayoutTemplate, Pencil, Plus, Trash2 } from 'lucide-react';
import { formatDate, type Locale } from '@670pass/i18n';
import { Badge, Card, CardContent, Skeleton } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingBlock,
  PageHeader,
  useEnumLabel,
} from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { CardPreview, useSampleRenderData } from '@/features/designer/card-preview';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import { useTemplates } from '@/lib/queries';
import type { TemplateDto, TemplateSummary } from '@/lib/types';

function Thumb({ id }: { id: string }) {
  const data = useSampleRenderData();
  const query = useQuery({
    queryKey: ['template', id],
    queryFn: () => api.get<TemplateDto>(`/templates/${id}`),
    staleTime: 60_000,
  });
  if (!query.data) return <Skeleton className="aspect-[1.586] w-full" />;
  return <CardPreview template={query.data} data={data} controls={false} />;
}

function TemplateCard({ tpl }: { tpl: TemplateSummary }) {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const enumLabel = useEnumLabel();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const [deleting, setDeleting] = useState(false);

  const duplicate = useMutation({
    mutationFn: async () => {
      const full = await api.get<TemplateDto>(`/templates/${tpl.id}`);
      return api.post<TemplateDto>('/templates', {
        name: `${tpl.name} (${t('designer.copy')})`,
        category: tpl.category,
        orientation: tpl.orientation,
        frontDesign: full.frontDesign,
        backDesign: full.backDesign,
        uvOverlay: full.uvOverlay ?? null,
        isDefault: false,
        isActive: true,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['templates'] });
      toast.success(t('common.saved'));
    },
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/templates/${tpl.id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['templates'] });
      setDeleting(false);
    },
    onError: (e) => {
      setDeleting(false);
      toast.error(errorMessage(e, t('common.error')));
    },
  });

  return (
    <Card className="overflow-hidden">
      <CardContent className="grid gap-3 p-4">
        <Link href={`/designer/${tpl.id}`} aria-label={tpl.name}>
          <Thumb id={tpl.id} />
        </Link>
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="font-semibold">{tpl.name}</h3>
            {tpl.isDefault && <Badge tone="primary">{t('designer.default')}</Badge>}
            {!tpl.isActive && <Badge tone="neutral">{t('designer.inactive')}</Badge>}
          </div>
          <p className="text-xs text-muted-foreground">
            {tpl.category ? enumLabel('personCategory', tpl.category) : t('designer.allCategories')}{' '}
            · {enumLabel('orientation', tpl.orientation)} · v{tpl.version} ·{' '}
            {formatDate(tpl.updatedAt, locale)}
          </p>
        </div>
        <div className="flex gap-1.5">
          <Button asChild size="sm" variant="outline">
            <Link href={`/designer/${tpl.id}`}>
              <Pencil /> {can('template:manage') ? t('common.edit') : t('common.view')}
            </Link>
          </Button>
          {can('template:manage') && (
            <>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => duplicate.mutate()}
                loading={duplicate.isPending}
                aria-label={t('designer.duplicate')}
              >
                {!duplicate.isPending && <Copy />}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive"
                onClick={() => setDeleting(true)}
                aria-label={t('common.delete')}
              >
                <Trash2 />
              </Button>
            </>
          )}
        </div>
      </CardContent>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t('common.confirmDelete')}
        description={tpl.name}
        destructive
        confirmLabel={t('common.delete')}
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
      />
    </Card>
  );
}

function DesignerList() {
  const t = useTranslations();
  const { can } = useAuth();
  const query = useTemplates();
  return (
    <>
      <PageHeader
        title={t('designer.title')}
        description={t('designer.subtitle')}
        actions={
          can('template:manage') && (
            <Button asChild>
              <Link href="/designer/new">
                <Plus /> {t('designer.newTemplate')}
              </Link>
            </Button>
          )
        }
      />
      {query.isPending && <LoadingBlock />}
      {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
      {query.data && query.data.length === 0 && (
        <Card>
          <EmptyState
            icon={<LayoutTemplate className="size-10" strokeWidth={1.4} />}
            title={t('designer.noTemplates')}
          />
        </Card>
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {query.data?.map((tpl) => (
          <TemplateCard key={tpl.id} tpl={tpl} />
        ))}
      </div>
    </>
  );
}

export default function DesignerPage() {
  return (
    <RequirePermission any={['template:read']}>
      <DesignerList />
    </RequirePermission>
  );
}
