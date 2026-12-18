/**
 * The Measurements distance bearing states true north beside grid north when
 * the frame allows it: a projected CRS with a projection definition, a Z-up
 * scan and a known scene origin. Every other frame shows no angle.
 *
 * Reference: PROJ 9.8.1, `echo "-109 40" | proj -V +proj=utm +zone=12
 * +datum=WGS84` gives E 670725.49, N 4429672.97 and convergence +1.28588533
 * degrees (grid north east of true north, so true north is west of grid).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { Measurement, Vec3 } from '../src/render/measure/types';
import type { PointCloud } from '../src/model/PointCloud';
import { bindMeasureUnitFrames } from '../src/app/measureLayerUnits';
import { pickedUnitFrame, type MeasureUnitFrame } from '../src/render/measure/types';
import { formatFramedBearing, formatTrueNorthFromGrid } from '../src/render/measure/format';
import { trueNorthFromGridDeg } from '../src/export/sheetKit/trueNorth';
import { measureUnitFrameOf } from '../src/app/measurementExportFrame';
import { CrsService } from '../src/geo/CrsService';
import type { CrsInfo } from '../src/io/crs';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const E = 670725.49, N = 4429672.97;
const PROJ_CONVERGENCE = 1.28588533;
const UP_Z: Vec3 = [0, 0, 1];
const UP_Y: Vec3 = [0, 1, 0];
const NE = { id: 'd1', kind: 'distance', name: 'd', points: [[0, 0, 0], [3, 3.3, 0]] };
const NE_YUP = { id: 'd2', kind: 'distance', name: 'd', points: [[0, 0, 0], [3, 0, 3.3]] };

describe('true north from grid at a UTM point', () => {
  it('matches PROJ and the series formula at EPSG:32612 (-109, 40)', () => {
    const deg = trueNorthFromGridDeg(32612, E, N)!;
    expect(deg).toBeCloseTo(-PROJ_CONVERGENCE, 4);
    // gamma = atan(tan(lon - lon0) sin(lat)), first-order term.
    const series = (Math.atan(Math.tan((2 * Math.PI) / 180) * Math.sin((40 * Math.PI) / 180)) * 180) / Math.PI;
    expect(Math.abs(deg)).toBeCloseTo(series, 2);
  });
});

describe('formatTrueNorthFromGrid', () => {
  it('states the side and two decimals', () => {
    expect(formatTrueNorthFromGrid(-PROJ_CONVERGENCE)).toBe('true N 1.29° W of grid');
    expect(formatTrueNorthFromGrid(0.5)).toBe('true N 0.50° E of grid');
    expect(formatTrueNorthFromGrid(0.001)).toBe('true N 0.00° from grid');
  });

  it('is null without an angle', () => {
    expect(formatTrueNorthFromGrid(null)).toBeNull();
    expect(formatTrueNorthFromGrid(Number.NaN)).toBeNull();
  });

  it('rides a grid bearing only', () => {
    expect(formatFramedBearing(42, 'grid', -PROJ_CONVERGENCE)).toBe('042° grid · 043° true · true N 1.29° W of grid');
    expect(formatFramedBearing(42, 'grid', null)).toBe('042° grid');
    expect(formatFramedBearing(42, 'local', -PROJ_CONVERGENCE)).toBe('042° (local axes)');
    expect(formatFramedBearing(42, 'none', -PROJ_CONVERGENCE)).toBeNull();
  });
});

describe('distance headline true north', () => {
  async function controller(opts: { projected: boolean; epsg?: number | null; up: Vec3; origin: Vec3 | null; geographic?: boolean }) {
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const m = new MeasureController({
      onExit: () => {}, getPickRay: () => null, getPointAt: () => null,
    } as unknown as ConstructorParameters<typeof MeasureController>[0]);
    m.setContext({ worldUp: opts.up, origin: opts.origin });
    m.setCrsKnown(true);
    if (opts.geographic) m.setGeographicCrs(true);
    m.setProjectedCrs(opts.projected, opts.epsg ?? null);
    m.setTrueNorthResolver(trueNorthFromGridDeg);
    return (x: unknown) => (m as unknown as { _headlineText(x: unknown): string })._headlineText(x);
  }

  it('a UTM scan reads the bearing and true north at the segment', async () => {
    const headline = await controller({ projected: true, epsg: 32612, up: UP_Z, origin: [E, N, 0] });
    expect(headline(NE)).toMatch(/· 042° grid · 044° true · true N 1\.29° W of grid$/);
  });

  it('a local frame shows no true north', async () => {
    const headline = await controller({ projected: false, epsg: null, up: UP_Z, origin: [E, N, 0] });
    expect(headline(NE)).toMatch(/· 042° \(local axes\)$/);
    expect(headline(NE)).not.toMatch(/true N/);
  });

  it('a Y-up scan under a projected CRS shows no true north', async () => {
    const headline = await controller({ projected: true, epsg: 32612, up: UP_Y, origin: [E, N, 0] });
    expect(headline(NE_YUP)).not.toMatch(/true N/);
  });

  it('no scene origin, no EPSG or no projection definition: grid only', async () => {
    for (const o of [
      { projected: true, epsg: 32612, origin: null },
      { projected: true, epsg: null, origin: [E, N, 0] as Vec3 },
      { projected: true, epsg: 99999999, origin: [E, N, 0] as Vec3 },
    ]) {
      const headline = await controller({ ...o, up: UP_Z });
      expect(headline(NE)).toMatch(/· 042° grid$/);
    }
  });

  it('a geographic CRS shows no bearing and no true north', async () => {
    const headline = await controller({ projected: false, epsg: 4326, up: UP_Z, origin: [-109, 40, 0], geographic: true });
    expect(headline(NE)).not.toMatch(/°|true N/);
  });
});

describe('the unit frame carries the projected EPSG', () => {
  it('a UTM CRS gives its code; a local CRS gives none', () => {
    const svc = new CrsService({ get: () => undefined, set: () => {}, clear: () => {} });
    const utm: CrsInfo = { source: 'wkt', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false, verticalUnitToMetres: 1 } as CrsInfo;
    svc.resolveForScan({ name: 'u.las', detected: utm, source: 'las-vlr' });
    const f = measureUnitFrameOf(svc.context());
    expect(f.projected).toBe(true);
    expect(f.projectedEpsg).toBe(32612);
    const none = new CrsService({ get: () => undefined, set: () => {}, clear: () => {} });
    none.resolveForScan({ name: 'n.las', detected: undefined, source: 'las-vlr' });
    expect(measureUnitFrameOf(none.context()).projectedEpsg).toBeUndefined();
  });

  it('picks on layers with different codes keep none', () => {
    const base: MeasureUnitFrame = {
      unitToMetres: 1, verticalUnitToMetres: null, verticalUnitKnown: true, verticalUnitInvalid: false,
      crsKnown: true, geographic: false, verticalRefused: false, projected: true, up: UP_Z,
    };
    expect(pickedUnitFrame([{ ...base, projectedEpsg: 32612 }, { ...base, projectedEpsg: 32612 }], true, UP_Z).projectedEpsg).toBe(32612);
    expect(pickedUnitFrame([{ ...base, projectedEpsg: 32612 }, { ...base, projectedEpsg: 32613 }], true, UP_Z).projectedEpsg).toBeUndefined();
  });
});

describe('the app binding states true north', () => {
  it('a UTM scan bound as the app binds it reads true north in the panel row', async () => {
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
    const svc = new CrsService({ get: () => undefined, set: () => {}, clear: () => {} });
    const utm: CrsInfo = { source: 'wkt', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false, verticalUnitToMetres: 1 } as CrsInfo;
    svc.resolveForScan({ name: 'u.las', detected: utm, source: 'las-vlr' });
    measure.setContext({ worldUp: UP_Z, origin: [E, N, 0] });
    const cloud = { name: 'u.las', sourceFormat: 'las', metadata: { crs: utm } } as unknown as PointCloud;
    bindMeasureUnitFrames(measure, { activeId: () => 'u', clouds: () => [], cloud: () => cloud, stableIdFor: () => 'layer-u', crs: svc }).onCrsChange();
    measure.loadMeasurements([{ ...NE, closed: false } as unknown as Measurement]);
    expect(measure.getSummaries()[0]!.value).toMatch(/· 042° grid · 044° true · true N 1\.29° W of grid$/);
  });
});
