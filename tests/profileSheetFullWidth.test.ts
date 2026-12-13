/**
 * profileSheetFullWidth.test.ts: on a Light or Dark profile sheet the drawing
 * runs from the left page margin to the right one, in both orientations and
 * on both papers. The elevation figures, the band's row names, the relief and
 * the returns note sit inside that frame, clear of the ground and the line,
 * and the printed horizontal scale is the one the line is drawn at.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PDFPage } from 'pdf-lib';
import { buildProfilePdf } from '../src/render/measure/profilePdf';
import { PROFILE_TYPE } from '../src/render/measure/profileSheetPalette';
import { profileInput as input } from './helpers/profileOrientationInput';
import { drawnBoxes, outsideMargins, overlappingText, type DrawnBox } from './helpers/pdfDrawnBoxes';

const M = 48;
const PT_PER_M = 72 / 0.0254;

interface Svg { page: PDFPage; pts: Array<[number, number]>; stroke: number; fill: boolean }
interface Rule { page: PDFPage; x0: number; x1: number; y: number; w: number }

/** Every SVG path and line drawn, in page points (y up). */
function spyPaths(): { paths: Svg[]; rules: Rule[] } {
  const paths: Svg[] = [], rules: Rule[] = [];
  const svg = PDFPage.prototype.drawSvgPath;
  vi.spyOn(PDFPage.prototype, 'drawSvgPath').mockImplementation(function (this: PDFPage, d: string, o?: { x?: number; y?: number; borderWidth?: number; color?: unknown }) {
    const n = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    const pts: Array<[number, number]> = [];
    for (let i = 0; i + 1 < n.length; i += 2) pts.push([(o?.x ?? 0) + n[i]!, (o?.y ?? 0) - n[i + 1]!]);
    paths.push({ page: this, pts, stroke: o?.borderWidth ?? 0, fill: o?.color !== undefined });
    return svg.call(this, d, o as never);
  });
  const ln = PDFPage.prototype.drawLine;
  vi.spyOn(PDFPage.prototype, 'drawLine').mockImplementation(function (this: PDFPage, o: { start: { x: number; y: number }; end: { x: number; y: number }; thickness?: number }) {
    if (o.start.y === o.end.y) rules.push({ page: this, x0: Math.min(o.start.x, o.end.x), x1: Math.max(o.start.x, o.end.x), y: o.start.y, w: o.thickness ?? 1 });
    return ln.call(this, o as never);
  });
  return { paths, rules };
}

afterEach(() => { vi.restoreAllMocks(); });

const box = (b: DrawnBox) => ({ x0: b.x, x1: b.right, y0: b.y, y1: b.y + b.size * 0.7 });

describe('the styled profile drawing runs margin to margin', () => {
  for (const style of ['light', 'dark'] as const) {
    for (const paper of ['a3', 'tabloid'] as const) for (const orientation of ['landscape', 'portrait'] as const) {
      it(`${style} ${paper} ${orientation}`, async () => {
        const spied = spyPaths();
        const { boxes, rects } = await drawnBoxes(() => buildProfilePdf(input({ style, paper, orientation })));
        const page = boxes[0]!.page, PW = page.getWidth();
        const on = boxes.filter((b) => b.page === page);
        const frameL = M, frameR = PW - M;

        // The band's ground and the plan strip span the frame, with equal insets.
        const wide = rects.filter((r) => r.page === page && Math.abs(r.x - frameL) < 0.5 && Math.abs(r.x + r.w - frameR) < 0.5);
        expect(wide.some((r) => r.image), 'plan strip from margin to margin').toBe(true);
        expect(wide.some((r) => !r.image && r.h > 40), 'band from margin to margin').toBe(true);

        // The line: centred in the frame, drawn at the printed horizontal scale.
        const line = spied.paths.filter((p) => p.page === page && p.stroke === 2);
        const xs = line.flatMap((p) => p.pts.map((q) => q[0]));
        const x0 = Math.min(...xs), x1 = Math.max(...xs);
        expect(Math.abs((x0 - frameL) - (frameR - x1)), 'equal insets').toBeLessThan(1);
        expect(x1 - x0).toBeLessThanOrEqual(frameR - frameL);
        const n = Number(/Horizontal 1:([\d,]+)/.exec(on.map((b) => b.text).join('\n'))![1]!.replace(/,/g, ''));
        expect(Math.abs((200 / n) * PT_PER_M - (x1 - x0)), `1:${n}`).toBeLessThan(0.5);

        // Every grid line of the section has its figure, inside the frame and left of the ground and the line.
        const ticks = on.filter((b) => b.size === PROFILE_TYPE.label && /^\d[\d,]*\.\d$/.test(b.text));
        const grid = spied.rules.filter((r) => r.page === page && Math.abs(r.x0 - frameL) < 0.5 && Math.abs(r.x1 - frameR) < 0.5 && r.w === 0.5);
        expect(grid.length).toBeGreaterThan(2);
        for (const g of grid) expect(ticks.some((t) => Math.abs(t.y + 3.6 - g.y) < 0.6), `figure for the rule at ${g.y.toFixed(1)}`).toBe(true);
        for (const t of ticks) {
          expect(t.x, t.text).toBeGreaterThanOrEqual(frameL);
          expect(t.right, t.text).toBeLessThan(x0 - 1);
        }

        // The band's row names sit inside the frame, clear of the grade marks and the returns bars.
        const bars = rects.filter((r) => r.page === page && !r.image && r.h > 0 && r.h <= 15 && r.w < 40);
        for (const name of ['Chainage', 'Elevation m', 'Grade %', 'Returns per m']) {
          const b = on.find((q) => q.text === name)!;
          expect(b, name).toBeDefined();
          expect(b.x, name).toBeGreaterThanOrEqual(frameL);
          const k = box(b);
          expect(bars.filter((r) => r.x < k.x1 && k.x0 < r.x + r.w && r.y < k.y1 && k.y0 < r.y + r.h), name).toEqual([]);
        }

        // The grade chart's heading sits above its top figure, ascenders included.
        const heading = on.find((q) => q.text.startsWith('Grade % over'))!;
        expect(heading).toBeDefined();
        for (const g of on.filter((q) => /^[+-]?\d+$/.test(q.text) && q.x < x0 && Math.abs(q.y - heading.y) < 20)) {
          expect(g.y + g.size * 0.95, `${g.text} under the heading`).toBeLessThan(heading.y - 1);
        }

        // Nothing on the sheet passes the page margins, the relief and the returns note included.
        for (const w of ['m relief', 'accepted returns per m,', 'Grid N']) expect(on.some((b) => b.text === w), w).toBe(true);
        expect(outsideMargins(on, { left: M, right: M, bottom: 18 })).toEqual([]);
        expect(overlappingText(on)).toEqual([]);
      }, 60_000);
    }
  }
});
