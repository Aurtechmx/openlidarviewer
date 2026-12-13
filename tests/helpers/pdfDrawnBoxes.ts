/**
 * pdfDrawnBoxes.ts (test helper, not a suite)
 *
 * Records every text box a PDF builder draws, on the pages it keeps, so a
 * layout test can check that nothing overlaps and nothing leaves the margins
 * in either page orientation.
 */
import { vi } from 'vitest';
import { PDFDocument, PDFPage, type PDFFont, type PDFImage } from 'pdf-lib';

export interface DrawnBox {
  readonly text: string;
  readonly size: number;
  readonly x: number;
  readonly y: number;
  readonly right: number;
  readonly rotated: boolean;
  readonly page: PDFPage;
}

/** A rectangle or image drawn on a page: its box, its border width (0 for none) and whether it is an image. */
export interface DrawnRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly border: number;
  readonly image: boolean;
  readonly page: PDFPage;
}

/** Run `build` and return the text boxes, rectangles and images it drew on pages it did not later remove. */
export async function drawnBoxes<T>(build: () => Promise<T>): Promise<{ boxes: DrawnBox[]; rects: DrawnRect[]; result: T }> {
  const boxes: DrawnBox[] = [];
  const rects: DrawnRect[] = [];
  type R = { x?: number; y?: number; width?: number; height?: number; borderWidth?: number; borderColor?: unknown };
  const origRect = PDFPage.prototype.drawRectangle;
  const spyRect = vi.spyOn(PDFPage.prototype, 'drawRectangle').mockImplementation(function (this: PDFPage, o?: R) {
    rects.push({ x: o?.x ?? 0, y: o?.y ?? 0, w: o?.width ?? 0, h: o?.height ?? 0, border: o?.borderColor !== undefined ? (o?.borderWidth ?? 1) : 0, image: false, page: this });
    return origRect.call(this, o as never);
  });
  const origImage = PDFPage.prototype.drawImage;
  const spyImage = vi.spyOn(PDFPage.prototype, 'drawImage').mockImplementation(function (this: PDFPage, img: PDFImage, o?: R) {
    rects.push({ x: o?.x ?? 0, y: o?.y ?? 0, w: o?.width ?? 0, h: o?.height ?? 0, border: 0, image: true, page: this });
    return origImage.call(this, img, o as never);
  });
  const removed = new Set<PDFPage>();
  const orig = PDFPage.prototype.drawText;
  const spy = vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, t: string, o?: { size?: number; x?: number; y?: number; rotate?: unknown; font?: PDFFont }) {
    const size = o?.size ?? 12;
    const w = o?.font ? o.font.widthOfTextAtSize(t, size) : 0;
    boxes.push({ text: t, size, x: o?.x ?? 0, y: o?.y ?? 0, right: (o?.x ?? 0) + w, rotated: o?.rotate !== undefined, page: this });
    return orig.call(this, t, o as never);
  });
  const origRemove = PDFDocument.prototype.removePage;
  const spyRemove = vi.spyOn(PDFDocument.prototype, 'removePage').mockImplementation(function (this: PDFDocument, i: number) {
    removed.add(this.getPage(i));
    return origRemove.call(this, i);
  });
  try {
    const result = await build();
    return { boxes: boxes.filter((b) => !removed.has(b.page)), rects: rects.filter((r) => !removed.has(r.page)), result };
  } finally {
    spy.mockRestore();
    spyRect.mockRestore();
    spyImage.mockRestore();
    spyRemove.mockRestore();
  }
}

/** Pairs of upright, non-blank text boxes on one page whose ink boxes overlap. */
export function overlappingText(boxes: readonly DrawnBox[], skip: (b: DrawnBox) => boolean = () => false): string[] {
  const out: string[] = [];
  for (const p of new Set(boxes.map((b) => b.page))) {
    const on = boxes.filter((b) => b.page === p && !b.rotated && b.text.trim() !== '' && !skip(b));
    for (let i = 0; i < on.length; i++) for (let j = i + 1; j < on.length; j++) {
      const a = on[i]!, b = on[j]!;
      const x = Math.min(a.right, b.right) - Math.max(a.x, b.x);
      const y = Math.min(a.y + a.size * 0.7, b.y + b.size * 0.7) - Math.max(a.y, b.y);
      if (x > 0.5 && y > 0.5) out.push(`${a.text} | ${b.text}`);
    }
  }
  return out;
}

/** Upright text boxes that cross the page's left, right or bottom margin, in points, or its top edge. */
export function outsideMargins(boxes: readonly DrawnBox[], m: { left: number; right: number; bottom: number }): string[] {
  return boxes.filter((b) => !b.rotated && b.text.trim() !== '').flatMap((b) => {
    const w = b.page.getWidth(), h = b.page.getHeight();
    return b.x < m.left - 0.5 || b.right > w - m.right + 0.5 || b.y < m.bottom - 0.5 || b.y + b.size * 0.7 > h ? [`${b.text} at ${b.x.toFixed(1)}..${b.right.toFixed(1)}, ${b.y.toFixed(1)} on ${w.toFixed(0)}x${h.toFixed(0)}`] : [];
  });
}

/** Each page's [width, height], rounded to a hundredth of a point. */
export async function pageSizes(bytes: Uint8Array): Promise<Array<[number, number]>> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => [Math.round(p.getWidth() * 100) / 100, Math.round(p.getHeight() * 100) / 100]);
}
