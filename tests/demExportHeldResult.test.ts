/**
 * DEM (ZIP) builds from the held terrain result: its rasters do not depend on
 * the contour style, so a hidden or locked layer (no fresh gather) does not
 * fail the export, and a scan switch during the digest await stops it.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { analyseContours, type AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';

const hoisted = vi.hoisted(() => ({
  built: [] as { style: string | undefined; tol: number | null | undefined; sameDtm: boolean }[],
  held: null as AnalyseContoursResult | null,
  onDigest: null as (() => void) | null,
}));

vi.mock('../src/io/download', () => ({ triggerDownload: () => {}, downloadBytes: () => {} }));
vi.mock('../src/export/terrainExportDigests', () => ({
  terrainExportDigests: async () => { hoisted.onDigest?.(); return {}; },
  terrainSourceDigestReady: () => true,
  withSourcesOf: (_from: object, copy: object) => copy,
}));
vi.mock('../src/terrain/export/demPackage', () => ({
  buildDemPackage: (r: AnalyseContoursResult) => {
    hoisted.built.push({
      style: r.generationParams?.contourStyle,
      tol: r.generationParams?.generalizeToleranceCells,
      sameDtm: r.dtm === hoisted.held?.dtm,
    });
    return new Uint8Array([1]);
  },
  runDemSensitivity: async () => [],
  localFrameReasonFor: () => undefined,
}));

import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';

beforeAll(() => { installAnalysePanelDom({ ns: true }); });
beforeEach(() => { hoisted.built.length = 0; hoisted.onDigest = null; });

function hill(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let x = 0; x <= 30; x++) for (let y = 0; y <= 30; y++) {
    const dx = x - 15; const dy = y - 15;
    pts.push({ x, y, z: 6 * Math.exp(-(dx * dx + dy * dy) / 200) });
  }
  return pts;
}
const base = { cellSizeM: 2, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703' };
type Internals = { _contourStyle: string; _exportDemPackage(btn: unknown): Promise<void> };

describe('DEM (ZIP) from the held result', () => {
  it('exports with the selected style named when no fresh gather is possible (layer hidden or locked)', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const panel = new AnalysePanel({
      getActiveScanId: () => 'a',
      // What the runner does when every layer is hidden or locked.
      buildResultForExport: async () => { throw new Error('No scan loaded to build contours from.'); },
    });
    hoisted.held = analyseContours(hill(), base);
    panel.update(hoisted.held);
    const internals = panel as unknown as Internals;
    internals._contourStyle = 'generalized';
    await internals._exportDemPackage(new FakeEl('button'));
    // Same raster as the run; the README names the selected style and the
    // tolerance the generalized style would apply (default 0.5 cells).
    expect(hoisted.built).toEqual([{ style: 'generalized', tol: 0.5, sameDtm: true }]);
  });

  it('stops with the stale notice when another scan becomes active during the export', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    let active = 'a';
    const panel = new AnalysePanel({ getActiveScanId: () => active });
    hoisted.held = analyseContours(hill(), base);
    panel.update(hoisted.held);
    hoisted.onDigest = () => { active = 'b'; };
    await (panel as unknown as Internals)._exportDemPackage(new FakeEl('button'));
    expect(hoisted.built).toEqual([]);
  });
});
