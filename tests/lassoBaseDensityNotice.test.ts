/**
 * lassoBaseDensityNotice.test.ts
 *
 * The lasso base is the 5th percentile of the point heights, so on a slope the
 * side with more points draws it toward its own height. These tests pin the
 * base and fill at even and doubled density, the notice that states an
 * equal-area base when the difference is material, where the notice is carried,
 * and the evenly sampled surfaces it must stay silent on.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));

import type { Measurement, Vec3, VolumeRecord } from '../src/render/measure/types';
import type { MeasurementSummary } from '../src/render/measure/MeasureController';
import { lassoStockpileResult, stockpileGridForLasso } from '../src/render/measure/stockpilePresenter';
import { stockpileVolume } from '../src/render/measure/stockpileVolume';
import { deriveVolumeRecord } from '../src/render/measure/measureDerivations';
import { volumeFromLassoWithFootprint } from '../src/render/measure/lassoVolume';
import { CUT_FILL_VOLUME_METHOD } from '../src/render/measure/volume';
import { volumeCaveatClauses } from '../src/render/measure/format';
import { withheldVolumeRecord } from '../src/render/measure/volumeRecordCheck';
import { buildResultModel, measurementRowText } from '../src/app/measureResultModel';
import { sheetMeasurements } from '../src/app/sheetMeasurements';
import { parseSession, serializeSession } from '../src/io/session';
import { shiftMeasurement } from '../src/io/sessionFrame';
import { measurementsToCsv, measurementsToGeoJSON, type MeasurementExportContext } from '../src/export/measurementExport';
import { measurementsToFindings } from '../src/export/measurementReport';
import { mapSheetWords } from '../src/export/localizeMapSheet';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const Z: Vec3 = [0, 0, 1];
type Surface = (x: number, y: number) => number;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r: () => number): number => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
const square = (L: number): Vec3[] => [[0, 0, 0], [L, 0, 0], [L, L, 0], [0, L, 0]];
const circle = (cx: number, cy: number, R: number): Vec3[] =>
  Array.from({ length: 32 }, (_, i) => [cx + R * Math.cos((i * Math.PI) / 16), cy + R * Math.sin((i * Math.PI) / 16), 0]);
const ell = (L: number): Vec3[] => [[0, 0, 0], [L, 0, 0], [L, L * 0.4, 0], [L * 0.4, L * 0.4, 0], [L * 0.4, L, 0], [0, L, 0]];

/** A 12.5% ramp over 16 x 16 m on a 0.2 m lattice, the higher half repeated `copies` times. */
function ramp(copies: number): Float32Array {
  const p: number[] = [];
  for (let i = 0; i < 80; i++) for (let j = 0; j < 80; j++) {
    const x = (i + 0.5) / 5, y = (j + 0.5) / 5;
    for (let k = 0; k < (x > 8 ? copies : 1); k++) p.push(x, y, x / 8);
  }
  return Float32Array.from(p);
}

/** Random points over an L x L square, `right` times as dense on the half x > L/2. */
function scatter(seed: number, L: number, perM2: number, z: Surface, right = 1, noise = 0.03): Float32Array {
  const r = rng(seed), p: number[] = [], most = Math.max(1, right);
  for (let i = 0; i < Math.round(L * L * perM2 * most); i++) {
    const x = r() * L, y = r() * L;
    if (r() * most < (x > L / 2 ? right : 1)) p.push(x, y, z(x, y) + noise * gauss(r));
  }
  return Float32Array.from(p);
}

/** Both volume computations and the lasso result of one footprint. */
function lasso(polygon: Vec3[], positions: Float32Array, o: { lin?: number; vert?: number; up?: Vec3; datum?: number | null } = {}) {
  const { lin = 1, vert = lin, up = Z, datum = null } = o;
  const n = positions.length / 3;
  const walk = volumeFromLassoWithFootprint({ positions, selected: Array.from({ length: n }, (_, i) => i), referencePercentile: 0.05, up, footprint: () => polygon });
  const options = { vert, up, elevationDatum: datum };
  const grid = stockpileGridForLasso(polygon, positions, lin, options);
  const saved = lassoStockpileResult(
    deriveVolumeRecord(walk.result, walk.referenceZ, CUT_FILL_VOLUME_METHOD),
    { polygon, positions, lin, options, withheld: { source: n, excluded: 0, analysed: n } }, lin * lin * vert,
  );
  return { walk, grid, saved };
}

const SHORT = 'uneven point density: an equal-area base changes the fill by about 9%';
const measurement = (volume: VolumeRecord, polygon = square(16)): Measurement =>
  ({ id: 'v1', kind: 'volume', name: 'Lasso volume 1', closed: true, points: polygon.map((p) => [...p] as Vec3), volume }) as Measurement;

describe('a 12.5% ramp with the higher half sampled more densely', () => {
  it.each([[1, 0.11125, 226.8, false], [2, 0.16125, 216.097, true], [4, 0.26125, 193.512, true]] as const)(
    'at %sx keeps the base %s m and the fill %s m³ (notice: %s)', (copies, base, fill, notice) => {
      const { walk, grid, saved } = lasso(square(16), ramp(copies));
      expect(walk.referenceZ).toBeCloseTo(base, 5);
      expect(walk.result.fill).toBeCloseTo(fill, 2);
      expect(grid.view!.baseZM).toBe(walk.referenceZ);
      expect(grid.view!.fillNative).toBeCloseTo(walk.result.fill, 9);
      expect(saved.record.fill).toBe(grid.view!.fillNative);
      expect(saved.brief.includes('uneven point density')).toBe(notice);
      expect(saved.suffix.includes('uneven point density')).toBe(notice);
      expect('equalAreaBaseOffset' in saved.record).toBe(notice);
    });

  it('states the equal-area base and about how much it changes the fill', () => {
    const { walk, saved } = lasso(square(16), ramp(2));
    expect(saved.brief).toContain(` · ${SHORT}`);
    expect(saved.suffix).toContain(' · uneven point density: an equal-area base, 0.09 m local height, changes the fill by about 9%');
    const equal = walk.referenceZ + saved.record.equalAreaBaseOffset!;
    const at = stockpileVolume({ polygon: square(16), positions: ramp(2), base: { mode: 'explicit', z: equal } });
    expect(Math.abs(at.volume / saved.record.fill! - 1)).toBeCloseTo(0.082, 2);
  });

  it('says the same in US survey feet and on a Y-up scan', () => {
    const ft = 1200 / 3937;
    const src = scatter(8, 16, 12, (x) => x / 8, 3);
    const metres = lasso(square(16), src, { datum: 100 });
    const feet = lasso(square(16 / ft), src.map((v) => v / ft), { lin: ft, datum: 100 / ft });
    const said = / · uneven point density: an equal-area base, 100\.\d\d m, changes the fill by about \d+%/;
    expect(metres.saved.suffix).toMatch(said);
    expect(said.exec(feet.saved.suffix)?.[0]).toBe(said.exec(metres.saved.suffix)![0]);
    expect(feet.saved.record.equalAreaBaseOffset! * ft).toBeCloseTo(metres.saved.record.equalAreaBaseOffset!, 5);
    const yUp = (p: readonly number[]): Vec3 => [p[0], p[2], -p[1]];
    const turned = new Float32Array(src.length);
    for (let i = 0; i < src.length; i += 3) turned.set(yUp([src[i], src[i + 1], src[i + 2]]), i);
    const y = lasso(square(16).map(yUp), turned, { up: [0, 1, 0], datum: 100 });
    expect(said.exec(y.saved.suffix)?.[0]).toBe(said.exec(metres.saved.suffix)![0]);
    expect(y.saved.record.equalAreaBaseOffset).toBeCloseTo(metres.saved.record.equalAreaBaseOffset!, 6);
  });

  it('finds a scattered survey three times as dense over the upper half, and a pile on a 3% slope at 4x', () => {
    const pile: Surface = (x, y) => Math.max(0, 8 * (1 - Math.hypot(x - 17, y - 17) / 15)) + 0.03 * x;
    for (let s = 1; s <= 5; s++) {
      expect(lasso(square(30), scatter(s, 30, 8, (x) => x / 8, 3)).saved.brief).toContain('uneven point density');
      expect(lasso(circle(17, 17, 17), scatter(s, 34, 8, pile, 4)).saved.brief).toContain('uneven point density');
    }
  });
});

describe('no notice', () => {
  const cone = (L: number, slope: number): Surface => (x, y) => Math.max(0, 0.25 * L * (1 - Math.hypot(x - L / 2, y - L / 2) / (0.4 * L))) + slope * x;
  const SURFACES: ReadonlyArray<readonly [string, (L: number) => Surface]> = [
    ['flat ground', () => () => 0],
    ['a 12.5% ramp', () => (x) => x / 8],
    ['a 30% ramp', () => (x) => 0.3 * x],
    ['a pile on a 5% slope', (L) => cone(L, 0.05)],
    ['a step', (L) => (x) => (x < 0.06 * L ? 0 : 3)],
  ];
  const quiet = (polygon: Vec3[], p: Float32Array): void => {
    const { saved } = lasso(polygon, p);
    expect(saved.brief).not.toContain('uneven point density');
    expect(saved.record.equalAreaBaseOffset).toBeUndefined();
  };

  it.each(SURFACES)('on evenly scattered points over %s, small, large and L-shaped', (_name, of) => {
    for (const L of [3, 16, 40]) for (const d of [1, 4, 20]) for (const s of [1, 2]) {
      if (L * L * d < 9 || L * L * d > 10_000) continue;
      quiet(square(L), scatter(s, L, d, of(L)));
      quiet(ell(L), scatter(s + 10, L, d, of(L)));
    }
  });

  it.each(SURFACES)('on heights rounded to 1 cm, and on scan lines nine times as far apart as their points, over %s', (_name, of) => {
    for (const L of [16, 48]) {
      const z = of(L);
      quiet(square(L), scatter(3, L, 4, z).map((v, i) => (i % 3 === 2 ? Math.round(v * 100) / 100 : v)));
      const lines: number[] = [];
      for (let x = 0.01; x < L; x += 1.5) for (let y = 0.01; y < L; y += 1.5 / 9) lines.push(x, y, z(x, y));
      quiet(square(L), Float32Array.from(lines));
      quiet(ell(L), Float32Array.from(lines));
    }
  });

  it('on flat ground whatever the density, and on a voxel-reduced ramp that was scanned unevenly', () => {
    quiet(square(16), scatter(4, 16, 8, () => 0, 4));
    quiet(square(16), scatter(5, 16, 8, cone(16, 0), 4));
    const src = scatter(6, 16, 60, (x) => x / 8, 2), cells = new Map<string, number[]>();
    for (let i = 0; i < src.length; i += 3) {
      const key = [0, 1, 2].map((k) => Math.floor(src[i + k] / 0.4)).join();
      const c = cells.get(key) ?? [0, 0, 0, 0];
      for (let k = 0; k < 3; k++) c[k] += src[i + k];
      c[3]++;
      cells.set(key, c);
    }
    quiet(square(16), Float32Array.from([...cells.values()].flatMap((c) => [c[0] / c[3], c[1] / c[3], c[2] / c[3]])));
  });

  it('on footprints over a real airborne crop', () => {
    const rows = readFileSync('validation/cross-implementation/pdal-pipeline/fixtures/pc-16-estonia-boreal.csv', 'utf8').trim().split(/\r?\n/).slice(1);
    const p = Float32Array.from(rows.flatMap((l) => l.split(',').slice(0, 3).map(Number)));
    const r = rng(9);
    for (let t = 0; t < 40; t++) {
      const R = t % 2 ? 8 : 15, cx = R + r() * (150 - 2 * R), cy = R + r() * (150 - 2 * R);
      expect(stockpileVolume({ polygon: circle(cx, cy, R), positions: p }).breakdown.equalAreaBaseZ).toBeUndefined();
    }
  });

  it('on a few points, no fill, an explicit base, or points that are not numbers', () => {
    for (let n = 3; n < 40; n++) {
      const r = rng(n), p: number[] = [];
      for (let i = 0; i < n; i++) { const x = r() * 16; p.push(x, r() * 16, x / 8); }
      const got = stockpileVolume({ polygon: square(16), positions: Float32Array.from(p) }).breakdown.equalAreaBaseZ;
      expect(got).toBeUndefined();
    }
    expect(stockpileVolume({ polygon: square(16), positions: scatter(1, 16, 4, () => 5, 2, 0) }).breakdown.equalAreaBaseZ).toBeUndefined();
    expect(stockpileVolume({ polygon: square(16), positions: ramp(2), base: { mode: 'explicit', z: 0 } }).breakdown.equalAreaBaseZ).toBeUndefined();
    const even = ramp(1), dirty = new Float32Array(even.length + 9);
    dirty.set(even);
    dirty.set([Number.NaN, 1, 1, 1, Number.POSITIVE_INFINITY, 1, 1, 1, Number.NaN], even.length);
    const a = stockpileVolume({ polygon: square(16), positions: even }), b = stockpileVolume({ polygon: square(16), positions: dirty });
    expect(b.breakdown.equalAreaBaseZ).toBeUndefined();
    expect(b.volume).toBeCloseTo(a.volume, 9);
  });
});

describe('where the notice is carried', () => {
  const record = (): VolumeRecord => lasso(square(16), ramp(2)).saved.record;
  const ctx: MeasurementExportContext = { toOutput: (p) => [p[0], p[1], p[2] + 400], up: Z, unitToMetres: 1 };
  const cells = (csv: string): Record<string, string> => {
    const [head, line] = csv.split('\n');
    const row = line!.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, ''));
    return Object.fromEntries(head!.split(',').map((k, i) => [k, row[i] ?? '']));
  };

  it('a session keeps the equal-area base, and moving the record keeps the difference', () => {
    const rec = record();
    const s = { upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], annotations: [], measurements: [measurement(rec)] } as unknown as Parameters<typeof serializeSession>[0];
    const json = serializeSession(s);
    const load = (edit: (v: Record<string, unknown>) => void): VolumeRecord => {
      const raw = JSON.parse(json) as { measurements: Array<{ volume: Record<string, unknown> }> };
      edit(raw.measurements[0]!.volume);
      return (parseSession(JSON.stringify(raw)).measurements[0] as { volume: VolumeRecord }).volume;
    };
    expect(rec.equalAreaBaseOffset).toBeLessThan(-0.05);
    expect(load(() => {}).equalAreaBaseOffset).toBe(rec.equalAreaBaseOffset);
    const older = load((v) => { delete v.equalAreaBaseOffset; });
    expect(older.fill).toBe(rec.fill);
    expect(volumeCaveatClauses(older).join()).not.toContain('uneven point density');
    for (const bad of ['0.1', null, Number.MAX_VALUE * 10, { z: 1 }, 1e300, -2e5]) {
      expect(load((v) => { v.equalAreaBaseOffset = bad; }).equalAreaBaseOffset).toBeUndefined();
    }
    const moved = shiftMeasurement(measurement(rec), [10, 20, 30], 'z').volume!;
    expect(moved.referenceZ).toBeCloseTo(rec.referenceZ + 30, 9);
    expect(moved.equalAreaBaseOffset).toBe(rec.equalAreaBaseOffset);
  });

  it('the panel, the copied text, the PDF row and the map sheet state it', async () => {
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
    measure.setContext({ worldUp: Z, origin: [0, 0, 400] });
    measure.setCrsKnown(true);
    measure.setUnitToMetres(1);
    measure.loadMeasurements([measurement(record())]);
    const s = measure.getSummaries()[0]!;
    expect(s.value).toContain(SHORT);
    expect(s.volumeEqualAreaBase).toBe('Equal-area base 400.09 m');
    expect(measurementRowText(s)).toContain(' · Equal-area base 400.09 m');
    expect(buildResultModel(s, { datumResolved: true, layersProven: true, verticalReferenceKnown: true } as never).copyText).toContain('Equal-area base 400.09 m');

    const { MeasurePanel } = await import('../src/ui/MeasurePanel');
    const panel = new MeasurePanel({ onDelete: () => {}, onRename: () => {}, onExport: () => {}, onImport: () => {}, getUnitSystem: () => 'metric' });
    panel.update([s as MeasurementSummary]);
    const lines = (panel.element as unknown as FakeEl).querySelectorAll('.olv-mp-base-level').map((e) => e.textContent);
    expect(lines).toEqual([s.volumeBaseLevel, s.volumeEqualAreaBase]);

    const viewer = { measure, annotate: { getAnnotations: () => [] } } as unknown as Parameters<typeof sheetMeasurements>[0];
    const [row] = sheetMeasurements(viewer, { activeViewerId: 'a', layers: [{ viewerId: 'a', stableId: 'a', name: 'a' }] } as unknown as Parameters<typeof sheetMeasurements>[1]);
    expect(row!.notes).toContain('Equal-area base 400.09 m');
  });

  it.each(['es', 'pt', 'fr', 'de'] as const)('the map sheet has both phrases in %s', (lang) => {
    const missed: string[] = [];
    const w = mapSheetWords({ lang, numberStyle: 'comma' } as never, (m) => missed.push(m));
    expect(w.value(`net 1 m³ fill · ${SHORT}`)).not.toContain('uneven');
    expect(w.translate('Equal-area base 400.09 m')).toMatch(/^(?!Equal).*400,09 m$/);
    expect(w.translate('Equal-area base 0.09 m, local')).toMatch(/^(?!Equal).*0,09 m, lo[ck]al$/);
    expect(missed).toEqual([]);
  });

  it('the CSV and GeoJSON add the base and the percentage after the standing columns, and only when a volume has them', () => {
    const m = measurement(record());
    const csv = measurementsToCsv([m], ctx);
    expect(cells(csv)).toMatchObject({ base_level_m: '400.161', equal_area_base_m: '400.087', equal_area_fill_pct: '9' });
    const plain = measurementsToCsv([measurement(lasso(square(16), ramp(1)).saved.record)], ctx).split('\n')[0]!;
    expect(plain).not.toContain('equal_area');
    expect(csv.split('\n')[0]).toBe(`${plain},equal_area_base_m,equal_area_fill_pct`);
    const source = cells(measurementsToCsv([m], { ...ctx, unitsVerified: false }));
    expect(source.equal_area_base_source).toBe('400.087');
    expect(source.equal_area_base_m).toBeUndefined();
    expect(cells(measurementsToCsv([m], { ...ctx, verticalRefused: true })).equal_area_base_m).toBeFalsy();
    const refused = cells(measurementsToCsv([m], { ...ctx, geographic: true }));
    expect(refused.fill_m3).toBeFalsy();
    expect(refused.equal_area_fill_pct).toBeFalsy();
    const gj = JSON.parse(measurementsToGeoJSON([m], { ...ctx, lonLat: { map: (p) => [p[0] / 1e5, p[1] / 1e5, p[2]], withAltitude: false, altitudeNote: '', datumCaveat: null } })) as { features: Array<{ properties: Record<string, unknown> }> };
    expect(gj.features[0]!.properties).toMatchObject({ equal_area_base_m: 400.087, equal_area_fill_pct: 9 });
  });

  it('the finding a review package and the integrity report carry states it as a caveat', () => {
    const [f] = measurementsToFindings([measurement(record())], Z, 1);
    expect(f!.caveats!.join(' ')).toContain('Uneven point density: an equal-area base changes the fill by about 9%. That base is 0.07 m lower than the lowest-ground base the volume uses.');
    const [even] = measurementsToFindings([measurement(lasso(square(16), ramp(1)).saved.record)], Z, 1);
    expect(even!.caveats!.join(' ')).not.toContain('equal-area');
  });

  it('a withheld volume states no equal-area base', () => {
    const w = withheldVolumeRecord(record(), 'reason');
    expect(w.equalAreaBaseOffset).toBeUndefined();
    const gap = scatter(7, 16, 8, (x) => x / 8, 4).filter((_, i, a) => a[i - (i % 3)] > 9 || a[i - (i % 3)] < 0.4);
    const { saved } = lasso(square(16), gap);
    expect(saved.record.gridAuthority).toBe('withheld');
    expect(saved.record.equalAreaBaseOffset).toBeUndefined();
    expect(`${saved.brief}${saved.suffix}`).not.toContain('equal-area');
  });
});
