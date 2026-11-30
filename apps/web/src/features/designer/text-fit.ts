let ctx: CanvasRenderingContext2D | null = null;

function context(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  ctx ??= document.createElement('canvas').getContext('2d');
  return ctx;
}

export interface FontSpec {
  family: string;
  weight: number;
  italic: boolean;
  letterSpacingPx?: number;
}

export function measureTextWidth(text: string, sizePx: number, font: FontSpec): number {
  const c = context();
  if (!c) return text.length * sizePx * 0.55;
  c.font = `${font.italic ? 'italic ' : ''}${font.weight} ${sizePx}px "${font.family}"`;
  return c.measureText(text).width + (font.letterSpacingPx ?? 0) * Math.max(0, text.length - 1);
}

/**
 * Largest font size (≤ `maxPx`, ≥ `minPx`) at which every line of `text` fits `widthPx` and the
 * wrapped block fits `heightPx`. Used for the "auto-shrink" option so long names never overflow.
 */
export function fitFontSize(
  text: string,
  widthPx: number,
  heightPx: number,
  maxPx: number,
  minPx: number,
  font: FontSpec,
): number {
  if (!text) return maxPx;
  let size = maxPx;
  const lineHeight = 1.15;
  while (size > minPx) {
    const lines = text.split('\n');
    let totalLines = 0;
    let fits = true;
    for (const line of lines) {
      const w = measureTextWidth(line, size, font);
      // wrap greedily by words to count lines
      if (w <= widthPx) {
        totalLines += 1;
        continue;
      }
      const words = line.split(/\s+/);
      let current = '';
      let n = 1;
      for (const word of words) {
        const candidate = current ? `${current} ${word}` : word;
        if (measureTextWidth(candidate, size, font) <= widthPx) current = candidate;
        else {
          if (measureTextWidth(word, size, font) > widthPx) fits = false;
          n += current ? 1 : 0;
          current = word;
        }
      }
      totalLines += n;
    }
    if (fits && totalLines * size * lineHeight <= heightPx + 0.5) return size;
    size -= Math.max(0.25, size * 0.04);
  }
  return minPx;
}
