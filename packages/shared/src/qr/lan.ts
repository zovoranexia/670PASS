import { z } from 'zod';

/** LAN_ONLY mode: the QR holds an internal URL such as https://670pass.org.local/verify/{token}. */
export const VERIFICATION_TOKEN_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const verificationTokenSchema = z
  .string()
  .regex(VERIFICATION_TOKEN_PATTERN, { message: 'validation.invalidToken' });

export function buildVerifyUrl(baseUrl: string, token: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  return `${base}/verify/${encodeURIComponent(token)}`;
}

/** Extracts a verification token from a scanned URL (`.../verify/<token>`) or a bare token. */
export function extractVerificationToken(scanned: string): string | null {
  const text = scanned.trim();
  if (VERIFICATION_TOKEN_PATTERN.test(text)) return text.toLowerCase();
  try {
    const url = new URL(text);
    const match = /\/verify\/([^/?#]+)\/?$/.exec(url.pathname);
    const candidate = match?.[1] ? decodeURIComponent(match[1]) : null;
    return candidate && VERIFICATION_TOKEN_PATTERN.test(candidate) ? candidate.toLowerCase() : null;
  } catch {
    return null;
  }
}
