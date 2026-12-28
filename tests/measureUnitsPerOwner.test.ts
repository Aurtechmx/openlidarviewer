/**
 * Each measurement reads out in the units of the scan it was taken on, not the
 * active scan's. Render space keeps each layer's source units, so a 100-unit
 * distance on a metre scan is 100 m and on a US-survey-foot scan is 30.48 m,
 * whichever scan is active. Work that spans layers with different units has no
 * single factor and reads as unverified; work that names no layer keeps the
 * active scan's factors. Work kept from a streamed scan that another scan
 * replaced has no open scan: no unit, no axis and no origin height.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { Measurement, Vec3, VolumeRecord } from '../src/render/measure/types';
import { GEOGRAPHIC_NOT_AVAILABLE } from '../src/render/measure/types';
import { UNIT_UNVERIFIED } from '../src/render/measure/format';
import type { MeasureController as MC } from '../src/render/measure/MeasureController';
import type { MeasureUnitFrame } from '../src/render/measure/types';
import { bindMeasureUnitFrames, chainUnitFrame } from '../src/app/measureLayerUnits';
import { exportMeasurementsFile, measurementFigure, type MeasurementExportActionDeps } from '../src/app/measurementExportActions';
import { RETIRED_SCAN_OWNER } from '../src/app/measurementOwnership';
import { buildResultModel } from '../src/app/measureResultModel';
import { setStreamRecord } from '../src/io/previewRecord';
import { geoContextForCloud } from '../src/app/reportExport';
import * as serializers from '../src/export/measurementExport';
import * as reportSerializers from '../src/export/measurementReport';
import { CrsService } from '../src/geo/CrsService';
import type { CrsInfo } from '../src/io/crs';
import type { PointCloud } from '../src/model/PointCloud';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const UP: Vec3 = [0, 0, 1];
const US_SURVEY_FOOT = 1200 / 3937;

const frame = (unitToMetres: number, over: Partial<MeasureUnitFrame> = {}): MeasureUnitFrame => ({
  unitToMetres,
  verticalUnitToMetres: unitToMetres,
  verticalUnitKnown: true,
  verticalUnitInvalid: false,
  crsKnown: true,
  geographic: false,
  verticalRefused: false,
  projected: true,
  ...over,
});

const FRAMES: Record<string, MeasureUnitFrame> = {
  'layer-m': frame(1),
  'layer-ft': frame(US_SURVEY_FOOT),
};

function dist(id: string, layers: string[] | null): Measurement {
  return {
    id, kind: 'distance', name: id, closed: false,
    points: [[0, 0, 0], [100, 0, 0]],
    ...(layers ? { pickLayers: layers, owner: { layerId: layers[0]!, frame: 'project' } } : {}),
  } as Measurement;
}

async function controller(): Promise<MC> {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({
    onExit: () => {}, getPickRay: () => null, getPointAt: () => null,
  } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setContext({ worldUp: UP, origin: null });
  measure.setCrsKnown(true);
  measure.setUnitToMetres(1);
  measure.setUnitResolver((layerId) => FRAMES[layerId] ?? null);
  return measure;
}

const labelsOf = (measure: MC): string[] =>
  (measure as unknown as { _buildModel(): { labels: { text: string; primary: boolean }[] } })
    ._buildModel().labels.filter((l) => l.primary).map((l) => l.text);

describe('measurement readouts use the owning scan units', () => {
  it('switching the active scan factor does not rescale owned measurements', async () => {
    const measure = await controller();
    measure.loadMeasurements([dist('a', ['layer-m']), dist('b', ['layer-ft'])]);
    const before = measure.getSummaries().map((s) => s.value);
    expect(before[0]).toMatch(/^100\.0+ m/);
    expect(before[1]).toMatch(/^30\.48\d* m/);
    const labelsBefore = labelsOf(measure);

    // The foot scan becomes active: the global factors change.
    measure.setUnitToMetres(US_SURVEY_FOOT);
    measure.setVerticalUnitToMetres(US_SURVEY_FOOT);
    expect(measure.getSummaries().map((s) => s.value)).toEqual(before);
    expect(labelsOf(measure)).toEqual(labelsBefore);

    // And a scan with no CRS at all becomes active.
    measure.setCrsKnown(false);
    measure.setUnitToMetres(1);
    const after = measure.getSummaries();
    expect(after.map((s) => s.value)).toEqual(before);
    expect(after.every((s) => !s.unitUnverified)).toBe(true);
    expect(after.map((s) => s.lineMetrics?.horizontalM)).toEqual([100, 100 * US_SURVEY_FOOT]);
  });

  it('the trust grade keeps the owner CRS verdict', async () => {
    const measure = await controller();
    measure.loadMeasurements([dist('a', ['layer-m'])]);
    expect(measure.unitFrameOf(measure.getMeasurements()[0]!).crsKnown).toBe(true);
    measure.setCrsKnown(false);
    expect(measure.unitFrameOf(measure.getMeasurements()[0]!).crsKnown).toBe(true);
    expect(measure.unitFrameOf(measure.getMeasurements()[0]!).unitToMetres).toBe(1);
  });

  it('a geographic owner refuses its distance while a projected active scan does not', async () => {
    const measure = await controller();
    FRAMES['layer-geo'] = frame(1, { geographic: true, projected: false });
    measure.loadMeasurements([dist('g', ['layer-geo']), dist('a', ['layer-m'])]);
    expect(labelsOf(measure)).toEqual([GEOGRAPHIC_NOT_AVAILABLE, expect.stringMatching(/^100\.0+ m/)]);
    delete FRAMES['layer-geo'];
  });

  it('a measurement spanning layers with different units reads as unverified', async () => {
    const measure = await controller();
    measure.loadMeasurements([dist('x', ['layer-m', 'layer-ft'])]);
    const [s] = measure.getSummaries();
    expect(s!.unitUnverified).toBe(true);
    expect(s!.value).toContain(UNIT_UNVERIFIED);
    expect(s!.value).not.toMatch(/ m\b/);
    expect(measure.unitFrameOf(measure.getMeasurements()[0]!).crsKnown).toBe(false);
  });

  it('a measurement naming no layer follows the active scan factors', async () => {
    const measure = await controller();
    measure.loadMeasurements([dist('u', null)]);
    expect(measure.getSummaries()[0]!.value).toMatch(/^100\.0+ m/);
    measure.setUnitToMetres(US_SURVEY_FOOT);
    expect(measure.getSummaries()[0]!.value).toMatch(/^30\.48\d* m/);
  });
});

describe('chain totals over several scans', () => {
  it('one shared unit frame is used as is', () => {
    expect(chainUnitFrame([frame(1), frame(1)])).toEqual({ frame: frame(1) });
  });

  it('different unit frames are refused, not summed', () => {
    const r = chainUnitFrame([frame(1), frame(US_SURVEY_FOOT)]);
    expect('refusal' in r && r.refusal).toMatch(/different units/);
  });
});

const utm: CrsInfo = { source: 'wkt', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, verticalUnitToMetres: 1, isGeographic: false };
const foot: CrsInfo = { ...utm, name: 'NAD83 / Colorado North (ftUS)', epsg: 2231, linearUnit: 'us-survey-foot', linearUnitToMetres: US_SURVEY_FOOT, verticalUnitToMetres: US_SURVEY_FOOT };

/** A US-survey-foot scan `a` and a metre scan `b`, both open, with the real controller, unit resolver and export frames; `stream` is one streamed beside them. */
async function twoScans(stream: object | null = null) {
  const crsOf: Record<string, CrsInfo> = { a: foot, b: utm };
  const clouds = new Map(['a', 'b'].map((id) => [id, {
    name: `${id}.las`, sourceFormat: 'las', sourceOrigin: [500000, 4000000, 0], pointCount: 10,
    bounds: () => ({ min: [0, 0, 0], max: [10, 10, 10] }), metadata: { crs: crsOf[id] },
  } as unknown as PointCloud]));
  const svc = new CrsService({ get: () => undefined, set: () => {}, clear: () => {} });
  let active = 'b';
  const activate = (id: string): void => {
    active = id;
    svc.resolveForScan({ name: `${id}.las`, detected: crsOf[id], source: 'las-vlr' });
  };
  activate('b');
  const measure = await controller();
  const units = bindMeasureUnitFrames(measure, {
    activeId: () => active, clouds: () => ['a', 'b'], cloud: (id) => clouds.get(id),
    stableIdFor: (id) => `layer-${id}`, crs: svc, streaming: () => stream as never,
  });
  const files: string[] = [];
  const deps = {
    measure, geo: () => geoContextForCloud(clouds.get(active)!, svc.current()), upAxis: () => 'z',
    layers: { stableIdFor: (id: string) => `layer-${id}`, view: { clouds: () => ['a', 'b'], getCloud: (id: string) => clouds.get(id), layerProjectOffset: () => null, streamingCloud: stream } },
    frameSource: { activeId: () => active, activeGeo: () => geoContextForCloud(clouds.get(active)!, svc.current()), activeUpAxis: () => 'z', cloud: (id: string) => clouds.get(id), classificationEpoch: () => 0, crs: svc },
    refuse: () => {}, notify: () => {}, baseName: (s: string) => s.replace('.las', ''),
    downloadText: (_n: string, text: string) => files.push(text),
    loadMeasurementExport: async () => ({ ...serializers, resolveExportDigests: async () => ({ sourceSha256: null, sourceSha256Note: 'none', crsOrigin: null }) }),
    loadMeasurementReport: async () => reportSerializers,
    activeClassificationEpoch: () => 0, appVersion: 'test', now: () => '2026-10-15T00:00:00Z',
  } as unknown as MeasurementExportActionDeps;
  return { measure, units, activate, deps, files, clouds };
}

describe('the live readout and the file export agree, whichever scan is active', () => {
  it('a distance on the foot scan reads 30.48 m live and in the CSV under either active scan', async () => {
    const { measure, units, activate, deps, files } = await twoScans();
    measure.loadMeasurements([dist('on-a', ['layer-a']), dist('on-b', ['layer-b'])]);
    for (const id of ['b', 'a']) {
      activate(id);
      units.onCrsChange();
      const live = measure.getSummaries().map((s) => s.lineMetrics!.horizontalM);
      expect(live[0]).toBeCloseTo(100 * US_SURVEY_FOOT, 9);
      expect(live[1]).toBeCloseTo(100, 9);
      // One file per measurement: each is written through its own scan's frame.
      for (const only of [0, 1]) {
        const all = measure.getMeasurements().slice();
        measure.loadMeasurements([all[only]!]);
        files.length = 0;
        await exportMeasurementsFile('csv', deps);
        measure.loadMeasurements(all);
        const [header, row] = files[0]!.split('\n');
        const i = header!.split(',').indexOf('length_m');
        expect(Number(row!.split(',')[i])).toBeCloseTo(live[only]!, 3);
      }
    }

    // Work naming a scan that is no longer open has no units to read in.
    measure.loadMeasurements([dist('gone', ['layer-closed'])]);
    const [gone] = measure.getSummaries();
    expect(gone!.unitUnverified).toBe(true);
    expect(gone!.value).toContain(UNIT_UNVERIFIED);
  });
});

describe('the figure a review package states for the measurement of a finding', () => {
  const figureOf = async (deps: MeasurementExportActionDeps, id: string) => {
    const why: string[] = [];
    const [f] = await measurementFigure(deps, id, (reason) => why.push(reason));
    return f ? { value: f.value, unit: f.unit, why } : { why };
  };

  it('is in the units of its own scan, whichever scan is active, and for a scan streamed beside others', async () => {
    const stream = { id: 'stream', name: 'big.las', crs: () => foot };
    setStreamRecord(stream, { layerId: 'preview-1', sourceName: 'big.las' } as never);
    const { measure, units, activate, deps } = await twoScans(stream);
    measure.loadMeasurements([dist('on-a', ['layer-a']), dist('on-b', ['layer-b']), dist('on-stream', ['preview-1'])]);
    for (const id of ['b', 'a']) {
      activate(id);
      units.onCrsChange();
      expect([await figureOf(deps, 'on-a'), await figureOf(deps, 'on-b'), await figureOf(deps, 'on-stream')], `${id} active`).toEqual([
        { value: 30.48, unit: 'm', why: [] }, { value: 100, unit: 'm', why: [] }, { value: 30.48, unit: 'm', why: [] },
      ]);
    }
  });

  it('is left out with the reason when the measurement is gone, its scan is not open, or its scans share no frame', async () => {
    const { measure, deps } = await twoScans();
    measure.loadMeasurements([dist('closed', ['layer-c']), dist('across', ['layer-a', 'layer-b']), dist('unrecorded', null)]);
    expect(await figureOf(deps, 'gone')).toEqual({ why: ['its measurement is not in the scene'] });
    expect(await figureOf(deps, 'closed')).toEqual({ why: ['its measurement was taken on a scan that is not open'] });
    expect(await figureOf(deps, 'across')).toEqual({ why: ['the picked scans have no verified common horizontal coordinate system'] });
    expect(await figureOf(deps, 'unrecorded')).toEqual({ why: ['its measurement records no scan, and several are open'] });
  });
});

describe('work kept from a streamed scan that another scan replaced', () => {
  const FEET: CrsInfo = { source: 'wkt', name: 'NAD83 / Colorado North (ftUS) + NAVD88 height (ftUS)', epsg: 2231, verticalEpsg: 6360, linearUnit: 'us-survey-foot', linearUnitToMetres: US_SURVEY_FOOT, verticalUnitToMetres: US_SURVEY_FOOT, isGeographic: false };
  const METRES: CrsInfo = { source: 'wkt', name: 'WGS 84 / UTM zone 13N', epsg: 32613, linearUnit: 'metre', linearUnitToMetres: 1, verticalUnitToMetres: 1, isGeographic: false };
  /** The COPC the work is on, in feet, and the scan opened in its place, in metres. */
  const SITE = { name: 'site.copc.laz', renderOrigin: [3120000, 1780000, 5200] as Vec3, crs: () => FEET };
  const NEXT = { name: 'block.las', renderOrigin: [480000, 4430000, 1580] as Vec3, crs: () => METRES };

  const line = (id: string): Measurement => ({ ...dist(id, null) });
  const profile = (): Measurement => ({
    id: 'p', kind: 'profile', name: 'p', closed: false, points: [[0, 0, 0], [100, 0, 10]],
    profileChart: [{ distance: 0, height: 0 }, { distance: 50, height: 4 }, { distance: 100, height: 10 }],
    derivedUpAxis: 'z', profileProvenance: { units: { linearUnit: 'us-survey-foot', verticalReference: 'orthometric', verticalMetresPerUnit: US_SURVEY_FOOT }, sources: [] },
  } as unknown as Measurement);
  const volume = (): Measurement => ({
    id: 'v', kind: 'volume', name: 'v', closed: true, points: [[0, 0, 12], [10, 0, 12.5], [10, 10, 12.35], [0, 10, 13]],
    volume: { referenceZ: 12.35, fill: 30, cut: 10, net: 20, footprintArea: 100, pointsInPolygon: 400, densityNative: 4, confidence: 'medium' } as unknown as VolumeRecord,
  } as Measurement);
  const height = (): Measurement => ({ id: 'h', kind: 'height', name: 'h', closed: false, points: [[0, 0, 0], [0, 0, 10]] } as Measurement);

  /** The measure tool as the app binds it, on the COPC. `replace` puts NEXT in its place, streamed or as a layer. */
  async function onSite(work: Measurement[]) {
    const measure = await controller();
    const crs = new CrsService({ get: () => undefined, set: () => {}, clear: () => {} });
    let stream: typeof SITE | null = SITE;
    let layers: string[] = [];
    const units = bindMeasureUnitFrames(measure, {
      activeId: () => layers[0] ?? null, clouds: () => layers, crs, stableIdFor: (id) => `layer-${id}`, streaming: () => stream,
      cloud: () => ({ name: NEXT.name, sourceFormat: 'las', sourceOrigin: NEXT.renderOrigin, metadata: { crs: METRES } } as unknown as PointCloud),
    });
    const show = (scan: typeof SITE): void => {
      measure.setContext({ worldUp: UP, origin: scan.renderOrigin });
      crs.resolveForScan({ name: scan.name, detected: scan.crs(), source: 'las-vlr' });
      units.onCrsChange();
    };
    show(SITE);
    measure.loadMeasurements(work);
    const replace = (as: 'stream' | 'layer' = 'stream', next: typeof SITE = NEXT): void => {
      stream = as === 'stream' ? next : null;
      layers = as === 'stream' ? [] : ['next'];
      measure.claimUnowned(RETIRED_SCAN_OWNER);
      show(NEXT);
    };
    return { measure, replace };
  }
  const OPEN_SCENE = { datumResolved: true, layers: 'single', verticalReferenceKnown: true, unitVerified: true } as const;

  it('a 100 ft line reads 100 in no unit beside a metre scan, in its row, on the overlay and in the copied text', async () => {
    const { measure, replace } = await onSite([line('a')]);
    expect(measure.getSummaries()[0]!.value).toMatch(/^30\.48\d* m/);
    replace();
    const [row] = measure.getSummaries();
    expect(row!.value).toBe(`100 ${UNIT_UNVERIFIED}`);
    expect(row!.unitUnverified).toBe(true);
    expect(labelsOf(measure)).toEqual([`100 ${UNIT_UNVERIFIED}`]);
    expect(buildResultModel(row!, OPEN_SCENE).copyText).toContain(`a: 100 ${UNIT_UNVERIFIED}`);
  });

  it.each(['stream', 'layer'] as const)('a profile chart keeps the local heights of its own scan when a %s replaces it', async (as) => {
    const { measure, replace } = await onSite([profile()]);
    expect(measure.getSummaries()[0]!.profileChart!.map((c) => c.height / US_SURVEY_FOOT)).toEqual([5200, 5204, 5210].map((h) => expect.closeTo(h, 6)));
    replace(as);
    const [row] = measure.getSummaries();
    expect(row!.profileChart!.map((c) => c.height)).toEqual([0, 4, 10]);
    expect(row!.profileDatumKnown).toBe(false);
  });

  it.each(['stream', 'layer'] as const)('a volume states no base level when a %s replaces its scan', async (as) => {
    const { measure, replace } = await onSite([volume()]);
    expect(measure.getSummaries()[0]!.volumeBaseLevel).toMatch(/^Base level [\d,.]+ m \(/);
    replace(as);
    const [row] = measure.getSummaries();
    expect(row!.value).toMatch(/owner layer not open/);
    expect(row!.volumeBaseLevel).toBeUndefined();
    expect(row!.volumeEqualAreaBase).toBeUndefined();
  });

  it('a height is withheld with its reason, and no total adds the work to a line of the open scan', async () => {
    const { measure, replace } = await onSite([line('a'), height()]);
    replace();
    measure.loadMeasurements([...measure.getMeasurements(), line('b')]);
    const [a, h, b] = measure.getMeasurements();
    expect(measure.getSummaries().map((s) => s.value)).toEqual([`100 ${UNIT_UNVERIFIED}`, expect.stringMatching(/owner layer not open/), expect.stringMatching(/^100\.0+ m/)]);
    expect(measure.unitFrameOf(h!).upRefusal).toMatch(/owner layer not open/);
    expect(chainUnitFrame([measure.unitFrameOf(a!), measure.unitFrameOf(b!)])).toHaveProperty('refusal');
  });

  it('a profile is not cut again from the points of the open scan, and keeps the height reference it recorded', async () => {
    const { measure, replace } = await onSite([profile()]);
    replace();
    const read: Measurement['points'][] = [];
    measure.setProfileSampler(((a: Vec3, b: Vec3) => { read.push([a, b]); return { samples: [{ distance: 0, height: 900 }, { distance: 100, height: 901 }], residentOnly: false, corridorWidth: 1, groundPercentile: 25 }; }) as never);
    measure.resampleProfilesInPlace();
    expect(measure.resampleProfile('p', { corridorWidthM: 2 })).toBe(false);
    expect(read).toEqual([]);
    const [m] = measure.getMeasurements();
    expect(m!.profileChart!.map((c) => c.height)).toEqual([0, 4, 10]);
    expect(m!.profileProvenance!.units.verticalReference).toBe('orthometric');
  });

  it('work is not graded on the points of the open scan', async () => {
    const { measure, replace } = await onSite([line('a'), height()]);
    // The open scan has points around both ends of the kept line, in its own local frame.
    const around = (x: number): number[] => Array.from({ length: 49 }, (_, i) => [x + ((i % 7) - 3) * 0.1, (Math.floor(i / 7) - 3) * 0.1, 0]).flat();
    measure.setSnapLayers(() => [['next', { cloud: { positions: new Float32Array([...around(0), ...around(100)]) }, mesh: { visible: true } }]] as never, () => false);
    replace('layer');
    measure.loadMeasurements([...measure.getMeasurements(), dist('b', ['layer-next'])]);
    measure.refreshUnitFrames();
    expect(measure.getSummaries().map((s) => s.trust?.grade)).toEqual([undefined, undefined, 'green']);
  });

  it('work on the open streamed scan reads in that scan, with or without its record', async () => {
    const { measure, replace } = await onSite([]);
    const las = { ...NEXT };
    setStreamRecord(las, { layerId: 'preview-next', sourceName: las.name, sourceOrigin: las.renderOrigin } as never);
    replace('stream', las);
    measure.loadMeasurements([line('a'), dist('b', ['preview-next']), { ...profile(), id: 'c' }]);
    const [a, b, c] = measure.getSummaries();
    expect([a!.value, b!.value]).toEqual([expect.stringMatching(/^100\.0+ m/), expect.stringMatching(/^100\.0+ m/)]);
    expect(c!.profileChart!.map((x) => x.height)).toEqual([1580, 1584, 1590]);
    expect(c!.profileDatumKnown).toBe(true);
  });
});
