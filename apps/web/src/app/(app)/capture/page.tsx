'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ExternalLink, ImageIcon, PenLine } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AuthImage, ErrorState, LoadingBlock, PageHeader } from '@/components/shared/common';
import { RequirePermission } from '@/components/shared/require-permission';
import { PhotoCapture } from '@/components/capture/photo-capture';
import { SignaturePad } from '@/components/capture/signature-pad';
import { PersonPicker } from '@/features/persons/person-picker';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/forms';
import type { PersonDto } from '@/lib/types';

function CaptureView() {
  const t = useTranslations();
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const personId = params.get('person');
  const [tab, setTab] = useState('photo');

  const person = useQuery({
    queryKey: ['person', personId],
    queryFn: () => api.get<PersonDto>(`/persons/${personId}`),
    enabled: !!personId,
  });

  const upload = useMutation({
    mutationFn: ({ kind, blob }: { kind: 'photo' | 'signature'; blob: Blob }) => {
      const form = new FormData();
      form.append('file', blob, kind === 'photo' ? 'photo.jpg' : 'signature.png');
      return api.upload('PUT', `/persons/${personId}/${kind}`, form);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['person', personId] });
      void queryClient.invalidateQueries({ queryKey: ['persons'] });
      toast.success(t('capture.mediaSaved'));
    },
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
  });

  const p = person.data;
  const version = p ? encodeURIComponent(p.updatedAt) : '';

  return (
    <>
      <PageHeader
        title={t('capture.title')}
        actions={
          p && (
            <Button asChild variant="outline" size="sm">
              <Link href={`/persons/${p.id}`}>
                <ExternalLink /> {p.fullName}
              </Link>
            </Button>
          )
        }
      />

      <div className="grid max-w-5xl gap-6">
        <div className="max-w-xl">
          <PersonPicker
            selected={p ?? null}
            statusFilter="ACTIVE"
            onSelect={(sel) => router.replace(`/capture?person=${sel.id}`)}
            onClear={() => router.replace('/capture')}
            autoFocus={!personId}
          />
        </div>

        {personId && person.isPending && <LoadingBlock />}
        {person.isError && (
          <ErrorState error={person.error} onRetry={() => void person.refetch()} />
        )}

        {p && (
          <div className="grid gap-6 lg:grid-cols-[1fr_16rem]">
            <Card>
              <CardContent className="p-5">
                <Tabs value={tab} onValueChange={setTab}>
                  <TabsList>
                    <TabsTrigger value="photo">
                      <ImageIcon className="size-4" /> {t('persons.fields.photo')}
                    </TabsTrigger>
                    <TabsTrigger value="signature">
                      <PenLine className="size-4" /> {t('persons.fields.signature')}
                    </TabsTrigger>
                  </TabsList>
                  <TabsContent value="photo">
                    <p className="mb-4 text-sm text-muted-foreground">{t('capture.faceGuide')}</p>
                    <PhotoCapture
                      saving={upload.isPending}
                      onUse={(blob) =>
                        upload.mutateAsync({ kind: 'photo', blob }).then(
                          () => undefined,
                          () => undefined,
                        )
                      }
                    />
                  </TabsContent>
                  <TabsContent value="signature">
                    <SignaturePad
                      saving={upload.isPending}
                      onUse={(blob) =>
                        upload.mutateAsync({ kind: 'signature', blob }).then(
                          () => undefined,
                          () => undefined,
                        )
                      }
                    />
                  </TabsContent>
                </Tabs>
              </CardContent>
            </Card>

            <div className="grid content-start gap-4">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle>{t('persons.fields.photo')}</CardTitle>
                </CardHeader>
                <CardContent>
                  <AuthImage
                    path={p.hasPhoto ? `/persons/${p.id}/photo?size=full&v=${version}` : null}
                    alt={t('persons.fields.photo')}
                    className="aspect-[3/4] w-full rounded-lg object-cover"
                  />
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle>{t('persons.fields.signature')}</CardTitle>
                </CardHeader>
                <CardContent>
                  {p.hasSignature ? (
                    <AuthImage
                      path={`/persons/${p.id}/signature?v=${version}`}
                      alt={t('persons.fields.signature')}
                      className="h-20 w-full rounded-md bg-white object-contain p-2"
                    />
                  ) : (
                    <p className="text-sm text-muted-foreground">{t('common.noData')}</p>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

export default function CapturePage() {
  return (
    <RequirePermission any={['person:capture_media']}>
      <Suspense>
        <CaptureView />
      </Suspense>
    </RequirePermission>
  );
}
