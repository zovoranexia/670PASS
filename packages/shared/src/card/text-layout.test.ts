import { describe, expect, it } from 'vitest';
import { TEXT_LINE_HEIGHT, fitFontSize, wrapText } from './text-layout';

/** Monospace-ish stub: every character is 0.5 em wide. */
const measure = (text: string, size: number) => text.length * size * 0.5;

describe('wrapText', () => {
  it('keeps short text on one line and honours explicit newlines', () => {
    expect(wrapText('Maria da Silva', 1000, 10, measure)).toEqual(['Maria da Silva']);
    expect(wrapText('A\nB', 1000, 10, measure)).toEqual(['A', 'B']);
  });

  it('wraps greedily at word boundaries', () => {
    // 10px font → 5px per char; 50px box fits 10 chars
    expect(wrapText('aaaa bbbb cccc', 50, 10, measure)).toEqual(['aaaa bbbb', 'cccc']);
  });

  it('splits a word that is wider than the box by character', () => {
    expect(wrapText('abcdefghijkl', 30, 10, measure)).toEqual(['abcdef', 'ghijkl']);
  });

  it('never returns an empty list', () => {
    expect(wrapText('', 100, 10, measure)).toEqual(['']);
  });
});

describe('fitFontSize', () => {
  it('returns the maximum when the text already fits', () => {
    expect(fitFontSize('Short', 500, 40, 20, 4, measure)).toBe(20);
  });

  it('shrinks until the text fits the box width without splitting words', () => {
    const size = fitFontSize('Maria da Silva Pereira Soares', 100, 20, 20, 4, measure);
    expect(size).toBeLessThan(20);
    expect(size).toBeGreaterThanOrEqual(4);
    const lines = wrapText('Maria da Silva Pereira Soares', 100, size, measure);
    expect(lines.length * size * TEXT_LINE_HEIGHT).toBeLessThanOrEqual(20.5);
  });

  it('never goes below the minimum', () => {
    expect(fitFontSize('x'.repeat(500), 50, 10, 20, 6, measure)).toBe(6);
  });
});
