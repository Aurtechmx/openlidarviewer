/**
 * VOL-POINT-SAMPLE and VOL-STOCKPILE against GEOS and numpy, under
 * PROTO-VOL-CELL-PRISM-GEOS.
 *
 * The OLV figures are the ones the app writes: samplePolygonVolume for the
 * polygon tool, computeLassoVolume and lassoStockpileResult for the lasso, both
 * then through the CSV export with its unit factors and up axis. The reference
 * starts from the raw coordinates.
 *
 * The comparison is skipped while the reference file is absent. The fixture
 * checks and the planted faults run without it and compare nothing with the
 * reference.
 *
 * OLV_VOL_PRISM_DIR points the test at another fixture directory.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { samplePolygonVolume } from '../src/render/measure/polygonVolumeSample';
import { computeLassoVolume } from '../src/render/measure/lassoVolumeCompute';
import { deriveVolumeRecord } from '../src/render/measure/measureDerivations';
import { lassoStockpileResult } from '../src/render/measure/stockpilePresenter';
import { stockpileAreaGrid } from '../src/render/measure/stockpileAreaGrid';
import { CUT_FILL_VOLUME_METHOD } from '../src/render/measure/volume';
import { measurementsToCsv } from '../src/export/measurementExport';
import { PointCloud } from '../src/model/PointCloud';
import type { Measurement, Vec3, VolumeRecord } from '../src/render/measure/types';
import { IDENTITY_LONLAT } from './helpers/geoJsonLonLat';

const ID = 'PROTO-VOL-CELL-PRISM-GEOS';
const DIR = process.env.OLV_VOL_PRISM_DIR ?? resolve(__dirname, '../validation/cross-implementation/volume-cell-prism');
const text = (name: string): string => readFileSync(resolve(DIR, `${ID}-${name}`), 'utf8');

interface Case {
  id: string; upAxis: 'y' | 'z'; origin: Vec3; base: number; polygon: Vec3[]; points: number; cells: number;
  horizontalUnitToMetres: number; verticalUnitToMetres: number;
}
interface Volumes { fillM3: number; cutM3: number; netM3: number }
const KEYS = ['fillM3', 'cutM3', 'netM3'] as const;
interface Reference {
  frozenCommit: string | null; gdalVersion: string; inputs: Record<string, string>;
  cases: (Record<'chosenBase' | 'percentileBase', Volumes & { baseNative: number }> & { case: string; points: number; cells: number })[];
}

const protocol = JSON.parse(readFileSync(resolve(__dirname, `../validation/protocols/${ID}.protocol.json`), 'utf8'));
const metricsOf = (claimId: string) => protocol.claims.find((c: { claimId: string }) => c.claimId === claimId).metrics as {
  toleranceAbs: number; minimumComparableCells: number;
};
const cases = (JSON.parse(text('cases.json')) as { cases: Case[] }).cases;
const rows = text('points.csv').trim().split('\n').slice(1).map((l) => l.split(','));

/** The case as the viewer holds it: float32 positions about the origin. */
function scene(c: Case) {
  const up: Vec3 = c.upAxis === 'y' ? [0, 1, 0] : [0, 0, 1];
  const local = (p: readonly (string | number)[]): Vec3 => [+p[0] - c.origin[0], +p[1] - c.origin[1], +p[2] - c.origin[2]];
  const positions = Float32Array.from(rows.filter((r) => r[0] === c.id).flatMap((r) => local(r.slice(1))));
  return { up, positions, polygon: c.polygon.map(local), base: c.base - c.origin[c.upAxis === 'y' ? 1 : 2] };
}

/** fill, cut and net in m³, read back from the CSV export. */
function exported(c: Case, volume: VolumeRecord, unitToMetres = c.horizontalUnitToMetres, verticalUnitToMetres = c.verticalUnitToMetres): Volumes {
  const { up, polygon } = scene(c);
  const [head, row] = measurementsToCsv([{ id: c.id, kind: 'volume', name: c.id, points: polygon, closed: true, volume } as Measurement], {
    toOutput: (p: readonly number[]) => [p[0], p[1], p[2]], lonLat: IDENTITY_LONLAT, up, unitToMetres, verticalUnitToMetres,
    crsName: 'EPSG:26913', geographic: false, unitsVerified: true,
  } as never).split('\n');
  const cells = row.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((s) => s.replace(/,$/, ''));
  const at = (k: string): number => {
    const v = cells[head.split(',').indexOf(k)];
    if (v === undefined || v === '') throw new Error(`${c.id}: the export has no ${k}`);
    return Number(v);
  };
  return { fillM3: at('fill_m3'), cutM3: at('cut_m3'), netM3: at('net_m3') };
}

function polygonRecord(c: Case, { polygon, raise = 0 }: { polygon?: Vec3[]; raise?: number } = {}): VolumeRecord {
  const s = scene(c);
  return samplePolygonVolume([{ pos: s.positions }], s.positions.length, polygon ?? s.polygon, s.base + raise, s.up);
}

function lassoRecord(c: Case): VolumeRecord {
  const s = scene(c);
  const yUp = c.upAxis === 'y';
  const cloud = new PointCloud({ positions: s.positions, origin: [0, 0, 0], sourceFormat: 'las', name: 'case.las' });
  const walk = computeLassoVolume({
    host: {
      // The view looks straight down, so the drawn shape is the footprint.
      project: (x, y, z) => ({ x, y: yUp ? -z : y }),
      unprojectToHeight: (x, y, h) => (yUp ? [x, h, -y] : [x, y, h]),
      integrable: [[c.id, { cloud }]], streamingParts: [], wasReduced: () => false, visibilityFor: () => null, worldUp: s.up,
    },
    lasso: s.polygon.map((p) => ({ x: p[0], y: yUp ? -p[2] : p[1] })),
    referencePercentile: 0.05,
  })!;
  const L = c.horizontalUnitToMetres;
  return lassoStockpileResult(deriveVolumeRecord(walk.result, walk.referenceZ, CUT_FILL_VOLUME_METHOD), {
    polygon: walk.polygon3D as Vec3[], positions: walk.selectedPositions, lin: L,
    options: { up: s.up, vert: c.verticalUnitToMetres, densityUnitKnown: true }, withheld: walk.withheld,
  }, L * L * c.verticalUnitToMetres).record;
}

/** The product's grid over the case, cell by cell, and the heights it read. */
function gridOf(c: Case) {
  const s = scene(c);
  const yUp = c.upAxis === 'y';
  const flat = (p: ArrayLike<number>, i = 0) => ({ x: p[i], y: yUp ? -p[i + 2] : p[i + 1], z: yUp ? p[i + 1] : p[i + 2] });
  const polygon = s.polygon.map((p) => flat(p));
  const points = Array.from({ length: s.positions.length / 3 }, (_, i) => flat(s.positions, 3 * i)).filter((q) => {
    let hit = false;
    polygon.forEach((a, i) => {
      const b = polygon[(i + polygon.length - 1) % polygon.length];
      if ((a.y > q.y) !== (b.y > q.y) && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
    });
    return hit;
  });
  return { base: s.base, points, grid: stockpileAreaGrid({ polygon, points, base: { kind: 'constant', zM: s.base }, interpolateGaps: true }) };
}

describe('PROTO-VOL-CELL-PRISM-GEOS fixture', () => {
  it.each(cases.map((c) => [c.id, c] as const))('%s: every cell is covered and the curvature term is zero', (_id, c) => {
    const { grid } = gridOf(c);
    expect(grid.excludedFraction).toBe(0);
    expect(grid.interpolatedFraction).toBe(0);
    expect(grid.cells.filter((k) => k.areaSrc > 0).length).toBe(c.cells);
    const moved = grid.cells.reduce((sum, k) => sum + Math.abs(k.curvatureZ) * k.areaSrc, 0);
    expect(moved * c.horizontalUnitToMetres ** 2 * c.verticalUnitToMetres).toBeLessThan(1e-3);
  });

  it('both paths write a figure for every case, from the points the fixture means', () => {
    for (const c of cases) {
      const polygon = polygonRecord(c), lasso = lassoRecord(c);
      expect(polygon.pointsInPolygon, c.id).toBe(c.points);
      expect(lasso.pointsInPolygon, c.id).toBe(c.points);
      for (const r of [polygon, lasso]) expect(Object.values(exported(c, r)).every(Number.isFinite), c.id).toBe(true);
    }
  });
});

describe('planted faults leave the tolerance', () => {
  // A fault that moves a figure by more than twice the tolerance cannot sit
  // within the tolerance of a reference that the right figure agrees with.
  // The faults go through the polygon record. The lasso record shares its grid
  // and its export and is not faulted here.
  const limit = 2 * metricsOf('VOL-POINT-SAMPLE').toleranceAbs;
  const moved = (fault: (c: Case) => Volumes, of = cases): string[] => of.filter((c) => {
    const right = exported(c, polygonRecord(c)), wrong = fault(c);
    return KEYS.some((k) => Math.abs(right[k] - wrong[k]) > limit);
  }).map((c) => c.id);
  /** The record with fill and cut summed anew over `terms` of [area, height above base]. */
  const resummed = (c: Case, terms: [number, number][]): Volumes => {
    const sum = (sign: number) => terms.reduce((v, [a, h]) => v + a * Math.max(0, sign * h), 0);
    return exported(c, { ...polygonRecord(c), fill: sum(1), cut: sum(-1), net: sum(1) - sum(-1) });
  };

  it('each point given an equal share of the footprint', () => {
    expect(moved((c) => {
      const { base, points } = gridOf(c), share = polygonRecord(c).footprintArea! / points.length;
      return resummed(c, points.map((p) => [share, p.z - base]));
    })).not.toEqual([]);
  });
  it('cells counted at full area where the footprint cuts them', () => {
    expect(moved((c) => {
      const { base, grid } = gridOf(c);
      return resummed(c, grid.cells.filter((k) => k.areaSrc > 0).map((k) => [grid.cellSizeM ** 2, k.surfaceZ - base]));
    })).toEqual(cases.map((c) => c.id));
  });
  it('the linear factor cubed on a mixed-unit scan', () => {
    const mixed = cases.filter((c) => c.horizontalUnitToMetres !== c.verticalUnitToMetres);
    expect(moved((c) => exported(c, polygonRecord(c), c.horizontalUnitToMetres, c.horizontalUnitToMetres), mixed)).toEqual(['V-CONCAVE-USFT']);
  });
  it('the plan mirrored on a Y-up scan', () => {
    const yUp = cases.filter((c) => c.upAxis === 'y');
    expect(moved((c) => exported(c, polygonRecord(c, { polygon: scene(c).polygon.map(([x, y, z]) => [x, y, -z] as Vec3) })), yUp)).toEqual(['V-YUP-FT']);
  });
  it('the base taken 0.1 mm too high', () => {
    expect(moved((c) => exported(c, polygonRecord(c, { raise: 1e-4 })))).not.toEqual([]);
  });
});

const present = existsSync(resolve(DIR, `${ID}-reference.json`));

describe.skipIf(!present)(`volumes against GEOS and numpy${present ? '' : ' (skipped: no reference file, the reference script has not been run)'}`, () => {
  const ref = present ? (JSON.parse(text('reference.json')) as Reference) : null;
  const refOf = (c: Case) => ref!.cases.find((r) => r.case === c.id)!;
  const misses = (id: string, got: Volumes, want: Volumes, tolerance: number): string[] =>
    KEYS.filter((k) => !(Math.abs(got[k] - want[k]) <= tolerance)).map((k) => `${id} ${k}: ${got[k]} against ${want[k]}`);

  it('the reference was computed from the committed fixture', () => {
    for (const [name, digest] of Object.entries(ref!.inputs)) {
      expect(createHash('sha256').update(readFileSync(resolve(DIR, name))).digest('hex'), name).toBe(digest);
    }
    if (!process.env.OLV_VOL_PRISM_DIR) expect(ref!.frozenCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(protocol.referenceVersion).toContain(ref!.gdalVersion);
    for (const c of cases) expect([refOf(c).points, refOf(c).cells], c.id).toEqual([c.points, c.cells]);
  });

  it.each([
    ['VOL-POINT-SAMPLE', 'chosenBase', (c: Case) => polygonRecord(c)],
    ['VOL-STOCKPILE', 'percentileBase', (c: Case) => lassoRecord(c)],
  ] as const)('%s: fill, cut and net agree within the frozen tolerance', (claimId, key, record) => {
    const { toleranceAbs, minimumComparableCells } = metricsOf(claimId);
    if (!process.env.OLV_VOL_PRISM_DIR) expect(cases.length * KEYS.length).toBeGreaterThanOrEqual(minimumComparableCells);
    expect(cases.flatMap((c) => misses(c.id, exported(c, record(c)), refOf(c)[key], toleranceAbs))).toEqual([]);
  });
});
