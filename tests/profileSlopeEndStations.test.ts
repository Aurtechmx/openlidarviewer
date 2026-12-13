/**
 * tests/profileSlopeEndStations.test.ts
 *
 * End stations on a uniform slope read only ground between the line ends.
 *
 * Fixture: the plane z = 0.10 x over 40 x 40 m at 0.25 m spacing, a profile
 * from (4.5, 25) to (34.5, 25), a 1.5 m half-width and 64 stations. Expected
 * values were computed independently in Python (numpy percentile, type 7) on
 * the same grid, keeping only points with chainage in [0, 30]:
 *   first station p25 0.45, last 3.45, gain 3.000 m, endpoint grade 10.00 %,
 *   max station-to-station grade 10.50 %, 13 points in each end station.
 * Feeding the end stations with cap points past the ends (the old rule) gave
 * 0.35, 3.475, gain 3.125 m, endpoint 10.42 %, max grade 26.25 % and 63
 * points in each end station.
 */
import { describe, it, expect } from 'vitest';
import { sampleProfile } from '../src/render/measure/profileSampler';
import { computeProfileSummary } from '../src/render/measure/profileSummary';

function plane(): Float32Array {
  const pts: number[] = [];
  for (let i = 0; i <= 160; i++) {
    for (let j = 0; j <= 160; j++) {
      const x = i * 0.25;
      pts.push(x, j * 0.25, 0.1 * x);
    }
  }
  return new Float32Array(pts);
}

describe('profile end stations on a uniform slope', () => {
  const series = sampleProfile({
    a: [4.5, 25, 0.45], b: [34.5, 25, 3.45], up: [0, 0, 1],
    positions: plane(), samples: 64, bandWidth: 1.5,
  });
  const L = 30;
  const step = L / 63;

  it('uses only points between the line ends', () => {
    expect(series[0].count).toBe(13);
    expect(series[63].count).toBe(13);
    expect(series[1].count).toBe(26);
  });

  it('reads the true height at both ends and the true grade', () => {
    const h0 = series[0].height;
    const hN = series[63].height;
    expect(h0).toBeCloseTo(0.45, 5);
    expect(hN).toBeCloseTo(3.45, 5);
    expect(hN - h0).toBeCloseTo(3.0, 5);
    expect(((hN - h0) / L) * 100).toBeCloseTo(10.0, 4);
    let maxGrade = -Infinity;
    for (let i = 1; i < series.length; i++) {
      maxGrade = Math.max(maxGrade, ((series[i].height - series[i - 1].height) / step) * 100);
    }
    expect(maxGrade).toBeCloseTo(10.5, 3);
  });

  it('gives the Summary the true gain, endpoint grade and extremes', () => {
    // Python on the same grid: gain 3.000 m, endpoint 10.00 %, lowest 0.45 at
    // 0+000, highest 3.45 at 0+030. Max grade 10.50 %: every interior station
    // reads the lower of its two grid columns, so station-to-station grades
    // run 5.25 to 10.50 % on this 0.25 m grid. The old end stations gave
    // 26.25 %, gain 3.125 m and endpoint 10.42 %.
    const s = computeProfileSummary(series);
    expect(s.gainM).toBeCloseTo(3.0, 5);
    expect(s.averageGrade).toBeCloseTo(0.1, 6);
    expect(s.maxGrade).toBeCloseTo(0.105, 5);
    expect(s.lowest?.elevation).toBeCloseTo(0.45, 5);
    expect(s.lowest?.chainage).toBe(0);
    expect(s.highest?.elevation).toBeCloseTo(3.45, 5);
    expect(s.highest?.chainage).toBeCloseTo(30, 9);
  });
});
