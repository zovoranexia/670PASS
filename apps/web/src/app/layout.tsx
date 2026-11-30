import type { Metadata, Viewport } from 'next';
import type { CSSProperties, ReactNode } from 'react';
import '@fontsource-variable/inter';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages } from 'next-intl/server';
import { LOCALE_META, type Locale } from '@670pass/i18n';
import { Providers } from '@/components/providers';
import { fetchBranding } from '@/lib/server-api';
import { THEME_INIT_SCRIPT } from '@/lib/theme';
import { readableForeground } from '@/lib/utils';
import './globals.css';

const HEX = /^#[0-9a-f]{6}$/i;

export async function generateMetadata(): Promise<Metadata> {
  const branding = await fetchBranding();
  const name = branding?.orgShortName || '670PASS';
  return {
    title: { default: name, template: `%s · ${name}` },
    description: 'ID card management system',
    applicationName: '670PASS',
    manifest: '/manifest.webmanifest',
    icons: branding?.faviconUrl ? { icon: branding.faviconUrl } : undefined,
  };
}

export const viewport: Viewport = {
  themeColor: '#0b4f5c',
  width: 'device-width',
  initialScale: 1,
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [locale, messages, branding] = await Promise.all([
    getLocale(),
    getMessages(),
    fetchBranding(),
  ]);

  // White-label colours are applied server-side as CSS variables (validated: they come from settings
  // but are interpolated into a style attribute).
  const style: CSSProperties & Record<string, string> = {};
  if (branding && HEX.test(branding.primaryColor)) {
    style['--brand-primary'] = branding.primaryColor;
    style['--brand-primary-fg'] = readableForeground(branding.primaryColor);
  }
  if (branding && HEX.test(branding.secondaryColor))
    style['--brand-accent'] = branding.secondaryColor;

  return (
    <html lang={LOCALE_META[locale as Locale].htmlLang} style={style} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-dvh antialiased">
        <NextIntlClientProvider locale={locale} messages={messages}>
          <Providers>{children}</Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
