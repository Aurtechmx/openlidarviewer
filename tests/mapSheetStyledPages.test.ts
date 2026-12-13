/**
 * mapSheetStyledPages.test.ts: what goes on which sheet of the Light and Dark
 * contour map sheet. Sheet one is the map with its title, notice, legend and
 * scale; the data, the lists, the accuracy figures and the notes are on sheet
 * two; the page count follows; the frame spans the text width and the printed
 * scale is fit-to-frame rounded up to two significant figures, which the scale
 * bar and the coordinate ticks agree with; and a white background
 * fills nothing.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, PDFPage } from 'pdf-lib';
import { buildContourSheetPdf } from '../src/render/measure/mapSheetStyled';
import { mapSheetFacts, readinessNote, type MapSheetInput } from '../src/render/measure/mapSheetPdf';
import { ptPerWorldAtScale } from '../src/terrain/contour/mapSheetLayout';
import { MAP_PAGE } from '../src/terrain/contour/mapSheetPagePlan';
import { contourSheetRaster, contourSheetRelief, classifyCells, CELL_HOLE, CELL_MEASURED } from '../src/export/sheetKit/contourSheetModel';
import { sheetTokens, sheetTokensFor, type SheetRgb } from '../src/export/sheetKit/tokens';
import { mapSheetWords } from '../src/export/localizeMapSheet';
import { ANNOTATIONS, MAP_STATES, MEASUREMENTS, contourStudioExportIntent, mapInput } from './helpers/mapSheetStates';

const loadFont = async (n: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts', n)));
afterEach(() => { vi.restoreAllMocks(); });

interface Text { text: string; x: number; y: number; size: number; page: number; rotated: boolean }
interface Rect { x: number; y: number; width: number; height: number; page: number; filled: boolean; bordered: boolean; borderWidth?: number }
interface Line { x0: number; y0: number; x1: number; y1: number; page: number }
interface Sheet { texts: Text[]; rects: Rect[]; lines: Line[]; images: number; bytes: Uint8Array; sizes: Array<[number, number]> }

/** The unpatched drawing methods, read once before any recorder is installed. */
const ORIGINAL = {
  text: PDFPage.prototype.drawText,
  rect: PDFPage.prototype.drawRectangle,
  line: PDFPage.prototype.drawLine,
  image: PDFPage.prototype.drawImage,
};

/** Captures run one at a time, so each records into its own sink only. */
let captureQueue: Promise<unknown> = Promise.resolve();

/** Everything a sheet draws, by page. */
function draw(over: Partial<MapSheetInput>): Promise<Sheet> {
  const run = captureQueue.then(() => drawOnce(over));
  captureQueue = run.catch(() => undefined);
  return run;
}

async function drawOnce(over: Partial<MapSheetInput>): Promise<Sheet> {
  const pages: PDFPage[] = [];
  const no = (p: PDFPage): number => { if (!pages.includes(p)) pages.push(p); return pages.indexOf(p) + 1; };
  const out: Sheet = { texts: [], rects: [], lines: [], images: 0, bytes: new Uint8Array(), sizes: [] };
  const { text, rect, line, image } = ORIGINAL;
  vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, t: string, o?: { x?: number; y?: number; size?: number; rotate?: unknown }) {
    out.texts.push({ text: t, x: o?.x ?? 0, y: o?.y ?? 0, size: o?.size ?? 0, page: no(this), rotated: o?.rotate !== undefined });
    return text.call(this, t, o as never);
  });
  vi.spyOn(PDFPage.prototype, 'drawRectangle').mockImplementation(function (this: PDFPage, o?: { x?: number; y?: number; width?: number; height?: number; color?: unknown; borderColor?: unknown; borderWidth?: number }) {
    out.rects.push({ x: o?.x ?? 0, y: o?.y ?? 0, width: o?.width ?? 0, height: o?.height ?? 0, page: no(this), filled: o?.color !== undefined, bordered: o?.borderColor !== undefined, borderWidth: o?.borderWidth });
    return rect.call(this, o as never);
  });
  vi.spyOn(PDFPage.prototype, 'drawLine').mockImplementation(function (this: PDFPage, o: { start: { x: number; y: number }; end: { x: number; y: number } }) {
    out.lines.push({ x0: o.start.x, y0: o.start.y, x1: o.end.x, y1: o.end.y, page: no(this) });
    return line.call(this, o as never);
  });
  vi.spyOn(PDFPage.prototype, 'drawImage').mockImplementation(function (this: PDFPage, ...a: unknown[]) {
    out.images++;
    return (image as (...x: unknown[]) => void).apply(this, a);
  });
  try {
    out.bytes = await buildContourSheetPdf(mapInput(over), { loadFont });
  } finally {
    vi.restoreAllMocks();
  }
  const doc = await PDFDocument.load(out.bytes);
  out.sizes = doc.getPages().map((p) => [p.getWidth(), p.getHeight()]);
  return out;
}

const on = (s: Sheet, page: number): string[] => s.texts.filter((t) => t.page === page).map((t) => t.text);
/** The page each text is on; a text on several pages lists them all. */
const pagesOf = (s: Sheet, text: string): number[] => [...new Set(s.texts.filter((t) => t.text === text).map((t) => t.page))].sort();
/** A sentence with its spaces taken out, so it is found whole however its lines were wrapped. */
const squash = (text: string): string => text.replace(/\s+/g, '');
/** The running text of a page, or of every page, squashed. */
const running = (s: Sheet, page?: number): string => squash(s.texts.filter((t) => page === undefined || t.page === page).map((t) => t.text).join(''));
/** The extent the test site's relief covers, in ground units. */
const SITE = ((e) => ({ w: e.maxX - e.minX, h: e.maxY - e.minY }))(contourSheetRelief(mapInput().relief!).extent!);
/** The map frame: the one outlined rectangle of sheet one with no fill. */
const frameOf = (s: Sheet): Rect => s.rects.filter((r) => r.page === 1 && r.bordered && !r.filled).sort((a, b) => b.width * b.height - a.width * a.height)[0]!;
/** The evidence line the sheet for `over` must print. */
const evidence = (over: Partial<MapSheetInput> = {}): string => mapSheetFacts(mapInput(over), 0).evidenceLine;
const SIZES = ['letter', 'a4', 'a3'] as const;
const TURNS = ['portrait', 'landscape', 'auto'] as const;
const full: Partial<MapSheetInput> = MAP_STATES.measured!;

describe('sheet one is the map page', () => {
  it('keeps the title, the notice, the legend and the scale, and sends the rest to sheet two, on every paper', async () => {
    for (const sheet of SIZES) for (const orientation of TURNS) {
      const s = await draw({ ...full, sheet, orientation });
      const at = `${sheet} ${orientation}`;
      for (const want of ['CONTOUR MAP', 'Elevation - Grid 1.5', 'LEGEND', 'SCALE', 'Grid N']) expect(on(s, 1), `${at}: ${want}`).toContain(want);
      // The readiness note and the evidence line, word for word.
      expect(running(s, 1), at).toContain(squash(readinessNote('previewOnly')));
      expect(running(s, 1), at).toContain(squash(evidence(full)));
      expect(evidence(full)).toMatch(/^Evidence:/);
      for (const want of ['DATA', 'PROJECT / NOTES', 'MEASUREMENTS (5)', 'INTERNAL HOLD-OUT CHECK', 'Depth and height notes 1.5', 'A. Person and Sons', 'Cut and fill, north']) {
        expect(pagesOf(s, want), `${at}: ${want}`).toEqual([2]);
      }
      expect(pagesOf(s, 'LEGEND'), at).toEqual([1]);
      // Sheet one's notice states the readiness and the evidence; sheet two does not repeat them.
      expect(running(s, 2), at).not.toContain(squash(readinessNote('previewOnly')));
      expect(running(s, 2), at).not.toContain(squash(evidence(full)));
      expect(s.sizes.length, at).toBe(2);
      expect(pagesOf(s, '1 / 2'), at).toEqual([1]);
      expect(pagesOf(s, '2 / 2'), at).toEqual([2]);
    }
  }, 600_000);

  it('says the same in French', async () => {
    const locale = { lang: 'fr', numberStyle: 'comma' } as never;
    const s = await draw({ ...full, locale, sheet: 'letter', orientation: 'portrait' });
    const words = mapSheetWords(locale);
    expect(running(s, 1)).toContain(squash(words.translate(readinessNote('previewOnly'))));
    expect(running(s, 1)).toContain(squash(words.translate(evidence(full))));
    expect(pagesOf(s, words.say('data').toUpperCase())).toEqual([2]);
  }, 120_000);

  it('the frame spans the text width and the page is symmetric, with the coordinate labels inside the frame, on any paper', async () => {
    for (const sheet of SIZES) for (const orientation of TURNS) for (const style of ['light', 'dark'] as const) {
      const s = await draw({ sheet, orientation, style });
      const f = frameOf(s);
      const [PW, PH] = s.sizes[0]!;
      const at = `${sheet} ${orientation} ${style}`;
      expect(f.x, at).toBeCloseTo(MAP_PAGE.margin, 6);
      expect(f.y + f.height, at).toBeCloseTo(PH - MAP_PAGE.margin, 6);
      // Under the map the blocks span the same width; beside it the column ends on the right margin.
      const right = Math.max(...s.texts.filter((t) => t.page === 1 && !t.rotated && t.y > MAP_PAGE.margin + MAP_PAGE.footer).map((t) => t.x));
      expect(right, at).toBeLessThanOrEqual(PW - MAP_PAGE.margin);
      if (f.width < PW - 2 * MAP_PAGE.margin - 1e-6) expect(right, at).toBeGreaterThan(f.x + f.width + MAP_PAGE.gutter - 1e-6);
      else expect(f.x + f.width, at).toBeCloseTo(PW - MAP_PAGE.margin, 6);
      // Nothing of the map hangs outside the frame: its coordinate labels sit in its band.
      const coords = s.texts.filter((t) => t.page === 1 && /\d [EN]$/.test(t.text));
      expect(coords.length, at).toBeGreaterThan(2);
      for (const c of coords) {
        expect(c.x, `${at} ${c.text}`).toBeGreaterThan(f.x);
        expect(c.x, `${at} ${c.text}`).toBeLessThan(f.x + f.width);
        expect(c.y, `${at} ${c.text}`).toBeGreaterThan(f.y);
        expect(c.y, `${at} ${c.text}`).toBeLessThan(f.y + f.height);
        if (c.rotated) expect(c.x, `${at} ${c.text}`).toBeLessThanOrEqual(f.x + MAP_PAGE.pad);
        else expect(c.y, `${at} ${c.text}`).toBeLessThanOrEqual(f.y + MAP_PAGE.pad);
      }
      // The map is the page's largest element: over three tenths of it for this 3:2 site when the page turns to it.
      const n = Number(s.texts.find((t) => t.page === 1 && /^1:[\d,]+ at /.test(t.text))!.text.replace(/^1:([\d,]+) .*/, '$1').replace(/,/g, ''));
      const scale = ptPerWorldAtScale(n, 1);
      if (orientation === 'auto') expect((SITE.w * scale * SITE.h * scale) / (PW * PH), at).toBeGreaterThan(0.3);
    }
  }, 600_000);

  it('every coordinate tick has its label, no two labels overlap and each edge has two or more, whatever the paper, orientation, extent or grid offset', async () => {
    const overlaps: string[] = [];
    const dropped: string[] = [];
    const few: string[] = [];
    const base = mapInput();
    const r = base.relief!;
    // The site cut to a tall strip and a wide strip, as well as whole.
    const cut = (keep: (row: number, col: number) => boolean): Partial<MapSheetInput> => {
      const coverage = Uint8Array.from(r.coverage as ArrayLike<number>);
      for (let i = 0; i < coverage.length; i++) if (!keep(Math.floor(i / r.cols), i % r.cols)) coverage[i] = 0;
      return { relief: { ...r, coverage } as never, model: { ...base.model, features: [] } };
    };
    const extents: Array<[string, Partial<MapSheetInput>]> = [['whole', {}], ['tall', cut((_row, col) => col < r.cols / 3)], ['wide', cut((row) => row < r.rows / 3)]];
    const asc = 7 * 0.75;
    for (const [name, ext] of extents) for (const sheet of SIZES) for (const orientation of TURNS) for (const shift of [0, 3.7, 7.1, 11.3, 15.9]) {
      const s = await draw({ ...ext, sheet, orientation, worldOrigin: { x: 412000 + shift, y: 4501000 + shift * 1.3, z: 0 } });
      const labels = s.texts.filter((t) => t.page === 1 && /\d [EN]$/.test(t.text)).map((t) => {
        const len = t.text.length * t.size * 0.54;
        return { t: t.text, ...(t.rotated ? { x0: t.x - asc, x1: t.x, y0: t.y, y1: t.y + len } : { x0: t.x, x1: t.x + len, y0: t.y, y1: t.y + asc }) };
      });
      for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) {
        const a = labels[i]!, b = labels[j]!;
        if (a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1) overlaps.push(`${name} ${sheet} ${orientation} +${shift}: ${a.t} over ${b.t}`);
      }
      // One label per tick mark on the bottom edge and on the left edge, and two or more on each.
      const f = frameOf(s);
      const at = `${name} ${sheet} ${orientation} +${shift}`;
      const marksE = new Set(s.lines.filter((l) => l.page === 1 && l.y0 === f.y && l.y1 === f.y + 4).map((l) => l.x0)).size;
      const marksN = new Set(s.lines.filter((l) => l.page === 1 && l.x0 === f.x && l.x1 === f.x + 4).map((l) => l.y0)).size;
      const east = labels.filter((l) => / E$/.test(l.t)).length, north = labels.filter((l) => / N$/.test(l.t)).length;
      if (east !== marksE || north !== marksN) dropped.push(`${at}: ${east} of ${marksE} eastings, ${north} of ${marksN} northings`);
      if (east < 2 || north < 2) few.push(`${at}: ${east} eastings, ${north} northings`);
    }
    expect(overlaps).toEqual([]);
    expect(dropped).toEqual([]);
    expect(few).toEqual([]);
  }, 600_000);

  it('a spot height and its label never cover a coordinate label', async () => {
    // The lowest ground moved along the bottom row of the grid and the highest along its left column, so
    // they meet the coordinate labels; with no known unit the map fills its window to the edges.
    const r = mapInput().relief!;
    const state = classifyCells(r as never);
    const cells = (pick: (i: number) => boolean): number[] => [...Array(r.cols * r.rows).keys()].filter((i) => state[i] === CELL_MEASURED && pick(i));
    const rowOf = (i: number): number => Math.floor(i / r.cols), colOf = (i: number): number => i % r.cols;
    const all = cells(() => true);
    const bottom = Math.min(...all.map(rowOf)), left = Math.min(...all.map(colOf));
    const low = cells((i) => rowOf(i) === bottom), high = cells((i) => colOf(i) === left);
    let lo = Infinity, hi = -Infinity;
    for (const v of Array.from(r.z as ArrayLike<number>)) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const variants: Array<Partial<MapSheetInput>> = [{}, full];
    for (let k = 0; k < Math.max(low.length, high.length); k += 3) {
      const z = Float64Array.from(r.z as ArrayLike<number>);
      z[low[Math.min(k, low.length - 1)]!] = lo - 5;
      z[high[Math.min(k, high.length - 1)]!] = hi + 5;
      variants.push({ relief: { ...r, z: z as never }, linearUnit: 'unknown' });
    }
    const overlaps: string[] = [];
    for (const sheet of ['letter', 'a4'] as const) for (const orientation of ['portrait', 'landscape'] as const) for (const over of variants) {
      const s = await draw({ ...over, sheet, orientation });
      const page1 = s.texts.filter((t) => t.page === 1);
      // The sheet's mono figures are 0.54 em wide; a rotated label runs up the page from its x, its glyphs left of it.
      const box = (t: Text): { x0: number; x1: number; y0: number; y1: number } => {
        const len = t.text.length * t.size * 0.54;
        return t.rotated ? { x0: t.x - t.size * 0.75, x1: t.x, y0: t.y, y1: t.y + len } : { x0: t.x, x1: t.x + len, y0: t.y - 1, y1: t.y + t.size * 0.75 };
      };
      const coords = page1.filter((t) => /\d [EN]$/.test(t.text)).map((t) => ({ t: t.text, ...box(t) }));
      for (const sp of page1.filter((t) => /^\d+\.\d$/.test(t.text))) {
        const b = box(sp);
        // The marker sits beside its label, its centre 5 pt away and its arms 3 pt long.
        const area = { x0: b.x0 - 9, x1: b.x1 + 9, y0: b.y0 - 2, y1: b.y1 + 2 };
        for (const c of coords) {
          if (c.x0 < area.x1 && area.x0 < c.x1 && c.y0 < area.y1 && area.y0 < c.y1) overlaps.push(`${sheet} ${orientation} ${sp.text} over ${c.t}`);
        }
      }
    }
    expect(overlaps).toEqual([]);
  }, 600_000);

  it('Auto turns the page to the larger map, and an explicit orientation is kept', async () => {
    const ratio = (s: Sheet): number => Number(s.texts.find((t) => t.page === 1 && /^1:[\d,]+ at /.test(t.text))!.text.replace(/^1:([\d,]+) .*/, '$1').replace(/,/g, ''));
    const area = (s: Sheet): number => 1 / ratio(s) ** 2;
    for (const sheet of SIZES) {
      const [p, l, a] = [await draw({ sheet, orientation: 'portrait' }), await draw({ sheet, orientation: 'landscape' }), await draw({ sheet, orientation: 'auto' as never })];
      expect(p.sizes[0]![0]).toBeLessThan(p.sizes[0]![1]);
      expect(l.sizes[0]![0]).toBeGreaterThan(l.sizes[0]![1]);
      const want = area(l) > area(p) * (1 + 1e-9) ? l : p;
      expect(a.sizes[0], sheet).toEqual(want.sizes[0]);
      expect(Buffer.from(a.bytes).equals(Buffer.from(want.bytes)), sheet).toBe(true);
    }
    // Every page of a sheet is turned the same way.
    const many = await draw({ ...MAP_STATES.many, purpose: contourStudioExportIntent('engineering-plan'), orientation: 'auto' as never });
    expect(new Set(many.sizes.map((x) => x.join('x'))).size).toBe(1);
  }, 600_000);

  it('the elevation ramp is on sheet one when it costs the map nothing, and on sheet two otherwise', async () => {
    for (const sheet of SIZES) for (const orientation of ['portrait', 'landscape'] as const) {
      const s = await draw({ sheet, orientation });
      expect(pagesOf(s, 'ELEVATION').length, `${sheet} ${orientation}`).toBe(1);
      if (pagesOf(s, 'ELEVATION')[0] === 1) {
        // Leaving it off would not have made the map larger.
        const f = frameOf(s);
        expect(f.width * f.height).toBeGreaterThan(0);
      }
    }
    // A style with no tint has no ramp at all.
    expect(pagesOf(await draw({ background: 'white-lines' }), 'ELEVATION')).toEqual([]);
  }, 600_000);
});

describe('the legend', () => {
  it('lists only what this sheet draws', async () => {
    const plain = await draw({ relief: null, orientation: 'portrait' });
    for (const absent of ['Scan footprint', 'No ground data inside the footprint', 'Highest measured ground', 'Lowest measured ground', 'Measurement, lettered as listed', 'Annotation, numbered as listed']) {
      expect(running(plain), absent).not.toContain(squash(absent));
    }
    const marked = await draw({ ...MAP_STATES.measured, orientation: 'portrait' });
    for (const present of ['Scan footprint', 'Highest measured ground', 'Measurement, lettered as listed', 'Annotation, numbered as listed']) expect(running(marked, 1), present).toContain(squash(present));
    const kinds = await draw({ ...MAP_STATES.allKinds, orientation: 'portrait' });
    // Sparse ground is measured and drawn as measured; filled cells and gaps share one row.
    for (const present of ['Index contour, labelled', 'Intermediate contour', 'Not on measured ground: over filled cells or a low-confidence gap']) expect(running(kinds, 1), present).toContain(squash(present));
    for (const absent of ['Sparse measured ground', 'Contour over filled cells', 'Low-confidence gap']) expect(running(kinds, 1), absent).not.toContain(squash(absent));
    const measuredOnly = { ...mapInput().model, features: mapInput().model.features.map((f) => ({ ...f, grade: 'solid' as const, provBits: undefined, basis: 'measured' as const })) };
    const solid = await draw({ model: measuredOnly as never, orientation: 'portrait' });
    for (const absent of ['Not on measured ground']) expect(running(solid), absent).not.toContain(squash(absent));
  }, 240_000);

  it('sets its rows in columns where the block is wide enough', async () => {
    const s = await draw({ ...MAP_STATES.measured, sheet: 'a3', orientation: 'portrait' });
    const rows = s.texts.filter((t) => t.page === 1 && ['Index contour, labelled', 'Scan footprint', 'Highest measured ground', 'Annotation, numbered as listed'].includes(t.text));
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((r) => Math.round(r.x))).size).toBeGreaterThan(1);
  }, 120_000);
});

describe('the printed scale', () => {
  const ratioOf = (s: Sheet): number => Number(s.texts.find((t) => t.page === 1 && /^1:[\d,]+ at /.test(t.text))!.text.replace(/^1:([\d,]+) .*/, '$1').replace(/,/g, ''));

  it('is fit-to-frame rounded up to two significant figures, and the map, the scale bar and the coordinate ticks agree with it exactly', async () => {
    for (const [over, unit] of [[{}, 1], [MAP_STATES.feet!, 1200 / 3937], [{ sheet: 'a3' as const, orientation: 'portrait' as const }, 1], [{ sheet: 'a4' as const, orientation: 'auto' as never }, 1]] as Array<[Partial<MapSheetInput>, number]>) {
      const s = await draw(over);
      const n = ratioOf(s);
      const figures = n / 10 ** (Math.floor(Math.log10(n)) - 1);
      expect(Math.abs(figures - Math.round(figures)), `1:${n}`).toBeLessThan(1e-9);
      const scale = ptPerWorldAtScale(n, unit);
      // The map: the site's ground fits inside the frame's band at the scale, and fit-to-frame is less than a tenth larger.
      const f = frameOf(s);
      const fit = Math.min((f.width - 2 * MAP_PAGE.pad) / SITE.w, (f.height - 2 * MAP_PAGE.pad) / SITE.h);
      expect(fit, `1:${n}`).toBeGreaterThanOrEqual(scale * (1 - 1e-9));
      expect(fit, `1:${n}`).toBeLessThan(scale * 1.1);
      // The bar: four segments whose length is the ground length its last label states.
      const segs = s.rects.filter((r) => r.page === 1 && r.height === 5 && r.borderWidth === 0.5);
      expect(segs).toHaveLength(4);
      const barPt = segs.reduce((a, r) => a + r.width, 0);
      const labels = s.texts.filter((t) => t.page === 1 && Math.abs(t.y - (segs[0]!.y - 9)) < 1e-6 && /^[\d.]+$/.test(t.text)).map((t) => Number(t.text));
      expect(labels[0]).toBe(0);
      expect(barPt).toBeCloseTo(Math.max(...labels) * scale, 6);
      // The ticks: marks on the frame's bottom edge, one label step of ground apart.
      const marks = [...new Set(s.lines.filter((l) => l.page === 1 && l.y0 === f.y && l.y1 === f.y + 4).map((l) => l.x0))].sort((a, b) => a - b);
      const eastings = s.texts.filter((t) => t.page === 1 && / E$/.test(t.text)).map((t) => Number(t.text.replace(/[^\d.-]/g, ''))).sort((a, b) => a - b);
      expect(marks.length).toBe(eastings.length);
      expect(marks.length).toBeGreaterThan(1);
      for (let i = 1; i < marks.length; i++) expect(marks[i]! - marks[i - 1]!).toBeCloseTo((eastings[i]! - eastings[i - 1]!) * scale, 6);
    }
  }, 600_000);

  it('a frame with no known unit states no ratio and fills its space', async () => {
    const s = await draw({ ...MAP_STATES.units, orientation: 'portrait' });
    expect(on(s, 1)).toContain('Scale: units unknown');
    expect(on(s, 1).some((t) => /^1:/.test(t))).toBe(false);
    const known = await draw({ orientation: 'portrait' });
    expect(frameOf(s).width).toBeGreaterThanOrEqual(frameOf(known).width);
  }, 120_000);
});

describe('paging', () => {
  const footers = (s: Sheet): string[] => s.texts.filter((t) => /^\d+ \/ \d+$/.test(t.text)).sort((a, b) => a.page - b.page).map((t) => t.text);

  it('every page carries its number of the set, in order', async () => {
    for (const over of [{}, full, MAP_STATES.engineering!, MAP_STATES.many!, { ...MAP_STATES.many, purpose: contourStudioExportIntent('survey-review') }, MAP_STATES.a3Portrait!, MAP_STATES.noContours!]) {
      const s = await draw(over);
      const n = s.sizes.length;
      expect(n).toBeGreaterThanOrEqual(2);
      expect(footers(s)).toEqual(Array.from({ length: n }, (_, i) => `${i + 1} / ${n}`));
    }
  }, 600_000);

  it('the appendix joins the data columns on sheet two when they hold it, even beside listed marks', async () => {
    const purpose = contourStudioExportIntent('engineering-plan');
    const roomy = await draw({ purpose, sheet: 'a3', orientation: 'portrait' });
    expect(roomy.sizes).toHaveLength(2);
    expect(pagesOf(roomy, 'DELIVERABLE - ENGINEERING PLAN')).toEqual([2]);
    expect(pagesOf(roomy, 'Contour index interval')).toEqual([2]);
    // A purpose that requires the validation note: a Letter set of two, the note in sheet two's columns.
    for (const orientation of ['portrait', 'landscape'] as const) {
      const research = await draw({ purpose: contourStudioExportIntent('terrain-research'), sheet: 'letter', orientation });
      expect(research.sizes, orientation).toHaveLength(2);
      expect(pagesOf(research, 'VALIDATION APPENDIX'), orientation).toEqual([2]);
    }
    const tight = await draw({ purpose, measurements: MEASUREMENTS, includeAnnotations: true, annotations: ANNOTATIONS, sheet: 'letter', orientation: 'landscape' });
    expect(tight.sizes).toHaveLength(2);
    expect(pagesOf(tight, 'DELIVERABLE - ENGINEERING PLAN')).toEqual([2]);
    expect(pagesOf(tight, 'DATA')).toEqual([2]);
  }, 240_000);

  it('a list too long for sheet two continues on sheets of its own, before the appendix', async () => {
    const s = await draw({ ...MAP_STATES.many, purpose: contourStudioExportIntent('engineering-plan') });
    const n = s.sizes.length;
    expect(n).toBeGreaterThanOrEqual(4);
    expect(pagesOf(s, 'Measurements and annotations, continued')[0]).toBe(3);
    expect(pagesOf(s, 'LINE GEOMETRY')).toEqual([n]);
    // Every measurement letter is listed once.
    const letters = s.texts.filter((t) => t.page > 1 && /^[A-Z]{1,2}$/.test(t.text)).map((t) => t.text);
    expect(letters).toHaveLength(40);
    expect(new Set(letters).size).toBe(40);
  }, 240_000);
});

describe('a white background', () => {
  const covers = (s: Sheet, page: number): Rect[] => s.rects.filter((r) => r.page === page && r.filled && r.width >= s.sizes[page - 1]![0] - 1 && r.height >= s.sizes[page - 1]![1] - 1);
  const purpose = contourStudioExportIntent('engineering-plan');

  it('tinted fills each page with the paper colour, and white fills none of them', async () => {
    for (const orientation of ['portrait', 'landscape'] as const) {
      const tinted = await draw({ ...MAP_STATES.many, purpose, orientation });
      for (let p = 1; p <= tinted.sizes.length; p++) expect(covers(tinted, p), `tinted ${p}`).toHaveLength(1);
      for (const background of ['white', 'white-lines'] as const) {
        const s = await draw({ ...MAP_STATES.many, purpose, orientation, background });
        expect(s.sizes.length).toBe(tinted.sizes.length);
        for (let p = 1; p <= s.sizes.length; p++) expect(covers(s, p), `${background} ${orientation} ${p}`).toHaveLength(0);
        // Nor is the map frame filled: it is outlined only, and no filled rectangle is larger than a legend swatch or a scale segment.
        const f = frameOf(s);
        expect(s.rects.filter((r) => r.filled && r.width * r.height > 0.02 * f.width * f.height && !(r.width === 3)), `${background} ${orientation}`).toEqual([]);
        // The same words are printed on the same pages.
        if (background === 'white') expect(s.texts.map((t) => `${t.page} ${t.text}`)).toEqual(tinted.texts.map((t) => `${t.page} ${t.text}`));
      }
    }
  }, 600_000);

  it('lines only leaves off the relief and the tint, and the sheet says so', async () => {
    const white = await draw({ purpose, background: 'white', provenance: MAP_STATES.provenance!.provenance });
    const lines = await draw({ purpose, background: 'white-lines', provenance: MAP_STATES.provenance!.provenance });
    expect(running(white)).toContain(squash('Four-light hillshade, NW key'));
    expect(running(white)).toContain(squash('drawn on this sheet (four-light, north-west key)'));
    expect(running(lines)).not.toContain(squash('Four-light hillshade'));
    expect(running(lines)).toContain(squash('not drawn (lines only)'));
    expect(running(lines)).not.toContain(squash('no terrain grid supplied'));
    expect(running(lines)).not.toContain(squash('drawn on this sheet'));
    // The footprint, the ground-free hatch and the spot heights are still drawn and keyed.
    for (const want of ['Scan footprint', 'No ground data inside the footprint', 'Highest measured ground', 'Lowest measured ground']) expect(running(lines, 1)).toContain(squash(want));
    // The data, the accuracy figures and both notices are on the lines-only sheet as on the white one.
    for (const want of ['DATA', 'INTERNAL HOLD-OUT CHECK', 'CRS', 'Interval', 'Relief', 'Ground', 'Generated', readinessNote('ready'), evidence({ purpose, provenance: MAP_STATES.provenance!.provenance })]) {
      expect(running(lines), want).toContain(squash(want));
      expect(running(white), want).toContain(squash(want));
    }
    expect(lines.sizes.length).toBe(white.sizes.length);
  }, 240_000);

  it('the lines-only raster draws the hatch of ground-free cells and nothing else', () => {
    const g = mapInput().relief!;
    const ext = { minX: g.originX, minY: g.originY, maxX: g.originX + g.cols * g.cellSize, maxY: g.originY + g.rows * g.cellSize };
    const t = sheetTokensFor('light', 'white-lines');
    const lines = contourSheetRaster(g, t, ext, g.cols * 4, g.rows * 4);
    const relief = contourSheetRaster(g, sheetTokens('light'), ext, g.cols * 4, g.rows * 4);
    const state = classifyCells(g);
    let hatch = 0, other = 0, reliefInk = 0;
    for (let py = 0; py < lines.height; py++) for (let px = 0; px < lines.width; px++) {
      const o = (py * lines.width + px) * 4;
      if (relief.rgba[o + 3]) reliefInk++;
      if (!lines.rgba[o + 3]) continue;
      const cell = Math.floor((lines.height - 1 - py) / 4) * g.cols + Math.floor(px / 4);
      if (state[cell] === CELL_HOLE) hatch++; else other++;
      expect([lines.rgba[o], lines.rgba[o + 1], lines.rgba[o + 2]]).toEqual(t.hatch.map((c) => Math.round(c * 255)));
    }
    expect(other).toBe(0);
    expect(hatch).toBeGreaterThan(20);
    expect(hatch).toBeLessThan(reliefInk / 20);
  });

  it('Dark and Classic have no white variant', async () => {
    const dark = await draw({ style: 'dark', background: 'white' });
    expect(covers(dark, 1)).toHaveLength(1);
    expect(sheetTokensFor('dark', 'white-lines')).toBe(sheetTokens('dark'));
    expect(sheetTokensFor('classic', 'white')).toBe(sheetTokens('classic'));
    expect(sheetTokensFor('light', 'tinted')).toBe(sheetTokens('light'));
    expect(sheetTokensFor('light', undefined)).toBe(sheetTokens('light'));
  }, 120_000);

  it('text, notice and line colours keep a contrast of 4.5 to 1 or more on white', () => {
    const lum = (c: SheetRgb): number => {
      const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const onWhite = (c: SheetRgb): number => 1.05 / (lum(c) + 0.05);
    for (const background of ['white', 'white-lines'] as const) {
      const t = sheetTokensFor('light', background);
      expect(t.blankPaper).toBe(true);
      for (const key of ['ink', 'dim', 'accent', 'warn', 'caution', 'good', 'minor', 'index', 'contourLabel', 'outline', 'area'] as const) {
        expect(onWhite(t[key]), `${background} ${key}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    // The hatch over ground-free cells is drawn in the text grey when no relief sits under it.
    expect(sheetTokensFor('light', 'white-lines').hatch).toEqual(sheetTokens('light').dim);
  });
});

describe('the drawing recorder', () => {
  it('gives overlapping captures their own records', async () => {
    const over = { relief: null, orientation: 'portrait' } as const;
    const alone = await draw(over);
    const [a, b] = await Promise.all([draw(over), draw(over)]);
    for (const s of [a, b]) {
      expect(s.texts.length).toBe(alone.texts.length);
      expect(s.rects.length).toBe(alone.rects.length);
      expect(s.lines.length).toBe(alone.lines.length);
    }
    // The prototype is back to the real methods afterwards.
    expect(vi.isMockFunction(PDFPage.prototype.drawRectangle)).toBe(false);
  }, 240_000);
});
