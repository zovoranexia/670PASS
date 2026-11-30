'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import {
  AlertTriangle,
  type CheckCircle2,
  Clock,
  RefreshCw,
  ScanLine,
  ShieldAlert,
  ShieldCheck,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { formatDateTime, formatIsoDate, type Locale } from '@670pass/i18n';
import { OfflineQrError, extractVerificationToken, type RevocationList } from '@670pass/shared';
import { Alert, Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/form-controls';
import { AuthImage } from '@/components/shared/common';
import { QrScanner } from '@/components/verify/qr-scanner';
import { ApiError, api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  CRL_STALE_DAYS,
  crlAgeDays,
  isOfflineQr,
  verifyCache,
  verifyCrl,
  verifyOfflineQr,
  type CachedCrl,
  type OfflineResult,
  type PublicKeyInfo,
} from '@/lib/offline-verify';
import type { VerificationResult } from '@/lib/types';
import { cn } from '@/lib/utils';

type Outcome = VerificationResult['outcome'];

interface Shown {
  source: 'server' | 'offline';
  outcome: Outcome;
  name: string | null;
  department: string | null;
  serial: string | null;
  expiry: string | null;
  status: string | null;
  photoPath: string | null;
  warnings: string[];
}

const TONE: Record<Outcome, { box: string; icon: typeof CheckCircle2 }> = {
  VALID: { box: 'border-success/50 bg-success/10 text-success', icon: ShieldCheck },
  REVOKED: { box: 'border-destructive/50 bg-destructive/10 text-destructive', icon: XCircle },
  EXPIRED: { box: 'border-warning/50 bg-warning/10 text-warning', icon: Clock },
  NOT_ISSUED: { box: 'border-warning/50 bg-warning/10 text-warning', icon: AlertTriangle },
  NOT_FOUND: { box: 'border-destructive/50 bg-destructive/10 text-destructive', icon: ShieldAlert },
  SIGNATURE_INVALID: {
    box: 'border-destructive/50 bg-destructive/10 text-destructive',
    icon: ShieldAlert,
  },
};

function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    setOnline(navigator.onLine);
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}

const isNetworkError = (e: unknown) =>
  e instanceof TypeError || (e instanceof DOMException && e.name === 'AbortError');

/**
 * Card verification: camera scan or manual entry. Online scans are checked by the server; offline
 * signed codes are verified on the device against the cached public keys and revocation list.
 */
export function VerifierPanel({
  standalone = false,
  initialCode,
}: {
  standalone?: boolean;
  initialCode?: string;
}) {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const { status: authStatus, can } = useAuth();
  const online = useOnline();
  const [active, setActive] = useState(false);
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<Shown | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [crl, setCrl] = useState<CachedCrl | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState(false);
  const didInitial = useRef(false);

  const authed = authStatus === 'authenticated' && can('verify:scan');

  // service worker (installable offline scanner) — production only
  useEffect(() => {
    if (process.env.NODE_ENV === 'production' && 'serviceWorker' in navigator)
      void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
    setCrl(verifyCache.crl());
  }, []);

  /** Refresh public keys (public endpoint) and the signed revocation list (needs a session). */
  const sync = useCallback(async () => {
    if (!navigator.onLine) return;
    setSyncing(true);
    setSyncError(false);
    try {
      const res = await fetch('/api/v1/verify/keys', { credentials: 'same-origin' });
      if (!res.ok) throw new Error('keys');
      const { keys } = (await res.json()) as { keys: PublicKeyInfo[] };
      verifyCache.saveKeys(keys);
      if (authed) {
        const data = await api.get<{ crl: RevocationList; signature: string }>('/verify/crl');
        // only trust (and cache) a list whose signature checks out against the keys we just fetched
        if (await verifyCrl(data.crl, data.signature, keys))
          verifyCache.saveCrl(data.crl, data.signature);
        else setSyncError(true);
      }
      setCrl(verifyCache.crl());
    } catch {
      setSyncError(true);
    } finally {
      setSyncing(false);
    }
  }, [authed]);

  useEffect(() => {
    if (online && authStatus !== 'loading') void sync();
  }, [online, authStatus, sync]);

  const fromOffline = (r: OfflineResult): Shown => {
    const warnings: string[] = [];
    if (r.unknownKey) warnings.push(t('verify.unknownKey'));
    if (r.crlMissing) warnings.push(t('verify.crlMissing'));
    else if (r.crlAgeDays !== null && r.crlAgeDays >= CRL_STALE_DAYS)
      warnings.push(t('verify.crlStale', { days: r.crlAgeDays }));
    // Never show identity details from a code whose signature did not verify: they are attacker-controlled.
    const trusted = r.outcome !== 'SIGNATURE_INVALID' ? r.payload : null;
    return {
      source: 'offline',
      outcome: r.outcome,
      name: trusted?.name ?? null,
      department: trusted?.dept ?? null,
      serial: trusted?.serial ?? null,
      expiry: trusted?.expiry ?? null,
      status: null,
      photoPath: null,
      warnings,
    };
  };

  const check = useCallback(
    async (raw: string) => {
      const code = raw.trim();
      if (!code) return;
      setBusy(true);
      setError(null);
      setShown(null);
      try {
        const offlineSigned = isOfflineQr(code);
        // 1) server (authoritative, includes the portrait) when we can reach it
        if (authed && navigator.onLine) {
          try {
            const r = await api.post<VerificationResult>('/verify/scan', { code });
            setShown({
              source: 'server',
              outcome: r.outcome,
              name: r.holder?.fullName ?? null,
              department: r.holder?.department ?? null,
              serial: r.card?.serial ?? null,
              expiry: r.card?.expiryDate ?? null,
              status: r.card?.status ?? null,
              photoPath: r.holder?.photoPath ? r.holder.photoPath.replace(/^\/api\/v1/, '') : null,
              warnings: [],
            });
            return;
          } catch (e) {
            if (!(isNetworkError(e) && offlineSigned)) throw e;
            // network dropped mid-scan: fall through to the on-device check
          }
        }
        // 2) on-device verification of signed codes
        if (offlineSigned) {
          setShown(fromOffline(await verifyOfflineQr(code)));
          return;
        }
        // 3) a plain URL / token needs the server
        if (!extractVerificationToken(code)) setError(t('verify.unsupportedCode'));
        else setError(navigator.onLine ? t('verify.signInRequired') : t('verify.networkRequired'));
      } catch (e) {
        if (e instanceof OfflineQrError) setError(t('verify.unsupportedCode'));
        else if (e instanceof ApiError) setError(e.message);
        else setError(t('common.error'));
      } finally {
        setBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [authed, t],
  );

  useEffect(() => {
    if (initialCode && !didInitial.current && authStatus !== 'loading') {
      didInitial.current = true;
      void check(initialCode);
    }
  }, [initialCode, authStatus, check]);

  const reset = () => {
    setShown(null);
    setError(null);
    setManual('');
    setActive(true);
  };

  const age = crlAgeDays(crl);
  const tone = shown ? TONE[shown.outcome] : null;

  return (
    <div className="mx-auto grid w-full max-w-lg gap-5">
      {(!online || shown?.source === 'offline') && (
        <Alert tone="warning" className="items-center">
          <WifiOff className="size-4 shrink-0" /> {t('verify.offlineMode')}
        </Alert>
      )}

      {!shown && (
        <>
          <QrScanner
            active={active}
            onActiveChange={setActive}
            onScan={(text) => void check(text)}
          />
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void check(manual);
            }}
          >
            <Input
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              placeholder={t('verify.enterToken')}
              aria-label={t('verify.enterToken')}
              autoComplete="off"
              spellCheck={false}
            />
            <Button type="submit" variant="outline" loading={busy} disabled={!manual.trim()}>
              <ScanLine /> {t('verify.check')}
            </Button>
          </form>
        </>
      )}

      {error && (
        <Alert tone="danger" className="items-center justify-between">
          <span>{error}</span>
          {!authed && online && authStatus === 'anonymous' && (
            <Button asChild size="sm" variant="outline">
              <Link href={`/login?next=${standalone ? '/scan' : '/verify'}`}>
                {t('auth.login')}
              </Link>
            </Button>
          )}
        </Alert>
      )}

      {shown && tone && (
        <Card className={cn('border-2', tone.box)}>
          <CardContent className="grid gap-4 p-5">
            <div className="flex items-center gap-3">
              <tone.icon className="size-10 shrink-0" strokeWidth={1.6} />
              <p className="text-xl font-semibold">
                {t(`enums.verificationOutcome.${shown.outcome}`)}
              </p>
            </div>
            {(shown.name || shown.serial) && (
              <div className="flex gap-4 rounded-lg bg-card p-3 text-card-foreground">
                {shown.photoPath && (
                  <AuthImage
                    path={shown.photoPath}
                    alt={shown.name ?? ''}
                    className="aspect-[3/4] w-24 shrink-0 rounded-md object-cover"
                  />
                )}
                <dl className="grid min-w-0 flex-1 content-start gap-2 text-sm">
                  {shown.name && (
                    <div>
                      <dt className="text-xs text-muted-foreground">{t('verify.result.name')}</dt>
                      <dd className="text-base font-semibold break-words">{shown.name}</dd>
                    </div>
                  )}
                  {shown.department && (
                    <div>
                      <dt className="text-xs text-muted-foreground">{t('verify.result.unit')}</dt>
                      <dd className="font-medium">{shown.department}</dd>
                    </div>
                  )}
                  {shown.serial && (
                    <div>
                      <dt className="text-xs text-muted-foreground">{t('verify.result.serial')}</dt>
                      <dd className="font-mono font-medium">{shown.serial}</dd>
                    </div>
                  )}
                  {shown.expiry && (
                    <div>
                      <dt className="text-xs text-muted-foreground">{t('verify.result.expiry')}</dt>
                      <dd className="font-medium">{formatIsoDate(shown.expiry, locale)}</dd>
                    </div>
                  )}
                </dl>
              </div>
            )}
            {shown.warnings.map((w) => (
              <Alert key={w} tone="warning" className="text-foreground">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {w}
              </Alert>
            ))}
            <Button size="lg" onClick={reset} className="text-primary-foreground">
              <ScanLine /> {t('verify.scanAgain')}
            </Button>
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3 text-xs text-muted-foreground">
        <span>
          {crl
            ? t('verify.crlUpdated', { time: formatDateTime(crl.fetchedAt, locale) })
            : t('verify.crlMissing')}
          {age !== null && age >= CRL_STALE_DAYS && (
            <span className="ms-2 font-medium text-warning">
              {t('verify.crlStale', { days: age })}
            </span>
          )}
          {syncError && (
            <span className="ms-2 font-medium text-destructive">{t('verify.syncFailed')}</span>
          )}
        </span>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void sync()}
          loading={syncing}
          disabled={!online}
        >
          {!syncing && <RefreshCw />} {t('verify.updateCrl')}
        </Button>
      </div>
    </div>
  );
}
