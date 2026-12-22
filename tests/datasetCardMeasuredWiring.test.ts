/**
 * datasetCardMeasuredWiring.test.ts — the Dataset Intelligence card must show
 * MEASURED run values, not header constants, on a static (strided) load:
 * analysed points = the resident sample, coverage never claims "Full dataset"
 * for a display sample, and a finished terrain run feeds ground visibility,
 * metric stability and the engine status.
 */
import { describe, it, expect, vi } from 'vitest';
import type { CrsInfo } from '../src/io/crs';
import { createInspectorCardRefreshers } from '../src/app/inspectorCardRefreshers';
import {
  summariseDataset,
  signalTier,
  coverageLabel,
  type DatasetIntelligenceInput,
} from '../src/terrain/datasetIntelligence';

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
/** A 53.7 M-point file loaded with a display stride — 2.88 M resident. */
const stridedCloud = {
  pointCount: 2_880_000,
  declaredPointCount: 53_670_848,
  metadata: { crs: METRE },
  bounds: () => ({ min: [0, 0, 0] as [number, number, number], max: [100, 100, 10] as [number, number, number] }),
};
const fullCloud = { ...stridedCloud, pointCount: 53_670_848 };

const run = {
  // Measured cells average 81; the interpolated cell (10) must not pull it down.
  dtm: {
    analyzedPointCount: 2_700_000, coverageMode: 'full' as const,
    coverage: new Uint8Array([2, 2, 1]), confidence: new Float32Array([80, 82, 10]),
  },
  quality: { meanCellConfidence: 57, groundPointRatio: 0.42 },
  groundEvidence: { returns: 1000, class2Returns: 420, unclassifiedReturns: 0, occupiedCells: 100, groundCells: 90, cellSize: 1, cellMetres: 1, sampled: true },
  analysedPointCount: 2_700_000,
};

describe('static strided load — header constants are not measurements', () => {
  it('analysed points is the resident sample, source points the declared total', () => {
    const { inspector, last } = makeInspector();
    createInspectorCardRefreshers(inspector).refreshDatasetIntelligenceFromStaticCloud(stridedCloud);
    expect(last().coverageMeta?.sourcePointCount).toBe(53_670_848);
    expect(last().coverageMeta?.analyzedPointCount).toBe(2_880_000);
  });

  it('coverage is a neutral display-sample reading, not "Full dataset"', () => {
    const { inspector, last } = makeInspector();
    createInspectorCardRefreshers(inspector).refreshDatasetIntelligenceFromStaticCloud(stridedCloud);
    const out = summariseDataset(last());
    expect(out?.coverage.bucket).toBe('display-sample');
    expect(out?.coverage.label).toBe('Full extent · display sample');
    expect(signalTier('coverage', 'display-sample')).toBe('neutral');
    expect(coverageLabel('display-sample')).not.toContain('Full dataset');
  });

  it('an unstrided static load still reads full coverage', () => {
    const { inspector, last } = makeInspector();
    createInspectorCardRefreshers(inspector).refreshDatasetIntelligenceFromStaticCloud(fullCloud);
    expect(last().coverageMeta?.coverage).toBe('full');
    expect(last().coverageMeta?.analyzedPointCount).toBe(53_670_848);
  });

  it('the engine reads idle before any run even though coverageMeta is attached', () => {
    const { inspector, last } = makeInspector();
    createInspectorCardRefreshers(inspector).refreshDatasetIntelligenceFromStaticCloud(stridedCloud);
    expect(last().coverageMeta).toBeDefined();
    expect(summariseDataset(last())?.details.engineStatus).toBe('idle');
    expect(summariseDataset(last())?.groundVisibility.label).toBe('—');
    expect(summariseDataset(last())?.confidence.label).toBe('—');
  });
});

describe('a finished terrain run feeds the static card', () => {
  it('noteAnalyzedPointCount folds onto a static summary (not only streaming)', () => {
    const { inspector, last } = makeInspector();
    const cards = createInspectorCardRefreshers(inspector);
    cards.refreshDatasetIntelligenceFromStaticCloud(stridedCloud);
    cards.noteAnalyzedPointCount(2_700_000);
    expect(last().coverageMeta?.analyzedPointCount).toBe(2_700_000);
    cards.noteAnalyzedPointCount(Number.NaN);
    cards.noteAnalyzedPointCount(0);
    expect(last().coverageMeta?.analyzedPointCount).toBe(2_700_000);
  });

  it('noteTerrainRun feeds count, confidence, ground ratio and engine status', () => {
    const { inspector, last } = makeInspector();
    const cards = createInspectorCardRefreshers(inspector);
    cards.refreshDatasetIntelligenceFromStaticCloud(stridedCloud);
    cards.noteTerrainRun(run);
    const out = summariseDataset(last());
    expect(out?.details.analyzedPointCount).toBe(2_700_000);
    expect(out?.details.engineStatus).toBe('active');
    expect(out?.confidence.label).toBe('81/100 on measured cells');
    expect(out?.confidence.band).toBe('green');
    expect(out?.groundVisibility.bucket).toBe('good');
    // A 'full' engine mode does not re-promote a display sample to "Full dataset".
    expect(out?.coverage.bucket).toBe('display-sample');
  });

  it('a drawn-area run says nothing about the whole scan, so the card keeps its reading', () => {
    const { inspector, last } = makeInspector();
    const cards = createInspectorCardRefreshers(inspector);
    cards.refreshDatasetIntelligenceFromStaticCloud(stridedCloud);
    cards.noteTerrainRun({ ...run, drawnArea: true });
    expect(summariseDataset(last())?.details.engineStatus).toBe('idle');
    expect(summariseDataset(last())?.confidence.label).toBe('—');
  });

  it('a non-full engine coverage mode replaces the load-time reading', () => {
    const { inspector, last } = makeInspector();
    const cards = createInspectorCardRefreshers(inspector);
    cards.refreshDatasetIntelligenceFromStaticCloud(fullCloud);
    cards.noteTerrainRun({ ...run, dtm: { ...run.dtm, coverageMode: 'sampled' } });
    expect(summariseDataset(last())?.coverage.bucket).toBe('sampled');
  });

  it('non-finite quality fields leave the rows honest ("—") but the engine active', () => {
    const { inspector, last } = makeInspector();
    const cards = createInspectorCardRefreshers(inspector);
    cards.refreshDatasetIntelligenceFromStaticCloud(stridedCloud);
    cards.noteTerrainRun({ ...run, dtm: { ...run.dtm, confidence: new Float32Array([NaN, NaN, NaN]) }, quality: { meanCellConfidence: Number.NaN, groundPointRatio: Number.NaN }, groundEvidence: undefined });
    const out = summariseDataset(last());
    expect(out?.confidence.label).toBe('—');
    expect(out?.groundVisibility.label).toBe('—');
    expect(out?.details.engineStatus).toBe('active');
  });

  it('the run fold keeps the derived complexity and the streaming path still works', () => {
    const { inspector, last } = makeInspector();
    const cards = createInspectorCardRefreshers(inspector);
    cards.refreshDatasetIntelligenceFromStreamingCloud({
      sourcePointCount: 1000,
      metadata: { header: { min: [0, 0, 0], max: [100, 100, 10] } },
      crs: () => METRE,
    });
    cards.noteTerrainComplexity({ bucket: 'high', label: 'High', detail: 'VRM 0.1' });
    cards.noteTerrainRun({ ...run, dtm: { ...run.dtm, coverageMode: 'resident-only' } });
    expect(last().complexityDerived?.bucket).toBe('high');
    expect(last().coverageMeta?.coverage).toBe('resident-only');
    expect(last().coverageMeta?.analyzedPointCount).toBe(2_700_000);
  });
});

describe('sourceComplete is distinct from coverage "full"', () => {
  it('a streaming scan never reads "Full dataset" after a run whose grid reads full', () => {
    const { inspector, last } = makeInspector();
    const cards = createInspectorCardRefreshers(inspector);
    cards.refreshDatasetIntelligenceFromStreamingCloud({
      sourcePointCount: 1000,
      metadata: { header: { min: [0, 0, 0], max: [100, 100, 10] } },
      crs: () => METRE,
    });
    expect(last().coverageMeta?.sourceComplete).toBe(false);
    cards.noteTerrainRun(run);
    expect(last().coverageMeta?.coverage).toBe('resident-only');
    expect(last().coverageMeta?.sourceComplete).toBe(false);
    expect(summariseDataset(last())?.coverage.label).not.toBe('Full dataset');
  });

  it('a voxel-downsampled static load with no header total is not source-complete', () => {
    const { inspector, last } = makeInspector();
    createInspectorCardRefreshers(inspector).refreshDatasetIntelligenceFromStaticCloud({
      pointCount: 400_000,
      decodedPointCount: 1_200_000,
      metadata: { crs: METRE },
      bounds: stridedCloud.bounds,
    });
    expect(last().coverageMeta?.sourceComplete).toBe(false);
    expect(last().coverageMeta?.coverage).toBe('display-sample');
    expect(last().coverageMeta?.sourcePointCount).toBe(1_200_000);
  });

  it('an unstrided static load is source-complete', () => {
    const { inspector, last } = makeInspector();
    createInspectorCardRefreshers(inspector).refreshDatasetIntelligenceFromStaticCloud(fullCloud);
    expect(last().coverageMeta?.sourceComplete).toBe(true);
    expect(last().coverageMeta?.coverage).toBe('full');
  });
});
