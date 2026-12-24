/**
 * classEditKeepsResult.test.ts
 *
 * A class edit on a scan the held terrain result did not read leaves that
 * result current, so the runner's teardown keeps everything built on it: its
 * contour layer and the panel's Contours in 3D controls, the core an export
 * reuses, and the Observatory overlay. Only the edited scan's own contour
 * layer goes. An open checkpoint review follows the same rule. Every other caller (a class edit on a scan the result read,
 * every scan closing, a CRS change) still ends all of it.
 *
 * The runs go through the real runner, so the contour layers are the ones a
 * run draws.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { clearTerrainCoreCache } from '../src/terrain/contour/terrainCoreCache';
import { registerCheckpointReviewInvalidator, registerObservatoryOverlayInvalidator } from '../src/lazyChunks';
import type { Viewer } from '../src/render/Viewer';
import type { AnalysePanel } from '../src/ui/AnalysePanel';
import type { CrsService } from '../src/geo/CrsService';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { announceTerrainSurfaces, restateLabRuns } from '../src/app/results/resultSignals';

// The Layers-panel list is DOM; the layers it lists are what this test is about.
vi.mock('../src/ui/DerivedLayersList', () => ({
  createDerivedLayersList: () => ({ element: {} }),
}));

/** A tilted plane: 100.00 m to 100.16 m, so a 0.05 m interval draws lines. */
function plane(slope: number): Float32Array {
  const pts: number[] = [];
  for (let x = 0; x <= 20; x++) for (let y = 0; y <= 20; y++) pts.push(x, y, 100 + slope * x);
  return Float32Array.from(pts);
}

/** scan-2 analysed first, then scan-1: both have a contour layer, and the held result is scan-1's. */
async function analysedTwice() {
  clearTerrainCoreCache();
  let positions = plane(0.008);
  let active = 'scan-2';
  const controls: unknown[] = [];
  const viewer = {
    gatherTerrainPositions: () => ({
      positions, classification: undefined, groundIsDerived: false, residentOnly: false,
      sampled: false, totalPoints: positions.length / 3, sourceUpAxis: 'z' as const,
    }),
    clouds: () => ['scan-1', 'scan-2'],
    getCloud: () => ({ sourceFormat: 'las', sourceOrigin: [0, 0, 0], bounds: () => ({ min: [0, 0, 100], max: [20, 20, 100.16] }) }),
    layerProjectOffset: () => null,
    streamingCloud: null,
    derivedLayerHost: () => ({ add: () => {}, remove: () => {}, requestFrame: () => {} }),
  } as unknown as Viewer;
  const stale = { reason: null as string | null };
  const panel = {
    resultRef: () => ({ scanId: active }), runStaleReason: () => stale.reason,
    isVisible: () => true, setBusy: () => {}, setStatus: () => {}, update: () => {},
    setContourFrame: () => {}, setDerivedLayersList: () => {}, syncContourVisible: () => {},
    setContourLayerControls: (c: unknown) => { controls.push(c); },
  } as unknown as AnalysePanel;
  const runner = createTerrainAnalysisRunner({
    getViewer: () => viewer,
    getAnalysePanel: () => panel,
    getActiveId: () => active,
    crsService: { crsRevision: () => 0, current: () => null, context: () => spatialContextFrom(null) } as unknown as CrsService,
  });
  await runner.run(0.05);
  await vi.waitFor(() => expect(runner.getContourLayers()?.layerFor('scan-2')).toBeDefined(), { timeout: 20_000 });
  active = 'scan-1';
  const shown = controls.length;
  await runner.run(0.05);
  await vi.waitFor(() => expect(controls.length).toBeGreaterThan(shown), { timeout: 20_000 });
  const held = await runner.buildResultAtInterval(0.05);
  // From here a fresh gather reads other points, so an export that matches the
  // held result's lines can only have come from the core the run kept.
  positions = plane(0.004);
  return { runner, controls, stale, heldLines: held.model.features.length };
}

describe('the terrain runner teardown after a class edit', { timeout: 120_000 }, () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let observatoryCleared = 0;
  let reviewsEnded = 0;
  beforeEach(() => {
    reviewsEnded = 0;
    registerCheckpointReviewInvalidator(() => { reviewsEnded += 1; });
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    observatoryCleared = 0;
    registerObservatoryOverlayInvalidator(() => { observatoryCleared += 1; });
  });
  afterEach(() => {
    warnSpy.mockRestore();
    registerObservatoryOverlayInvalidator(null);
    registerCheckpointReviewInvalidator(null);
  });

  it('on a scan the held result did not read keeps its contour layer, controls, core and Observatory overlay', async () => {
    const { runner, controls, heldLines } = await analysedTwice();
    const before = controls.length;
    runner.abortAndClearCache({ keepResult: true, editedScan: 'scan-2' });
    const layers = runner.getContourLayers()!;
    expect(layers.layerFor('scan-1')).toBeDefined();
    // The edited scan's own layer was drawn from its classes before the edit.
    expect(layers.layerFor('scan-2')).toBeUndefined();
    expect(controls.length).toBe(before);
    expect(controls.at(-1)).toBeTruthy();
    expect(observatoryCleared).toBe(0);
    expect(reviewsEnded).toBe(0);
    expect((await runner.buildResultAtInterval(0.05)).model.features.length).toBe(heldLines);
  });

  it('on a scan the held result read ends all of it', async () => {
    const { runner, controls, heldLines } = await analysedTwice();
    runner.abortAndClearCache({ keepResult: false, editedScan: 'scan-1' });
    const layers = runner.getContourLayers()!;
    expect(layers.layerFor('scan-1')).toBeUndefined();
    expect(layers.layerFor('scan-2')).toBeUndefined();
    expect(controls.at(-1)).toBeNull();
    expect(observatoryCleared).toBe(1);
    expect(reviewsEnded).toBe(1);
    expect((await runner.buildResultAtInterval(0.05)).model.features.length).not.toBe(heldLines);
  });

  it('a CRS change ends the contour layers with the lab runs', async () => {
    const { runner, controls } = await analysedTwice();
    runner.endLabRuns();
    expect(reviewsEnded).toBe(1);
    expect(runner.getContourLayers()!.layerFor('scan-1')).toBeUndefined();
    expect(runner.getContourLayers()!.layerFor('scan-2')).toBeUndefined();
    expect(controls.at(-1)).toBeNull();
  });

  it('holds the contour layer of the held result hidden while that result is out of date', async () => {
    const { runner, stale } = await analysedTwice();
    const layers = runner.getContourLayers()!;
    let surfaces = { held: {} as object | null, current: null as object | null };
    surfaces.current = surfaces.held;
    announceTerrainSurfaces(() => surfaces);
    stale.reason = 'The clip box changed since this run.';
    surfaces = { held: surfaces.held, current: null };
    restateLabRuns();
    expect(layers.layerFor('scan-1')!.visible).toBe(false);
    // One contour layer: scan-1's run ended scan-2's, whose lines were no longer drawn.
    expect(layers.layerFor('scan-2')).toBeUndefined();
    stale.reason = null;
    surfaces = { held: surfaces.held, current: surfaces.held };
    restateLabRuns();
    expect(layers.layerFor('scan-1')!.visible).toBe(true);
  });

  it('every scan closing ends all of it', async () => {
    const { runner, controls } = await analysedTwice();
    runner.abortAndClearCache();
    expect(runner.getContourLayers()!.layerFor('scan-1')).toBeUndefined();
    expect(controls.at(-1)).toBeNull();
    expect(observatoryCleared).toBe(1);
    expect(reviewsEnded).toBe(1);
  });
});
