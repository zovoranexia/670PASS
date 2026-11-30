import type { BrandingDto } from './types';

/** Server-side call to the API (inside the deployment network) for public, unauthenticated data. */
export async function fetchBranding(): Promise<BrandingDto | null> {
  const base = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';
  try {
    const res = await fetch(`${base}/api/v1/branding`, {
      next: { revalidate: 30 },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    return (await res.json()) as BrandingDto;
  } catch {
    return null;
  }
}
