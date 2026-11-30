import { cookies, headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { getMessages, pickLocale } from '@670pass/i18n';
import { DEFAULT_TIMEZONE, LOCALE_COOKIE_NAME } from '@670pass/shared';

/**
 * Locale resolution (no URL prefix): the NEXT_LOCALE cookie — written when the user picks a language
 * in the top bar and mirrored to their profile — then the browser's Accept-Language, then English.
 */
export default getRequestConfig(async () => {
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  const locale = pickLocale({
    cookie: cookieStore.get(LOCALE_COOKIE_NAME)?.value,
    acceptLanguage: headerStore.get('accept-language'),
  });
  return {
    locale,
    messages: getMessages(locale) as unknown as Record<string, unknown>,
    timeZone: DEFAULT_TIMEZONE,
  };
});
