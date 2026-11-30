import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { GlobalFonts } from '@napi-rs/canvas';

let registered = false;

/**
 * Registers the bundled Inter (the designer's default typeface) with the canvas engine so a card
 * renders the same on every server regardless of which system fonts are installed.
 * Georgia / Arial / Times New Roman etc. are used when the OS has them, otherwise the stack falls
 * back (see `fontStack`).
 */
export function ensureFonts(): void {
  if (registered) return;
  registered = true;
  try {
    const require = createRequire(import.meta.url);
    const dir = join(dirname(require.resolve('@fontsource/inter/package.json')), 'files');
    if (!existsSync(dir)) return;
    const wanted = readdirSync(dir).filter((f) =>
      /^inter-latin(-ext)?-(400|500|600|700)-(normal|italic)\.woff$/.test(f),
    );
    for (const file of wanted) GlobalFonts.registerFromPath(join(dir, file), 'Inter');
  } catch {
    // a missing font package must never stop printing: the generic sans-serif fallback is used
  }
}

const STACKS: Record<string, string> = {
  Inter: 'Inter, "Segoe UI", Arial, sans-serif',
  Arial: 'Arial, "Liberation Sans", Inter, sans-serif',
  Helvetica: 'Helvetica, Arial, "Liberation Sans", Inter, sans-serif',
  Georgia: 'Georgia, "DejaVu Serif", "Liberation Serif", serif',
  'Times New Roman': '"Times New Roman", "Liberation Serif", "DejaVu Serif", serif',
  Verdana: 'Verdana, "DejaVu Sans", Inter, sans-serif',
  'Courier New': '"Courier New", "Liberation Mono", "DejaVu Sans Mono", monospace',
};

/** CSS font-family list for a template font name, with sensible fallbacks for Linux servers. */
export function fontStack(family: string): string {
  return STACKS[family] ?? `"${family.replace(/"/g, '')}", Inter, sans-serif`;
}
