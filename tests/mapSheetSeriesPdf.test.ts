/**
 * mapSheetSeriesPdf.test.ts: the pages of a report series as they are drawn:
 * their order, scale, text, annexes and footers, and what happens when an item
 * is missing, the source changes, or the job is cancelled part way.
 */
import { describe, expect, it, vi } from 'vitest';
import { PDFPage } from 'pdf-lib';
import { buildReportSeriesPdf, cropModel, seriesLayout, type ReportSeriesInput, type ReportSeriesMade, type ReportSeriesOptions } from '../src/render/measure/mapSheetSeriesPdf';
import { SERIES_MAX_ITEMS, estimateSeriesBytes } from '../src/terrain/contour/mapSheetSeriesPlan';
import { GROUP, LINKED, LONG_NAMES, LONG_NOTE, ZONE, layoutFaults, loadFont, mapInUnits, pageCount, picture, planFinding, seriesInput, textsOf, viewFinding, zoneEntry, type Drawn } from './helpers/reportSeriesStates';
import { MAP_STATES, mapInput } from './helpers/mapSheetStates';

const make = (input: ReportSeriesInput, o: ReportSeriesOptions = {}) => textsOf(() => buildReportSeriesPdf(input, { loadFont, ...o }));
const ready = (r: ReportSeriesMade): Extract<ReportSeriesMade, { state: 'ready' }> => { if (r.state !== 'ready') throw new Error(`${r.state}: ${r.detail}`); return r; };
const pagesOf = (ts: readonly Drawn[]): string[] => [...new Set(ts.map((t) => t.page))].map((p) => ts.filter((t) => t.page === p).map((t) => t.text).join(' '));
const footers = (ts: readonly Drawn[]): string[] => ts.map((t) => t.text).filter((t) => /^\d+ \/ \d+$/.test(t));
const three = () => [planFinding('a', 'Scour'), planFinding('b', 'Bank loss', { at: [45, 20] }), planFinding('c', 'Silt', { at: [60, 25] })];

describe('a report series', () => {
  it('prints three short findings on three pages, in the chosen order', async () => {
    const { ts, result } = await make(seriesInput(three(), { selected: ['c', 'a', 'b'] }));
    const made = ready(result);
    expect(await pageCount(made.bytes)).toBe(3);
    const pages = pagesOf(ts);
    expect(pages.map((p) => ['Scour', 'Bank loss', 'Silt'].find((t) => p.includes(t)))).toEqual(['Silt', 'Scour', 'Bank loss']);
    expect(footers(ts)).toEqual(['1 / 3', '2 / 3', '3 / 3']);
    pages.forEach((p, i) => {
      expect(p).toContain(`ITEM ${i + 1} OF 3`);
      for (const fact of ['site.laz', 'EPSG:32612', 'EPSG:5703', 'm horizontal, m vertical', '1 m cells', 'Ground grid with contours', 'Analysed basis', 'Evidence:', 'Contour interval 1 m']) expect(p, fact).toContain(fact);
    });
    expect(layoutFaults(ts)).toEqual([]);
  }, 120_000);

  it('adds the planned annex for a note that does not fit, with the reference and every footer right', async () => {
    const entries = three();
    const long = { ...entries[1]!, finding: { ...entries[1]!.finding!, note: LONG_NOTE } };
    const { ts, result } = await make(seriesInput([entries[0]!, long, entries[2]!]));
    const { plan, bytes } = ready(result);
    const annex = plan.pages.filter((p) => p.kind === 'annex').length;
    expect(annex).toBeGreaterThan(0);
    expect(plan.items.map((i) => i.annexPage)).toEqual([null, 4, null]);
    expect(await pageCount(bytes)).toBe(3 + annex);
    expect(footers(ts)).toEqual(Array.from({ length: 3 + annex }, (_, i) => `${i + 1} / ${3 + annex}`));
    const pages = pagesOf(ts);
    expect(pages[1]).toContain('The full text is on page 4.');
    expect(pages[3]).toContain('Full text of the item on page 2.');
    const text = pages.slice(3).join(' ').replace(/\s+/g, ' ');
    for (let i = 1; i <= 160; i++) expect(text).toMatch(new RegExp(`Sentence ${i} `));
    expect(layoutFaults(ts)).toEqual([]);
  }, 120_000);

  it('prints a title too long for its page whole in the annex', async () => {
    const title = `${'Bank loss along the river '.repeat(12)}end mark`;
    const { ts, result } = await make(seriesInput([planFinding('a', title, { note: null })], { orientation: 'portrait' }));
    expect(ready(result).plan.items[0]!.annexPage).toBe(2);
    const pages = pagesOf(ts);
    expect(pages[0]).not.toContain('end mark');
    expect(pages[0]).toContain('The full text is on page 2.');
    expect(pages[1]).toContain('end mark');
    expect(layoutFaults(ts)).toEqual([]);
  }, 120_000);

  it('draws the ground at the printed scale, inside the frame', async () => {
    for (const orientation of ['landscape', 'portrait'] as const) for (const sheet of ['letter', 'a4', 'a3'] as const) {
      const paths: string[] = [];
      const orig = PDFPage.prototype.drawSvgPath;
      const spy = vi.spyOn(PDFPage.prototype, 'drawSvgPath').mockImplementation(function (this: PDFPage, d: string, o) { paths.push(d); return orig.call(this, d, o); });
      const { ts, result } = await make(seriesInput([zoneEntry('z', 'Field 1')], { orientation, sheet }));
      spy.mockRestore();
      const n = ready(result).plan.items[0]!.denominator!;
      expect(ts.some((t) => t.text.startsWith(`1:${n.toLocaleString('en-US')} at `)), `${sheet} ${orientation}`).toBe(true);
      const { PH, inner } = seriesLayout(sheet, orientation);
      const points = (d: string): Array<[number, number]> => [...d.matchAll(/[ML](-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) => [Number(m[1]), PH - Number(m[2])]);
      // The closed outline of four corners: no other shape on the page has five points that far apart.
      const ring = paths.map(points).findLast((r) => r.length === 5 && Math.hypot(r[1]![0] - r[0]![0], r[1]![1] - r[0]![1]) > 50)!;
      expect(ring[4]).toEqual(ring[0]);
      // The outline's west side runs from (20, 15) to (25, 40) metres.
      const side = Math.hypot(ring[4]![0] - ring[3]![0], ring[4]![1] - ring[3]![1]);
      expect(side).toBeCloseTo((Math.hypot(5, 25) / n) * (72 / 0.0254), 1);
      for (const [x, y] of ring) {
        expect(x).toBeGreaterThan(inner.x); expect(x).toBeLessThan(inner.x + inner.w);
        expect(y).toBeGreaterThan(inner.y); expect(y).toBeLessThan(inner.y + inner.h);
      }
      expect(layoutFaults(ts)).toEqual([]);
    }
  }, 240_000);

  it('fills the map frame to its edge, so no strip of read ground looks empty', () => {
    for (const orientation of ['landscape', 'portrait'] as const) for (const sheet of ['letter', 'a4', 'a3'] as const) {
      const { frame, inner } = seriesLayout(sheet, orientation);
      expect(inner).toEqual(frame);
    }
  });

  it('keeps one scale over the maps, or names each map that needs a smaller one', async () => {
    const wide = planFinding('w', 'Whole reach', { at: [45, 30] }, 30);
    const common = await make(seriesInput([...three(), wide], { policy: { kind: 'common' } }));
    const items = ready(common.result).plan.items.map((i) => i.denominator);
    expect(new Set(items).size).toBe(1);
    expect(pagesOf(common.ts).filter((p) => p.includes(`1:${items[0]} at`))).toHaveLength(4);
    const fixed = await make(seriesInput([...three(), wide], { policy: { kind: 'fixed', denominator: 200 } }));
    const plan = ready(fixed.result).plan;
    expect(plan.exceptions.map((e) => e.title)).toEqual(['Whole reach']);
    expect(plan.items[3]!.disclosures).toContain('scale-exception');
    const pages = pagesOf(fixed.ts);
    expect(pages.map((p) => p.includes('does not fit on the page at the set scale of 1:200'))).toEqual([false, false, false, true]);
  }, 120_000);

  it('states that a perspective page has no scale, what it shows, and what was not loaded', async () => {
    const over = { scan: { ...seriesInput([]).scan, points: { loaded: 400_000, declared: 1_000_000 }, pointsHidden: true } };
    const { ts, result } = await make(seriesInput([viewFinding('v', 'Crack', {}, { otherDisplay: { name: 'East wall', place: null } })], over));
    expect(ready(result).plan.items[0]).toMatchObject({ display: 'view', denominator: null, disclosures: ['evidence', 'coverage', 'unscaled'] });
    const [page] = pagesOf(ts);
    expect(page).toContain('Perspective view, not to scale');
    expect(page).toContain('Not to scale. Do not measure distances on this page.');
    expect(page!.replace(/\s+/g, ' ')).toContain('No accuracy figure applies to it, nor to any contour lines or other layers seen in it.');
    expect(page).toContain('400,000 loaded of 1,000,000 in the file');
    expect(page).toContain('Points that were not loaded are missing from the picture.');
    expect(page!.replace(/\s+/g, ' ')).toContain('A clip box or a point filter was on');
    expect(page).toContain('East wall');
    expect(page).not.toMatch(/1:\d/);
    expect(layoutFaults(ts)).toEqual([]);
  }, 120_000);

  it('says that the height unit is not verified when the scan does not state one', async () => {
    const input = seriesInput([planFinding('p', 'Scour'), viewFinding('v', 'Crack')]);
    const stated = await make(input);
    expect(stated.ts.some((t) => t.text.includes('(unit unverified)'))).toBe(false);
    const { ts } = await make({ ...input, scan: { ...input.scan, verticalUnitAssumed: true } });
    for (const page of pagesOf(ts)) expect(page.replace(/\s+/g, ' ')).toContain('m horizontal, m vertical (unit unverified)');
    expect(layoutFaults(ts)).toEqual([]);
  }, 120_000);

  it.each([['US ft', 'm'], ['m', 'US ft'], ['ft', 'US ft'], ['US ft', 'ft']])('prints lengths in %s and heights in %s when the axes differ', async (unit, verticalUnit) => {
    const linearUnit = ({ m: 'metre', ft: 'foot', 'US ft': 'us-survey-foot' } as const)[unit as 'm'];
    const base = seriesInput([planFinding('p', 'Scour')], { terrain: mapInUnits(linearUnit, verticalUnit === 'm' ? 'm' : 'ft'), methodPage: true });
    const { ts } = await make({ ...base, scan: { ...base.scan, unit, verticalUnit } });
    const [map, method] = pagesOf(ts).map((p) => p.replace(/\s+/g, ' '));
    expect(ts.map((t) => t.text)).toContain(unit);
    expect(map).toContain(`${unit} horizontal, ${verticalUnit} vertical`);
    expect(map).toMatch(new RegExp(`Contour interval [\\d.]+ ${verticalUnit} `));
    expect(method).toMatch(new RegExp(`Elevation \\(${verticalUnit}\\)`, 'i'));
    for (const page of [map, method]) expect(page).toMatch(new RegExp(` [\\d.]+ ${unit} cells`));
  }, 120_000);

  it('makes a series of views without a terrain result', async () => {
    const { result } = await make(seriesInput([viewFinding('v', 'Crack')], { terrain: null, unitToMetres: null }));
    expect(ready(result).plan.pages).toHaveLength(1);
    const map = await make(seriesInput([planFinding('p', 'Scour')], { terrain: null, unitToMetres: null }));
    expect(map.result).toMatchObject({ state: 'refused', code: 'frame.unsupported' });
    expect(map.ts).toEqual([]);
  }, 120_000);

  it('says when the finding is outside the picture or on ground that was not read', async () => {
    const off = await make(seriesInput([viewFinding('v', 'Crack', {}, { picture: async (w, h) => ({ ...(await picture(w, h)), mark: null }) })]));
    expect(pagesOf(off.ts)[0]).toContain('The position of the finding is outside this view.');
    const hole = await make(seriesInput([planFinding('p', 'Pool', { at: [60, 34] })]));
    expect(pagesOf(hole.ts)[0]).toContain('No ground was read at the position of the finding.');
  }, 120_000);

  it('lists ground without data only on the pages whose map shows some', async () => {
    const { ts } = await make(seriesInput([planFinding('p', 'Pool', { at: [60, 34] }), planFinding('b', 'Bank', { at: [30, 15] })], { policy: { kind: 'fixed', denominator: 200 } }));
    expect(pagesOf(ts).map((p) => p.includes('No ground data inside the footprint'))).toEqual([true, false]);
  }, 120_000);

  it('prints a position, dates and grid coordinates only when they are asked for', async () => {
    const without = await make(seriesInput(three().slice(0, 1)));
    expect(pagesOf(without.ts)[0]).not.toMatch(/412.?0\d\d|Created|Observed/);
    expect(without.ts.map((t) => t.text)).not.toContain('Position');
    const withThem = await make(seriesInput([planFinding('a', 'Scour', { position: [412030, 4501030, 110.5], dates: { created: '2026-11-01', updated: '2026-11-02', observed: '2026-10-30' } })], { gridLabels: true }));
    const [page] = pagesOf(withThem.ts);
    expect(page).toContain('110.50');
    expect(page).toContain('2026-10-30');
    expect(page).toMatch(/412.030 E/);
  }, 120_000);

  it('prints a zone with its counts, its rule and what it reaches past', async () => {
    const { ts } = await make(seriesInput([zoneEntry('z', 'Field 1', { ...ZONE, complete: false })]));
    const page = pagesOf(ts)[0]!.replace(/\s+/g, ' ');
    for (const line of ['1,200', '1,100', '101.250 to 131.500 m, mean 116.125 m', 'The outline reaches past the scan.', 'Part of the zone could not be read.', 'when their centre is inside the outline']) expect(page).toContain(line);
  }, 120_000);

  it('draws the bounds of a group at the printed scale inside the frame, with its figures, on every paper', async () => {
    const long = { note: 'Resurvey this slope before spring.', measurement: LINKED, position: [412030, 4501030, 110.5] as const, dates: { created: '2026-11-01 UTC', updated: '2026-11-02 UTC', observed: '2026-10-30' }, recordedOn: { basis: 'differs', fileName: LONG_NAMES[0]!, sha256: 'ab'.repeat(32) } as const };
    for (const orientation of ['landscape', 'portrait'] as const) for (const sheet of ['letter', 'a4', 'a3'] as const) {
      const paths: string[] = [];
      const orig = PDFPage.prototype.drawSvgPath;
      const spy = vi.spyOn(PDFPage.prototype, 'drawSvgPath').mockImplementation(function (this: PDFPage, d: string, o) { paths.push(d); return orig.call(this, d, o); });
      const entry = { ...planFinding('g', 'Reconstruction residual, 1,334 terrain cells', { ...long, group: GROUP, at: [57.5, 20.5] }), window: { minX: 27, minY: 17, maxX: 61, maxY: 44 } };
      const { ts, result } = await make(seriesInput([entry], { orientation, sheet }));
      spy.mockRestore();
      const n = ready(result).plan.items[0]!.denominator!;
      const { PH, inner } = seriesLayout(sheet, orientation);
      const [w, h] = [28, 21].map((m) => (m / n) * (72 / 0.0254)) as [number, number];
      const rings = paths.map((d) => [...d.matchAll(/[ML](-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) => [Number(m[1]), PH - Number(m[2])] as const)).filter((r) => r.length === 5);
      const drawn = rings.filter((r) => Math.abs(r[1]![0] - r[0]![0] - w) < 0.1 && Math.abs(r[2]![1] - r[1]![1] - h) < 0.1);
      expect(drawn, `${sheet} ${orientation}`).toHaveLength(2);
      for (const [x, y] of drawn[0]!) {
        expect(x).toBeGreaterThan(inner.x); expect(x).toBeLessThan(inner.x + inner.w);
        expect(y).toBeGreaterThan(inner.y); expect(y).toBeLessThan(inner.y + inner.h);
      }
      const page = pagesOf(ts)[0]!.replace(/\s+/g, ' ');
      for (const part of ['1,334: 1,234 measured, 100 interpolated', 'level 1: 200, level 2: 1,000, level 3: 134', '1.234 m', 'columns 30 to 57, rows 20 to 40 from the south', '28.00 × 21.00 m', 'Bounds of the group']) expect(page).toContain(part);
      expect(page).not.toContain('one cell of the group');
      expect(layoutFaults(ts)).toEqual([]);
    }
  }, 240_000);

  it('prints the figures of a group without its bounds on a picture, and on a map of another grid', async () => {
    const group = { ...GROUP, box: null };
    const { ts, result } = await make(seriesInput([planFinding('p', 'Slope', { group }), viewFinding('v', 'Slope', { group: GROUP }), planFinding('u', 'Gap', { group: { ...group, maxResidual: null, zUnit: null } })]));
    ready(result);
    const pages = pagesOf(ts).map((p) => p.replace(/\s+/g, ' '));
    for (const p of pages) {
      expect(p).toContain('1,334: 1,234 measured');
      expect(p).toContain('The mark was placed on one cell of the group and does not show its extent.');
      expect(p).not.toContain('Bounds of the group');
    }
    expect(pages.map((p) => p.includes('The group was saved on another terrain grid, so its bounds are not drawn.'))).toEqual([true, false, true]);
    expect(pages[2]).toContain('not given, the height unit is not known');
    expect(layoutFaults(ts)).toEqual([]);
  }, 120_000);

  it('makes a page of a group over a very large ground, at the scale it needs', async () => {
    const box = { minX: 0, minY: 0, maxX: 400_000, maxY: 250_000 };
    const entry = { ...planFinding('g', 'Low support, 90,000,000 terrain cells', { group: { ...GROUP, box, bounds: [0, 0, 399_999, 249_999], levelCounts: [0, 0, 90_000_000], measured: 90_000_000, interpolated: 0 } }), window: { minX: -40_000, minY: -40_000, maxX: 440_000, maxY: 290_000 } };
    const { ts, result } = await make(seriesInput([entry], { policy: { kind: 'fixed', denominator: 500 } }));
    const { plan, bytes } = ready(result);
    expect(plan.exceptions).toEqual([{ id: 'g', title: 'Low support, 90,000,000 terrain cells', denominator: plan.items[0]!.denominator }]);
    expect(plan.items[0]!.denominator).toBeGreaterThan(1_000_000);
    expect(await pageCount(bytes)).toBe(1);
    const page = pagesOf(ts)[0]!.replace(/\s+/g, ' ');
    expect(page).toContain('does not fit on the page at the set scale of 1:500');
    expect(page.replace(/[^\d.,× m]/g, '')).toMatch(/400.?000\.00 × 250.?000\.00 m/);
    expect(layoutFaults(ts)).toEqual([]);
  }, 120_000);

  it('states that the day a page was made is a UTC day', async () => {
    const { ts } = await make(seriesInput([planFinding('a', 'Scour'), viewFinding('v', 'Crack')]));
    expect(ts.filter((t) => t.text === '2026-11-20 UTC')).toHaveLength(2);
  }, 120_000);

  it('prints a linked measurement with its support', async () => {
    const { ts } = await make(seriesInput([planFinding('a', 'Scour', { measurement: LINKED })]));
    expect(pagesOf(ts)[0]).toContain('Linked measurement: A. Cut and fill, north');
    expect(pagesOf(ts)[0]).toContain('Supported: close to measured points');
  }, 120_000);

  it('adds the method page last when it is asked for', async () => {
    const { ts, result } = await make(seriesInput(three().slice(0, 1), { methodPage: true }));
    expect(ready(result).plan.pages.map((p) => p.kind)).toEqual(['item', 'method']);
    expect(pagesOf(ts)[1]).toContain('Method and accuracy of the terrain');
    expect(footers(ts)).toEqual(['1 / 2', '2 / 2']);
    expect(layoutFaults(ts)).toEqual([]);
    // The page names who prepared the series and when, as the item pages do.
    expect(pagesOf(ts)[1]).toContain('A. Person');
    expect(pagesOf(ts)[1]).toContain('2026-11-20 12:00 UTC');
  }, 120_000);

  it('prints a note with tabs, line ends and letters the fonts do not have without failing', async () => {
    const { ts, result } = await make(seriesInput([planFinding('a', 'Scour', { note: 'First\tline\r\nSecond line\u0007\n\n水位 → 2 m 🙂' })]));
    ready(result);
    expect(pagesOf(ts)[0]).toContain('Second line');
  }, 120_000);

  it.each(LONG_NAMES)('keeps the scan name %s inside its column and prints all of it', async (name) => {
    for (const orientation of ['landscape', 'portrait'] as const) for (const sheet of ['letter', 'a4', 'a3'] as const) {
      const base = seriesInput([planFinding('p', 'Scour'), viewFinding('v', 'Crack'), zoneEntry('z', 'Field 1')], { orientation, sheet, methodPage: true });
      const { ts, result } = await make({ ...base, scan: { ...base.scan, name } });
      ready(result);
      expect(layoutFaults(ts), `${sheet} ${orientation}`).toEqual([]);
      for (const page of [...new Set(ts.map((t) => t.page))].slice(0, 3)) expect(ts.filter((t) => t.page === page).map((t) => t.text).join('')).toContain(name);
    }
  }, 240_000);

  it('says that a finding or its measurement was recorded on another file, with its height only beside a position', async () => {
    const other = { basis: 'differs', fileName: 'other-2019.laz', sha256: 'ab'.repeat(32), elevation: 33.528 } as const;
    const text = async (over: Parameters<typeof planFinding>[2]) => {
      const { ts, result } = await make(seriesInput([planFinding('p', 'Scour', over), viewFinding('v', 'Crack', over)]));
      ready(result);
      expect(layoutFaults(ts)).toEqual([]);
      return pagesOf(ts).map((p) => p.replace(/\s+/g, ' '));
    };
    // The note is left out; the statement is not.
    for (const page of await text({ note: null, recordedOn: other })) {
      expect(page).toContain('Recorded on a file with different contents: “other-2019.laz”, SHA-256 abababababab.');
      expect(page).not.toContain('33.528');
    }
    for (const page of await text({ recordedOn: other, position: [412030, 4501030, 110.5] })) expect(page).toContain('SHA-256 abababababab, elevation 33.528.');
    for (const page of await text({ recordedOn: { basis: 'unconfirmed' } })) expect(page).toContain('Source file not confirmed. Recorded on a file with no recorded name, no SHA-256 recorded.');
    for (const page of await text({ measurement: LINKED, measuredOn: { basis: 'unconfirmed', fileName: 'old.las' } })) expect(page).toContain('Measurement: Source file not confirmed. Recorded on “old.las”, no SHA-256 recorded.');
    for (const page of await text({ measurement: LINKED, recordedOn: other, measuredOn: { ...other, elevation: 31 } })) {
      expect(page).toContain('Measurement: made on the same file as the finding.');
      expect(page.match(/other-2019/g)).toHaveLength(1);
    }
  }, 120_000);

  it('prints a position in degrees to seven decimals, and one in metres to two', async () => {
    const at = async (position: readonly [number, number, number], geographic: boolean) => {
      const base = seriesInput([viewFinding('v', 'Crack', { position })]);
      const { ts } = await make({ ...base, terrain: null, unitToMetres: null, scan: { ...base.scan, geographic } });
      expect(layoutFaults(ts)).toEqual([]);
      return pagesOf(ts)[0]!.replaceAll('−', '-').replace(/\s+/g, ' ');
    };
    expect(await at([-122.419416, 37.774929, 12.5], true)).toContain('-122.4194160 · 37.7749290 · 12.50');
    expect(await at([412030, 4501030, 110.5], false)).toMatch(/412.030\.00 · 4.501.030\.00 · 110\.50/);
  }, 120_000);

  it('says on the page and to the dialog that characters the fonts do not have are printed as "?"', async () => {
    const LOST = 'Some characters of this item are not in the font of this PDF. Each is printed as "?".';
    const { ts, result } = await make(seriesInput([
      planFinding('a', 'Трещина у моста'), viewFinding('b', 'Crack', { note: '岸の浸食 2 m' }), planFinding('c', 'Scour ≥ 2 m, √2 café'), planFinding('d', 'Bank', { measurement: { ...LINKED, name: '体積' } }),
    ]));
    expect(pagesOf(ts).map((p) => p.replace(/\s+/g, ' ').includes(LOST))).toEqual([true, true, false, true]);
    const { notes } = ready(result);
    expect(notes).toHaveLength(3);
    expect(notes[0]).toMatch(/^"Трещина у моста" holds characters the PDF font does not have, printed as "\?": Т, р, е, щ, и, н, а, у and \d+ more\.$/);
    expect(notes[1]).toContain('岸, の, 浸, 食.');
    expect(layoutFaults(ts)).toEqual([]);
    const named = await make({ ...seriesInput(three()), title: 'Мост' });
    expect(pagesOf(named.ts).every((p) => p.replace(/\s+/g, ' ').includes(LOST))).toBe(true);
    expect(ready(named.result).notes).toEqual(['The title, the names or the source lines on every page hold characters the PDF font does not have, printed as "?": М, о, с, т.']);
    expect(ready((await make(seriesInput(three()))).result).notes).toEqual([]);
  }, 120_000);

  it('prints accents written as separate marks, and leaves out control characters, without a "?"', async () => {
    const { ts, result } = await make(seriesInput([planFinding('a', 'Cre\u0301pine', { note: 'First\tline\r\nSecond\u0007 line' })]));
    expect(ready(result).notes).toEqual([]);
    const page = pagesOf(ts)[0]!;
    expect(page).toContain('Crépine');
    expect(page).toContain('First line');
    expect(page).toContain('Second line');
    expect(page).not.toContain('?');
  }, 120_000);

  it('draws fifty items, maps and pictures, with every footer right', async () => {
    const entries = Array.from({ length: SERIES_MAX_ITEMS }, (_, i) => {
      const at = [15 + (i % 10) * 6, 15 + Math.floor(i / 10) * 7] as const;
      return i % 5 === 4 ? viewFinding(`i${i}`, `Item no ${i + 1}`) : planFinding(`i${i}`, `Item no ${i + 1}`, { at, note: i === 10 ? LONG_NOTE : 'Seen.' });
    });
    const { ts, result } = await make(seriesInput(entries));
    const made = ready(result);
    const annex = made.plan.items[10]!.annexPages;
    expect(annex).toBeGreaterThan(0);
    const total = SERIES_MAX_ITEMS + annex;
    expect(await pageCount(made.bytes)).toBe(total);
    expect(footers(ts)).toEqual(Array.from({ length: total }, (_, i) => `${i + 1} / ${total}`));
    pagesOf(ts).slice(0, SERIES_MAX_ITEMS).forEach((p, i) => { expect(p).toContain(`Item no ${i + 1} `); });
    expect(layoutFaults(ts)).toEqual([]);
    expect(made.plan.estimatedBytes).toBeGreaterThan(made.bytes.length);
  }, 600_000);

  it('is the same file when it is made twice', async () => {
    const a = ready((await make(seriesInput(three()))).result).bytes, b = ready((await make(seriesInput(three()))).result).bytes;
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  }, 120_000);
});

describe('a report series that cannot be made', () => {
  it('names a missing item and one chosen twice, and draws nothing', async () => {
    const { ts, result } = await make(seriesInput(three(), { selected: ['a', 'gone', 'a'] }));
    expect(result).toMatchObject({ state: 'refused', problems: [{ id: 'gone', code: 'item.missing' }, { id: 'a', code: 'item.duplicate' }] });
    expect(ts).toEqual([]);
  });

  it('refuses a scan whose read is not recorded', async () => {
    const { result } = await make(seriesInput(three(), { terrain: mapInput() }));
    expect(result).toMatchObject({ state: 'refused', code: 'coverage.incomplete' });
  });

  it('refuses more items than one PDF holds, and more than the memory set for it', async () => {
    const many = Array.from({ length: SERIES_MAX_ITEMS + 1 }, (_, i) => planFinding(`i${i}`, `Item ${i}`));
    expect((await make(seriesInput(many))).result).toMatchObject({ state: 'refused', code: 'budget.exceeded' });
    const { result } = await make(seriesInput(many.slice(0, 10)), { budgetBytes: 40 * 1024 * 1024 });
    expect(result).toMatchObject({ state: 'refused', code: 'budget.exceeded' });
    expect((result as { detail: string }).detail).toMatch(/Choose \d item/);
  });

  it('stops during page two when it is cancelled, asks for no other picture and returns no file', async () => {
    const stop = new AbortController();
    const asked: string[] = [];
    const shot = (id: string) => viewFinding(id, id, {}, { picture: async (w, h, signal) => { asked.push(id); expect(signal).toBe(stop.signal); if (id === 'two') stop.abort(); return picture(w, h); } });
    const { result } = await make(seriesInput([shot('one'), shot('two'), shot('three')]), { signal: stop.signal });
    expect(result).toMatchObject({ state: 'cancelled', code: 'series.cancelled' });
    expect(result).not.toHaveProperty('bytes');
    expect(asked).toEqual(['one', 'two']);
  }, 120_000);

  it('stops when the scan or terrain changes during page two', async () => {
    let gone = false;
    const done: number[] = [];
    const change = viewFinding('two', 'two', {}, { picture: async (w, h) => { gone = true; return picture(w, h); } });
    const { result } = await make(seriesInput([planFinding('a', 'Scour'), change, planFinding('b', 'Silt')]), { stale: () => (gone ? 'The terrain changed.' : null), onPage: (n) => done.push(n) });
    expect(result).toEqual({ state: 'stale', code: 'source.changed', detail: 'The terrain changed.' });
    expect(done).toEqual([1]);
  }, 120_000);

  it('returns no file when the scan or terrain changes while the last bytes are written', async () => {
    let gone = false;
    const { result } = await make(seriesInput(three()), { stale: () => (gone ? 'The terrain changed.' : null), onPage: (n, total) => { gone = n === total; } });
    expect(result).toMatchObject({ state: 'stale', code: 'source.changed' });
  }, 120_000);

  it('names the page that failed', async () => {
    const { result } = await make(seriesInput([viewFinding('v', 'Crack', {}, { picture: async () => { throw new Error('no picture'); } })]));
    expect(result).toMatchObject({ state: 'failed', code: 'page.failed', detail: 'The page of "Crack" could not be drawn: no picture' });
  }, 120_000);
});

describe('the memory estimate', () => {
  it('is not below the size of the file it makes', async () => {
    const { result } = await make(seriesInput([...three(), viewFinding('v', 'Crack')], { sheet: 'a3' }));
    const made = ready(result);
    expect(made.plan.estimatedBytes).toBeGreaterThan(made.bytes.length);
    expect(made.plan.estimatedBytes).toBeGreaterThan(estimateSeriesBytes(['plan'], { w: 1000, h: 700 }));
  }, 120_000);
});

describe('the contours of one page', () => {
  it('are cut at the edge of its map, and keep their heights and interval', () => {
    const { model } = mapInput(MAP_STATES.ready);
    const box = { minX: 20, minY: 15, maxX: 50, maxY: 45 };
    const cut = cropModel(model, box);
    expect(cut.features.length).toBeGreaterThan(0);
    expect(cut.features.length).not.toBe(model.features.length);
    for (const f of cut.features) for (const [x, y] of f.coordinates) {
      expect(x).toBeGreaterThanOrEqual(20 - 1e-9); expect(x).toBeLessThanOrEqual(50 + 1e-9);
      expect(y).toBeGreaterThanOrEqual(15 - 1e-9); expect(y).toBeLessThanOrEqual(45 + 1e-9);
    }
    expect(cut.intervalM).toBe(model.intervalM);
    expect(cut.bbox).toEqual(box);
  });
});
