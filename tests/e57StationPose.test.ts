/**
 * Which E57 scans become declared acquisition stations.
 *
 * ASTM E2807 §8.4.3.2: a scan with no pose element has its points already in
 * the file's coordinate system. That places the points (identity transform)
 * but gives no scanner position, so the scan gets no station and Observatory
 * builds no rays from its records. A pose written as zero is still a
 * declaration and keeps its station; an offset pose keeps its position.
 *
 * Every case here is a real binary file from the test E57 writer, read by
 * the real loader.
 */
import { describe, it, expect } from 'vitest';
import { loadE57 } from '../src/io/loadE57';
import { observatoryEligibility, runObservatoryOverCloud } from '../src/app/observatoryFromCloud';
import { buildUnstructuredSourceRays } from '../src/observation/rays';
import type { PointCloud } from '../src/model/PointCloud';
import { buildE57, type E57ScanSpec } from './helpers/e57Writer';

type Pose = NonNullable<E57ScanSpec['pose']>;

const ZERO_POSE: Pose = { rotation: [1, 0, 0, 0], translation: [0, 0, 0] };
const OFFSET_POSE: Pose = { rotation: [1, 0, 0, 0], translation: [10, -4, 2] };

/** A small box of points around (5, 5, 5) in the scan's own frame. */
function boxScan(name: string, pose: Pose | undefined, offset: number): E57ScanSpec {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 2; j++) {
      for (let k = 0; k < 2; k++) {
        xs.push(4 + 2 * i + offset);
        ys.push(4 + 2 * j);
        zs.push(4 + 2 * k);
      }
    }
  }
  return {
    name,
    ...(pose ? { pose } : {}),
    fields: [
      { name: 'cartesianX', type: 'float', precision: 'double', values: xs },
      { name: 'cartesianY', type: 'float', precision: 'double', values: ys },
      { name: 'cartesianZ', type: 'float', precision: 'double', values: zs },
    ],
  };
}

function worldPoint(cloud: PointCloud, i: number): [number, number, number] {
  return [
    cloud.positions[i * 3]! + cloud.sourceOrigin[0],
    cloud.positions[i * 3 + 1]! + cloud.sourceOrigin[1],
    cloud.positions[i * 3 + 2]! + cloud.sourceOrigin[2],
  ];
}

function rayCount(cloud: PointCloud): number {
  let total = 0;
  (cloud.acquisitionStations?.stations ?? []).forEach((station, sourceIndex) => {
    const build = buildUnstructuredSourceRays(cloud.positions, station, sourceIndex, cloud.sourceOrigin, { kind: 'none' });
    for (const chunk of build.returnedChunks) total += chunk.originIndex.length;
  });
  return total;
}

const RUN = { voxelEdge: 1, declaredStepBudget: 10_000_000, filename: 'pose.e57', metresPerUnit: 1, buildTag: 'test', planning: false } as const;

describe('E57 scan with no pose', () => {
  it('places the points in file coordinates and declares no station', async () => {
    const cloud = await loadE57(buildE57({ scans: [boxScan('unposed', undefined, 0)] }), 'no-pose.e57');
    expect(cloud.pointCount).toBe(8);
    expect(worldPoint(cloud, 0)).toEqual([4, 4, 4]);
    expect(worldPoint(cloud, 7)).toEqual([6, 6, 6]);
    expect(cloud.acquisitionStations).toBeUndefined();
    expect(rayCount(cloud)).toBe(0);
  });

  it('is not eligible for Observatory, with the no-stations reason', async () => {
    const cloud = await loadE57(buildE57({ scans: [boxScan('unposed', undefined, 0)] }), 'no-pose.e57');
    expect(observatoryEligibility(cloud)).toEqual({ eligible: false, reason: 'no-stations' });
    expect(runObservatoryOverCloud(cloud, RUN)).toEqual({ status: 'ineligible', reason: 'no-stations' });
  });

  it('adds no load warning for a file where no scan has a pose', async () => {
    const cloud = await loadE57(buildE57({ scans: [boxScan('unposed', undefined, 0)] }), 'no-pose.e57');
    expect(cloud.metadata?.loadWarnings ?? []).toEqual([]);
  });
});

describe('E57 scan with an explicit zero pose', () => {
  it('is a DECLARED station at the origin', async () => {
    const cloud = await loadE57(buildE57({ scans: [boxScan('zero', ZERO_POSE, 0)] }), 'zero-pose.e57');
    expect(worldPoint(cloud, 0)).toEqual([4, 4, 4]);
    const stations = cloud.acquisitionStations!.stations;
    expect(stations).toHaveLength(1);
    expect(stations[0]).toMatchObject({ id: 'scan-1', originStatus: 'DECLARED', recordRange: { start: 0, end: 8 } });
    expect(stations[0]!.pose.worldTranslation).toEqual([0, 0, 0]);
    expect(stations[0]!.pose.rotationSource).toBe('source-declared');
    expect(rayCount(cloud)).toBe(8);
    expect(observatoryEligibility(cloud)).toEqual({ eligible: true });
  });
});

describe('E57 scan with an offset pose', () => {
  it('keeps the declared position and places the points by it', async () => {
    const cloud = await loadE57(buildE57({ scans: [boxScan('offset', OFFSET_POSE, 0)] }), 'offset-pose.e57');
    expect(worldPoint(cloud, 0)).toEqual([14, 0, 6]);
    const stations = cloud.acquisitionStations!.stations;
    expect(stations).toHaveLength(1);
    expect(stations[0]).toMatchObject({ originStatus: 'DECLARED', recordRange: { start: 0, end: 8 } });
    expect(stations[0]!.pose.worldTranslation).toEqual([10, -4, 2]);
    expect(rayCount(cloud)).toBe(8);
  });
});

describe('E57 file with one posed and one unposed scan', () => {
  for (const order of ['posed first', 'unposed first'] as const) {
    const scans = (): E57ScanSpec[] =>
      order === 'posed first'
        ? [boxScan('posed', OFFSET_POSE, 0), boxScan('unposed', undefined, 20)]
        : [boxScan('unposed', undefined, 20), boxScan('posed', OFFSET_POSE, 0)];

    it(`${order}: keeps all geometry and declares only the posed station`, async () => {
      const cloud = await loadE57(buildE57({ scans: scans() }), `mixed-${order}.e57`);
      expect(cloud.pointCount).toBe(16);
      const stations = cloud.acquisitionStations!.stations;
      expect(stations).toHaveLength(1);
      const posedRange = order === 'posed first' ? { start: 0, end: 8 } : { start: 8, end: 16 };
      const unposedStart = order === 'posed first' ? 8 : 0;
      expect(stations[0]).toMatchObject({
        id: order === 'posed first' ? 'scan-1' : 'scan-2',
        source: 'e57-scan',
        originStatus: 'DECLARED',
        recordRange: posedRange,
      });
      expect(stations[0]!.pose.worldTranslation).toEqual([10, -4, 2]);
      // The unposed scan's points are kept, in file coordinates.
      expect(worldPoint(cloud, unposedStart)).toEqual([24, 4, 4]);
      expect(worldPoint(cloud, posedRange.start)).toEqual([14, 0, 6]);
      const warnings = cloud.metadata?.loadWarnings ?? [];
      expect(warnings.some((w) => /Scan "unposed" has no pose/.test(w))).toBe(true);
    });

    it(`${order}: the unposed records contribute no rays`, async () => {
      const cloud = await loadE57(buildE57({ scans: scans() }), `mixed-${order}.e57`);
      // Eight rays from the posed scan; none from the eight unposed records.
      expect(rayCount(cloud)).toBe(8);
      const outcome = runObservatoryOverCloud(cloud, RUN);
      expect(outcome.status).toBe('ok');
      if (outcome.status !== 'ok') return;
      expect(outcome.record.stations).toHaveLength(1);
      expect(outcome.record.stations[0]).toMatchObject({ originStatus: 'DECLARED', worldTranslation: [10, -4, 2] });
      expect(outcome.record.stations.some((s) => s.originStatus !== 'DECLARED')).toBe(false);
    });
  }
});
