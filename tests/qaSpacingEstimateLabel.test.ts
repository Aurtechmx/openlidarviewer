/**
 * The Quality checks point spacing is an estimate from a sample, and its text
 * says so and names the method. On a regular 0.25 m grid (161 x 161 points,
 * z = 100 + 0.1x) every point's nearest neighbour is 0.25 m away, but the
 * estimate reads 0.20 m. Figures computed independently with python3 and
 * scipy cKDTree: true 3D and 2D median nearest-neighbour distance 0.2500 m;
 * the app's probe (stride 12, 2,161 points) has a median of 0.708872 m, and
 * 0.708872 x sqrt(2161 / 25921) = 0.204677 m.
 */
import { describe, it, expect } from 'vitest';
import { signalsFromLive, type LiveScanAccessors } from '../src/app/processStudioMount';
import { deriveScanFacts } from '../src/process/scanFacts';
import { runQaChecks } from '../src/qa/qaChecks';
import type { CrsInfo } from '../src/io/crs';

const metreCrs = {
  source: 'epsg', name: 'NAD83(2011) / UTM zone 13N', epsg: 6342, linearUnit: 'metre', linearUnitToMetres: 1,
  isGeographic: false, verticalEpsg: 5703, verticalDatum: 'NAVD88', verticalUnitToMetres: 1,
} as CrsInfo;

function tiltGrid(): Float32Array {
  const n = 161;
  const out = new Float32Array(n * n * 3);
  let k = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x = i * 0.25;
      out[k++] = x;
      out[k++] = j * 0.25;
      out[k++] = 100 + 0.1 * x;
    }
  }
  return out;
}

const scan: LiveScanAccessors = {
  hasStreamingSource: () => false,
  getStreamingPointCount: () => null,
  getActivePointCount: () => 161 * 161,
  getResolvedCrs: () => metreCrs,
  getPresentClassCodes: () => [],
  getClassificationDerived: () => false,
  getActiveCloudData: () => ({ positions: tiltGrid() }),
};

describe('Quality checks point spacing on a regular 0.25 m grid', () => {
  it('reads 0.20 m from the probe, below the true 0.25 m median nearest-neighbour distance', () => {
    const sig = signalsFromLive(scan)!;
    expect(sig.medianSpacing).toBeCloseTo(0.204677, 5);
  });

  it('is labelled as an estimate from a sample, with its method, not as the median nearest-neighbour distance', () => {
    const quality = runQaChecks(deriveScanFacts(signalsFromLive(scan)!)).find((c) => c.id === 'CLOUD_QUALITY')!;
    expect(quality.status).toBe('pass');
    expect(quality.reason).not.toMatch(/^Median nearest-neighbour point spacing/);
    expect(quality.reason).toBe(
      'Point spacing estimate ~0.20 m: the median nearest-neighbour distance in a sample of the points, '
      + 'scaled to the full point count. It assumes randomly scattered points on one surface, so it can read low on gridded or layered scans.',
    );
  });
});
