/**
 * Text layout shared by the web preview and the server-side 300 DPI renderer, so a name that is
 * shrunk or wrapped on screen is shrunk and wrapped identically on the printed card.
 * `measure` is injected: the browser uses a 2D canvas, the server uses @napi-rs/canvas.
 */
export type MeasureText = (text: string, sizePx: number) => number;

/** Line height as a multiple of the font size (matches the designer canvas). */
export const TEXT_LINE_HEIGHT = 1.15;

/** Greedy word wrap honouring explicit newlines; a single over-long word is split by character. */
export function wrapText(
  text: string,
  maxWidthPx: number,
  sizePx: number,
  measure: MeasureText,
): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    if (measure(paragraph, sizePx) <= maxWidthPx || paragraph.trim() === '') {
      lines.push(paragraph);
      continue;
    }
    let current = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = current ? `${current} ${word}` : word;
      if (measure(candidate, sizePx) <= maxWidthPx) {
        current = candidate;
        continue;
      }
      if (current) lines.push(current);
      current = '';
      if (measure(word, sizePx) <= maxWidthPx) {
        current = word;
        continue;
      }
      // the word alone is wider than the box: break it by characters
      let chunk = '';
      for (const char of word) {
        if (chunk && measure(chunk + char, sizePx) > maxWidthPx) {
          lines.push(chunk);
          chunk = char;
        } else chunk += char;
      }
      current = chunk;
    }
    if (current) lines.push(current);
  }
  return lines.length > 0 ? lines : [''];
}

/**
 * Largest font size in [minPx, maxPx] at which the text — wrapped — fits the box without splitting
 * any word. Used for the "shrink text automatically" option.
 */
export function fitFontSize(
  text: string,
  boxWidthPx: number,
  boxHeightPx: number,
  maxPx: number,
  minPx: number,
  measure: MeasureText,
): number {
  if (!text) return maxPx;
  let size = maxPx;
  while (size > minPx) {
    const words = text.split(/\s+/).filter(Boolean);
    const wordsFit = words.every((w) => measure(w, size) <= boxWidthPx);
    const lines = wrapText(text, boxWidthPx, size, measure);
    if (wordsFit && lines.length * size * TEXT_LINE_HEIGHT <= boxHeightPx + 0.5) return size;
    size -= Math.max(0.25, size * 0.04);
  }
  return minPx;
}
