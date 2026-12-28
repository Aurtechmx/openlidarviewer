/**
 * Work picked across open scans, in the outputs that cover one scan.
 *
 * A report is about one scan, so it holds no measurement with points on two,
 * whichever of them is active. It counts the work, names the scans it was
 * picked across and, when a measurement file can hold the work, says which
 * format to export it in.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import type { CrsInfo } from '../src/io/crs';
import type { Vec3 } from '../src/render/navMath';
import { at, COLORADO_FEET, csvRows, gridTile, installPage, openMixedScene, UTM31, UTM33, UTM33_NO_DATUM, type MixedScene } from './support/mixedScene';

const ACROSS = '1 measurement withheld: picked across a.las and b.las; a report covers one scan.';

beforeAll(installPage);

/** a.las and b.las, two tiles one kilometre apart. */
function tiles(crsA: CrsInfo = UTM33, crsB: CrsInfo = UTM33, minB: Vec3 = [501_000, 4_500_500, 250]) {
  const s = openMixedScene();
  const a = s.open(gridTile('a.las', [500_000, 4_500_000, 100], crsA));
  const b = s.open(gridTile('b.las', minB, crsB));
  return { s, a, b, across: () => s.draw('distance', [[a, at(0, 10)], [b, at(20, 10)]])! };
}

const names = async (s: MixedScene): Promise<{ csv: string[]; geojson: string[]; said: string[] }> => {
  const csv = await s.csv(), geojson = await s.geojson();
  return {
    csv: csv.files.length > 0 ? csvRows(csv.files[0]!.text).map((r) => r.name!) : [],
    geojson: geojson.files.length > 0 ? JSON.parse(geojson.files[0]!.text).features.map((f: { properties: { name: string } }) => f.properties.name) : [],
    said: [...csv.said, ...geojson.said],
  };
};

describe('the report on one of two scans a measurement was picked across', () => {
  it.each(['a.las', 'b.las'])('%s active: it names both scans and the files that hold the measurement', async (active) => {
    const { s, a, b, across } = tiles();
    across();
    s.activate(active === 'a.las' ? a : b);
    const r = await s.report();
    expect(r.subtitle).toBe(active);
    expect(r.measurements).toEqual([]);
    expect(r.measurementsWithheld).toBe(`${ACROSS} Export it as CSV or GeoJSON.`);
    expect(await names(s)).toMatchObject({ csv: ['Distance 1'], geojson: ['Distance 1'] });
  });

  it('counts several, and gives the reason of the work on the other scan before it', async () => {
    const { s, a, b, across } = tiles();
    across();
    s.draw('height', [[a, at(0, 0)], [b, at(20, 0)]]);
    s.activate(a);
    expect((await s.report()).measurementsWithheld).toBe('2 measurements withheld: picked across a.las and b.las; a report covers one scan. Export them as CSV or GeoJSON.');
    s.draw('distance', [[a, at(0, 0)], [a, at(20, 0)]]);
    s.draw('distance', [[b, at(0, 0)], [b, at(20, 0)]]);
    const r = await s.report();
    expect(r.measurements.map((m) => m.name)).toEqual(['Distance 2']);
    expect(r.measurementsWithheld).toBe('3 measurements withheld: 1 taken on b.las; make that scan active to report it in its own units and frame; 2 picked across a.las and b.las; a report covers one scan. Export them as CSV or GeoJSON.');
  });

  it('says the same with a third scan active, and names all three when the work is on three', async () => {
    const { s, a, b, across } = tiles();
    const c = s.open(gridTile('c.las', [500_500, 4_500_000, 120], UTM33));
    const m = across();
    expect(s.scans.activeId).toBe(c);
    expect((await s.report()).measurementsWithheld).toBe(`${ACROSS} Export it as CSV or GeoJSON.`);
    s.measure.removeMeasurement(m.id);
    s.draw('polyline', [[a, at(0, 0)], [c, at(0, 0)], [b, at(0, 0)]]);
    expect((await s.report()).measurementsWithheld).toBe('1 measurement withheld: picked across a.las, b.las and c.las; a report covers one scan. Export it as CSV or GeoJSON.');
  });

  it('leaves the sentence for a scan that is closed as it is', async () => {
    const { s, b, across } = tiles();
    across();
    s.remove(b);
    expect((await s.report()).measurementsWithheld).toBe('1 measurement withheld: taken on a scan that is no longer open, so the units and frame cannot be resolved.');
  });
});

describe('open scans that share a file name are counted', () => {
  it('two scans', async () => {
    const s = openMixedScene();
    const a = s.open(gridTile('a.las', [500_000, 4_500_000, 100], UTM33)), other = s.open(gridTile('a.las', [500_030, 4_500_000, 100], UTM33));
    s.draw('distance', [[a, at(0, 0)], [other, at(20, 0)]]);
    s.draw('distance', [[a, at(0, 0)], [a, at(20, 0)]]);
    s.activate(a);
    const reason = '1 measurement withheld: picked across 2 scans named a.las; a report covers one scan. Export it as CSV or GeoJSON.';
    expect((await s.report()).measurementsWithheld).toBe(reason);
    expect((await s.findings()).said).toEqual([`Not added as findings: ${reason}`]);
  });

  it('two scans of one name and one of another', async () => {
    const s = openMixedScene();
    const [a, b, other] = [['a.las', 500_000], ['b.las', 500_030], ['a.las', 500_060]].map(([name, x]) => s.open(gridTile(name as string, [x as number, 4_500_000, 100], UTM33)));
    s.draw('polyline', [[a!, at(0, 0)], [b!, at(0, 0)], [other!, at(0, 0)]]);
    s.draw('distance', [[a!, at(0, 0)], [b!, at(0, 0)]]);
    s.activate(b!);
    expect((await s.report()).measurementsWithheld).toBe('2 measurements withheld: 1 picked across b.las and 2 scans named a.las; 1 picked across a.las and b.las; a report covers one scan. Export them as CSV or GeoJSON.');
  });

  it('a loaded scan and a stream', async () => {
    const s = openMixedScene();
    const a = s.open(gridTile('stream.las', [500_000, 4_500_000, 100], UTM33));
    s.stream(UTM33);
    const m = s.draw('distance', [[a, at(0, 0)], [a, at(20, 0)]])!;
    s.measure.loadMeasurements([{ ...m, pickLayers: [s.stableIdFor(a)!, 'layer-stream.las-2'] }]);
    expect((await s.report()).measurementsWithheld).toBe('1 measurement withheld: picked across 2 scans named stream.las, which are not placed in one frame; measure on one scan.');
  });
});

describe('the format to export it in is given only when that file can hold it', () => {
  it.each<[string, CrsInfo, CrsInfo, Vec3]>([
    ['the heights are not in one frame', UTM33_NO_DATUM, UTM33_NO_DATUM, [501_000, 4_500_500, 250]],
    ['one scan names a vertical datum and the other none', UTM33, UTM33_NO_DATUM, [501_000, 4_500_500, 100]],
    ['the scans are in two map grids', UTM33, UTM31, [501_000, 4_500_500, 250]],
  ])('no file: %s', async (_, crsA, crsB, minB) => {
    const { s, a, across } = tiles(crsA, crsB, minB);
    across();
    s.activate(a);
    const files = await names(s);
    expect([files.csv, files.geojson]).toEqual([[], []]);
    expect(files.said.join(' ')).toContain('Not exported: ');
    expect((await s.report()).measurementsWithheld).toBe(ACROSS);
  });

  it('no file: other work in the scene is in another map grid, so no file is written', async () => {
    const { s, a, across } = tiles();
    const c = s.open(gridTile('c.las', [500_000, 4_500_000, 100], UTM31));
    const m = across();
    const other = s.draw('distance', [[c, at(0, 0)], [c, at(20, 0)]])!;
    s.activate(a);
    expect((await names(s)).csv).toEqual([]);
    expect((await s.report()).measurementsWithheld).toBe('2 measurements withheld: 1 taken on c.las; make that scan active to report it in its own units and frame; 1 picked across a.las and b.las; a report covers one scan.');
    s.measure.removeMeasurement(other.id);
    expect((await names(s)).csv).toEqual([m.name]);
    expect((await s.report()).measurementsWithheld).toBe(`${ACROSS} Export it as CSV or GeoJSON.`);
  });

  it('CSV alone: the map grid has no conversion to longitude and latitude', async () => {
    const { s, a, across } = tiles(COLORADO_FEET, COLORADO_FEET);
    across();
    s.activate(a);
    expect(await names(s)).toMatchObject({ csv: ['Distance 1'], geojson: [] });
    expect((await s.report()).measurementsWithheld).toBe(`${ACROSS} Export it as CSV.`);
  });

  it('the report is made without it when the export module does not load', async () => {
    const { s, a, across } = tiles();
    across();
    s.activate(a);
    Object.assign(s.reportDeps, { loadMeasurementFormats: () => Promise.reject(new Error('offline')) });
    expect((await s.report()).measurementsWithheld).toBe(ACROSS);
  });
});

describe('the other outputs that cover one scan', () => {
  it('the findings list gives the same reason and the same files', async () => {
    const { s, a, across } = tiles();
    across();
    s.draw('distance', [[a, at(0, 0)], [a, at(20, 0)]]);
    s.activate(a);
    const { listed, said } = await s.findings();
    expect(listed).toHaveLength(1);
    expect(said).toEqual([`Not added as findings: ${ACROSS} Export it as CSV or GeoJSON.`]);
  });

  it('work across a scan and a stream has its own reason in the report, the KML and the CSV, and no file to export it in', async () => {
    const s = openMixedScene();
    const a = s.open(gridTile('a.las', [500_000, 4_500_000, 100], UTM33));
    s.stream(UTM33);
    const m = s.draw('distance', [[a, at(0, 0)], [a, at(20, 0)]])!;
    s.measure.loadMeasurements([...s.measure.getMeasurements(), { ...m, id: 'both', name: 'Both', pickLayers: ['layer-a.las', 'layer-stream.las'] }]);
    const reason = '1 measurement withheld: picked across a.las and stream.las, which are not placed in one frame; measure on one scan.';
    const r = await s.report();
    expect(r.measurements.map((x) => x.name)).toEqual(['Distance 1']);
    expect(r.measurementsWithheld).toBe(reason);
    expect((await s.kml()).files[0]!.text).toContain(reason);
    const csv = await s.csv();
    expect(csvRows(csv.files[0]!.text).map((x) => x.name)).toEqual(['Distance 1']);
    expect(csv.said.join(' ')).toContain(reason);
    s.measure.removeMeasurement(m.id);
    expect(await s.csv()).toEqual({ files: [], said: ['Not exported: 1 measurement was picked across scans that are not placed in one frame. Delete it or measure on one scan, then export again.'] });
  });

  it('a stream open beside the two scans changes nothing', async () => {
    const { s, a, across } = tiles();
    across();
    s.activate(a);
    s.stream(UTM31);
    expect((await s.report()).measurementsWithheld).toBe(`${ACROSS} Export it as CSV or GeoJSON.`);
    expect((await names(s)).csv).toEqual(['Distance 1']);
  });
});

describe('the report is of the scan that is active at the click', () => {
  /** Ask for the report, run `meanwhile` while `what` is still loading, then let it load. */
  async function reportWhile(s: MixedScene, what: 'loadMeasurementFormats' | 'loadReportEngine', meanwhile: () => void) {
    const deps = s.reportDeps as unknown as Record<string, () => Promise<unknown>>, load = deps[what]!;
    let release!: () => void, reached!: () => void;
    const gate = new Promise<void>((r) => { release = r; }), waiting = new Promise<void>((r) => { reached = r; });
    deps[what] = async () => { reached(); await gate; return load(); };
    const going = s.report();
    await Promise.race([waiting, going]); // a report that never asks for `what` is done here
    meanwhile();
    release();
    return going;
  }

  it.each(['loadMeasurementFormats', 'loadReportEngine'] as const)('another scan is made active and work is drawn while %s runs', async (what) => {
    const { s, a, b, across } = tiles();
    across();
    const onB = s.draw('distance', [[b, at(0, 0)], [b, at(20, 0)]])!;
    s.activate(b);
    const r = await reportWhile(s, what, () => { s.activate(a); s.draw('distance', [[a, at(0, 0)], [a, at(20, 0)]]); });
    expect([r.subtitle, r.metadata.fileName]).toEqual(['b.las', 'b.las']);
    expect(r.measurements.map((m) => m.name)).toEqual([onB.name]);
    expect(r.measurementsWithheld).toBe(`${ACROSS} Export it as CSV or GeoJSON.`);
  });

  it('names no file for work across a scan that is closed while the formats load', async () => {
    const { s, a, b, across } = tiles();
    across();
    s.draw('distance', [[b, at(0, 0)], [b, at(20, 0)]]);
    s.activate(b);
    const r = await reportWhile(s, 'loadMeasurementFormats', () => s.remove(a));
    expect(r.subtitle).toBe('b.las');
    expect(r.measurementsWithheld).toBe(ACROSS);
  });
});

it('the app gives the report the formats of its measurement export', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const deps = main.slice(main.indexOf('const reportExportDeps: ReportExportDeps = {'));
  expect(deps.slice(0, deps.indexOf('\n};'))).toContain('loadMeasurementFormats: () => loadMeasurementExportActions().then((m) => () => m.measurementFileFormats(measurementExportActionDeps(viewer)))');
});
