/**
 * A file that stores its coordinates as 32-bit floats is measured no more
 * finely than it stores them.
 *
 * At easting 400000 and northing 3200000 a 32-bit float moves in steps of
 * 0.03125 m and 0.25 m. The loaders hold positions as offsets from an origin
 * near the cloud, on a far finer grid, so a 22.6 mm separation read from such
 * a file came out as 3.0 mm with no word of it. A local scan stored the same
 * way is unaffected: its own steps are under 0.02 mm.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadPly } from '../src/io/loadPly';
import { loadPcd } from '../src/io/loadPcd';
import { loadE57 } from '../src/io/loadE57';
import { loadGltf } from '../src/io/loadGltf';
import { loadPnts } from '../src/io/loadPnts';
import { loadObj } from '../src/io/loadObj';
import { CrsService, datasetIdentity } from '../src/geo/CrsService';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { bindMeasureUnitFrames } from '../src/app/measureLayerUnits';
import { positionStepsResolver } from '../src/app/measurementPositionSteps';
import { projectCardFacts } from '../src/app/scanSummaryFacts';
import { exportSiteKml, type KmlActionDeps } from '../src/app/kmlActions';
import * as kml from '../src/export/kmlExport';
import { geoContextForCloud } from '../src/app/reportExport';
import { exportMeasurementsFile, type MeasurementExportActionDeps } from '../src/app/measurementExportActions';
import * as serializers from '../src/export/measurementExport';
import { integrityReportFile, measurementsToFindings } from '../src/export/measurementReport';
import { buildMeasurementRows } from '../src/report/ReportMeasurementSection';
import { aggregate } from '../src/render/measure/measurementChains';
import { scanReport } from '../src/analysis/modules/scanReport';
import type { PointCloud } from '../src/model/PointCloud';
import type { CrsInfo } from '../src/io/crs';
import type { Measurement, Vec3 } from '../src/render/measure/types';
import { installFakeDom } from './support/measurePanelDom';
import { gltfFile, objBytes, pcdBytes, plyBinaryBytes, type Pt } from './helpers/meshFileBytes';
import { buildE57 } from './helpers/e57Writer';

beforeAll(() => installFakeDom({ ns: true }));

const TRUE_LENGTH = Math.hypot(0.01, 0.02, 0.003);
/** Two points 22.561 mm apart in UTM coordinates. */
const UTM: Pt[] = [[400000, 3200000, 500], [400000.01, 3200000.02, 500.003]];
/** The same pair in a local frame, inside a 200 m scan. */
const LOCAL: Pt[] = [[100, 150, 5], [100.01, 150.02, 5.003], [0, 0, 0], [200, 200, 20]];
const UTM13: CrsInfo = {
  source: 'epsg', epsg: 32613, name: 'WGS 84 / UTM zone 13N', isGeographic: false, linearUnit: 'metre', linearUnitToMetres: 1,
};

const FLOAT = ['float', 'float', 'float'] as const;
const DOUBLE = ['double', 'double', 'double'] as const;
const plyFloat = (p: readonly Pt[]) => loadPly(plyBinaryBytes(p, FLOAT, true), 'float.ply');
const text = (s: string): ArrayBuffer => new TextEncoder().encode(s).buffer as ArrayBuffer;
const asciiPly = (p: readonly Pt[]) => loadPly(text(
  `ply\nformat ascii 1.0\nelement vertex ${p.length}\nproperty float x\nproperty float y\nproperty float z\nend_header\n${p.map((q) => q.join(' ')).join('\n')}\n`), 'ascii.ply');

const FLOAT_READERS: [string, (p: readonly Pt[]) => Promise<PointCloud>][] = [
  ['binary PLY float', plyFloat],
  ['big-endian PLY float', (p) => loadPly(plyBinaryBytes(p, FLOAT, false), 'big.ply')],
  ['binary PCD F4', (p) => loadPcd(pcdBytes(p, [4, 4, 4], 'binary'), 'f4.pcd')],
  ['binary_compressed PCD F4', (p) => loadPcd(pcdBytes(p, [4, 4, 4], 'binary_compressed'), 'f4c.pcd')],
  ['single-precision E57', async (p) => loadE57(e57(p, 'single'), 'single.e57')],
  ['PNTS without a centre', (p) => loadPnts(pnts(p), 'float.pnts')],
  ['glTF float POSITION', (p) => loadGltf(gltfFile({ positions: p.flat(), mode: 0 }, 'glb'), 'glb', 'float.glb')],
];
const FINE_READERS: [string, () => Promise<PointCloud>][] = [
  ['binary PLY double', () => loadPly(plyBinaryBytes(UTM, DOUBLE, true), 'double.ply')],
  ['ASCII PLY declared float', () => asciiPly(UTM)],
  ['binary PCD F8', () => loadPcd(pcdBytes(UTM, [8, 8, 8], 'binary'), 'f8.pcd')],
  ['ASCII PCD F4', () => loadPcd(text(
    `VERSION .7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH 2\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS 2\nDATA ascii\n${UTM.map((q) => q.join(' ')).join('\n')}\n`), 'ascii.pcd')],
  ['double-precision E57', async () => loadE57(e57(UTM, 'double'), 'double.e57')],
  ['OBJ text', () => loadObj(objBytes(UTM), 'text.obj')],
];

function e57(p: readonly Pt[], precision: 'single' | 'double', pose?: { rotation: [number, number, number, number]; translation: [number, number, number] }): ArrayBuffer {
  return buildE57({ scans: [{
    name: 'one', ...(pose ? { pose } : {}),
    fields: (['X', 'Y', 'Z'] as const).map((a, i) => ({ name: `cartesian${a}`, type: 'float' as const, precision, values: p.map((q) => q[i]) })),
  }] });
}

function pnts(p: readonly Pt[], rtc?: Pt): ArrayBuffer {
  let json = JSON.stringify({ POINTS_LENGTH: p.length, POSITION: { byteOffset: 0 }, ...(rtc ? { RTC_CENTER: rtc } : {}) });
  while ((28 + json.length) % 8 !== 0) json += ' ';
  const head = new TextEncoder().encode(json);
  const buf = new ArrayBuffer(28 + head.length + p.length * 12);
  const v = new DataView(buf);
  [0x73746e70, 1, buf.byteLength, head.length, p.length * 12, 0, 0].forEach((n, i) => v.setUint32(i * 4, n, true));
  new Uint8Array(buf, 28).set(head);
  p.flat().forEach((c, i) => v.setFloat32(28 + head.length + i * 4, c, true));
  return buf;
}

const held = (cloud: PointCloud, i: number): Vec3 => Array.from(cloud.positions.slice(i * 3, i * 3 + 3)) as Vec3;

/** Open `cloud` in the app's measurement wiring and export one distance between its points `i` and `j`. */
async function measure(cloud: PointCloud, extra: Partial<Measurement> = {}, offset: Vec3 | null = null, i = 0, j = 1) {
  const svc = new CrsService({ get: () => undefined as never, set: () => {}, clear: () => {} });
  svc.resolveForScan({ name: cloud.name, detected: UTM13, source: 'las-vlr', identity: datasetIdentity(cloud) });
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measureCtl = new MeasureController({ onExit: () => {}, getPickRay: () => null, getPointAt: () => null } as never);
  measureCtl.setContext({ worldUp: [0, 0, 1], origin: null });
  bindMeasureUnitFrames(measureCtl, {
    activeId: () => 'a', clouds: () => ['a'], cloud: () => cloud, stableIdFor: () => 'layer-a', crs: svc, projectOffset: () => offset,
  }).onCrsChange();
  const local = extra.owner?.frame === 'source-local';
  const place = (p: Vec3): Vec3 => (offset && !local ? [p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]] : p);
  const m = { id: 'd', kind: 'distance', name: 'Pair', closed: false, points: [place(held(cloud, i)), place(held(cloud, j))], ...extra } as Measurement;
  measureCtl.loadMeasurements([m]);
  const out: Record<string, string> = {};
  const refusals: string[] = [];
  const deps = {
    measure: measureCtl, geo: () => geoContextForCloud(cloud, svc.current()), upAxis: () => 'z',
    layers: { stableIdFor: () => 'layer-a', view: { clouds: () => ['a'], getCloud: () => cloud, layerProjectOffset: () => offset } },
    frameSource: {
      activeId: () => 'a', activeGeo: () => geoContextForCloud(cloud, svc.current()), activeUpAxis: () => 'z',
      cloud: () => cloud, classificationEpoch: () => 0, crs: svc,
    },
    refuse: (s: string) => refusals.push(s), notify: () => {}, baseName: (s: string) => s,
    downloadText: (name: string, s: string) => { out[name.split('.').pop()!] = s; },
    loadMeasurementExport: async () => ({ ...serializers, resolveExportDigests: async () => ({ sourceSha256: null, sourceSha256Note: 'test', crsOrigin: null }) }),
    loadMeasurementReport: async () => ({}), activeClassificationEpoch: () => 0, appVersion: 'test', now: () => '2026-10-20T00:00:00Z',
  } as unknown as MeasurementExportActionDeps;
  await exportMeasurementsFile('csv', deps);
  const [head, row] = (out.csv ?? '').split('\n');
  return {
    m, refusals, live: measureCtl.getSummaries()[0]?.value ?? '', csv: out.csv ?? '',
    length: row?.split(',')[head.split(',').indexOf('length_m')],
  };
}

const reportRow = (cloud: PointCloud, crs: CrsInfo | null) =>
  scanReport.run(cloud, undefined, { spatialContext: spatialContextFrom(crs) } as never).rows.find((r) => r.label === 'Stored position step');

describe('an ordinary local scan stored as 32-bit floats is measured as before', () => {
  for (const [name, load] of FLOAT_READERS) {
    it(name, async () => {
      const cloud = await load(LOCAL);
      const r = await measure(cloud);
      expect(Number(r.length)).toBe(0.023);
      expect(r.live).not.toMatch(/not resolved/);
      expect(r.csv).not.toMatch(/not resolved/);
      expect(reportRow(cloud, UTM13)).toBeUndefined();
      expect(projectCardFacts(cloud, 4, () => spatialContextFrom(UTM13)).card.storedStep ?? null).toBeNull();
    });
  }

  it('near its own origin, a scan 400 km wide keeps the fine step it stores there', async () => {
    const wide: Pt[] = [LOCAL[0]!, LOCAL[1]!, [400000, 3200000, 20]];
    const r = await measure(await plyFloat(wide));
    expect(Number(r.length)).toBe(0.023);
    expect(r.live).not.toMatch(/not resolved/);
  });

  it('PNTS stored about a survey centre', async () => {
    const cloud = await loadPnts(pnts(LOCAL, [400000, 3200000, 500]), 'rtc.pnts');
    expect(Number((await measure(cloud)).length)).toBe(0.023);
    expect(reportRow(cloud, UTM13)).toBeUndefined();
  });

  it('glTF and E57 placed at survey coordinates by a node or a pose', async () => {
    const node = await loadGltf(gltfFile({ positions: LOCAL.flat(), mode: 0, nodes: [{ mesh: 0, translation: [400000, 3200000, 500] }] }, 'glb'), 'glb', 'n.glb');
    const pose = loadE57(e57(LOCAL, 'single', { rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], translation: [400000, 3200000, 500] }), 'p.e57');
    for (const cloud of [node, await pose]) {
      expect(Number((await measure(cloud)).length)).toBe(0.023);
      expect(reportRow(cloud, UTM13)).toBeUndefined();
    }
  });
});

describe('survey coordinates stored more finely than 32-bit floats are measured as before', () => {
  for (const [name, load] of FINE_READERS) {
    it(name, async () => {
      const cloud = await load();
      const r = await measure(cloud);
      expect(Number(r.length)).toBeCloseTo(TRUE_LENGTH, 3);
      expect(r.live).not.toMatch(/not resolved/);
      expect(cloud.metadata?.sourceFloat32).toBeUndefined();
      expect(reportRow(cloud, UTM13)).toBeUndefined();
    });
  }
});

describe('survey coordinates stored as 32-bit floats', () => {
  for (const [name, load] of FLOAT_READERS) {
    it(`${name}: a separation below the stored step is withheld with the reason`, async () => {
      const cloud = await load(UTM);
      const r = await measure(cloud);
      expect(r.length).toBe('');
      expect(r.csv).toMatch(/not resolved: this file stores 32-bit coordinates about 250\.00 mm apart/);
      expect(r.live).toMatch(/^not resolved: this file stores 32-bit coordinates about 250\.00 mm apart/);
      expect(r.live).not.toMatch(/smaller tile/);
    });
  }

  it('the step is that of the stored magnitude, axis by axis', async () => {
    const cloud = await plyFloat(UTM);
    expect(cloud.metadata?.sourceFloat32?.step).toEqual([0.03125, 0.25, 2 ** -15]);
    const resolve = positionStepsResolver([{ stableId: 'a', projectOffset: null, float32: { ...cloud.metadata!.sourceFloat32!, origin: cloud.sourceOrigin } }]);
    const steps = resolve({ id: 'x', kind: 'distance', name: 'x', points: [held(cloud, 0), held(cloud, 1)] } as Measurement);
    expect([steps?.x, steps?.y, steps?.z]).toEqual([0.03125, 0.25, 2 ** -15]);
  });

  it('only the axes declared float count', async () => {
    const cloud = await loadPly(plyBinaryBytes(UTM, ['float', 'double', 'double'], true), 'mixed.ply');
    expect(cloud.metadata?.sourceFloat32?.step).toEqual([0.03125, 0, 0]);
  });

  it('a height difference is still given: Z is stored finely at 500 m', async () => {
    const cloud = await plyFloat([[400000, 3200000, 500], [400000, 3200000, 503.25]]);
    const r = await measure(cloud, { kind: 'height' });
    expect(r.live).toMatch(/3\.25/);
    expect(r.live).not.toMatch(/not resolved/);
  });

  it('the Scan Report warns with the step and the Project card states it', async () => {
    const cloud = await plyFloat(UTM);
    expect(reportRow(cloud, UTM13)).toMatchObject({ value: '0.250 m (largest)', status: 'warn' });
    expect(reportRow(cloud, null)).toMatchObject({ value: '0.250 source units (largest)' });
    expect(reportRow(cloud, { ...UTM13, linearUnit: 'us-survey-foot', linearUnitToMetres: 0.3048 } as CrsInfo)).toMatchObject({ value: '0.0762 m (largest)' });
    let crs: CrsInfo | null = null;
    const { card } = projectCardFacts(cloud, 2, () => spatialContextFrom(crs));
    expect(card.storedStep).toBe('0.250 source units (largest)');
    crs = UTM13;
    expect(card.remeasure!().storedStep).toBe('0.250 m (largest)');
  });

  it('degrees stored as 32-bit floats are stated in degrees', async () => {
    const cloud = await plyFloat([[-104.5, 28.5, 500], [-104.4, 28.6, 501]]);
    const degrees = { source: 'epsg', epsg: 4326, name: 'WGS 84', isGeographic: true, linearUnit: 'unknown', linearUnitToMetres: 1 } as CrsInfo;
    expect(reportRow(cloud, degrees)?.value).toBe('0.00000763 degrees (largest)');
  });

  it('is read through the layer: placed, picked, or restored in its own frame', async () => {
    const cloud = await plyFloat(UTM);
    const offset: Vec3 = [-300000, -3000000, 0];
    const withheld = /this file stores 32-bit coordinates about 250\.00 mm apart/;
    expect((await measure(cloud, { pickLayers: ['layer-a'] }, offset)).live).toMatch(withheld);
    expect((await measure(cloud, { owner: { layerId: 'layer-a', frame: 'project' } }, offset)).live).toMatch(withheld);
    expect((await measure(cloud, { owner: { layerId: 'layer-a', frame: 'source-local' } }, offset)).live).toMatch(withheld);
  });

  it('a measurement across a fine and a coarse layer reads the coarse one', () => {
    const at = (float32: boolean) => ({
      stableId: float32 ? 'coarse' : 'fine', projectOffset: null,
      ...(float32 ? { float32: { origin: [400000, 3200000, 500] as const, step: [0.03125, 0.25, 2 ** -15] as const, zero: [0, 0, 0] as const } } : {}),
    });
    const r = positionStepsResolver([at(false), at(true)]);
    const on = (...pickLayers: string[]) => r({ id: 'x', kind: 'distance', name: 'x', points: [[0, 0, 0], [1, 1, 1]], pickLayers } as unknown as Measurement);
    expect(on('fine')!.y).toBeLessThan(1e-6);
    expect(on('fine', 'coarse')!.y).toBe(0.25);
  });

  it('a clipped copy keeps the step', async () => {
    const { clipCloud } = await import('../src/render/clip/clipCloud');
    const cloud = await plyFloat([...UTM, [400010, 3200010, 500]]);
    const kept = clipCloud(cloud, { box: { min: [-1, -1, -1], max: [5, 5, 5] }, mode: 'keep-inside', enabled: true });
    expect(kept.pointCount).toBe(2);
    expect(kept.metadata?.sourceFloat32).toEqual(cloud.metadata?.sourceFloat32);
  });

  it('a chain total with such a member is refused, and says a smaller tile does not help', async () => {
    const cloud = await plyFloat(UTM);
    const m = { id: 'x', kind: 'distance', name: 'x', closed: false, points: [held(cloud, 0), held(cloud, 1)] } as Measurement;
    const positionSteps = positionStepsResolver([{ stableId: 'a', projectOffset: null, float32: { ...cloud.metadata!.sourceFloat32!, origin: cloud.sourceOrigin } }]);
    const r = aggregate([m], 'sum', 'length', [0, 0, 1], 1, 1, { positionSteps });
    expect(r.refusal).toMatch(/32-bit coordinates are too coarse/);
    expect(r.refusal).not.toMatch(/smaller tile/);
  });

  it('the site KML withholds the length too', async () => {
    const cloud = await plyFloat(UTM);
    const writes: string[] = [];
    const m = { id: 'x', kind: 'distance', name: 'x', closed: false, points: [held(cloud, 0), held(cloud, 1)], owner: { layerId: 's', frame: 'project' } } as Measurement;
    const deps = {
      hasViewer: () => true, geo: () => geoContextForCloud(cloud, UTM13 as never), crsCurrent: () => ({ kind: 'projected', name: UTM13.name, epsg: 32613, linearUnit: 'metre', linearUnitToMetres: 1, source: 'wkt', confidence: 'high', userConfirmed: true }), upAxis: () => 'z', isGeographic: () => false,
      layerCount: () => 1, sceneOffset: () => null, sourceScan: () => [cloud],
      annotations: () => [], measurements: () => [m], viewpoints: () => [], worldUp: () => [0, 0, 1], unitToMetres: () => 1,
      scanExtent: () => null, scanHullPositions: () => null,
      measurementOwnership: () => ({ layers: [{ viewerId: 'v', stableId: 's', name: 'float.ply' }], activeViewerId: 'v' }),
      baseName: (n: string) => n, setError: (s: string) => writes.push(`error ${s}`), downloadText: (_n: string, s: string) => writes.push(s),
      loadKmlExport: async () => ({ ...kml, resolveExportDigests: async () => ({}) }),
    } as unknown as KmlActionDeps;
    await exportSiteKml(deps);
    expect(writes[0]).toMatch(/this file stores 32-bit coordinates about 250\.00 mm apart/);
    expect(writes[0]).not.toMatch(/length_m=0\.00/);
  });
});

describe('a lasso volume whose footprint the stored step cannot give', () => {
  const REASON = /not resolved: this file stores 32-bit coordinates about 250\.00 mm apart/;
  const RING: Vec3[] = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]];
  const volume = {
    fill: 123.4, cut: 23.4, net: 100, referenceZ: 0, footprintArea: 100, pointsInPolygon: 500, densityNative: 5, confidence: 'medium',
    method: 'olv.volume.stockpile-area-grid@6', gridAuthority: 'measured', coverageFraction: 0.9, interpolatedFraction: 0.1, excludedFraction: 0,
    equalAreaBaseOffset: 0.4, crossCheck: { fill: 124.5, cut: 24.5, net: 100, method: 'olv.volume.stockpile@5' },
  } as unknown as Measurement['volume'];
  const lasso = { kind: 'volume', name: 'Pile', points: RING, closed: true, volume } as Partial<Measurement>;
  const COLUMNS = ['area_m2', 'cut_m3', 'fill_m3', 'net_m3', 'coverage_fraction', 'interpolated_fraction', 'pointsample_fill_m3', 'equal_area_fill_pct'];
  const cells = (csv: string): Record<string, string> => {
    const [head, row] = csv.split('\n');
    const values = row!.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((v) => v.replace(/,$/, ''));
    return Object.fromEntries(head!.split(',').map((h, i) => [h, values[i]!]));
  };
  const setup = async () => {
    const cloud = await plyFloat(UTM);
    const positionSteps = positionStepsResolver([{ stableId: 'a', projectOffset: null, float32: { ...cloud.metadata!.sourceFloat32!, origin: cloud.sourceOrigin } }]);
    return { cloud, positionSteps, m: { id: 'v', ...lasso } as Measurement };
  };

  it('CSV: the cells are empty under the panel\'s reason, and the columns stay', async () => {
    const r = await measure(await plyFloat(UTM), lasso);
    expect(r.live).toMatch(REASON);
    const row = cells(r.csv);
    for (const c of COLUMNS) expect(row[c], c).toBe('');
    expect(row.evidence).toMatch(REASON);
    expect(row.base_level_m).not.toBe('');
    const local = await measure(await plyFloat(LOCAL), lasso);
    expect(local.csv.split('\n')[0]).toBe(r.csv.split('\n')[0]);
    expect(cells(local.csv)).toMatchObject({ fill_m3: '123.4', cut_m3: '23.4', net_m3: '100', area_m2: '100', coverage_fraction: '0.9' });
  });

  it('GeoJSON: the keys are null and the feature gives the reason', async () => {
    const { m, positionSteps } = await setup();
    const p = JSON.parse(serializers.measurementsToGeoJSON([m], {
      toOutput: (q) => q as [number, number, number], up: [0, 0, 1], unitToMetres: 1, positionSteps,
      lonLat: { map: (q) => [q[0] / 1e4, q[1] / 1e4, q[2]], withAltitude: false, altitudeNote: '', datumCaveat: null },
    })).features[0].properties;
    for (const c of COLUMNS.slice(0, -1)) expect(p[c], c).toBeNull();
    expect(p.equal_area_fill_pct).toBeUndefined();
    expect(p.not_resolved).toMatch(REASON);
  });

  it('findings and the JSON report: one null finding with the reason and no volume figure', async () => {
    const { m, positionSteps } = await setup();
    const f = measurementsToFindings([m], [0, 0, 1], 1, 1, { positionSteps });
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ value: null, unit: '' });
    expect(f[0]!.caveats?.[0]).toMatch(REASON);
    const json = integrityReportFile([m], [0, 0, 1], 1, 1, 'set', undefined, '2026-10-20T00:00:00Z', 0, 'test', true, undefined, undefined, false, false, false, positionSteps).text;
    expect(json).toMatch(REASON);
    expect(json).not.toMatch(/123\.4|124\.5|23\.4|24\.5/);
  });

  it('with no verified scale the withheld figures carry the source-unit names', async () => {
    const { m, positionSteps } = await setup();
    const ctx = {
      toOutput: (q: Vec3) => q as [number, number, number], up: [0, 0, 1] as Vec3, unitToMetres: 1, unitsVerified: false, positionSteps,
      lonLat: { map: (q: readonly number[]) => [q[0]! / 1e4, q[1]! / 1e4, q[2]!] as [number, number, number], withAltitude: false, altitudeNote: '', datumCaveat: null },
    };
    const p = JSON.parse(serializers.measurementsToGeoJSON([m], ctx)).features[0].properties;
    for (const c of ['area_source2', 'cut_source3', 'fill_source3', 'net_source3', 'pointsample_fill_source3']) expect(p[c], c).toBeNull();
    expect(Object.keys(p).filter((k) => /_m[23]?$/.test(k))).toEqual([]);
    const { evidence } = cells(serializers.measurementsToCsv([m], ctx));
    expect(evidence).toContain('area_source2, cut_source3, fill_source3, net_source3');
    const finding = measurementsToFindings([m], [0, 0, 1], 1, 1, { positionSteps, unitsVerified: false })[0]!.caveats![0]!;
    const note = buildMeasurementRows([m], 'metric', 1, [0, 0, 1], 1, false, false, false, false, positionSteps)[0]!.value;
    for (const text of [evidence!, finding, note]) {
      expect(text).toMatch(REASON);
      expect(text).not.toMatch(/_m[23]?\b/);
    }
  });

  it('chains: fill, cut and net are refused', async () => {
    const { m, positionSteps } = await setup();
    for (const d of ['volume-fill', 'volume-cut', 'volume-net'] as const) {
      expect(aggregate([m], 'sum', d, [0, 0, 1], 1, 1, { positionSteps }).refusal, d).toMatch(/32-bit coordinates are too coarse/);
      expect(aggregate([m], 'sum', d, [0, 0, 1], 1, 1).refusal, d).toBeUndefined();
    }
  });

  it('the site KML writes the reason and no figure', async () => {
    const { m, positionSteps } = await setup();
    const text = kml.buildKml({
      annotations: [], viewpoints: [], measurements: [m], toLonLat: (q) => [q[0] / 1e4, q[1] / 1e4, q[2]], up: [0, 0, 1], unitToMetres: 1, unitLabel: 'm',
      crsName: null, notSurveyGradeNote: 'Estimates only.', positionSteps,
    });
    expect(text).toMatch(REASON);
    expect(text).not.toMatch(/fill_m3=|cut_m3=|net_m3=|area_m2=/);
  });
});

describe('placements that turn or scale the stored values', () => {
  it('a scaled glTF node scales the step', async () => {
    const positions = [[4000, 32000, 5], [4001, 32001, 5]].flat();
    const cloud = await loadGltf(gltfFile({ positions, mode: 0, nodes: [{ mesh: 0, scale: [100, 100, 100] }] }, 'glb'), 'glb', 's.glb');
    // 32-bit steps of 2^-12 and 2^-9 at 4000 and 32000, a hundred times over.
    expect(cloud.metadata?.sourceFloat32?.step.slice(0, 2)).toEqual([100 * 2 ** -12, 100 * 2 ** -9]);
    expect(cloud.metadata?.sourceFloat32?.zero).toBeUndefined();
  });

  it('a posed E57 carries the step of the axis a turn brings in', async () => {
    const quarter: [number, number, number, number] = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
    const cloud = await loadE57(e57(UTM, 'single', { rotation: quarter, translation: [0, 0, 0] }), 'q.e57');
    const [x, y] = cloud.metadata!.sourceFloat32!.step;
    expect(x).toBeCloseTo(0.25, 9);
    expect(y).toBeCloseTo(0.03125, 9);
  });

  it('survey translations of GPU instances stored as 32-bit floats count', async () => {
    const spec = {
      positions: LOCAL.flat(), mode: 0,
      nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 1 } } } }],
      extensionsUsed: ['EXT_mesh_gpu_instancing'], extraAccessors: [{ values: [400000, 3200000, 500], type: 'VEC3' as const }],
    };
    const cloud = await loadGltf(gltfFile(spec, 'glb'), 'glb', 'i.glb');
    expect(cloud.metadata?.sourceFloat32?.step[1]).toBeCloseTo(0.25, 4);
  });
});
