/**
 * A large LAS streamed from disk opens beside the scans that are open.
 *
 * A scan loaded in full stays the active one, and the coordinate system service
 * describes it. The work of that scan keeps its units and its place in every
 * row, label, export and report, a system set by hand included. Work on the
 * stream reads in the stream's own frame, and the report is about one scan: the
 * active one, or the stream when it is the only scan open.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import { chainUnitFrame } from '../src/app/measureLayerUnits';
import { captureProvenance } from '../src/diagnostics/captureProvenance';
import type { CrsInfo } from '../src/io/crs';
import type { Annotation } from '../src/render/annotate/types';
import type { Measurement } from '../src/render/measure/types';
import { at, COLORADO_FEET, csvRows, gridTile, installPage, openMixedScene, US_FOOT, UTM31, UTM33, type MixedScene } from './support/mixedScene';

/** What the stream declares, by what it would do to the work of a scan in EPSG:32633. */
const STREAMS: readonly (readonly [string, CrsInfo | undefined])[] = [
  ['US survey feet', COLORADO_FEET],
  ['another UTM zone', UTM31],
  ['WGS 84 degrees', { source: 'wkt', epsg: 4326, name: 'WGS 84', linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: true }],
  ['no coordinate system', undefined],
];

beforeAll(installPage);
afterEach(() => { captureProvenance.clear(); });

/** a.las, with one measurement of each kind that needs no returns around it. */
function surveyed(crs: CrsInfo | undefined = UTM33) {
  const s = openMixedScene();
  const a = s.open(gridTile('a.las', [500_000, 4_500_000, 100], crs));
  draw(s, a);
  return { s, a };
}

function draw(s: MixedScene, id: string): Record<'distance' | 'height' | 'slope' | 'area', Measurement> {
  return {
    distance: s.draw('distance', [[id, at(0, 0)], [id, at(20, 0)]])!,
    height: s.draw('height', [[id, at(0, 0)], [id, at(20, 0)]])!,
    slope: s.draw('slope', [[id, at(0, 0)], [id, at(20, 0)]])!,
    area: s.draw('area', [[id, at(0, 0)], [id, at(20, 0)], [id, at(20, 20)], [id, at(0, 20)]])!,
  };
}

type Written = { files: { name: string; text: string }[]; said: string[] };
/** What a reader sees of the work on the screen, and every file it is written to, without the random ids and the time of the export. */
async function output(s: MixedScene): Promise<{ rows: string[]; labels: unknown; cards: unknown; csv: Written; geojson: Written; kml: Written }> {
  const cards = s.measure.getSummaries().map((m) => s.card(m.id));
  const out = { rows: s.rows(), labels: s.labels(), cards, csv: await s.csv(), geojson: await s.geojson(), kml: await s.kml() };
  const ids = s.measure.getMeasurements().map((m) => m.id);
  return JSON.parse(ids.reduce((text, id, i) => text.replaceAll(id, `work-${i}`), JSON.stringify(out)).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'now'));
}
/** The headlines of the work, as its rows and labels print them. */
const figures = (s: MixedScene): unknown => ({ values: s.measure.getSummaries().map((m) => m.value), labels: s.labels() });

/** A distance of seven units along x, taken on the stream. */
const onStream = { id: 'on-stream', name: 'On the stream', kind: 'distance', closed: false, points: [[1, 1, 1], [8, 1, 1]], pickLayers: ['layer-stream.las'], owner: { layerId: 'layer-stream.las', frame: 'source-local' } } as unknown as Measurement;
const note = (title: string, layer: string, crs: string): Annotation => ({
  id: title, title, note: '', type: 'note', localPosition: { x: 1, y: 1, z: 1 }, worldPosition: { x: 1, y: 1, z: 1 }, crs, layerId: layer, owner: { layerId: `layer-${layer}`, frame: 'project' }, createdAt: 1, updatedAt: 1,
} as unknown as Annotation);

describe('the work of the active scan while a stream is open beside it', () => {
  it.each(STREAMS)('has the figures it has with the scan alone: the stream declares %s', (_, crs) => {
    const { s } = surveyed();
    const alone = figures(s);
    expect(s.measure.getSummaries().map((m) => m.value)).toEqual(['20.100 m · 090° grid · 090° true · true N 0.00° from grid', '2.0000 m', '10.00% · 5.7°', '402.00 m²']);
    s.stream(crs);
    expect(figures(s)).toEqual(alone);
  });

  // A stream in the scan's own system is the measure: the support badge goes with any stream.
  it.each(STREAMS)('reads and is written as beside a stream in its own system: the stream declares %s', async (_, crs) => {
    const { s } = surveyed();
    s.stream(crs);
    const same = surveyed().s;
    same.stream(UTM33);
    const seen = await output(s);
    expect(seen).toEqual(await output(same));
    expect(csvRows(seen.csv.files[0]!.text)[0]).toMatchObject({ kind: 'distance', length_m: '20.1', horizontal_m: '20' });
    expect(seen.csv.files[1]!.text).toContain('WGS 84 / UTM zone 33N');
    expect(seen.geojson.files[0]!.text).toContain('15.00000296');
    expect(seen.kml.files[0]!.text).toContain('15.00000296');
  });

  it('holds with two scans loaded in full, whichever is active', async () => {
    const two = (crs: CrsInfo): { s: MixedScene; a: string } => {
      const { s, a } = surveyed();
      draw(s, s.open(gridTile('b.las', [500_100, 4_500_000, 105], UTM33)));
      s.stream(crs);
      return { s, a };
    };
    const { s, a } = two(COLORADO_FEET), same = two(UTM33);
    expect(await output(s)).toEqual(await output(same.s));
    s.activate(a);
    same.s.activate(same.a);
    expect(await output(s)).toEqual(await output(same.s));
    expect(s.rows().filter((r) => r.startsWith('20.100 m'))).toHaveLength(2);
  });

  it('keeps a system set by hand on the scan', async () => {
    const byHand = (crs: CrsInfo): MixedScene => {
      const { s } = surveyed();
      s.setCrs(32631);
      s.stream(crs);
      return s;
    };
    const seen = await output(byHand(COLORADO_FEET));
    expect(seen).toEqual(await output(byHand(UTM33)));
    expect(seen.csv.files[1]!.text).toContain('EPSG:32631');
  });

  it('a total over it is taken in its units', () => {
    const { s } = surveyed();
    s.stream(COLORADO_FEET);
    expect(chainUnitFrame(s.measure.getMeasurements().map((m) => s.measure.unitFrameOf(m)))).toMatchObject({ frame: { unitToMetres: 1, projectedEpsg: 32633 } });
  });

  it('work on the stream reads in the units of the stream', () => {
    const { s } = surveyed();
    s.stream(COLORADO_FEET);
    s.measure.loadMeasurements([...s.measure.getMeasurements(), onStream]);
    expect(s.value('on-stream')).toMatch(/^2\.1336 m/);
    expect(s.measure.unitFrameOf(onStream).unitToMetres).toBeCloseTo(US_FOOT, 9);
    expect(s.value(s.measure.getMeasurements()[0]!.id)).toMatch(/^20\.100 m/);
  });

  it.each<[string, CrsInfo | undefined, number, string]>([
    ['none, metres by hand', undefined, 32633, '7.0000 m'],
    ['US survey feet, metres by hand', COLORADO_FEET, 32633, '7.0000 m'],
    ['metres, US survey feet by hand', UTM31, 2263, '2.1336 m'],
  ])('work on the stream reads in a system set by hand on it while it was open alone: it declares %s', (_, crs, epsg, length) => {
    const s = openMixedScene();
    const read = (): string => {
      s.measure.loadMeasurements([...s.measure.getMeasurements(), onStream]);
      return s.value('on-stream');
    };
    s.stream(crs);
    s.setCrs(epsg);
    const alone = read();
    expect(alone.startsWith(`${length} · `)).toBe(true);
    s.measure.loadMeasurements([]);
    s.closeStream();
    draw(s, s.open(gridTile('a.las', [500_000, 4_500_000, 100], UTM33)));
    s.stream(crs);
    expect(read()).toBe(alone);
    expect(s.value(s.measure.getMeasurements()[0]!.id)).toMatch(/^20\.100 m/);
  });

  it('the stream alone gives its own frame to the work', async () => {
    const s = openMixedScene();
    s.stream(COLORADO_FEET, [3_000_000, 1_500_000, 5000]);
    s.measure.loadMeasurements([{ ...onStream, pickLayers: undefined, owner: undefined } as unknown as Measurement]);
    expect(s.value('on-stream')).toMatch(/^2\.1336 m/);
    expect((await s.csv()).files[1]!.text).toContain('Colorado North');
  });
});

describe('the report is about one scan', () => {
  /** a.e57 with a distance, a note and declared metadata; then the stream with a distance and a note of its own. */
  async function reported(crs: CrsInfo = UTM31) {
    const s = openMixedScene();
    const cloud = gridTile('a.e57', [500_000, 4_500_000, 100], UTM33, { format: 'e57' });
    Object.assign(cloud.metadata as object, { sourceMetadata: { rows: [{ label: 'Sensor serial number', value: 'A-1' }] } });
    const a = s.open(cloud);
    s.draw('distance', [[a, at(0, 0)], [a, at(20, 0)]]);
    s.annotations.push(note('Crack', 'a.e57', 'WGS 84 / UTM zone 33N'));
    captureProvenance.setScan({ layerId: a, signals: { sourceFormat: 'e57', pointCount: 441 } });
    const alone = await s.report();
    s.stream(crs);
    captureProvenance.setScan({ layerId: null, signals: { sourceFormat: 'laz', pointCount: 9_000_000 } });
    s.measure.loadMeasurements([...s.measure.getMeasurements(), onStream]);
    s.annotations.push(note('Kerb', 'stream.las', 'WGS 84 / UTM zone 31N'));
    return { s, a, alone };
  }

  it.each([['another UTM zone', UTM31], ['US survey feet', COLORADO_FEET]])('beside a stream in %s it is about the active scan', async (_, crs) => {
    const { s, alone } = await reported(crs);
    const r = await s.report();
    expect(r.subtitle).toBe('a.e57');
    expect(r.metadata).toEqual(alone.metadata);
    expect(r.metadata).toMatchObject({ fileName: 'a.e57', format: 'E57', sourcePointCount: 441, crsName: 'WGS 84 / UTM zone 33N' });
    expect(r.measurements.map((m) => m.name)).toEqual(['Distance 1']);
    expect(r.measurementValues.get(r.measurements[0]!.id)).toMatch(/^20\.100 m/);
    expect(r.unitToMetres).toBe(1);
    expect(r.annotations.map((n) => n.title)).toEqual(['Crack']);
    expect(r.sourceMetadata).toEqual(alone.sourceMetadata);
    expect(r.measurementsWithheld).toBe('1 measurement withheld: taken on stream.las, which is streamed beside other scans; close the other scans to report it in its own units and frame.');
    expect(r.annotationsWithheld).toBe('1 annotation withheld: placed on stream.las, which is streamed beside other scans; close the other scans to report it in its own units and frame.');
  });

  it('it states the capture type of the active scan, not that of the stream', async () => {
    const { s, alone } = await reported();
    expect(alone.provenance).toBeDefined();
    expect(alone.provenance).not.toEqual(captureProvenance.fingerprint());
    expect((await s.report()).provenance).toEqual(alone.provenance);
  });

  it('with no scan loaded in full it is about the stream', async () => {
    const s = openMixedScene();
    s.stream(UTM31);
    captureProvenance.setScan({ layerId: null, signals: { sourceFormat: 'laz', pointCount: 9_000_000 } });
    s.measure.loadMeasurements([{ ...onStream, pickLayers: undefined, owner: undefined } as unknown as Measurement]);
    const r = await s.report();
    expect(r.metadata).toMatchObject({ fileName: 'stream.las', sourcePointCount: 9_000_000, crsName: 'WGS 84 / UTM zone 31N' });
    expect(r.measurements.map((m) => m.name)).toEqual(['On the stream']);
    expect([r.measurementsWithheld, r.annotationsWithheld]).toEqual([null, null]);
    expect(r.provenance).toBeDefined();
  });
});

describe('the app wires the active scan the same way as the scene of these tests', () => {
  const source = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  /** The text of a declaration, from its first words to the line that closes it. */
  const block = (text: string, head: string, end: string): string => {
    const from = text.indexOf(head);
    expect(from, head).toBeGreaterThan(-1);
    return text.slice(from, text.indexOf(end, from));
  };

  it('the exports and the report of the main module read the service, which describes the active scan', () => {
    const main = source('src/main.ts');
    for (const [head, end] of [
      ['viewer.setExportCrsResolver(', '\n  }));'],
      ['const kmlDeps: KmlActionDeps = {', '\n};'],
      ['const measurementExportActionDeps = ', '\n});'],
      ['const reportExportDeps: ReportExportDeps = {', '\n};'],
    ] as const) {
      const text = block(main, head, end);
      expect(text, head).toMatch(/\bcrsService\b/);
      expect(text, head).not.toMatch(/\bstreamCrs\b/);
    }
    expect(main).toContain('activeSpatialUpAxis({ activeCloud: () => scans.activeCloud(), streaming: () => !!viewer?.streamingCloud, crs: crsService })');
    expect(main).toContain('setGeographicNotice(viewer.measure.geographicCrs, viewer.measure.verticalRefused)');
  });

  it('the lasso of the main module, its refusal and its Save read the system of the scan it read', () => {
    const main = source('src/main.ts');
    expect(main).toContain('const lassoScans = (): LassoScans => ({ viewer, crs: crsService, activeId: scans.activeId, stableIdFor: runtime.layerIdentity.stableIdFor });');
    expect(block(main, 'const lassoVolumeTool = new LassoVolumeTool(', '\n});'))
      .toContain('const on = lassoFrame(lassoScans()), ctx = on.crs ? spatialContextFrom(on.crs) : crsService.context(), lin = ctx.linearUnitToMetres;');
    expect(block(main, 'function saveLassoVolumeIfPending(): void {', '\n}\n')).toContain('const { layer, refusal } = lassoSaveTarget(lassoScans(), pendingLassoSave);');
  });

  it('the terrain run of the main module, its refusal and its exports read the service', () => {
    const main = source('src/main.ts');
    expect(block(main, 'const terrainRunner = createTerrainAnalysisRunner({', '\n});')).toContain('\n  crsService, buildStoryInputs: ');
    const refusals = main.match(/terrainBlockReason\([^)]*\(\)[^)]*\)/g) ?? [];
    expect(refusals).toHaveLength(2);
    for (const refusal of refusals) expect(refusal).toBe('terrainBlockReason(viewer, scans.activeCloud(), crsService)');
    const exports = block(main, 'getMapContext: () => {', '\n    },');
    expect(exports).toContain('const cur = crsService.current();');
    expect(exports).toContain('const ctx = crsService.context();');
    expect(exports).toContain("verticalUnitToMetres: verticalMetresPerUnit(ctx, 'horizontal-when-known'),");
  });

  it('the point files of the main module, and what its Export panel says of them, read it too', () => {
    const main = source('src/main.ts');
    for (const [head, end] of [
      ['const exportPanel = new ExportPanel({', '\n});'],
      ['function buildCurrentStoryInputs(): ScanStoryInputs {', '\n}\n'],
    ] as const) {
      const text = block(main, head, end);
      expect(text, head).toMatch(/\bcrsService\.current\(\)/);
      expect(text, head).not.toMatch(/\bstreamCrs\b/);
    }
    expect(main.match(/exportPanel\.setCrsKnown\(.*?\)\);/g)).toEqual([
      'exportPanel.setCrsKnown(crsIsKnown(resolved), declaredLocalFrameName(resolved));',
      'exportPanel.setCrsKnown(crsIsKnown(crsService.current()), declaredLocalFrameName(crsService.current()));',
    ]);
  });

  it('the coordinate readout of the main module reads a point in the frame of the scan it is on', () => {
    const main = source('src/main.ts');
    expect(main).toContain('viewer.setPickFrames(makePickFrames(viewer, crsService));');
    expect(block(main, 'onHoverInfo: lazyCoordinateHud({', '\n    }),')).toContain('activeCrs: () => crsService.current() ?? undefined,');
  });

  it('the Measurements panel reads it too', () => {
    const mount = source('src/app/measurePanelMount.ts');
    expect(mount).toMatch(/crsService\.current\(\)/);
    expect(mount).toMatch(/crsService\.context\(\)/);
  });
});
