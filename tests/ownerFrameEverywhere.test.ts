/**
 * Withhold rule: when an artifact's owner, frame or permission cannot be
 * resolved, the result is withheld. No output borrows the active scan's units,
 * frame, permissions, classification epoch or dataset identity for a
 * measurement taken on another scan.
 *
 * The first block covers one case per output that used to borrow the active
 * scan's context. The second block swaps the active and owning scans across
 * UTM, geographic, Web and World Mercator and geocentric frames for every measurement
 * output: CSV, GeoJSON, KML, integrity report and PDF.
 */

import { describe, test, expect } from 'vitest';
import { CrsService } from '../src/geo/CrsService';
import { geoContextForCloud, generateReportPdf, type ReportExportDeps } from '../src/app/reportExport';
import {
  exportMeasurementsFile,
  exportMeasurementIntegrityReport,
  collectMeasurementFindings,
  exportFindingsReport,
  type MeasurementExportActionDeps,
} from '../src/app/measurementExportActions';
import { exportSiteKml, type KmlActionDeps } from '../src/app/kmlActions';
import * as serializers from '../src/export/measurementExport';
import * as reportSerializers from '../src/export/measurementReport';
import * as kmlSerializers from '../src/export/kmlExport';
import { buildMeasurementRows } from '../src/report/ReportMeasurementSection';
import { stubDownloadGlobals } from './helpers/downloadGlobalsStub';
import type { PointCloud } from '../src/model/PointCloud';
import type { Measurement } from '../src/render/measure/types';
import { VERTICAL_NOT_AVAILABLE } from '../src/render/measure/types';
import type { CrsInfo } from '../src/io/crs';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { gradeMeasurement } from '../src/render/measure/measurementTrust';
import { aggregate as aggregateMeasurements } from '../src/render/measure/measurementChains';
import { profileCsvRefusal } from '../src/render/measure/profileSummary';

stubDownloadGlobals('blob:owner-frame');

const utm: CrsInfo = { source: 'wkt', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, verticalUnitToMetres: 1, isGeographic: false };
const usFt = 1200 / 3937;
const foot: CrsInfo = { ...utm, name: 'NAD83 / Colorado North (ftUS)', epsg: 2231, linearUnit: 'us-survey-foot', linearUnitToMetres: usFt, verticalUnitToMetres: usFt };
const mercator: CrsInfo = { ...utm, name: 'WGS 84 / Pseudo-Mercator', epsg: 3857 };
const worldMercator: CrsInfo = { ...utm, name: 'WGS 84 / World Mercator', epsg: 3395 };
const geocentric: CrsInfo = { ...utm, name: 'WGS 84 geocentric', epsg: 4978, geocentric: true } as CrsInfo;
const geographic: CrsInfo = { source: 'wkt', name: 'WGS 84', epsg: 4326, linearUnit: 'unknown', linearUnitToMetres: 1, verticalUnitToMetres: 1, isGeographic: true };

const distanceOnA: Measurement = { id: 'distance-a', name: 'Distance on A', kind: 'distance', points: [[0, 0, 0], [10, 0, 0]], pickLayers: ['layer-a'], owner: { layerId: 'layer-a', frame: 'project' } };
const heightOnA: Measurement = { id: 'height-a', name: 'Height on A', kind: 'height', points: [[0, 0, 0], [0, 0, 1]], pickLayers: ['layer-a'], owner: { layerId: 'layer-a', frame: 'project' } };

const noDigests = async () => ({ sourceSha256: null, sourceSha256Note: 'none', crsOrigin: null } as never);

/**
 * Two open scans, a and b, each with its own CRS; `active` is the active one.
 * The measure view mirrors the ACTIVE scan, as the live controller does.
 */
function world(aCrs: CrsInfo, bCrs: CrsInfo = utm, opts: { active?: 'a' | 'b'; ms?: Measurement[] } = {}) {
  const active = opts.active ?? 'b';
  const ms = opts.ms ?? [distanceOnA];
  const crsOf = { a: aCrs, b: bCrs };
  const svc = new CrsService({ get: () => undefined, set: () => {}, clear: () => {} });
  svc.resolveForScan({ name: `${active}.las`, detected: crsOf[active], source: 'las-vlr' });
  const clouds = new Map((['a', 'b'] as const).map((id) => [id as string, {
    name: `${id}.las`, sourceFormat: 'las', sourceOrigin: [500000, 4000000, 0], pointCount: 10,
    bounds: () => ({ min: [0, 0, 0], max: [10, 10, 10] }), metadata: { crs: crsOf[id] },
  } as unknown as PointCloud]));
  const files: { name: string; text: string }[] = [];
  const refusals: string[] = [];
  const reportCalls: unknown[][] = [];
  const ctx = svc.context();
  const measure = {
    getMeasurements: () => ms, worldUp: [0, 0, 1] as [number, number, number],
    unitToMetres: ctx.linearUnitToMetres, verticalUnitToMetres: ctx.linearUnitToMetres,
    crsKnown: ctx.linearUnitKnown, geographicCrs: ctx.horizontalMetricRefused, verticalRefused: ctx.verticalMetricRefused,
    unitSystem: 'metric' as const,
  };
  const layers = { stableIdFor: (id: string) => `layer-${id}`, view: { clouds: () => ['a', 'b'], getCloud: (id: string) => clouds.get(id), layerProjectOffset: () => null } };
  const ownership = () => ({ layers: ['a', 'b'].map((id) => ({ viewerId: id, stableId: `layer-${id}`, name: `${id}.las` })), activeViewerId: active });
  const deps: MeasurementExportActionDeps = {
    measure,
    geo: () => geoContextForCloud(clouds.get(active)!, svc.current()),
    upAxis: () => 'z',
    layers: layers as never,
    frameSource: {
      activeId: () => active,
      activeGeo: () => geoContextForCloud(clouds.get(active)!, svc.current()),
      activeUpAxis: () => 'z',
      cloud: (id) => clouds.get(id),
      classificationEpoch: (id) => (id === 'a' ? 3 : 7),
      crs: svc,
    },
    refuse: (s) => refusals.push(s),
    baseName: (s) => s.replace('.las', ''),
    downloadText: (name, text) => files.push({ name, text }),
    loadMeasurementExport: async () => ({ ...serializers, resolveExportDigests: noDigests }),
    loadMeasurementReport: async () => ({
      ...reportSerializers,
      resolveExportDigests: noDigests,
      integrityReportFile: (...args: unknown[]) => {
        reportCalls.push(args);
        return (reportSerializers.integrityReportFile as (...a: unknown[]) => { filename: string; text: string })(...args);
      },
    } as never),
    activeClassificationEpoch: () => (active === 'a' ? 3 : 7),
    appVersion: 'test',
    notify: () => {},
    now: () => '2026-10-12T00:00:00Z',
  };
  return { deps, svc, clouds, files, refusals, reportCalls, measure, ownership, active };
}

/** Run the PDF assembly and capture the composer input. */
async function pdfInputs(w: ReturnType<typeof world>, withOwnership = true, notes: object[] = []): Promise<Record<string, any>> {
  let captured: Record<string, any> = {};
  const deps = {
    viewerReady: Promise.resolve(),
    getViewer: () => ({ streamingCloud: null, annotate: { getAnnotations: () => notes }, measure: w.measure }),
    scans: { activeId: w.active, activeCloud: () => w.clouds.get(w.active) },
    crsCurrent: () => w.svc.current(),
    classScopeStamp: () => '',
    baseName: (s: string) => s.replace('.las', ''),
    loadReportEngine: async () => ({
      normalizeReportTemplateId: (id: string) => id,
      DEFAULT_TEMPLATE_ID: 'engineering-inspection',
      getReportTemplate: () => ({ label: 'Audit' }),
      resolveExportDigests: noDigests,
      composeReportInputs: (x: Record<string, any>) => { captured = x; return x; },
      generateReport: async () => ({ blob: new Blob(['pdf']), failedSections: [] }),
    }),
    dropZone: { setError: () => {} },
    debug: false,
    ...(withOwnership ? { measurementOwnership: w.ownership } : {}),
  } as unknown as ReportExportDeps;
  await generateReportPdf('engineering-inspection', deps);
  return captured;
}

const rowsOf = (c: Record<string, any>) =>
  buildMeasurementRows(c.measurements, c.unitSystem, c.unitToMetres, c.worldUp, c.verticalToMetres, c.unitsVerified, c.geographicCrs, c.verticalRefused);

/** Run the site KML with one measurement and return the document text (or the refusal). */
async function kmlOf(w: ReturnType<typeof world>): Promise<{ text: string | null; error: string | null }> {
  let text: string | null = null;
  let error: string | null = null;
  const ctx = w.svc.context();
  const deps: KmlActionDeps = {
    hasViewer: () => true,
    geo: () => geoContextForCloud(w.clouds.get(w.active)!, w.svc.current()),
    crsCurrent: () => w.svc.current(),
    upAxis: () => 'z',
    isGeographic: () => ctx.horizontalMetricRefused,
    verticalRefused: () => ctx.verticalMetricRefused,
    measurementOwnership: w.ownership,
    annotations: () => [],
    measurements: () => w.measure.getMeasurements(),
    layerCount: () => 1,
    viewpoints: () => [],
    worldUp: () => [0, 0, 1],
    unitToMetres: () => ctx.linearUnitToMetres,
    scanExtent: () => null,
    scanHullPositions: () => null,
    baseName: (s) => s.replace('.las', ''),
    downloadText: (_n, t) => { text = t; },
    setError: (m) => { error = m; },
    loadKmlExport: async () => ({ ...kmlSerializers, resolveExportDigests: noDigests }) as never,
  };
  await exportSiteKml(deps);
  return { text, error };
}

describe('owner context is never borrowed', () => {
  test('non-active Web Mercator owner keeps the measurement refusal', async () => {
    const w = world(mercator);
    await exportMeasurementsFile('csv', w.deps);
    if (w.files.length) {
      const lines = w.files[0]!.text.split('\n');
      const col = lines[0]!.split(',').indexOf('length_m');
      expect(col < 0 || lines[1]!.split(',')[col] === '').toBe(true);
    } else expect(w.refusals.length).toBeGreaterThan(0);
  });

  test('integrity classification epoch belongs to owner A, not active B', async () => {
    const w = world(utm);
    await exportMeasurementIntegrityReport(w.deps);
    expect(w.reportCalls[0]?.[7]).toBe(3);
  });

  // A scan-specific PDF holds only that scan's measurements: B's report
  // withholds A's 10 m measurement and states why (never 3.0480 m), and A's
  // own report prints it at 10 m.
  test('PDF does not scale owner A measurements by active B feet', async () => {
    const onB = await pdfInputs(world(utm, foot, { active: 'b' }));
    expect(onB.measurements).toEqual([]);
    expect(onB.measurementsWithheld).toMatch(/^1 measurement withheld: taken on a\.las; make that scan active/);
    const onA = await pdfInputs(world(utm, foot, { active: 'a' }));
    expect(rowsOf(onA)[0]!.value).toMatch(/^10\.00+ m$/);
  });

  test('PDF holds the active scan\'s annotations and says which were left out', async () => {
    const w = world(utm, foot, { active: 'b' });
    const ids = w.ownership().layers;
    const note = (viewerId: string) => ({ id: viewerId, owner: { layerId: ids.find((l) => l.viewerId === viewerId)!.stableId, frame: 'project' } });
    const c = await pdfInputs(w, true, [note('a'), note('b')]);
    expect(c.annotations.map((x: { id: string }) => x.id)).toEqual(['b']);
    expect(c.annotationsWithheld).toMatch(/^1 annotation withheld: placed on a\.las/);
  });

  // The row builder takes the frame's vertical permission
  // (SpatialContext.verticalMetricRefused) beside the horizontal one.
  test('geocentric refusal also withholds height: ECEF Z is not local elevation', () => {
    const ctx = spatialContextFrom(geocentric);
    expect(ctx.verticalMetricRefused).toBe(true);
    const rows = buildMeasurementRows([heightOnA], 'metric', 1, [0, 0, 1], 1, false, ctx.horizontalMetricRefused, ctx.verticalMetricRefused);
    expect(rows[0]!.value).toMatch(/not available|unsupported/i);
  });

  test('adding findings refuses a measurement whose owner scan is closed', async () => {
    const w = world(foot);
    const deps = {
      ...w.deps,
      layers: { ...w.deps.layers!, view: { ...w.deps.layers!.view, clouds: () => ['b'], getCloud: (id: string) => (id === 'b' ? w.clouds.get(id) : undefined) } },
      frameSource: { ...w.deps.frameSource!, cloud: (id: string) => (id === 'b' ? w.clouds.get(id) : undefined) },
    } as MeasurementExportActionDeps;
    const findings = await collectMeasurementFindings(deps);
    expect(findings).toEqual([]);
    expect(w.refusals[0]).toMatch(/no longer open/);
  });

  test('finding export never identifies owner A measurements as active dataset B', async () => {
    const w = world(utm, foot);
    const findings = await collectMeasurementFindings(w.deps);
    await exportFindingsReport(w.deps, findings);
    if (w.files.length) expect(w.files[0]!.name).not.toMatch(/^b-/);
    else expect(w.refusals.length).toBeGreaterThan(0);
    expect(w.refusals[0]).toMatch(/taken on a\.las/);
  });
});

const FRAMES: ReadonlyArray<readonly [string, CrsInfo]> = [
  ['UTM', utm],
  ['geographic', geographic],
  ['Web Mercator', mercator],
  ['World Mercator', worldMercator],
  ['geocentric', geocentric],
];

/** What the OWNER frame permits for a distance and a height. */
function expected(crs: CrsInfo): { distance: boolean; height: boolean } {
  const ctx = spatialContextFrom(crs);
  return { distance: !ctx.horizontalMetricRefused, height: !ctx.verticalMetricRefused };
}

describe('owner and active frames swapped across UTM, geographic, Web and World Mercator and geocentric', () => {
  test('the canonical permissions per frame', () => {
    expect(expected(utm)).toEqual({ distance: true, height: true });
    expect(expected(geographic)).toEqual({ distance: false, height: true });
    expect(expected(mercator)).toEqual({ distance: false, height: true });
    expect(expected(worldMercator)).toEqual({ distance: false, height: true });
    expect(expected(geocentric)).toEqual({ distance: false, height: false });
  });

  for (const [ownerName, ownerCrs] of FRAMES) {
    for (const [activeName, activeCrs] of FRAMES) {
      if (ownerName === activeName) continue;
      const want = expected(ownerCrs);

      test(`CSV: owner ${ownerName}, active ${activeName} follows the owner`, async () => {
        const w = world(ownerCrs, activeCrs, { ms: [distanceOnA, heightOnA] });
        await exportMeasurementsFile('csv', w.deps);
        if (w.files.length === 0) {
          expect(w.refusals.length).toBeGreaterThan(0);
          return;
        }
        const [header, dist, height] = w.files[0]!.text.split('\n');
        const cols = header!.split(',');
        // An unverified scale renames the metre columns to source units.
        const cell = (row: string, key: string) => {
          const i = cols.indexOf(key) >= 0 ? cols.indexOf(key) : cols.indexOf(serializers.sourceUnitKey(key));
          return i >= 0 ? row.split(',')[i] ?? '' : '';
        };
        expect(cell(dist!, 'length_m') !== '').toBe(want.distance);
        expect(cell(height!, 'vertical_m') !== '').toBe(want.height);
      });

      test(`GeoJSON: owner ${ownerName}, active ${activeName} follows the owner`, async () => {
        const w = world(ownerCrs, activeCrs, { ms: [distanceOnA, heightOnA] });
        await exportMeasurementsFile('geojson', w.deps);
        if (w.files.length === 0) {
          // Only a frame lon/lat cannot place is refused outright.
          expect(w.refusals.length).toBeGreaterThan(0);
          return;
        }
        const fc = JSON.parse(w.files[0]!.text);
        const [d, h] = fc.features.map((f: { properties: Record<string, unknown> }) => f.properties);
        const v = (p: Record<string, unknown>, k: string) => p[k] ?? p[serializers.sourceUnitKey(k)];
        expect(v(d, 'length_m') != null).toBe(want.distance);
        expect(v(h, 'vertical_m') != null).toBe(want.height);
      });

      test(`integrity report: owner ${ownerName}, active ${activeName} follows the owner`, async () => {
        const w = world(ownerCrs, activeCrs, { ms: [distanceOnA, heightOnA] });
        await exportMeasurementIntegrityReport(w.deps);
        expect(w.reportCalls).toHaveLength(1);
        const args = w.reportCalls[0]!;
        expect(args[4]).toBe('a');
        expect(args[7]).toBe(3);
        const manifest = JSON.parse(w.files[0]!.text);
        const [d, h] = manifest.findings;
        expect(d.value !== null).toBe(want.distance);
        expect(h.value !== null).toBe(want.height);
      });

      test(`PDF: active ${activeName} withholds owner ${ownerName}'s measurements`, async () => {
        const c = await pdfInputs(world(ownerCrs, activeCrs, { ms: [distanceOnA, heightOnA] }));
        expect(c.measurements).toEqual([]);
        expect(c.measurementsWithheld).toMatch(/^2 measurements withheld: taken on a\.las/);
      });

      test(`KML: active ${activeName} withholds owner ${ownerName}'s measurements`, async () => {
        const k = await kmlOf(world(ownerCrs, activeCrs, { ms: [distanceOnA, heightOnA] }));
        if (k.text === null) {
          // The active frame itself cannot be placed on a lon/lat map.
          expect(k.error).not.toBeNull();
          return;
        }
        expect(k.text).not.toContain('Distance on A');
        expect(k.text).toContain('2 measurements withheld');
      });
    }

    test(`PDF and KML on the owner ${ownerName} itself apply its own permissions`, async () => {
      const want = expected(ownerCrs);
      const c = await pdfInputs(world(ownerCrs, utm, { active: 'a', ms: [distanceOnA, heightOnA] }));
      expect(c.measurementsWithheld ?? null).toBeNull();
      const rows = rowsOf(c);
      expect(/not available/.test(rows[0]!.value)).toBe(!want.distance);
      expect(/not available/.test(rows[1]!.value)).toBe(!want.height);
      const k = await kmlOf(world(ownerCrs, utm, { active: 'a', ms: [distanceOnA, heightOnA] }));
      if (k.text !== null) expect(k.text.includes('withheld')).toBe(false);
    });
  }

  test('the live grade refuses a geocentric height with the vertical reason', () => {
    const t = gradeMeasurement({ vertices: [{ snappedToPoint: true, pointsWithinRadius: 50 }, { snappedToPoint: true, pointsWithinRadius: 50 }], crsKnown: true, verticalRefused: true });
    expect(t.presentable).toBe(false);
    expect(t.reasons.join(' ')).toContain(VERTICAL_NOT_AVAILABLE);
  });

  test('a measurement with no recorded scan is withheld while several scans are open', async () => {
    const legacy: Measurement = { id: 'legacy', name: 'Legacy', kind: 'distance', points: [[0, 0, 0], [10, 0, 0]] };
    const w = world(utm, foot, { ms: [legacy] });
    await exportMeasurementIntegrityReport(w.deps);
    expect(w.reportCalls).toEqual([]);
    expect(w.refusals[0]).toMatch(/no record of the scan/);
    const c = await pdfInputs(world(utm, foot, { ms: [legacy] }));
    expect(c.measurements).toEqual([]);
  });

  test('an integrity report spanning two scans is refused rather than stamped with one epoch', async () => {
    const onB: Measurement = { ...distanceOnA, id: 'distance-b', pickLayers: ['layer-b'], owner: { layerId: 'layer-b', frame: 'project' } };
    const w = world(utm, utm, { ms: [distanceOnA, onB] });
    await exportMeasurementIntegrityReport(w.deps);
    expect(w.reportCalls).toEqual([]);
    expect(w.refusals[0]).toMatch(/a\.las and b\.las/);
  });
});

describe('a projected frame that refuses only the vertical (depth-positive-down)', () => {
  const depthDown: CrsInfo = { ...utm, name: 'WGS 84 / UTM zone 12N + NAVD88 depth', verticalAxisDown: true } as CrsInfo;
  const on = (id: string, kind: Measurement['kind'], points: Measurement['points']): Measurement =>
    ({ id, name: id, kind, points, pickLayers: ['layer-a'], owner: { layerId: 'layer-a', frame: 'project' } });
  const pts2: Measurement['points'] = [[0, 0, 0], [10, 0, 5]];
  const ms: Measurement[] = [
    on('dist', 'distance', pts2),
    { ...on('area', 'area', [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]]), closed: true },
    on('height', 'height', [[0, 0, 0], [0, 0, 5]]),
    on('slope', 'slope', pts2),
    on('profile', 'profile', pts2),
  ];
  const kept = ['dist', 'area'];
  const withheld = ['height', 'slope', 'profile'];

  test('the frame refuses vertical only', () => {
    const c = spatialContextFrom(depthDown);
    expect(c.verticalMetricRefused).toBe(true);
    expect(c.horizontalMetricRefused).toBe(false);
  });

  test('CSV and GeoJSON keep distance and area, and withhold the rest', async () => {
    const csv = world(depthDown, utm, { ms });
    await exportMeasurementsFile('csv', csv.deps);
    const [header, ...rows] = csv.files[0]!.text.trim().split('\n');
    const cols = header!.split(',');
    const figures = (r: string) => r.split(',').slice(cols.indexOf('vertices') + 1).some((c) => c !== '' && Number.isFinite(Number(c)));
    for (const r of rows) {
      const id = r.split(',')[0]!;
      if (kept.includes(id)) expect(figures(r)).toBe(true);
      if (withheld.includes(id)) expect(figures(r)).toBe(false);
    }
    const gj = world(depthDown, utm, { ms });
    await exportMeasurementsFile('geojson', gj.deps);
    for (const f of JSON.parse(gj.files[0]!.text).features as Array<{ properties: Record<string, unknown> }>) {
      const id = f.properties.id as string;
      expect(f.properties.not_available != null).toBe(withheld.includes(id));
    }
  });

  test('the integrity report records null findings for the withheld kinds', async () => {
    const w = world(depthDown, utm, { ms });
    await exportMeasurementIntegrityReport(w.deps);
    const byLabel = new Map((JSON.parse(w.files[0]!.text).findings as Array<{ label: string; value: number | null }>).map((f) => [f.label, f.value]));
    for (const id of kept) expect(byLabel.get(id)).not.toBeNull();
    for (const id of withheld) expect(byLabel.get(id)).toBeNull();
  });

  test('the PDF rows and the KML description follow the frame', async () => {
    const c = await pdfInputs(world(depthDown, utm, { active: 'a', ms }));
    const rows = rowsOf(c);
    for (const r of rows) expect(/not available/.test(r.value)).toBe(withheld.includes(r.name));
    const k = await kmlOf(world(depthDown, utm, { active: 'a', ms }));
    if (k.text !== null) {
      expect(k.text).toContain(VERTICAL_NOT_AVAILABLE);
      expect(k.text).toMatch(/length_m=11\.18/);
      expect(k.text).toMatch(/area_m2=100/);
    }
  });

  test('the measurement chains refuse height, grade and volume but sum length and area', () => {
    const scale = { verticalRefused: true };
    for (const d of ['height', 'grade', 'volume-fill'] as const) {
      expect(aggregateMeasurements(ms, 'sum', d, [0, 0, 1], 1, 1, scale).refusal).toBe(VERTICAL_NOT_AVAILABLE);
    }
    expect(aggregateMeasurements([ms[0]!], 'sum', 'length', [0, 0, 1], 1, 1, scale).refusal).toBeUndefined();
    expect(aggregateMeasurements([ms[1]!], 'sum', 'area', [0, 0, 1], 1, 1, scale).refusal).toBeUndefined();
  });

  test('the profile CSV is refused from the live flag alone, and says why', () => {
    const r = profileCsvRefusal({}, false, true);
    expect(r).toContain(VERTICAL_NOT_AVAILABLE);
    expect(r).not.toMatch(/degrees/i);
    expect(profileCsvRefusal({ trust: { reasons: [] } }, false, true)).toContain(VERTICAL_NOT_AVAILABLE);
    expect(profileCsvRefusal({}, false, false)).toBeNull();
  });

  test('every vertical-reading kind is refused, including volume', () => {
    const rows = buildMeasurementRows([on('vol', 'volume', pts2), ...ms], 'metric', 1, [0, 0, 1], 1, true, false, true);
    expect(rows.filter((r) => /not available/.test(r.value)).map((r) => r.name).sort()).toEqual(['height', 'profile', 'slope', 'vol']);
  });
});

describe('one measurement has the same figures and names in KML, GeoJSON and CSV', () => {
  const own = (id: string, kind: Measurement['kind'], points: Measurement['points']): Measurement =>
    ({ id, name: id, kind, points, pickLayers: ['layer-a'], owner: { layerId: 'layer-a', frame: 'project' } });
  const ms = [
    own('line', 'distance', [[0, 0, 0], [30, 40, 5]]),
    own('rise', 'height', [[0, 0, 0], [3, 4, 5]]),
    own('plot', 'area', [[0, 0, 0], [20, 0, 0], [20, 10, 0], [0, 10, 0]]),
  ];
  const FIGURE = /_(m|m2|m3|source|source2|source3|pct|deg)$/;
  /** The figures of a record under their written names, blanks and vertex heights left out. */
  const figures = (pairs: Iterable<readonly [string, unknown]>): Record<string, number> => Object.fromEntries(
    [...pairs].filter(([k, v]) => FIGURE.test(k) && k !== 'elevations_source' && v !== null && v !== '').map(([k, v]) => [k, Number(v)]));

  test.each([
    ['a metre scan', utm, 'vertical_m'],
    ['a UTM grid in feet', { ...utm, linearUnit: 'foot', linearUnitToMetres: 0.3048, verticalUnitToMetres: 0.3048 } as CrsInfo, 'vertical_m'],
    ['a Web Mercator scan', mercator, 'vertical_source'],
    ['a scan whose unit is not verified', { ...utm, linearUnit: 'unknown' } as CrsInfo, 'vertical_source'],
  ])('%s', async (_n, crs, heightKey) => {
    const w = world(crs, utm, { active: 'a', ms });
    await exportMeasurementsFile('csv', w.deps);
    await exportMeasurementsFile('geojson', w.deps);
    const kml = (await kmlOf(w)).text!;
    expect(w.refusals).toEqual([]);
    const file = (ext: string): string => w.files.find((f) => f.name.endsWith(ext))!.text;
    const [header, ...rows] = file('.csv').split('\n').map((l) => l.split(','));
    const features = JSON.parse(file('json')).features as { properties: Record<string, unknown> }[];
    ms.forEach((m, i) => {
      const placemark = kml.split('<Placemark>').find((p) => p.startsWith(`<name>${m.name}</name>`))!;
      const line = /Measured \(.*?\): ([^&]*)/.exec(placemark)?.[1] ?? '';
      const inKml = figures([...line.matchAll(/(\w+)=(-?[\d.]+\d|-?\d)/g)].map((x) => [x[1]!, x[2]!] as const));
      const row = rows.find((r) => r[0] === m.id)!;
      expect(inKml, m.id).toEqual(figures(Object.entries(features[i]!.properties)));
      expect(inKml, m.id).toEqual(figures(header!.map((k, c) => [k, row[c]] as const)));
      if (m.id === 'rise') expect(Object.keys(inKml)).toContain(heightKey);
    });
  });
});
