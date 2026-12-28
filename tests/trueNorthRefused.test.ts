/**
 * trueNorthRefused.test.ts: no angle of true north for a scan whose file states
 * another unit than the definition of its EPSG code, or whose coordinates
 * cannot be in the UTM zone of the code. The reason stands in its place in the
 * Measurements row, on the compass, beside "Sun from", under the relief tile,
 * and on the map sheet, the contour SVG and PNG and the profile sheet. A scan
 * whose unit and code agree gets the angle PROJ 9.8.1 gives (`proj -V`,
 * PROJ_NETWORK=OFF). The scans are read from LAS bytes and resolved by the CRS
 * service.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bindMeasureUnitFrames } from '../src/app/measureLayerUnits';
import { profileSheetExtras } from '../src/app/profileSheetExtras';
import { northFrameOf, scanConvergenceNote, type ScanConvergenceSource } from '../src/app/scanConvergence';
import type { ContourExportPermit } from '../src/export/contourExportPermit';
import { setStreamRecord } from '../src/io/previewRecord';
import { buildContourSheetPdf } from '../src/render/measure/mapSheetStyled';
import { MeasureController } from '../src/render/measure/MeasureController';
import { buildProfilePdf } from '../src/render/measure/profilePdf';
import type { Measurement, ProfileChartSample } from '../src/render/measure/types';
import { reliefNorthNote } from '../src/ui/analyseSurfaceTiles';
import { mapSheetInput, type MapSheetChoices } from '../src/ui/mapSheetBuild';
import { installAnalysePanelDom } from './helpers/analysePanelDom';
import { drawnBoxes } from './helpers/pdfDrawnBoxes';
import { profileInput } from './helpers/profileOrientationInput';
import { WKT1_2227 } from './helpers/wkt2227';
import { METRE, opened, panelOf, SF_2227, SF_FT, SF_M, SF_YARD, terrainOf, US_FOOT, utm10, type CrsRecord, type Scan, type XY } from './support/unitConflictScans';

const hoisted = vi.hoisted(() => ({ files: [] as Blob[], pngSvgs: [] as string[] }));
vi.mock('../src/io/download', () => ({ triggerDownload: (blob: Blob) => { hoisted.files.push(blob); }, downloadBytes: () => {} }));
vi.mock('../src/export/sheetKit/svgRaster', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/export/sheetKit/svgRaster')>()),
  // Drawing needs a browser; the SVG it would draw is what is checked.
  contourMapPng: async (svg: { content: string }) => {
    hoisted.pngSvgs.push(svg.content);
    return { blob: new Blob([]), filename: 'x.png' };
  },
}));

beforeAll(() => { installAnalysePanelDom({ ns: true }); });
beforeEach(() => { hoisted.files.length = 0; hoisted.pngSvgs.length = 0; });

/** A UTM zone the app holds no definition for, so its WKT gives the projection. */
const UTM_23S = 'PROJCS["SIRGAS 2000 / UTM zone 23S",GEOGCS["SIRGAS 2000",DATUM["Sistema_de_Referencia_Geocentrico_para_las_AmericaS_2000",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-45],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",10000000],UNIT["metre",1,AUTHORITY["EPSG","9001"]],AUTHORITY["EPSG","31983"]]';

/**
 * The angle at 122.4 W 37.77 N is 0.36750445 in EPSG:26910 and -1.16324087 in
 * EPSG:2227; at 46.6 W 23.55 S in EPSG:31983 it is 0.63942079.
 */
const SP_M: XY = [336_686.86, 7_394_682.02];
const TRUE_NORTH_26910 = -0.36750445;
const TRUE_NORTH_2227 = 1.16324087;
const TRUE_NORTH_31983 = -0.63942079;

/** `because` is the whole reason in the compass sentence, `why` the short one beside a bearing and on a sheet. */
interface Case { readonly name: string; readonly record: CrsRecord; readonly at: XY; readonly epsg: number; readonly why: string; readonly because: string }
const unit = (epsg: number, code: string, file: string): Pick<Case, 'epsg' | 'why' | 'because'> => ({
  epsg, why: 'unit and EPSG code disagree', because: `EPSG:${epsg} is defined in ${code}, but the source gives its coordinates in ${file}`,
});
const zone = (epsg: number): Pick<Case, 'epsg' | 'why' | 'because'> => ({
  epsg, why: 'outside the UTM zone', because: 'the scan centre cannot be in the UTM zone of the coordinate system',
});
const utmMetres = (epsg: number): CrsRecord => ({ keys: [[1024, 1], [3072, epsg], [3076, 9001]] });
const REFUSED: readonly Case[] = [
  { name: 'US survey feet under a code in metres, by WKT', record: { wkt: utm10(US_FOOT) }, at: SF_FT, ...unit(26910, 'metres', 'US survey feet') },
  { name: 'US survey feet under a code in metres, by unit key', record: { keys: [[1024, 1], [3072, 26910], [3076, 9003]] }, at: SF_FT, ...unit(26910, 'metres', 'US survey feet') },
  { name: 'yards under a code in metres, by factor', record: { wkt: utm10('UNIT["yard",0.9144]') }, at: SF_YARD, ...unit(26910, 'metres', 'a unit of 0.9144 m') },
  { name: 'yards under a code in metres, by unit key', record: { keys: [[1024, 1], [3072, 26910], [3076, 9096]] }, at: SF_YARD, ...unit(26910, 'metres', 'a unit of 0.9144 m') },
  { name: 'metres under a code in US survey feet', record: { wkt: WKT1_2227.replace(/UNIT\["US survey foot".*?\]\]/, METRE) }, at: [1_832_621.81, 642_644.94], ...unit(2227, 'US survey feet', 'metres') },
  { name: 'a site grid under a UTM code', record: utmMetres(26915), at: [1000, 5000], ...zone(26915) },
  { name: 'degrees under a UTM code', record: utmMetres(26915), at: [-93.6, 42], ...zone(26915) },
  { name: 'a place south of 80 S', record: utmMetres(32758), at: [500_000, 1_116_000], ...zone(32758) },
  { name: 'a site grid under a UTM code read from its WKT', record: { wkt: UTM_23S }, at: [1000, 5000], ...zone(31983) },
];
const [FEET] = REFUSED as [Case];
const METRES = REFUSED.find((c) => c.epsg === 2227)!, SITE_GRID = REFUSED.find((c) => c.epsg === 26915)!;

const LINE = { id: 'd1', kind: 'distance', name: 'd', points: [[0, 0, 0], [30, 33, 0]], closed: false } as unknown as Measurement;
type Binding = Partial<Parameters<typeof bindMeasureUnitFrames>[1]>;
/** The Measurements row of a line on the scan, bound as the app binds the active scan. */
function rowOf({ cloud, service }: Scan, line: Measurement = LINE, over: Binding = {}): string {
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setContext({ worldUp: [0, 0, 1], origin: [...cloud.origin] as [number, number, number] });
  bindMeasureUnitFrames(measure, { activeId: () => 'a', clouds: () => [], cloud: () => cloud, stableIdFor: (id) => `layer-${id}`, crs: service, ...over }).onCrsChange();
  measure.loadMeasurements([line]);
  return measure.getSummaries()[0]!.value;
}

/** What the compass and the sun controls read of the scene, centred on `at`. */
const source = (scan: Scan, crs: ScanConvergenceSource['crs'] = () => northFrameOf(scan.service)): ScanConvergenceSource =>
  ({ crs, sceneOrigin: () => scan.cloud.origin, sceneBounds: () => [-3, -3, 0, 3, 3, 1], upIsZ: () => true });

const MAIN = readFileSync(join(process.cwd(), 'src', 'main.ts'), 'utf8');
/** The function main.ts hands over as `property`, run with `given` in scope. */
function fromMain<T>(property: string, given: Readonly<Record<string, unknown>>): T {
  const from = MAIN.indexOf(`${property}: (`) + property.length + 2;
  let end = MAIN.indexOf('{', from), depth = 1;
  while (depth > 0) { const c = MAIN[++end]; depth += c === '{' ? 1 : c === '}' ? -1 : 0; }
  const text = MAIN.slice(from, end + 1).replace(/(\w)!\./g, '$1.');
  return new Function(...Object.keys(given), `return ${text};`)(...Object.values(given)) as T;
}

const permit = { ok: true, decision: {} } as unknown as ContourExportPermit;
/** The contour SVG, and the SVG that the PNG is drawn from, as the panel exports them. */
async function svgs(scan: Scan, style: 'classic' | 'light'): Promise<string[]> {
  const { setSheetStyle } = await import('../src/export/sheetKit/sessionStyle');
  setSheetStyle(style);
  const panel = await panelOf(scan) as unknown as { _exportContourFormat(fmt: string, btn?: unknown, extra?: unknown): Promise<void> };
  await panel._exportContourFormat('svg', undefined, { permit });
  await panel._exportContourFormat('png', undefined, { permit });
  return [await hoisted.files[0]!.text(), hoisted.pngSvgs[0]!];
}
const loadFont = async (n: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts', n)));
/** The text runs of the map sheet the dialog builds, joined. */
async function mapSheet(scan: Scan, style: 'classic' | 'light' | 'dark', lang: 'en' | 'es' | 'pt' | 'fr' | 'de' = 'en'): Promise<string> {
  const { result, context } = terrainOf(scan);
  const choices: MapSheetChoices = {
    title: '', preparedBy: '', notes: '', sheet: 'letter', orientation: 'portrait', style, filename: 'site', worldOrigin: context().worldOrigin,
    generatedAt: new Date('2026-12-01T12:00:00Z'), annotations: null, measurements: null, permit, purpose: null,
  };
  const made = await mapSheetInput({
    mapContext: context as never, basename: () => 'site', analysedBasis: null, groundIsDerived: true,
    digests: async () => ({ sourceSha256: null, sourceSha256Note: null }) as never, refusal: () => null,
  }, result, choices);
  if (!made.ok) throw new Error(made.reason);
  const missed: string[] = [];
  const { boxes } = await drawnBoxes(() => buildContourSheetPdf({ ...made.input, locale: { lang, numberStyle: 'point' }, onUntranslated: (m) => missed.push(m) }, { loadFont }));
  expect(missed).toEqual([]);
  return boxes.map((b) => b.text).join(' ');
}
/** The text runs of the profile sheet's first page for a line on the scan. */
async function profileSheet(scan: Scan, lang: 'en' | 'es' | 'pt' | 'fr' | 'de' = 'en'): Promise<string[]> {
  const line: ProfileChartSample[] = [0, 2, 4, 6, 8, 10].map((d) => ({ distance: d, height: d, count: 1 }));
  const m = { id: 'p', kind: 'profile', profileChart: line, points: [[0, 0, 0], [10, 0, 10]] };
  const viewer = {
    clouds: () => ['A'], getCloud: (id: string) => ({ name: 'A.las', id }), layerSourceId: (c: { id: string }) => c.id,
    measure: { getMeasurements: () => [m], unitFrameOf: () => ({ unitToMetres: 1 }) },
    profileSeam: { *sectionChunks() { return { points: { count: 0, chainage: [], height: [], sourceSlot: [], classification: null }, sources: [] }; } },
  };
  const analysePanel = Object.assign(await panelOf(scan), { currentAnalysedBasis: () => null });
  const ref = analysePanel.resultRef.bind(analysePanel);
  analysePanel.resultRef = () => ({ ...ref()!, fresh: true, scanId: 'a' });
  const terrainFor = fromMain<never>('terrainFor', { analysePanel, viewer, runtime: { layerIdentity: {} }, resultWorkViews: () => [null], ownershipOf: () => ({ kind: 'own' }) });
  const extras = (await profileSheetExtras(viewer as never, 'p', { profileChart: line, profileCorridorWidthM: 1 } as never, terrainFor))!;
  const base = profileInput();
  const { trueNorthDeg, trueNorthGap } = extras.plan!;
  const plan = { ...base.extras!.plan!, trueNorthDeg, trueNorthGap };
  const { boxes } = await drawnBoxes(() => buildProfilePdf(profileInput({ extras: { ...base.extras!, plan }, locale: { lang, numberStyle: 'point' } } as never)));
  return boxes.filter((b) => b.page === boxes[0]!.page).map((b) => b.text);
}

describe('no angle of true north, and the reason', () => {
  it.each(REFUSED)('in the Measurements row: $name', async ({ record, at, why }) => {
    const scan = await opened(record, at);
    const text = rowOf(scan);
    expect(text).toMatch(new RegExp(`· 042° grid · true N unknown: ${why}$`));
    // The same for a layer that is not the active scan, and for a stream beside it.
    const other = await opened({ wkt: utm10(METRE) }, SF_M);
    const onLayer = { ...LINE, pickLayers: ['layer-a', 'layer-a'] } as Measurement;
    expect(rowOf(scan, onLayer, { activeId: () => 'b', clouds: () => ['a', 'b'], cloud: (id) => (id === 'a' ? scan.cloud : other.cloud), crs: other.service })).toBe(text);
    const stream = { name: 'site.las', crs: () => scan.detected, renderOrigin: scan.cloud.origin, sourceFloat32: false };
    setStreamRecord(stream, { layerId: 'layer-s', sourceOrigin: scan.cloud.origin } as never);
    const onStream = { ...LINE, pickLayers: ['layer-s', 'layer-s'] } as Measurement;
    expect(rowOf(other, onStream, { clouds: () => ['a'], cloud: () => other.cloud, streaming: () => stream as never })).toBe(text);
  });

  it.each(REFUSED)('on the compass, beside "Sun from" and under the relief: $name', async ({ record, at, because }) => {
    const scan = await opened(record, at);
    const sentence = `No grid convergence figure: ${because}.`;
    expect(scanConvergenceNote(source(scan))()).toBe(sentence);
    expect(scanConvergenceNote(source(scan, fromMain('northFrame', { crsService: scan.service })))()).toBe(sentence);
    const { result, context } = terrainOf(scan);
    expect(reliefNorthNote(result.dtm, context())).toBe(sentence);
  });

  it('the compass sentence follows a system set in the Inspector', async () => {
    // Metres of EPSG:26910 in a file that gives a code in feet.
    const { record, because } = METRES;
    const scan = await opened(record, SF_M);
    const note = scanConvergenceNote(source(scan));
    expect(note()).toBe(`No grid convergence figure: ${because}.`);
    scan.service.setOverride({ override: { epsg: 26910, kind: 'projected' }, detected: scan.detected, source: 'las-vlr' });
    expect(note()).toBe('True north is 0.37° west of grid north at the scan centre.');
  });

  it.each([FEET, SITE_GRID])('on the contour SVG and PNG: $name', async ({ record, at, why }) => {
    for (const style of ['classic', 'light'] as const) {
      hoisted.files.length = 0; hoisted.pngSvgs.length = 0;
      for (const svg of await svgs(await opened(record, at), style)) {
        const texts = [...svg.matchAll(/<text [^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
        expect(texts.slice(texts.indexOf('true N unknown:'), texts.indexOf('true N unknown:') + 2)).toEqual(['true N unknown:', why]);
        expect(svg).not.toMatch(/° [EW] of grid/);
      }
    }
  }, 60_000);

  it.each([FEET, SITE_GRID])('on the map sheet: $name', async ({ record, at, why }) => {
    const scan = await opened(record, at);
    expect(await mapSheet(scan, 'classic')).toContain(`Grid N true N unknown: ${why}`);
    for (const style of ['light', 'dark'] as const) {
      const text = await mapSheet(scan, style);
      expect(text).toContain('Grid N');
      expect(text).toContain(`True N unknown: ${why}`);
      expect(text).not.toMatch(/of grid N/);
    }
  }, 60_000);

  it.each([FEET, SITE_GRID])('on the plan strip of the profile sheet: $name', async ({ record, at, why }) => {
    const texts = await profileSheet(await opened(record, at));
    expect(texts).toContain('Grid N');
    expect(texts).toContain(`True N unknown: ${why}`);
  }, 60_000);

  it.each([
    ['es', 'N verdadero desconocido: la unidad y el código EPSG no coinciden', 'N verdadero desconocido: fuera de la zona UTM'],
    ['pt', 'N verdadeiro desconhecido: a unidade e o código EPSG não coincidem', 'N verdadeiro desconhecido: fora do fuso UTM'],
    ['fr', "N vrai inconnu : l'unité et le code EPSG ne concordent pas", 'N vrai inconnu : hors du fuseau UTM'],
    ['de', 'Geogr. N unbekannt: Einheit und EPSG-Code widersprechen sich', 'Geogr. N unbekannt: außerhalb der UTM-Zone'],
  ] as const)('in the export language, %s', async (lang, unitText, zoneText) => {
    for (const [{ record, at }, text] of [[FEET, unitText], [SITE_GRID, zoneText]] as const) {
      const scan = await opened(record, at);
      expect(await mapSheet(scan, 'light', lang)).toContain(text);
      expect(await profileSheet(scan, lang)).toContain(text);
    }
  }, 120_000);
});

describe('a scan whose unit and code agree keeps the angle', () => {
  it.each([
    { name: 'EPSG:26910 in metres, by WKT', record: { wkt: utm10(METRE) } as CrsRecord, at: SF_M, deg: TRUE_NORTH_26910, words: '0.37° W' },
    { name: 'EPSG:26910 in metres, by unit key', record: utmMetres(26910), at: SF_M, deg: TRUE_NORTH_26910, words: '0.37° W' },
    { name: 'EPSG:26910 without a unit', record: { keys: [[1024, 1], [3072, 26910]] } as CrsRecord, at: SF_M, deg: TRUE_NORTH_26910, words: '0.37° W' },
    { name: 'EPSG:2227 in US survey feet, by WKT', record: { wkt: WKT1_2227 } as CrsRecord, at: SF_2227, deg: TRUE_NORTH_2227, words: '1.16° E' },
    { name: 'EPSG:2227 in US survey feet of 0.3048006 m, by WKT', record: { wkt: WKT1_2227.replace(/UNIT\["US survey foot".*?\]\]/, 'UNIT["US survey foot",0.3048006]') } as CrsRecord, at: SF_2227, deg: TRUE_NORTH_2227, words: '1.16° E' },
    { name: 'EPSG:31983 in metres, by WKT', record: { wkt: UTM_23S } as CrsRecord, at: SP_M, deg: TRUE_NORTH_31983, words: '0.64° W' },
  ])('$name', async ({ record, at, deg, words }) => {
    const scan = await opened(record, at);
    expect(rowOf(scan)).toMatch(new RegExp(`· 042° grid · 04[123]° true · true N ${words} of grid$`));
    const side = words.endsWith('E') ? 'east' : 'west';
    const sentence = `True north is ${words.slice(0, 5)} ${side} of grid north at the scan centre.`;
    expect(scanConvergenceNote(source(scan))()).toBe(sentence);
    expect(scanConvergenceNote(source(scan, fromMain('northFrame', { crsService: scan.service })))()).toBe(sentence);
    const { result, context } = terrainOf(scan);
    expect(reliefNorthNote(result.dtm, context())).toBe(sentence);
    const { sheetTrueNorth } = await import('../src/export/sheetKit/sheetInputs');
    const c = context();
    // The centre of the box is 5 units from the place PROJ was asked at.
    const drawn = sheetTrueNorth(result.dtm, { minX: 0, minY: 0, maxX: 10, maxY: 10 }, { x: at[0] - 5, y: at[1] - 5 }, 'z', c.wkt, c.crs) as { convergenceDeg: number };
    expect(Math.abs(drawn.convergenceDeg - deg)).toBeLessThan(1e-6);
  });
});
