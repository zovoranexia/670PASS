import path from 'node:path';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

/** The API is reached through same-origin `/api/*` so the HttpOnly refresh cookie just works. */
const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  // The capture studio and the QR scanner need the camera; nothing else needs sensors.
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(), payment=()' },
];

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  reactStrictMode: true,
  // Monorepo: trace workspace packages (@670pass/*) into the standalone bundle.
  outputFileTracingRoot: path.join(import.meta.dirname, '../../'),
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_INTERNAL_URL}/api/:path*` }];
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  // Konva ships a Node build that requires the optional native `canvas`; the browser build does not.
  turbopack: { resolveAlias: { canvas: { browser: './src/lib/empty-module.ts' } } },
};

export default withNextIntl(nextConfig);
