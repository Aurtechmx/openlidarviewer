/**
 * profileText.ts: text fitting for the profile sheet set, against the font's
 * real metrics and WinAnsi-safe first, as the Classic faces need.
 */
import type { PDFFont } from 'pdf-lib';
import { winAnsiSafe, wrapToWidth } from '../../winAnsiText';
import { noteFit } from '../../export/sheetKit/primitives';

/** Greedy word wrap against the font's real metrics. WinAnsi-safe first. */
export function wrapText(s: string, font: PDFFont, size: number, maxW: number): string[] {
  const words = winAnsiSafe(s).split(/\s+/).filter((w) => w !== '');
  if (words.length === 0) return [];
  const out: string[] = [];
  let line = '';
  for (const w of words) {
    const next = line === '' ? w : `${line} ${w}`;
    if (font.widthOfTextAtSize(next, size) <= maxW) {
      line = next;
    } else {
      if (line !== '') out.push(line);
      // A word wider than the line, such as a CRS name joined by underscores, breaks where the line ends.
      const parts = wrapToWidth(w, (t) => font.widthOfTextAtSize(t, size), maxW);
      out.push(...parts.slice(0, -1));
      line = parts.at(-1) ?? '';
    }
  }
  if (line !== '') out.push(line);
  return out;
}

/** Trim to fit `maxW`, marking the trim so a truncated id never reads whole. */
/** {@link clipText}, saying in `notes` when it cut `s` (see `noteFit`). */
export function clipNoted(s: string, font: PDFFont, size: number, maxW: number, notes: string[] | undefined, field: string): string {
  const shown = clipText(s, font, size, maxW);
  if (shown !== winAnsiSafe(s)) noteFit(notes, field, shown);
  return shown;
}

export function clipText(s: string, font: PDFFont, size: number, maxW: number): string {
  const safe = winAnsiSafe(s);
  if (font.widthOfTextAtSize(safe, size) <= maxW) return safe;
  let cut = safe;
  while (cut.length > 1 && font.widthOfTextAtSize(`${cut}...`, size) > maxW) {
    cut = cut.slice(0, -1);
  }
  return `${cut}...`;
}
