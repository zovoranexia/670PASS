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
  // socket.io-client always requests "/socket.io/?…" (trailing slash). Next's default 308 to the
  // slash-less form makes the rewrite below hit "/socket.io" on the API, which answers 404, so the
  // Backoffice would silently fall back to polling-only refreshes.
  skipTrailingSlashRedirect: true,
  // Monorepo: trace workspace packages (@670pass/*) into the standalone bundle.
  outputFileTracingRoot: path.join(import.meta.dirname, '../../'),
  async rewrites() {
    return [
      { source: '/api/:path*', destination: `${API_INTERNAL_URL}/api/:path*` },
      // live updates (Socket.IO); in production nginx routes /socket.io straight to the API
      // `:slash(/)` keeps the trailing slash: with `/socket.io/:path*` an empty :path* would drop it
      // ("/socket.io"), which the engine.io server does not serve.
      { source: '/socket.io:slash(/)', destination: `${API_INTERNAL_URL}/socket.io:slash` },
    ];
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  // Konva ships a Node build that requires the optional native `canvas`; the browser build does not.
  turbopack: { resolveAlias: { canvas: { browser: './src/lib/empty-module.ts' } } },
};

export default withNextIntl(nextConfig);
