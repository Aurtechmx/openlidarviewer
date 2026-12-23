/**
 * datasetCardRunFreshness.test.ts — the Dataset Intelligence card follows the
 * terrain result's freshness, and its "Analysed points" row states the same
 * count as the terrain report's analysed basis.
 */
import { describe, it, expect, vi } from 'vitest';
import type { CrsInfo } from '../src/io/crs';
import { createInspectorCardRefreshers } from '../src/app/inspectorCardRefreshers';
import { summariseDataset, type DatasetIntelligenceInput } from '../src/terrain/datasetIntelligence';

function makeInspector() {
  const calls: DatasetIntelligenceInput[] = [];
  const inspector = {
    setDatasetIntelligence: (s: DatasetIntelligenceInput) => calls.push(s),
    clearDatasetIntelligence: vi.fn(),
    setProvenance: vi.fn(),
  } as never;
  return { inspector, last: () => calls[calls.length - 1] };
}

const METRE: CrsInfo = { source: 'wkt', name: 'Site grid', isGeographic: false, linearUnit: 'metre', linearUnitToMetres: 1 };
const cloud = {
  pointCount: 190_000,
  metadata: { crs: METRE },
  bounds: () => ({ min: [0, 0, 0] as [number, number, number], max: [100, 100, 10] as [number, number, number] }),
};
const run = {
  // The DTM's own count is the ground returns it rasterised.
  dtm: {
    analyzedPointCount: 160_000, coverageMode: 'full' as const,
    coverage: new Uint8Array([2, 2]), confidence: new Float32Array([68, 68]),
  },
  quality: { meanCellConfidence: 68, groundPointRatio: 0.84 },
  groundEvidence: { returns: 190_000, class2Returns: 160_000, unclassifiedReturns: 0, occupiedCells: 100, groundCells: 99, cellSize: 1, cellMetres: 1, sampled: false },
  analysedPointCount: 190_000,
};

describe('a terrain result that went out of date', () => {
  it('drops the run figures from the card once the result is stale', () => {
    let stale = false;
    const { inspector, last } = makeInspector();
    const cards = createInspectorCardRefreshers(inspector, undefined, () => stale);
    cards.refreshDatasetIntelligenceFromStaticCloud(cloud);
    cards.noteTerrainRun(run);
    expect(summariseDataset(last())?.groundVisibility.bucket).not.toBe('unknown');
    stale = true;
    cards.refreshTerrainFreshness();
    const out = summariseDataset(last());
    expect(out?.groundVisibility.label).toBe('—');
    expect(out?.groundVisibility.detail ?? '').not.toContain('Class 2');
    expect(out?.confidence.label).toBe('—');
    expect(out?.details.engineStatus).toBe('idle');
    expect(out?.details.analyzedPointCount).toBe(190_000);
  });

  it('shows the run figures again when the result is current', () => {
    let stale = true;
    const { inspector, last } = makeInspector();
    const cards = createInspectorCardRefreshers(inspector, undefined, () => stale);
    cards.refreshDatasetIntelligenceFromStaticCloud(cloud);
    stale = false;
    cards.noteTerrainRun(run);
    stale = true;
    cards.refreshTerrainFreshness();
    stale = false;
    cards.refreshTerrainFreshness();
    expect(summariseDataset(last())?.confidence.label).toBe('68/100 on measured cells');
  });
});

describe('Analysed points on the card', () => {
  it('is the analysed-basis count, not the ground returns the DTM rasterised', () => {
    const { inspector, last } = makeInspector();
    const cards = createInspectorCardRefreshers(inspector);
    cards.refreshDatasetIntelligenceFromStaticCloud({ ...cloud, pointCount: 300_000 });
    cards.noteTerrainRun({ ...run, analysedPointCount: 267_093, dtm: { ...run.dtm, analyzedPointCount: 114_112 } });
    expect(summariseDataset(last())?.details.analyzedPointCount).toBe(267_093);
  });
});
