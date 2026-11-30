// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * next-intl's types check that a key EXISTS but not that its {placeholders} are supplied. A call such as
 * t('errors.activeCardExists') for "…card ({serial})…" would throw at render time. This guards against it.
 */
const webRoot = join(__dirname, '..');
const en = JSON.parse(
  readFileSync(join(webRoot, '../../packages/i18n/locales/en.json'), 'utf8'),
) as Record<string, unknown>;

const flat: Record<string, string> = {};
(function walk(o: Record<string, unknown>, prefix: string) {
  for (const [k, v] of Object.entries(o)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') walk(v as Record<string, unknown>, key);
    else flat[key] = String(v);
  }
})(en, '');
const hasParams = (text: string) => /\{\w+/.test(text);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe('translation placeholders', () => {
  it('never calls a message that needs parameters without them', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(join(webRoot, 'src'))) {
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/\bt\(\s*(['`])([^'`$]+)\1\s*\)/g)) {
        const arg = match[2]!;
        // full key, or a namespace-relative suffix; only flag when EVERY candidate needs params
        const candidates = Object.keys(flat).filter(
          (key) => key === arg || key.endsWith(`.${arg}`),
        );
        if (candidates.length > 0 && candidates.every((key) => hasParams(flat[key]!))) {
          offenders.push(`${relative(webRoot, file)}: t('${arg}') → "${flat[candidates[0]!]}"`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('has no angle brackets (ICU would parse them as rich-text tags and render the raw key)', () => {
    const offenders = Object.entries(flat)
      .filter(([, text]) => /[<>]/.test(text))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });

  it('keeps the four dictionaries on identical placeholder sets for every key', () => {
    const locales = ['tet', 'pt', 'id'] as const;
    const problems: string[] = [];
    for (const locale of locales) {
      const other = JSON.parse(
        readFileSync(join(webRoot, `../../packages/i18n/locales/${locale}.json`), 'utf8'),
      ) as Record<string, unknown>;
      const otherFlat: Record<string, string> = {};
      (function walk(o: Record<string, unknown>, prefix: string) {
        for (const [k, v] of Object.entries(o)) {
          const key = prefix ? `${prefix}.${k}` : k;
          if (v && typeof v === 'object') walk(v as Record<string, unknown>, key);
          else otherFlat[key] = String(v);
        }
      })(other, '');
      for (const [key, text] of Object.entries(flat)) {
        const names = (s: string | undefined) =>
          [...(s ?? '').matchAll(/\{(\w+)\}/g)]
            .map((m) => m[1])
            .sort()
            .join(',');
        if (names(text) !== names(otherFlat[key])) problems.push(`${locale}:${key}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
