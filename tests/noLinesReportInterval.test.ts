/**
 * A run that drew no lines has no contour interval. The Terrain report builds
 * through `_resultForExport`; when the Studio style differs from the on-screen
 * style it keeps the interval as none rather than regenerating at the empty
 * model's placeholder interval 0, so the report agrees with the DEM README
 * ("none") and never states "Contour interval 0m".
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { buildExportProvenance } from '../src/terrain/export/exportProvenance';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import { installAnalysePanelDom } from './helpers/analysePanelDom';

beforeAll(() => { installAnalysePanelDom({ ns: true }); });

function nearlyFlat(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let x = 0; x <= 30; x++) for (let y = 0; y <= 30; y++) pts.push({ x, y, z: 0.0025 * x });
  return pts;
}

describe('Terrain report on a run with no lines', () => {
  it('keeps the interval as none when the export style differs from the on-screen style', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const build = vi.fn(async (opts: { intervalM: number }) =>
      analyseContours(nearlyFlat(), { cellSizeM: 2, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', intervalM: opts.intervalM }));
    const panel = new AnalysePanel({ getActiveScanId: () => 'a', buildResultForExport: build });
    const held = analyseContours(nearlyFlat(), { cellSizeM: 2, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703' });
    expect(held.model.features).toHaveLength(0);
    expect(held.intervalM).toBeNull();
    panel.update(held);
    const internals = panel as unknown as { _contourStyle: string; _resultForExport(): Promise<typeof held> };
    internals._contourStyle = held.model.contourStyle === 'generalized' ? 'smooth' : 'generalized';
    const rep = await internals._resultForExport();
    expect(build).not.toHaveBeenCalled();
    const prov = buildExportProvenance(rep, { basename: 'x', generatedAt: new Date(0), softwareVersion: 't', metricVersion: 't' } as never);
    expect(prov.contourIntervalM).toBeNull();
  });
});
