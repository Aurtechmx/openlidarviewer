/**
 * drawnLines.ts: the lines a PDF build draws, with the width of each in its own
 * font, and the check that a long title is whole on the page.
 */
import { PDFPage, type PDFFont } from 'pdf-lib';
import { expect, vi } from 'vitest';

export interface Line { readonly text: string; readonly page: unknown; readonly y: number; readonly size: number; readonly right: number; readonly pageWidth: number }

/** Every line drawn while `build` runs, in order. */
export async function drawn(build: () => Promise<unknown>): Promise<Line[]> {
  const lines: Line[] = [];
  const draw = PDFPage.prototype.drawText;
  const spy = vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, text, options = {}) {
    const { x = 0, y = 0, size = 24 } = options;
    lines.push({ text, page: this, y, size, right: x + (options.font as PDFFont).widthOfTextAtSize(text, size), pageWidth: this.getWidth() });
    draw.call(this, text, options);
  });
  try { await build(); } finally { spy.mockRestore(); }
  return lines;
}

/** The lines the title takes: those from the first that starts it to the one that ends it. */
function titleOf(lines: readonly Line[], name: string): Line[] {
  const all = name.replace(/\s/g, '');
  const from = lines.findIndex((l) => all.startsWith(l.text.replace(/\s/g, '')) && l.text.length > 8);
  const out: Line[] = [];
  for (let i = from, got = ''; i < lines.length && got !== all; i++) { out.push(lines[i]!); got += lines[i]!.text.replace(/\s/g, ''); }
  return out;
}

/** The whole name is on the page, line under line, and what follows is below it. */
export function expectWholeTitle(lines: readonly Line[], name: string): void {
  const title = titleOf(lines, name);
  expect(title.map((l) => l.text).join('').replace(/\s/g, '')).toBe(name.replace(/\s/g, ''));
  for (const l of title) expect(l.right).toBeLessThanOrEqual(l.pageWidth - 36);
  title.slice(1).forEach((l, i) => expect(title[i]!.y - l.y).toBeGreaterThanOrEqual(l.size));
  const last = title.at(-1)!, next = lines[lines.indexOf(last) + 1]!;
  expect(last.y - next.y).toBeGreaterThanOrEqual(next.size);
}
