/**
 * sheetMeasurements.test.ts: measurements and annotations on the styled map
 * sheet, and the support grade in the measurement exports.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, PDFPage } from 'pdf-lib';
import { buildMapSheetPdf, type MapSheetInput } from '../src/render/measure/mapSheetPdf';
import { buildContourSheetPdf, measurementLetter } from '../src/render/measure/mapSheetStyled';
import { annotationsOptionState, measurementsOptionState } from '../src/render/measure/mapSheetExportOptions';
import { supportWord, type SheetMeasurement } from '../src/export/sheetKit/sheetMeasurement';
import { ownershipOf, type OwnershipView } from '../src/app/measurementOwnership';
import { resultWorkViews, sheetAnnotations, sheetMeasurements } from '../src/app/sheetMeasurements';
import { measurementsToCsv, measurementsToGeoJSON, type MeasurementExportContext } from '../src/export/measurementExport';
import type { Measurement, Vec3 } from '../src/render/measure/types';
import type { ContourFeatureModel } from '../src/terrain/contour/contourFeatureModel';
import type { Annotation } from '../src/render/annotate/types';
import { IDENTITY_LONLAT } from './helpers/geoJsonLonLat';
import { setStreamRecord } from '../src/io/previewRecord';

const loadFont = async (n: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts', n)));

const model: ContourFeatureModel = {
  features: [
    { value: 100, isIndex: true, grade: 'solid', meanConfidence: 90, closed: false, coordinates: [[0, 0], [50, 10], [100, 0]] },
    { value: 110, isIndex: false, grade: 'solid', meanConfidence: 90, closed: false, coordinates: [[0, 30], [50, 40], [100, 30]] },
  ],
  crs: 'WGS 84 / UTM zone 11N', verticalDatum: 'NAVD88', intervalM: 10, contourStyle: 'smooth',
  bbox: { minX: 0, minY: 0, maxX: 100, maxY: 60 }, interpolatedFraction: 0, coverageMode: 'full', warnings: [],
};

const MS: SheetMeasurement[] = [
  { name: 'Area A', kind: 'area', value: '0.12 ha', grade: 'green', support: 'Supported — close to measured points', points: [[10, 10, 0], [40, 10, 0], [40, 40, 0], [10, 40, 0]], closed: true, notes: [] },
  { name: 'Pile', kind: 'volume', value: 'Cut 12 m³', grade: 'yellow', support: null, points: [[60, 10, 0], [80, 10, 0], [80, 30, 0]], closed: true, notes: ['Base level 101.20 m (median of the outline’s vertex heights)'] },
  { name: 'Road', kind: 'distance', value: '44.0 m', grade: 'red', support: 'Unverified — the points sit on layers with different up axes', points: [[5, 50, 0], [95, 55, 0]], closed: false, notes: [] },
];
const ANN: Annotation[] = [
  { id: 'a', title: 'Outlet', note: 'Scour', type: 'issue', localPosition: { x: 20, y: 20, z: 0 }, createdAt: 0, updatedAt: 0 } as Annotation,
  { id: 'b', title: 'Fence', type: 'note', localPosition: { x: 70, y: 40, z: 0 }, createdAt: 0, updatedAt: 0 } as Annotation,
];

function input(over: Partial<MapSheetInput> = {}): MapSheetInput {
  return { model, labels: [], crs: 'X', linearUnit: 'metre', generatedAt: new Date('2026-01-01T00:00:00Z'), sheet: 'letter', orientation: 'landscape', ...over };
}

async function texts(inp: MapSheetInput): Promise<string[]> {
  const out: string[] = [];
  const orig = PDFPage.prototype.drawText;
  vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, t: string, o?: object) { out.push(t); return orig.call(this, t, o as never); });
  await buildContourSheetPdf(inp, { loadFont });
  return out;
}
afterEach(() => { vi.restoreAllMocks(); });

describe('measurements on the styled map sheet', () => {
  it('letters each measurement on the map and lists its figure and support grade', async () => {
    const t = await texts(input({ style: 'light', measurements: MS }));
    for (const want of ['MEASUREMENTS (3)', 'Area A', '0.12 ha', 'Support: Supported — close to measured points', 'Support: Caution', 'Road', 'Measurement, lettered as listed']) {
      expect(t, want).toContain(want);
    }
    expect(t.some((s) => s.startsWith('Base level 101.20 m'))).toBe(true);
    for (const letter of ['A', 'B', 'C']) expect(t.filter((s) => s === letter).length).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it('groups annotations by type, issues first', async () => {
    const t = await texts(input({ style: 'dark', includeAnnotations: true, annotations: ANN }));
    const issues = t.indexOf('Issues (1)'), notes = t.indexOf('Notes (1)');
    expect(issues).toBeGreaterThan(-1);
    expect(notes).toBeGreaterThan(issues);
    expect(t).toContain('1. Outlet: Scour');
    expect(t).toContain('2. Fence');
  }, 60_000);

  it('says which listed marks fall outside the map', async () => {
    const far = { id: 'c', title: 'Far', type: 'info', localPosition: { x: 5000, y: 5000, z: 0 }, createdAt: 0, updatedAt: 0 } as Annotation;
    const farM: SheetMeasurement = { ...MS[2]!, name: 'Far line', points: [[4000, 4000, 0], [4100, 4000, 0]] };
    const t = await texts(input({ style: 'light', includeAnnotations: true, annotations: [...ANN, far], measurements: [...MS, farM] }));
    expect(t.join(' ')).toContain('1 annotation outside the map extent: listed, not plotted.');
    expect(t.join(' ')).toContain('1 measurement outside the map extent: listed, not plotted.');
    vi.restoreAllMocks();
    const inside = await texts(input({ style: 'light', includeAnnotations: true, annotations: ANN, measurements: MS }));
    expect(inside.join(' ')).not.toContain('outside the map extent');
  }, 60_000);

  it('continues a list too long for the panel on its own sheets, keeping every line on a page', async () => {
    const many: SheetMeasurement[] = Array.from({ length: 60 }, (_, i) => ({
      ...MS[1]!, name: `Stockpile ${i + 1}`, points: [[10 + (i % 8) * 10, 5 + Math.floor(i / 8) * 7, 0], [14 + (i % 8) * 10, 5 + Math.floor(i / 8) * 7, 0], [14 + (i % 8) * 10, 9 + Math.floor(i / 8) * 7, 0]],
      notes: ['Base level 101.20 m (median of the outline’s vertex heights)', 'Read from a sample of the points'],
    }));
    const placed: Array<{ text: string; y: number; page: PDFPage }> = [];
    const orig = PDFPage.prototype.drawText;
    vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, t: string, o?: { y?: number }) {
      placed.push({ text: t, y: o?.y ?? 0, page: this });
      return orig.call(this, t, o as never);
    });
    const purpose = { label: 'Survey Review', statement: 'Review contours.', analytical: true, cartographic: false, cartographicSmoothing: false, generalizeToleranceCells: 0, indexEvery: 5, labelsIndexOnly: true, hillshade: false, hypsometricTint: false, allowExploratory: true, completePackage: false, appendixRequired: false };
    const bytes = await buildContourSheetPdf(input({ style: 'light', orientation: 'portrait', measurements: many, includeAnnotations: true, annotations: ANN, purpose }), { loadFont });
    vi.restoreAllMocks();
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    // Nothing below the footer or above the top of any page.
    for (const p of placed) {
      expect(p.y, p.text).toBeGreaterThanOrEqual(20);
      expect(p.y, p.text).toBeLessThanOrEqual(p.page.getHeight());
    }
    const texts = placed.map((p) => p.text);
    expect(texts.some((t) => /^Measurements [A-Z]+ to BH are listed on the next sheet\.$/.test(t))).toBe(true);
    expect(texts).toContain('Measurements and annotations, continued');
    // Every measurement is named in a list, on sheet one or after it.
    for (let i = 1; i <= 60; i++) expect(texts, `Stockpile ${i}`).toContain(`Stockpile ${i}`);
    // The footers count every sheet.
    const n = doc.getPageCount();
    expect(texts).toContain(`1 / ${n}`);
    // The purpose appendix comes last, after the continuation sheets, and says so.
    expect(texts).toContain(`${n} / ${n}`);
    expect(texts).toContain('LINE GEOMETRY');
    expect(n).toBeGreaterThan(2);
    expect(texts).not.toContain('2 / 2');
  }, 120_000);

  it('Classic leaves measurements off, byte for byte', async () => {
    const plain = await buildMapSheetPdf(input());
    expect(Buffer.from(await buildContourSheetPdf(input({ measurements: MS }))).equals(Buffer.from(plain))).toBe(true);
  });

  it('letters run A to Z, then AA', () => {
    expect([0, 1, 25, 26, 27, 51, 52].map(measurementLetter)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'AZ', 'BA']);
    expect(supportWord('yellow')).toBe('Caution');
    expect(supportWord(null)).toBe('Not graded');
  });

  it('the dialog option is off and disabled with no measurements', () => {
    expect(measurementsOptionState(0).disabled).toBe(true);
    expect(measurementsOptionState(2)).toMatchObject({ disabled: false, label: 'Include measurements' });
  });
});

describe('sheetMeasurements', () => {
  const m = (id: string, owner?: string, picks?: string[]): Measurement => ({ id, kind: 'distance', name: id, points: [[0, 0, 0], [1, 0, 0]], ...(owner ? { owner: { layerId: owner, frame: 'project' } } : {}), ...(picks ? { pickLayers: picks } : {}) } as Measurement);
  const viewer = (ms: Measurement[], notes: Annotation[] = []) => ({
    measure: {
      getMeasurements: () => ms,
      getSummaries: () => ms.map((x) => ({ id: x.id, name: x.name, kind: x.kind, value: '1.00 m', trust: { grade: 'green', caption: 'Supported' } })),
    },
    annotate: { getAnnotations: () => notes },
  }) as never;
  const view = (active: string, ...ids: string[]): OwnershipView => ({ activeViewerId: active, layers: ids.map((id, i) => ({ viewerId: `v${i}:${id}`, stableId: id, name: `${id}.las` })) });
  const L1 = view('v0:L1', 'L1'), both = view('v0:L1', 'L1', 'L2');
  const names = (ms: Measurement[], v: OwnershipView): string[] => sheetMeasurements(viewer(ms), v).map((x) => x.name);

  it('offers unowned work and work on the analysed scan only', () => {
    const out = sheetMeasurements(viewer([m('free'), m('mine', 'L1'), m('other', 'L2')]), L1);
    expect(out.map((x) => x.name)).toEqual(['free', 'mine']);
    expect(out[0]).toMatchObject({ value: '1.00 m', grade: 'green', support: 'Supported', closed: false });
  });

  it('places work stored in the file frame where the same work stored in the project frame is', () => {
    const placed = { ...(viewer([
      { ...m('local', 'L1'), points: [[25, 0, 0], [30, 0, 0]], owner: { layerId: 'L1', frame: 'source-local' } } as Measurement,
      { ...m('project', 'L1'), points: [[1025, 0, 0], [1030, 0, 0]] } as Measurement,
      { ...m('picked', 'L1', ['L1']), points: [[1025, 0, 0], [1030, 0, 0]], owner: { layerId: 'L1', frame: 'source-local' } } as Measurement,
    ], [
      { id: 'A', localPosition: { x: 25, y: 0, z: 0 }, owner: { layerId: 'L1', frame: 'source-local' } } as unknown as Annotation,
      { id: 'B', localPosition: { x: 1025, y: 0, z: 0 }, owner: { layerId: 'L1', frame: 'project' } } as unknown as Annotation,
    ]) as object), layerProjectOffset: () => [1000, 0, 0] } as never;
    expect(sheetMeasurements(placed, L1).map((x) => x.points[0])).toEqual([[1025, 0, 0], [1025, 0, 0], [1025, 0, 0]]);
    expect(sheetAnnotations(placed, L1).map((a) => a.localPosition.x)).toEqual([1025, 1025]);
  });

  it('leaves unowned work off when several scans are open', () => {
    expect(names([m('free'), m('mine', 'L1')], both)).toEqual(['mine']);
  });

  it('follows the scan the points were picked on, not the one that was active', () => {
    const work = [m('on B, A active', 'L1', ['L2']), m('on A, B active', 'L2', ['L1'])];
    expect(names(work, both)).toEqual(['on A, B active']);
    expect(names(work, view('v1:L2', 'L1', 'L2'))).toEqual(['on B, A active']);
  });

  it('leaves off work across two scans, on a closed scan, and on an identity two layers claim', () => {
    expect(names([m('mixed', 'L1', ['L1', 'L2']), m('closed', 'L9', ['L9'])], both)).toEqual([]);
    expect(names([m('twice', 'L1', ['L1'])], view('v0:L1', 'L1', 'L1'))).toEqual([]);
  });

  it('offers the analysed scan\'s annotations, in order, and no other scan\'s', () => {
    const note = (id: string, layerId?: string): Annotation => ({ ...ANN[0]!, id, title: id, ...(layerId ? { owner: { layerId, frame: 'project' } } : {}) } as Annotation);
    const notes = [note('B only', 'L2'), note('A1', 'L1'), note('free'), note('A2', 'L1')];
    expect(sheetAnnotations(viewer([], notes), both).map((a) => a.id)).toEqual(['A1', 'A2']);
    expect(annotationsOptionState(sheetAnnotations(viewer([], [notes[0]!]), both).length).disabled).toBe(true);
    expect(sheetAnnotations(viewer([], [note('free')]), L1)).toHaveLength(1);
  });

  it('offers the work on the scans a terrain run read when it left the active scan out', async () => {
    const work = [m('on A', 'A', ['A']), m('on B', 'A', ['B']), m('on C', 'A', ['C']), m('on the stream', 'A', ['S'])];
    const notes = [{ ...ANN[0]!, id: 'note on B', owner: { layerId: 'B', frame: 'project' } } as Annotation];
    const stream = { id: 'stream-1', name: 'S.las' };
    setStreamRecord(stream, { layerId: 'S', sourceName: 'S.las' } as never);
    const scene = { ...(viewer(work, notes) as object), clouds: () => ['a', 'b', 'c'], getCloud: (id: string) => ({ name: `${id}.las` }), streamingCloud: stream } as never;
    const stableIdFor = (id: string): string => id.toUpperCase();
    // The result is bound to a. In turn, the run read a and b, read b and c while a was hidden, read only the stream, and did not record what it read.
    for (const [sources, on] of [[['a', 'b'], ['on A']], [['b', 'c'], ['on A', 'on B', 'on C']], [[], ['on A', 'on the stream']], [null, ['on A']]] as const) {
      const views = resultWorkViews(scene, stableIdFor, { scanId: 'a', sources });
      expect(views.flatMap((v) => sheetMeasurements(scene, v)).map((x) => x.name), String(sources)).toEqual(on);
      expect(work.filter((x) => views.some((v) => ownershipOf(x, v).kind === 'own')).map((x) => x.name), String(sources)).toEqual(on);
      expect(views.flatMap((v) => sheetAnnotations(scene, v)).map((x) => x.id), String(sources)).toEqual((on as readonly string[]).includes('on B') ? ['note on B'] : []);
    }
    // A streamed scan alone: its own id is the scan of the result.
    expect(resultWorkViews({ clouds: () => [], getCloud: () => undefined, streamingCloud: stream } as never, stableIdFor, { scanId: 'stream-1', sources: [] }).map((v) => v.activeViewerId)).toEqual(['stream-1']);
    // The sheet and the terrain under a profile ask with the scans of the held result.
    const main = await readFile(join(process.cwd(), 'src', 'main.ts'), 'utf8');
    const views = 'resultWorkViews(viewer, runtime.layerIdentity.stableIdFor, ';
    for (const line of [
      `getAnnotations: (scanId) => ${views}analysePanel?.resultRef() ?? { scanId, sources: null }).flatMap((v) => sheetAnnotations(viewer, v))`,
      `getSheetMeasurements: (scanId) => ${views}analysePanel?.resultRef() ?? { scanId, sources: null }).flatMap((v) => sheetMeasurements(viewer, v))`,
      `!!r.scanId && ${views}r).some((v) => ownershipOf(m, v).kind === 'own')`,
    ]) expect(main).toContain(line);
  });
});

describe('support grade in exports', () => {
  const UP: Vec3 = [0, 0, 1];
  const CTX: MeasurementExportContext = { toOutput: (p) => [p[0], p[1], p[2]], lonLat: IDENTITY_LONLAT, up: UP, unitToMetres: 1, crsName: 'EPSG:32612' };
  const D: Measurement = { id: 'd', kind: 'distance', name: 'D', points: [[0, 0, 0], [3, 4, 0]] };
  const E: Measurement = { id: 'e', kind: 'distance', name: 'E', points: [[0, 0, 0], [1, 0, 0]] };
  const supportOf = (x: Measurement) => (x.id === 'd' ? { grade: 'red', caption: 'Unverified — degrees are not distances (geographic CRS)' } : null);

  it('adds support columns to the CSV only when grades are given', () => {
    const lines = measurementsToCsv([D, E], { ...CTX, supportOf }).split('\n');
    const head = lines[0]!.split(',');
    expect(head.slice(-2)).toEqual(['support_grade', 'support']);
    expect(lines[1]).toContain('red,Unverified — degrees are not distances (geographic CRS)');
    expect(lines[2]!.endsWith('not graded,')).toBe(true);
    expect(measurementsToCsv([D], CTX).split('\n')[0]).not.toContain('support');
  });

  it('adds support properties to each GeoJSON feature', () => {
    const gj = JSON.parse(measurementsToGeoJSON([D, E], { ...CTX, supportOf })) as { features: Array<{ properties: Record<string, unknown> }> };
    expect(gj.features[0]!.properties).toMatchObject({ support_grade: 'red' });
    expect(gj.features[1]!.properties).toMatchObject({ support_grade: 'not graded', support: '' });
    const plain = JSON.parse(measurementsToGeoJSON([D], CTX)) as { features: Array<{ properties: Record<string, unknown> }> };
    expect(plain.features[0]!.properties).not.toHaveProperty('support_grade');
  });
});
