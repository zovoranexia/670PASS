import type { ReactElement } from 'react';
import { render, type RenderResult } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, type Locale } from '@670pass/i18n';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ThemeProvider } from '@/lib/theme';

/** Renders with real translations (the same dictionaries the app ships), React Query and tooltips. */
export function renderWithIntl(ui: ReactElement, locale: Locale = 'en'): RenderResult {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={getMessages(locale) as unknown as Record<string, unknown>}
    >
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <TooltipProvider>{ui}</TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}
