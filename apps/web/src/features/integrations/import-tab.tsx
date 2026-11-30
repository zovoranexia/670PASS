'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, Download, FileArchive, FileSpreadsheet, Play, Upload } from 'lucide-react';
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
import { Checkbox, Label } from '@/components/ui/form-controls';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/forms';
import type { ImportRowResult, ImportSummary, PhotoImportResult } from '@/lib/types';
import { downloadBlob, filenameFromDisposition } from '@/lib/utils';

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: 'danger' | 'success';
}) {
  return (
    <div className="rounded-lg border bg-card p-3 text-center">
      <p
        className={
          tone === 'danger' && value > 0
            ? 'text-2xl font-semibold text-destructive'
            : tone === 'success' && value > 0
              ? 'text-2xl font-semibold text-success'
              : 'text-2xl font-semibold'
        }
      >
        {value}
      </p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

const ACTION_TONE: Record<
  ImportRowResult['action'],
  'success' | 'primary' | 'neutral' | 'warning' | 'danger'
> = {
  CREATE: 'success',
  UPDATE: 'primary',
  UNCHANGED: 'neutral',
  SKIP: 'warning',
  ERROR: 'danger',
};

function PeopleImport() {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [updateExisting, setUpdateExisting] = useState(true);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useMutation({
    mutationFn: (dryRun: boolean) => {
      const form = new FormData();
      form.append('file', file!);
      form.append('dryRun', String(dryRun));
      form.append('updateExisting', String(updateExisting));
      return api.upload<ImportSummary>('POST', '/import/persons', form);
    },
    onSuccess: (res) => {
      setError(null);
      setSummary(res);
      if (!res.dryRun) {
        void queryClient.invalidateQueries({ queryKey: ['persons'] });
        void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
        toast.success(t('integrations.ui.importDone'));
      }
    },
    onError: (e) => {
      setSummary(null);
      setError(errorMessage(e, t('common.error')));
    },
  });

  const template = useMutation({
    mutationFn: async (format: 'xlsx' | 'csv') => {
      const { blob, response } = await api.blob(`/import/persons/template?format=${format}`);
      downloadBlob(
        blob,
        filenameFromDisposition(
          response.headers.get('content-disposition'),
          `persons-template.${format}`,
        ),
      );
    },
    onError: (e) => toast.error(errorMessage(e, t('common.error'))),
  });

  const rowError = (key: string, params?: Record<string, string | number>) =>
    t.has(key as never) ? t(key as never, params as never) : key;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileSpreadsheet className="size-5 text-primary" /> {t('integrations.ui.importPeople')}
        </CardTitle>
        <CardDescription>{t('integrations.ui.importHint')}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => template.mutate('xlsx')}
            loading={template.isPending}
          >
            <Download /> {t('integrations.ui.templateXlsx')}
          </Button>
          <Button variant="outline" size="sm" onClick={() => template.mutate('csv')}>
            <Download /> {t('integrations.ui.templateCsv')}
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="sr-only"
            aria-label={t('integrations.ui.chooseFile')}
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setSummary(null);
              setError(null);
            }}
          />
          <Button variant="outline" onClick={() => fileRef.current?.click()}>
            <Upload /> {file ? file.name : t('integrations.ui.chooseFile')}
          </Button>
          <div className="flex items-center gap-2">
            <Checkbox
              id="imp-upd"
              checked={updateExisting}
              onCheckedChange={(v) => setUpdateExisting(v === true)}
            />
            <Label htmlFor="imp-upd" className="font-normal">
              {t('integrations.ui.updateExisting')}
            </Label>
          </div>
          <Button
            onClick={() => run.mutate(true)}
            loading={run.isPending && run.variables === true}
            disabled={!file || run.isPending}
          >
            <Play /> {t('integrations.ui.validate')}
          </Button>
        </div>

        {error && <Alert tone="danger">{error}</Alert>}

        {summary && (
          <div className="grid gap-4">
            <Alert tone={summary.failed > 0 ? 'warning' : 'success'} className="items-center">
              {summary.dryRun ? (
                t('integrations.ui.dryRunNotice')
              ) : (
                <CheckCircle2 className="size-4" />
              )}
              {!summary.dryRun && t('integrations.ui.importDone')}
            </Alert>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              <Stat label={t('integrations.ui.total')} value={summary.total} />
              <Stat label={t('integrations.ui.created')} value={summary.created} tone="success" />
              <Stat label={t('integrations.ui.updated')} value={summary.updated} />
              <Stat label={t('integrations.ui.unchanged')} value={summary.unchanged} />
              <Stat label={t('integrations.ui.skipped')} value={summary.skipped} />
              <Stat label={t('integrations.ui.failed')} value={summary.failed} tone="danger" />
            </div>
            {summary.duplicatesInFile > 0 && (
              <Alert tone="warning">
                {t('integrations.ui.duplicatesInFile', { count: summary.duplicatesInFile })}
              </Alert>
            )}
            {summary.rows.some((r) => r.action === 'ERROR' || r.action === 'SKIP') && (
              <div className="max-h-72 overflow-auto rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('integrations.ui.line')}</TableHead>
                      <TableHead>{t('persons.fields.employeeOrMemberNo')}</TableHead>
                      <TableHead>{t('integrations.ui.result')}</TableHead>
                      <TableHead>{t('integrations.ui.details')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {summary.rows
                      .filter((r) => r.action === 'ERROR' || r.action === 'SKIP')
                      .map((r) => (
                        <TableRow key={`${r.line}-${r.employeeOrMemberNo}`}>
                          <TableCell className="tabular-nums">{r.line}</TableCell>
                          <TableCell className="font-mono text-xs">
                            {r.employeeOrMemberNo}
                          </TableCell>
                          <TableCell>
                            <Badge tone={ACTION_TONE[r.action]}>{r.action}</Badge>
                          </TableCell>
                          <TableCell className="text-xs">
                            {r.errors.map((e, i) => (
                              <span key={i} className="block">
                                {e.column && (
                                  <span className="font-mono text-muted-foreground">
                                    {e.column}:{' '}
                                  </span>
                                )}
                                {rowError(e.key, e.params)}
                              </span>
                            ))}
                          </TableCell>
                        </TableRow>
                      ))}
                  </TableBody>
                </Table>
              </div>
            )}
            {summary.dryRun && (
              <div>
                <Button
                  onClick={() => run.mutate(false)}
                  loading={run.isPending && run.variables === false}
                  disabled={summary.created + summary.updated === 0 || run.isPending}
                >
                  <CheckCircle2 /> {t('integrations.ui.commit')}
                </Button>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function PhotoImport() {
  const t = useTranslations();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<PhotoImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useMutation({
    mutationFn: (dryRun: boolean) => {
      const form = new FormData();
      form.append('file', file!);
      form.append('dryRun', String(dryRun));
      return api.upload<PhotoImportResult>('POST', '/import/persons/photos', form);
    },
    onSuccess: (res) => {
      setError(null);
      setResult(res);
      if (!res.dryRun) {
        void queryClient.invalidateQueries({ queryKey: ['persons'] });
        toast.success(t('integrations.ui.importDone'));
      }
    },
    onError: (e) => {
      setResult(null);
      setError(errorMessage(e, t('common.error')));
    },
  });

  if (!can('person:capture_media')) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileArchive className="size-5 text-primary" /> {t('integrations.ui.importPhotos')}
        </CardTitle>
        <CardDescription>{t('integrations.ui.photosHint')}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            className="sr-only"
            aria-label={t('integrations.ui.chooseZip')}
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setResult(null);
              setError(null);
            }}
          />
          <Button variant="outline" onClick={() => fileRef.current?.click()}>
            <Upload /> {file ? file.name : t('integrations.ui.chooseZip')}
          </Button>
          <Button
            onClick={() => run.mutate(true)}
            loading={run.isPending && run.variables === true}
            disabled={!file || run.isPending}
          >
            <Play /> {t('integrations.ui.validate')}
          </Button>
        </div>
        {error && <Alert tone="danger">{error}</Alert>}
        {result && (
          <div className="grid gap-3">
            <div className="grid grid-cols-3 gap-2">
              <Stat label={t('integrations.ui.files')} value={result.files} />
              <Stat
                label={t('integrations.ui.matched')}
                value={result.matched.length}
                tone="success"
              />
              <Stat
                label={t('integrations.ui.unmatched')}
                value={result.unmatched.length + result.failed.length}
                tone="danger"
              />
            </div>
            {result.unmatched.length > 0 && (
              <Alert tone="warning" className="block">
                <p className="mb-1 font-medium">{t('integrations.ui.unmatched')}</p>
                <p className="font-mono text-xs break-all">{result.unmatched.join(', ')}</p>
              </Alert>
            )}
            {result.failed.length > 0 && (
              <Alert tone="danger" className="block">
                {result.failed.map((f) => (
                  <p key={f.file} className="font-mono text-xs">
                    {f.file}: {f.code}
                  </p>
                ))}
              </Alert>
            )}
            {result.dryRun ? (
              <div>
                <Button
                  onClick={() => run.mutate(false)}
                  loading={run.isPending && run.variables === false}
                  disabled={result.matched.length === 0 || run.isPending}
                >
                  <CheckCircle2 /> {t('integrations.ui.commit')}
                </Button>
              </div>
            ) : (
              <Alert tone="success">
                {t('integrations.ui.photosApplied', { count: result.applied })}
              </Alert>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function ImportTab() {
  const { can } = useAuth();
  if (!can('person:import')) return null;
  return (
    <div className="grid max-w-4xl gap-6">
      <PeopleImport />
      <PhotoImport />
    </div>
  );
}
