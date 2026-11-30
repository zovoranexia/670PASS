import type { MetadataRoute } from 'next';

/** Installable offline scanner: opens straight into /scan. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: '670PASS Verifier',
    short_name: '670PASS',
    description: 'ID card verification — works offline',
    start_url: '/scan',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#f6f9fa',
    theme_color: '#0b4f5c',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      {
        src: '/icons/icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };
}
