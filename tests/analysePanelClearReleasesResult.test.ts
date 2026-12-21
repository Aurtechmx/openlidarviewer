/**
 * analysePanelClearReleasesResult.test.ts
 *
 * Closing a scan clears the Analyse panel with `update(null)`. The panel
 * outlives the scan, so anything it keeps from the cleared result keeps that
 * scan's DTM, contours and surface grids in memory until the next run. The map
 * tiles were the holder: their row stayed filled behind the hidden results
 * region and the tile builder kept the result it last drew.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';

beforeAll(() => {
  installAnalysePanelDom({ ns: true });
});

function hillScene(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let x = 0; x <= 30; x++) {
    for (let y = 0; y <= 30; y++) {
      const dx = x - 15;
      const dy = y - 15;
      pts.push({ x, y, z: 6 * Math.exp(-(dx * dx + dy * dy) / 200) });
    }
  }
  return pts;
}

interface SurfaceInternals {
  _surfaceTiles: { _selectedOn: unknown; _exports: unknown[]; _views: unknown[] };
}

describe('AnalysePanel clear', () => {
  it('keeps nothing from the cleared result in the map tiles', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const panel = new AnalysePanel({ getActiveScanId: () => 'scan-a', getExportBasename: () => 'scan-a' });
    const result = analyseContours(hillScene(), { cellSizeM: 2, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703' });
    panel.update(result);
    const root = panel.element as unknown as FakeEl;
    const row = root.findByClass('olv-analyse-surface')[0];
    const tiles = (panel as unknown as SurfaceInternals)._surfaceTiles;
    expect(row.children.length).toBeGreaterThan(0);
    expect(tiles._selectedOn).toBe(result);

    panel.update(null);

    expect(row.children).toHaveLength(0);
    expect(tiles._selectedOn).toBeNull();
    expect(tiles._exports).toHaveLength(0);
    expect(tiles._views).toHaveLength(0);
  });
});
