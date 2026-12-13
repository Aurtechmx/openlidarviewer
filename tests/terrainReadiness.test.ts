/**
 * terrainReadiness.test.ts — readiness indicators over real pipeline output.
 */

import { describe, it, expect } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { computeTerrainReadiness, splitCellConfidence, type ReadinessRating } from '../src/terrain/contour/terrainReadiness';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';

const RATINGS: ReadinessRating[] = ['excellent', 'strong', 'good', 'moderate', 'weak', 'unavailable'];

/** Dense ground on a gentle tilted plane: z = 0.1*x over a 40x40 m patch. */
function densePlane(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let x = 0; x <= 40; x += 1) {
    for (let y = 0; y <= 40; y += 1) {
      pts.push({ x, y, z: 0.1 * x });
    }
  }
  return pts;
}

describe('computeTerrainReadiness', () => {
  it('rates a dense, well-sampled plane as ready with valid indicators', () => {
    const result = analyseContours(densePlane(), { cellSizeM: 2, crs: 'EPSG:32610' });
    const r = computeTerrainReadiness(result);

    for (const ind of [r.groundConfidence, r.dtmQuality, r.contourReadiness]) {
      expect(RATINGS).toContain(ind.rating);
      expect(ind.value.length).toBeGreaterThan(0);
      expect(ind.detail.length).toBeGreaterThan(0);
    }
    // A fully-sampled patch should be dominated by MEASURED cells.
    expect(r.dtmQuality.value).toMatch(/measured/);
    expect(r.dtmQuality.rating).not.toBe('weak');
    // Measured and interpolated cells are reported apart, never pooled.
    // The figures are mean scores, not shares: no percent sign, so they
    // cannot be read against the Measured coverage card's share.
    expect(r.groundConfidence.value).toMatch(/^\d+\/100$/);
    expect(r.groundConfidence.value).not.toMatch(/%/);
    expect(r.groundConfidence.detail).toMatch(/mean score: measured cells \d+\/100 · interpolated cells (\d+\/100|none)/);
    expect(r.groundConfidence.detail).not.toMatch(/%/);
    // The coverage share names its base: the whole grid, not the surveyed area.
    if (r.contoursRecommended) expect(r.contourReadiness.detail).toMatch(/^Coverage \d+% of grid · /);
  });

  it('names the selected area as the coverage base on a drawn-area run', () => {
    const base = analyseContours(densePlane(), { cellSizeM: 2, crs: 'EPSG:32610' });
    expect(base.gate.recommendedM).not.toBeNull();
    const n = base.dtm.coverage.length;
    // Select the first half of the grid and mark half of the selection as gap.
    const selection = new Uint8Array(n);
    const coverage = new Uint8Array(base.dtm.coverage);
    const half = Math.floor(n / 2);
    for (let i = 0; i < half; i++) selection[i] = 1;
    for (let i = 0; i < n; i++) if (i >= Math.floor(half / 2)) coverage[i] = 0;
    const result = { ...base, dtm: { ...base.dtm, coverage, selection } };
    const r = computeTerrainReadiness(result);
    // Covered share of the SELECTED cells, labelled as such (not "of grid").
    const covered = Math.floor(half / 2);
    const expected = Math.round((covered / half) * 100);
    expect(r.contourReadiness.detail).toMatch(new RegExp(`^Coverage ${expected}% of the selected area · `));
    expect(r.contourReadiness.detail).not.toMatch(/of grid/);
  });

  it('reports unavailable contour readiness when no points are given', () => {
    const result = analyseContours([], { cellSizeM: 2, crs: 'EPSG:32610' });
    const r = computeTerrainReadiness(result);
    expect(r.contoursRecommended).toBe(false);
    expect(r.contourReadiness.rating).toBe('unavailable');
    expect(r.contourReadiness.value).toBe('Not ready');
  });

  it('tempers ground confidence when the surface is mostly interpolated', () => {
    // A handful of scattered points → lots of interpolation/gap, so even
    // if measured cells look confident the overall ground rating should
    // not be "excellent".
    const sparse: TerrainPoint[] = [
      { x: 0, y: 0, z: 0 },
      { x: 30, y: 0, z: 3 },
      { x: 0, y: 30, z: 0 },
      { x: 30, y: 30, z: 3 },
    ];
    const result = analyseContours(sparse, { cellSizeM: 2, crs: 'EPSG:32610' });
    const r = computeTerrainReadiness(result);
    expect(r.groundConfidence.rating).not.toBe('excellent');
  });
});

describe('splitCellConfidence', () => {
  it('averages measured and interpolated cells apart', () => {
    const coverage = new Uint8Array([2, 2, 1, 1, 0]);
    const confidence = new Float32Array([90, 70, 20, 40, 0]);
    expect(splitCellConfidence(coverage, confidence)).toEqual({ measured: 80, interpolated: 30 });
  });
  it('is NaN for a half with no cells', () => {
    const s = splitCellConfidence(new Uint8Array([2]), new Float32Array([50]));
    expect(s.measured).toBe(50);
    expect(s.interpolated).toBeNaN();
  });
});
