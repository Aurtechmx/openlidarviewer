/** analysisRecords.ts: one valid record of each kind a review package can hold. */
import { compareCheckpoints } from '../../src/validation/checkpointTerrain';
import { CHECKPOINT_METHOD, comparisonIdentity, summaryOf } from '../../src/validation/checkpointExport';
import type { AnalysisRecord } from '../../src/review/analysisRecords';
import type { Basis } from '../../src/process/runRecord';
import { checkpointRow, fixtureGrid, fixtureRows, FIXTURE_ORIGIN } from './checkpointFixture';

export const SHA = (c: string): string => c.repeat(64);
const WHOLE: Basis = { coverage: 'full', scope: 'source', analysed: 900, declared: 1000, area: null };

export function checkpointRecord(sourceId = 's1'): Extract<AnalysisRecord, { kind: 'checkpoint-summary' }> {
  const c = compareCheckpoints(fixtureGrid(), FIXTURE_ORIGIN, fixtureRows(), 0.15, 'unknown');
  const frame = { sourceId, terrainId: `grid-${'e'.repeat(58)}`, crs: 'EPSG:26919', unit: 'm' };
  return {
    id: 'checkpoint-summary-1', kind: 'checkpoint-summary', version: 1, sourceId, basis: WHOLE, method: CHECKPOINT_METHOD,
    parametersSha256: comparisonIdentity(c, frame).parametersSha256, warnings: ['The analysis read 2 scans together.'], payload: summaryOf(c, frame),
  };
}

/**
 * A summary with every figure given: two strata of 25 checkpoints each with a
 * stated uncertainty, one of 3, and a separate figure over measured cells.
 * One checkpoint is 7.77 m off.
 */
export function fullCheckpointRecord(): Extract<AnalysisRecord, { kind: 'checkpoint-summary' }> {
  const cols = 60;
  const coverage = new Uint8Array(cols).fill(2);
  coverage[0] = 1;
  coverage[30] = 1;
  const grid = { z: new Float32Array(cols).fill(99), coverage, cols, rows: 1, cellSizeM: 1, originH1: 0, originH2: 0 };
  const names = [...new Array<string>(25).fill('Meadow'), ...new Array<string>(25).fill('Road'), ...new Array<string>(3).fill('Wood')];
  const rows = names.map((stratum, i) =>
    checkpointRow(`p${i}`, i + 0.5, 99 - (i === 3 ? 7.77 : i * 0.001), { line: i + 2, sigma: 0.0234, stratum }));
  const c = compareCheckpoints(grid, FIXTURE_ORIGIN, rows, 0.15, 'standard-deviation');
  const base = checkpointRecord();
  const frame = { sourceId: base.sourceId, terrainId: base.payload.terrainId, crs: base.payload.crs, unit: 'm' };
  return { ...base, parametersSha256: comparisonIdentity(c, frame).parametersSha256, payload: summaryOf(c, frame) };
}

export function terrainFindingRecord(): Extract<AnalysisRecord, { kind: 'terrain-finding' }> {
  return {
    id: 'terrain-finding-1', kind: 'terrain-finding', version: 1, sourceId: 's1', viewId: 'v1', findingId: 'ann-1', basis: WHOLE,
    method: { id: 'olv.terrain.evidence.attention', version: 2 }, parametersSha256: SHA('1'), warnings: [],
    payload: {
      gridId: `grid-${'e'.repeat(58)}`, componentKey: 1204, focusCell: [12, 9], bounds: [10, 8, 14, 11], reasonCode: 1,
      levelCounts: [4, 6, 2], measured: 3, interpolated: 9, maxResidual: 0.42, zUnit: 'm', sensitivityIncluded: false,
    },
  };
}

export function zoneRecord(): Extract<AnalysisRecord, { kind: 'zone-summary' }> {
  return {
    id: 'zone-summary-1', kind: 'zone-summary', version: 1, sourceId: 's1',
    basis: { coverage: 'full', scope: 'area', analysed: 500, declared: 1000, area: { selectionSha256: SHA('2'), requiredNodes: 4, readNodes: 4, complete: true, pastSource: false } },
    method: { id: 'olv.terrain.zone-summary', version: 1 }, parametersSha256: SHA('3'), warnings: [],
    payload: {
      zoneId: 'zone-1', geometrySha256: SHA('4'), gridId: `grid-${'e'.repeat(58)}`, rule: 'center-included-v1', selected: 10, measured: 5, interpolated: 3, missing: 2,
      validFraction: 0.8, allValid: { count: 8, min: 1, max: 9, mean: 4.5 }, measuredOnly: { count: 5, min: 2, max: 9, mean: 5 },
      coverage: 'full', complete: true, pastSource: false, units: 'm', methodVersion: 1, receiptSha256: SHA('5'),
    },
  };
}
