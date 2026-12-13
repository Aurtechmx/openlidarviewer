/**
 * Contour exports (Complete ZIP, Terrain report, GeoJSON) build through
 * `buildResultForExport`. The terrain gather reads only visible, unlocked
 * layers, but the held core of the winning run needs no gather, so the exports
 * build from it, as DEM (ZIP) does, when the analysed scan is hidden or locked,
 * instead of failing with "No scan loaded to build contours from."
 */
import { describe, it, expect, vi } from 'vitest';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { clearTerrainCoreCache } from '../src/terrain/contour/terrainCoreCache';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import type { Viewer } from '../src/render/Viewer';
import type { AnalysePanel } from '../src/ui/AnalysePanel';
import type { CrsService } from '../src/geo/CrsService';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';

function hill(): Float32Array {
  const pts: number[] = [];
  for (let x = 0; x < 30; x += 0.5) {
    for (let y = 0; y < 30; y += 0.5) {
      const dx = x - 15; const dy = y - 15;
      pts.push(x, y, 6 * Math.exp(-(dx * dx + dy * dy) / 200));
    }
  }
  return Float32Array.from(pts);
}

function harness() {
  const updates: AnalyseContoursResult[] = [];
  let shown = true;
  const positions = hill();
  const fakeViewer = {
    // What the viewer does: hidden or locked layers are not gathered.
    gatherTerrainPositions: () => (shown ? {
      positions,
      classification: undefined,
      groundIsDerived: false,
      residentOnly: false,
      sampled: false,
      totalPoints: positions.length / 3,
      withheldExcluded: null,
      withheldExcludedCount: 0,
    } : null),
    clouds: () => ['scan-1'],
    getCloud: () => null,
    layerProjectOffset: () => null,
    streamingCloud: null,
  } as unknown as Viewer;
  const fakePanel = {
    isVisible: () => true,
    setBusy: vi.fn(),
    setStatus: vi.fn(),
    update: (r: AnalyseContoursResult) => { updates.push(r); },
    setContourFrame: vi.fn(),
  } as unknown as AnalysePanel;
  const fakeCrs: Pick<CrsService, 'current' | 'context' | 'crsRevision'> = {
    crsRevision: () => 0,
    current: () => null,
    context: () => spatialContextFrom(null),
  };
  const runner = createTerrainAnalysisRunner({
    getViewer: () => fakeViewer,
    getAnalysePanel: () => fakePanel,
    getActiveId: () => 'scan-1',
    crsService: fakeCrs,
  });
  return { runner, updates, hide: () => { shown = false; } };
}

describe('contour export with the analysed scan hidden or locked', () => {
  it('builds from the held core of the run on the panel', async () => {
    clearTerrainCoreCache();
    const { runner, updates, hide } = harness();
    await runner.run();
    expect(updates).toHaveLength(1);
    hide();
    const exported = await runner.buildResultForExport({ intervalM: 1, shapeStyle: 'generalized' });
    expect(exported.dtm).toBe(updates[0].dtm);
    expect(exported.model.features.length).toBeGreaterThan(0);
    expect(exported.generationParams?.contourStyle).toBe('generalized');
    // The report path builds through the same function.
    const report = await runner.buildResultAtInterval(1);
    expect(report.dtm).toBe(updates[0].dtm);
  }, 120_000);

  it('still refuses when no run was committed for the scan', async () => {
    clearTerrainCoreCache();
    const { runner, hide } = harness();
    hide();
    await expect(runner.buildResultForExport({ intervalM: 1, shapeStyle: 'smooth' })).rejects.toThrow('No scan loaded to build contours from.');
  });
});
