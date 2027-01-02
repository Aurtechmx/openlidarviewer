/**
 * spaceReportBasis.test.ts
 *
 * A floor plan sheet and a space report say what they were made from when that
 * is not one whole scan: a clip box, a truncated file, a partly loaded stream,
 * several scans, or the lowest of what may be several levels. A report whose
 * plan was not drawn says why.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { FakeEl } from './support/objectPanelDom';
import { extractTextOps } from './pdfTextOps';
import { EXPORT_LANGUAGES } from '../src/i18n/languages';
import type { ExportLocale } from '../src/i18n/exportLocale';
import { SPACE_REPORT_TEXT } from '../src/i18n/deliverables/spaceReport';
import { fill } from '../src/i18n/message';
import { grouped } from '../src/i18n/numberStyle';
import { loadPtx } from '../src/io/loadPtx';
import { truncationOf, truncationText } from '../src/io/truncation';
import { buildSpaceReportPdf, type SpaceReportPdfInput } from '../src/render/measure/spaceReportPdf';
import { objectMetrics } from '../src/terrain/objectMetrics';
import { clipBasisText } from '../src/terrain/export/analysedBasis';
import { extractFloorPlan } from '../src/terrain/space/floorplan/extractFloorPlan';
import { floorPlanSvg } from '../src/terrain/space/floorplan/floorPlanSvg';
import { clipBasisLine, planBasisLines, type ScanBasis } from '../src/terrain/space/scanBasis';
import { spaceMetrics, type SpaceMetricsParams } from '../src/terrain/spaceMetrics';

type Point = readonly [number, number, number];
const LOCALES: readonly ExportLocale[] = EXPORT_LANGUAGES.map(({ id, numberStyle }) => ({ lang: id, numberStyle }));
const settings: SpaceMetricsParams = { upAxis: 'z', spaceKind: 'interior', unitKnown: true, unitToMetres: 1 };

/** Floor, walls and top of one storey, 5 cm apart; no top when `top` gives null. */
function storey(w: number, d: number, base: number, wall: (y: number) => number, covered = true): Point[] {
  const s = 0.05, out: Point[] = [];
  for (let x = 0; x <= w + 1e-9; x += s) for (let y = 0; y <= d + 1e-9; y += s) {
    out.push([x, y, base]);
    if (covered) out.push([x, y, wall(y)]);
  }
  for (let x = 0; x <= w + 1e-9; x += s) for (const y of [0, d]) for (let z = base + s; z < wall(y); z += s) out.push([x, y, z]);
  for (let y = s; y < d; y += s) for (const x of [0, w]) for (let z = base + s; z < wall(y); z += s) out.push([x, y, z]);
  return out;
}

/** The points in no particular order, as a scanner leaves them. */
function cloud(points: Point[]): Float32Array {
  let k = 7;
  for (let i = points.length - 1; i > 0; i--) {
    k = (k * 48271) % 2147483647;
    const j = k % (i + 1);
    [points[i], points[j]] = [points[j], points[i]];
  }
  return Float32Array.from(points.flat());
}

const flat = (h: number) => (): number => h;
const pitched = (y: number): number => 4.1 + Math.min(y, 6 - y) * 0.9;
const oneLine = (parts: readonly string[]): string => parts.join(' ').replace(/\s+/g, ' ');
const plain = (s: string): string => s.replace(/\s+/g, ' ');
const svgText = (svg: string): string =>
  oneLine([...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1].replace(/&apos;|&#39;/g, "'").replace(/&quot;/g, '"')));
const pdfText = async (input: SpaceReportPdfInput): Promise<string> =>
  oneLine((await extractTextOps(await buildSpaceReportPdf(input))).map((o) => o.text));

const room = cloud(storey(9, 6, 0, flat(2.6)));
const plan = extractFloorPlan(room, settings);
const space = spaceMetrics(room, settings);

describe('an interior with a second surface and no clear ceiling', () => {
  const house = cloud([...storey(9, 6, 0, flat(2.6)), ...storey(9, 6, 2.9, pitched)]);
  const measured = spaceMetrics(house, settings);
  const lowest = extractFloorPlan(house, settings);

  beforeAll(() => {
    (globalThis as unknown as { document: unknown }).document = {
      createElement: (tag: string) => new FakeEl(tag),
      createTextNode: (text: string) => { const e = new FakeEl('#text'); e.textContent = text; return e; },
    };
  });

  it('keeps one storey and gives the height of the surface above', () => {
    expect(measured.storyCount).toBe(1);
    // The floor at 2.9 m, not the larger ceiling at 2.6 m below it.
    expect(measured.surfaceAboveM).toBeCloseTo(2.9, 1);
    expect(measured.notes?.map((n) => n.code)).toContain('levels-undetermined');
    const openTop = spaceMetrics(cloud([...storey(9, 6, 0, flat(2.6)), ...storey(9, 6, 2.9, flat(5.4), false)]), settings);
    expect(openTop.storyCount).toBe(1);
    expect(openTop.surfaceAboveM).toBeCloseTo(2.9, 1);
  });

  it.each([
    ['a pitched roof', storey(9, 6, 0, (y) => pitched(y) - 1.5)],
    ['an open top', storey(9, 6, 0, flat(2.6), false)],
    ['a flat ceiling', storey(9, 6, 0, flat(2.6))],
  ])('says nothing of a second level over one storey with %s', (_, points) => {
    const one = spaceMetrics(cloud(points), settings);
    expect(one.surfaceAboveM).toBeUndefined();
    expect(one.notes?.map((n) => n.code)).not.toContain('levels-undetermined');
  });

  it('counts two storeys under a flat ceiling as before', () => {
    const two = spaceMetrics(cloud([...storey(9, 6, 0, flat(2.6)), ...storey(9, 6, 2.9, flat(5.4))]), settings);
    expect([two.storyCount, two.surfaceAboveM]).toEqual([2, undefined]);
  });

  it('reads as not determined in the panel, which still offers the plan', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const panel = new ObjectPanel({ levels: () => null });
    panel.showSpace(measured, null);
    expect((panel.element as unknown as FakeEl).textContent).toMatch(/Storeys \/ levels\s*Not determined: a second floor-like surface lies about 2\.9\d? m/);
    expect(panel.floorPlanNeedsLevel()).toBe(false);
  });

  it.each(LOCALES)('says so in the report and on the sheet in $lang', async (locale) => {
    const t = SPACE_REPORT_TEXT[locale.lang];
    const report = await pdfText({ space: measured, floorPlan: lowest, name: 'House', locale });
    expect(report).toContain(plain(t.storeysUnsure.split('{h}')[0]));
    expect(report).toContain(plain(t.noteLevelsUnsure));
    expect(report).toContain(plain(t.planLowestLevel));
    expect(svgText(floorPlanSvg(lowest, { basis: { space: measured }, locale }))).toContain(plain(t.planLowestLevel));
  });

  it('does not call a plan that was not drawn the lowest level', () => {
    const none = extractFloorPlan(house, { ...settings, unitKnown: false });
    expect(svgText(floorPlanSvg(none, { basis: { space: measured } }))).not.toContain('lowest level');
  });
});

describe('what a plan and a report were made from', () => {
  const clip = { kept: 21060, total: 48120, mode: 'keep-inside' } as const;
  const truncation = { read: 40000, declared: 90000 };
  const streamed = spaceMetrics(room, { ...settings, residentOnly: true });

  it.each(LOCALES)('names the clip box in both files in $lang', async (locale) => {
    const line = plain(clipBasisLine(clip, locale));
    expect(line).toContain(plain(grouped(locale.numberStyle, 21060)));
    expect(svgText(floorPlanSvg(plan, { basis: { clip }, locale }))).toContain(line);
    expect(await pdfText({ space, floorPlan: plan, clip, locale })).toContain(line);
  });

  it('uses the words of the map sheet, and tells the two sides of the box apart', () => {
    expect(clipBasisLine(clip).slice(1, -1)).toBe(clipBasisText(clip).slice(1));
    const outside = { ...clip, mode: 'keep-outside' } as const;
    expect(clipBasisLine(outside).slice(1, -1)).toBe(clipBasisText(outside).slice(1));
    expect(clipBasisLine(outside)).toContain('outside the box');
  });

  it('names the clip box in an object report', async () => {
    const report = await pdfText({ space: spaceMetrics(room, { ...settings, spaceKind: 'object' }), object: objectMetrics(room), clip });
    expect(report).toContain(clipBasisLine(clip));
  });

  it.each(LOCALES)('says on the sheet what the report says of a cut file, a stream and several scans in $lang', async (locale) => {
    const t = SPACE_REPORT_TEXT[locale.lang];
    const combinedWith = ['Garage', 'Attic'];
    const n = (v: number): string => grouped(locale.numberStyle, v);
    const lines = [
      fill(t.sourceCombined, { name: 'House', others: 'Garage, Attic' }),
      fill(t.coverageLine, { coverage: fill(t.truncated, { read: n(40000), declared: n(90000) }) }),
      t.noteStreamPartial,
    ].map(plain);
    const sheet = svgText(floorPlanSvg(plan, { basis: { basename: 'House', combinedWith, truncation, space: streamed }, locale }));
    const report = await pdfText({ space: streamed, floorPlan: plan, name: 'House', combinedWith, truncation, locale });
    for (const line of lines) {
      expect(sheet).toContain(line);
      expect(report).toContain(line);
    }
  });

  it.each(LOCALES)('names each cut file of several scans in $lang', async (locale) => {
    const t = SPACE_REPORT_TEXT[locale.lang];
    const n = (v: number): string => grouped(locale.numberStyle, v);
    const combinedWith = ['Garage', 'Attic'];
    const truncations = [
      { name: 'House', truncation },
      { name: 'Attic', truncation: { read: 100, declared: 3000, lowCount: true, atLeast: true } },
    ];
    const line = (name: string, read: number, declared: string): string =>
      plain(fill(t.coverageLine, { coverage: `${fill(t.truncated, { read: n(read), declared })} (${name})` }));
    const sheet = svgText(floorPlanSvg(plan, { basis: { basename: 'House', combinedWith, truncations }, locale }));
    const input: SpaceReportPdfInput = { space, floorPlan: plan, name: 'House', combinedWith, truncations, locale };
    const light = oneLine((await extractTextOps(await buildSpaceReportPdf(input, { style: 'light' }))).map((o) => o.text));
    for (const text of [sheet, await pdfText(input), light]) {
      expect(text).toContain(line('House', 40000, n(90000)));
      expect(text).toContain(line('Attic', 100, `${n(3000)}+`));
      expect(text).not.toContain('(Garage)');
    }
  });

  it('gives each cut file of several scans a line of its own', () => {
    const basis: ScanBasis = { basename: 'House', combinedWith: ['Attic'], truncations: [{ name: 'House', truncation }, { name: 'Attic', truncation: { read: 5, declared: 9 } }] };
    expect(planBasisLines(basis, plan)).toEqual([
      'House, combined with Attic.',
      'Truncated: 40,000 of 90,000 points read (House). Figures are from the points read.',
      'Truncated: 5 of 9 points read (Attic). Figures are from the points read.',
    ]);
  });

  describe('a file cut inside a block header', () => {
    const headerCut = { read: 2000, declared: 2000, headerCut: true };
    const WORDS: Record<string, string> = {
      en: 'Truncated: {n} points read before an incomplete block header',
      es: 'Truncado: {n} puntos leídos antes de un encabezado de bloque incompleto',
      pt: 'Truncado: {n} pontos lidos antes de um cabeçalho de bloco incompleto',
      fr: 'Tronqué : {n} points lus avant un en-tête de bloc incomplet',
      de: 'Abgeschnitten: {n} Punkte vor einem unvollständigen Blockkopf gelesen',
    };

    it.each(LOCALES)('is said in both files in the words of the panel in $lang', async (locale) => {
      const words = plain(fill(WORDS[locale.lang], { n: grouped(locale.numberStyle, 2000) }));
      if (locale.lang === 'en') expect(words).toBe(truncationText(headerCut));
      const line = plain(fill(SPACE_REPORT_TEXT[locale.lang].coverageLine, { coverage: words }));
      const named = plain(fill(SPACE_REPORT_TEXT[locale.lang].coverageLine, { coverage: `${words} (Attic)` }));
      const truncations = [{ name: 'Attic', truncation: headerCut }];
      for (const [cut, want] of [[{ truncation: headerCut }, line], [{ combinedWith: ['Attic'], truncations }, named]] as const) {
        expect(svgText(floorPlanSvg(plan, { basis: { basename: 'House', ...cut }, locale }))).toContain(want);
        expect(await pdfText({ space, floorPlan: plan, name: 'House', ...cut, locale })).toContain(want);
      }
    });

    it('is read from a file, and a later short block keeps its counts', async () => {
      const head = `1\n2000\n${'0 0 0\n1 0 0\n0 1 0\n0 0 1\n'}${'1 0 0 0\n0 1 0 0\n0 0 1 0\n0 0 0 1\n'}`;
      const rows = Array.from({ length: 2000 }, (_, i) => `${i % 50} ${Math.floor(i / 50)} 1 0.5\n`);
      const cloudOf = async (text: string) => truncationOf(await loadPtx(new TextEncoder().encode(text).buffer, 'two.ptx'))!;
      expect(planBasisLines({ truncation: await cloudOf(`${head}${rows.join('')}50\n`) }, plan)).toEqual([
        'Truncated: 2,000 points read before an incomplete block header. Figures are from the points read.',
      ]);
      expect(planBasisLines({ truncation: await cloudOf(`${head}${rows.slice(0, 1000).join('')}`) }, plan)).toEqual([
        'Truncated: 1,000 of 2,000 points read. Figures are from the points read.',
      ]);
    });
  });

  it('adds nothing for one whole scan', () => {
    const date = { dateText: '2027-01-02' };
    const whole: ScanBasis = { basename: 'House', space };
    expect(floorPlanSvg(plan, { ...date, basis: whole })).toBe(floorPlanSvg(plan, date));
  });

  it('main.ts gives the sheet its export context and the report its clip box', () => {
    const main = readFileSync(join(import.meta.dirname, '..', 'src', 'main.ts'), 'utf8');
    const literal = /floorPlanSvg\(plan, (\{.*?\})\);/.exec(main)?.[1];
    expect(literal).toBeDefined();
    const ctx = { basename: 'House', clip, truncation, space: streamed };
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const options = new Function('ctx', 'levelClip', 'viewer', 'sheetStyle', 'exportLocale', `return ${literal};`)(
      ctx, { nameFor: (name: string) => name }, { measure: { unitSystem: 'metric' } }, () => 'classic', () => undefined) as Parameters<typeof floorPlanSvg>[1];
    const sheet = svgText(floorPlanSvg(plan, options));
    expect(sheet).toContain(clipBasisLine(clip));
    expect(sheet).toContain('Truncated: 40,000 of 90,000 points read');
    expect(sheet).toContain('Preliminary:');
    const report = main.slice(main.indexOf('await buildSpaceReportPdf({'), main.indexOf('{ style: sheetStyle() });'));
    expect(report).toContain('clip: ctx.clip,');
    expect(report).toMatch(/\btruncation: ctx\.truncation, truncations: ctx\.truncations,/);
  });
});

describe('a report whose plan was not drawn', () => {
  const refused = extractFloorPlan(room, { ...settings, unitKnown: false });
  const unverified = spaceMetrics(room, { ...settings, unitKnown: false });

  it('gives the reason of the plan under the plan title', async () => {
    const report = await pdfText({ space: unverified, floorPlan: refused });
    expect(report).toContain(`${SPACE_REPORT_TEXT.en.planTitle} Not drawn: ${refused.reasons[0]}`);
  });

  it.each(LOCALES.filter(({ lang }) => lang !== 'en'))('gives it in $lang', async (locale) => {
    const t = SPACE_REPORT_TEXT[locale.lang];
    const report = await pdfText({ space: unverified, floorPlan: refused, locale });
    expect(report).toContain(plain(fill(t.planNotDrawn, { reason: '' })).trim());
    expect(report).not.toContain('Coordinate units are unverified');
  });

  it('covers a plan that came out empty', async () => {
    const few = extractFloorPlan(room.slice(0, 300), settings);
    expect(few.wallRings).toHaveLength(0);
    expect(await pdfText({ space, floorPlan: few })).toContain(`Not drawn: ${few.reasons[0]}`);
  });

  it('asks for a level first when the scan has several, and says nothing when no plan was asked for', async () => {
    expect(await pdfText({ space, floorPlan: null, planNeedsLevel: true })).toContain(SPACE_REPORT_TEXT.en.planNeedsLevel);
    expect(await pdfText({ space, floorPlan: null })).not.toContain('Not drawn');
  });
});
