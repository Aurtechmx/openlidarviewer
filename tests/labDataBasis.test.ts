/**
 * Flow Pulse and Terrain Access state the same data basis as the terrain run
 * they read: an analysis subsample of a fully loaded scan is 'sampled' in the
 * lab packages, as it is in the terrain report and DEM README.
 */
import { describe, it, expect } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { buildExportProvenance } from '../src/terrain/export/exportProvenance';
import type { AnalysedBasis } from '../src/terrain/export/analysedBasis';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import { labDataBasisOf, labInputCoverageOf, labSourceInterpretation } from '../src/process/flowTerrainCaveat';

function plane(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let x = 0; x <= 20; x++) for (let y = 0; y <= 20; y++) pts.push({ x, y, z: 0.1 * x });
  return pts;
}

// The SL west run: 247,843 of 991,369 points of a fully loaded scan.
const subsample: AnalysedBasis = { analysedPointCount: 247_843, declaredPointCount: 991_369, coverage: 'full', loadStride: null };
const fullRead: AnalysedBasis = { analysedPointCount: 991_369, declaredPointCount: 991_369, coverage: 'full', loadStride: null };
const resident: AnalysedBasis = { analysedPointCount: 300_000, declaredPointCount: 5_000_000, coverage: 'resident-only', loadStride: null };

describe('labDataBasisOf', () => {
  it('calls an analysis subsample of a fully loaded scan sampled', () => {
    expect(labDataBasisOf(subsample, 'full')).toBe('sampled');
  });
  it('keeps full for a full read and the coverage for a streamed set', () => {
    expect(labDataBasisOf(fullRead, 'full')).toBe('full');
    expect(labDataBasisOf(resident, 'resident-only')).toBe('resident-only');
  });
  it('agrees with the terrain export provenance for every basis', () => {
    const result = analyseContours(plane(), { cellSizeM: 2, crs: 'EPSG:32610' });
    for (const b of [subsample, fullRead, resident, null]) {
      const p = buildExportProvenance(result, { verticalUnitToMetres: 1, analysedBasis: b });
      expect(p.sourceInterpretation.dataBasis).toBe(labDataBasisOf(b, result.dtm.coverageMode) ?? 'unknown');
      expect(labSourceInterpretation(b, result.dtm.coverageMode)).toEqual(p.sourceInterpretation);
    }
  });
});

describe('labInputCoverageOf', () => {
  it('states sampled beside the grid on a sampled basis and leaves the grid alone', () => {
    const { dtm } = analyseContours(plane(), { cellSizeM: 2, crs: 'EPSG:32610' });
    expect(dtm.coverageMode).toBe('full');
    expect(labInputCoverageOf(dtm, subsample)).toBe('sampled');
    expect(dtm.coverageMode).toBe('full');
    expect(labInputCoverageOf(dtm, fullRead)).toBeUndefined();
    expect(labInputCoverageOf(dtm, null)).toBeUndefined();
  });
});
