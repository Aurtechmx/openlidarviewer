/**
 * A station stored in spherical coordinates merges with a Cartesian station:
 * each record is converted to Cartesian in its own frame and then placed by
 * the station pose. A station that still cannot be read keeps its declared
 * records in the cloud's declared total, so no product calls the cloud the
 * full file.
 */
import { describe, it, expect } from 'vitest';
import { loadE57 } from '../src/io/loadE57';
import { convertCloud } from '../src/convert/convertCloud';
import { pointBasisOfCloud } from '../src/export/exportProvenanceLines';
import type { PointCloud } from '../src/model/PointCloud';
import { buildE57 } from './helpers/e57Writer';
import type { E57ScanSpec } from './helpers/e57Writer';

/** 90 degrees about +Z: (x, y, z) -> (-y, x, z). */
const YAW_90 = [Math.SQRT1_2, 0, 0, Math.SQRT1_2] as const;

const CART_POSE = { rotation: [1, 0, 0, 0] as const, translation: [100, 200, 10] as const };
const SPH_POSE = { rotation: YAW_90, translation: [150, 250, 12] as const };

/** Four Cartesian records in the first station's frame. */
const CART_LOCAL: [number, number, number][] = [
  [1, 2, 3],
  [4, 5, 6],
  [7, 8, 9],
  [10, 11, 12],
];

/** Twelve spherical records: range, azimuth, elevation. */
const SPH_LOCAL: [number, number, number][] = Array.from({ length: 12 }, (_, i) => [
  5 + i,
  (i * Math.PI) / 6 - Math.PI,
  ((i % 5) - 2) * 0.2,
]);

function sphericalToCartesian([r, az, el]: [number, number, number]): [number, number, number] {
  return [r * Math.cos(el) * Math.cos(az), r * Math.cos(el) * Math.sin(az), r * Math.sin(el)];
}

/** World coordinates every reader should recover. */
function expectedWorld(): [number, number, number][] {
  const cart = CART_LOCAL.map(([x, y, z]) => [x + 100, y + 200, z + 10] as [number, number, number]);
  const sph = SPH_LOCAL.map(sphericalToCartesian).map(([x, y, z]) => [-y + 150, x + 250, z + 12] as [number, number, number]);
  return [...cart, ...sph];
}

const cartesianStation = (): E57ScanSpec => ({
  name: 'station-cartesian',
  pose: CART_POSE,
  fields: [
    { name: 'cartesianX', type: 'float', values: CART_LOCAL.map((p) => p[0]) },
    { name: 'cartesianY', type: 'float', values: CART_LOCAL.map((p) => p[1]) },
    { name: 'cartesianZ', type: 'float', values: CART_LOCAL.map((p) => p[2]) },
  ],
});

const sphericalStation = (): E57ScanSpec => ({
  name: 'station-spherical',
  pose: SPH_POSE,
  fields: [
    { name: 'sphericalRange', type: 'float', values: SPH_LOCAL.map((p) => p[0]) },
    { name: 'sphericalAzimuth', type: 'float', values: SPH_LOCAL.map((p) => p[1]) },
    { name: 'sphericalElevation', type: 'float', values: SPH_LOCAL.map((p) => p[2]) },
  ],
});

/** The spherical station's records, already converted, as a Cartesian station. */
const sphericalAsCartesian = (): E57ScanSpec => {
  const xyz = SPH_LOCAL.map(sphericalToCartesian);
  return {
    name: 'station-spherical',
    pose: SPH_POSE,
    fields: [
      { name: 'cartesianX', type: 'float', values: xyz.map((p) => p[0]) },
      { name: 'cartesianY', type: 'float', values: xyz.map((p) => p[1]) },
      { name: 'cartesianZ', type: 'float', values: xyz.map((p) => p[2]) },
    ],
  };
};

function world(c: PointCloud): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < c.pointCount; i++) {
    out.push([0, 1, 2].map((a) => c.positions[i * 3 + a]! + c.origin[a]!));
  }
  return out;
}

function sorted(rows: number[][]): number[][] {
  return [...rows].sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!);
}

function expectSameWorld(c: PointCloud, expected: number[][]): void {
  const got = sorted(world(c));
  const want = sorted(expected);
  expect(got).toHaveLength(want.length);
  // Positions are stored as Float32 offsets from the origin.
  got.forEach((row, i) => row.forEach((v, a) => expect(Math.abs(v - want[i]![a]!)).toBeLessThan(1e-4)));
}

const latin1 = (bytes: Uint8Array): string => new TextDecoder('latin1').decode(bytes);

describe('E57 spherical station', () => {
  for (const order of ['cartesian first', 'spherical first'] as const) {
    it(`${order}: loads all 16 positions at their posed places`, async () => {
      const scans = order === 'cartesian first' ? [cartesianStation(), sphericalStation()] : [sphericalStation(), cartesianStation()];
      const cloud = await loadE57(buildE57({ scans }), `mixed-${order}.e57`);
      expect(cloud.pointCount).toBe(16);
      expect(cloud.declaredPointCount).toBe(16);
      expect(cloud.decodedPointCount).toBe(16);
      expectSameWorld(cloud, expectedWorld());
      expect(cloud.metadata?.loadWarnings ?? []).toEqual([]);
      expect(cloud.acquisitionStations?.stations).toHaveLength(2);
      expect(pointBasisOfCloud(cloud, null)).toBe('Point basis: full file (16 points)');
    });
  }

  it('all-Cartesian control: 16 of 16 at the same places', async () => {
    const cloud = await loadE57(buildE57({ scans: [cartesianStation(), sphericalAsCartesian()] }), 'cartesian.e57');
    expect(cloud.declaredPointCount).toBe(16);
    expect(cloud.decodedPointCount).toBe(16);
    expectSameWorld(cloud, expectedWorld());
  });

  it('a spherical-only file loads', async () => {
    const cloud = await loadE57(buildE57({ scans: [sphericalStation()] }), 'spherical.e57');
    expect(cloud.pointCount).toBe(12);
    expectSameWorld(cloud, expectedWorld().slice(4));
  });

  it('drops records the file flags in sphericalInvalidState', async () => {
    const station = sphericalStation();
    const flagged: E57ScanSpec = {
      ...station,
      fields: [
        ...station.fields,
        { name: 'sphericalInvalidState', type: 'integer', minimum: 0, maximum: 2, values: SPH_LOCAL.map((_, i) => (i < 2 ? 2 : 0)) },
      ],
    };
    const cloud = await loadE57(buildE57({ scans: [flagged] }), 'flagged.e57');
    expect(cloud.pointCount).toBe(10);
    expectSameWorld(cloud, expectedWorld().slice(6));
  });
});

describe('E57 station that cannot be read', () => {
  /** A station that declares a range but no direction: nothing places its records. */
  const rangeOnly = (): E57ScanSpec => ({
    name: 'station-range-only',
    fields: [{ name: 'sphericalRange', type: 'float', values: SPH_LOCAL.map((p) => p[0]) }],
  });

  for (const order of ['readable first', 'unreadable first'] as const) {
    it(`${order}: declares 16, decodes 4, and names the omitted station`, async () => {
      const scans = order === 'readable first' ? [cartesianStation(), rangeOnly()] : [rangeOnly(), cartesianStation()];
      const cloud = await loadE57(buildE57({ scans }), 'partial.e57');
      expect(cloud.pointCount).toBe(4);
      expect(cloud.declaredPointCount).toBe(16);
      expect(cloud.decodedPointCount).toBe(4);
      const warnings = cloud.metadata?.loadWarnings ?? [];
      expect(warnings.some((w) => /"station-range-only"/.test(w) && /skipped 12 point record/.test(w))).toBe(true);

      const basis = pointBasisOfCloud(cloud, null);
      expect(basis).not.toMatch(/full file/);
      expect(basis).toMatch(/4 of 16/);
      for (const format of ['xyz', 'las'] as const) {
        const { file, report } = convertCloud(cloud, { format });
        expect(report.ok).toBe(true);
        const text = latin1(file!.bytes as Uint8Array);
        expect(text).not.toMatch(/full file/);
        expect(text).toMatch(/4 of 16/);
      }
    });
  }
});
