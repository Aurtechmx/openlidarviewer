/**
 * analysePanelExportProduct.test.ts
 *
 * The Export mode's terrain lane runs the Analyse panel's own exports through
 * `exportProduct`. When a product cannot run, the lane must be told why, in
 * the words the Analyse panel uses, instead of getting a bare refusal it can
 * only drop.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { computeTerrainCore, contoursFromCore } from '../src/terrain/contour/analyseContours';
import type { TerrainCoreParams } from '../src/terrain/contour/analyseContours';
import { installAnalysePanelDom } from './helpers/analysePanelDom';

beforeAll(() => { installAnalysePanelDom({ ns: true }); });

function surface(z: (x: number, y: number) => number): Float32Array {
  const pts: number[] = [];
  for (let y = 0; y < 24; y++) for (let x = 0; x < 24; x++) pts.push(x * 0.5, y * 0.5, z(x, y));
  return new Float32Array(pts);
}

async function panel(z: (x: number, y: number) => number) {
  const { AnalysePanel } = await import('../src/ui/AnalysePanel');
  const p = new AnalysePanel({ getActiveScanId: () => 'scan-a', getExportBasename: () => 'site' });
  const params: TerrainCoreParams = { cellSizeM: 1, crs: 'EPSG:32610', verticalUnitToMetres: 1 };
  const result = contoursFromCore(computeTerrainCore(surface(z), params), { intervalM: 0.5 });
  p.update(result);
  return { p, result };
}

describe('exportProduct refusals', () => {
  it('says no lines were drawn when the surface is fine but too flat for any interval', async () => {
    // 50.00 to 50.16: every interval is refused because it draws no line, and
    // the surface is not blocked for it. The lane says what Contour Studio
    // says, and names no interval.
    const { p, result } = await panel((x) => 50 + (0.16 * x) / 23);
    expect(result.quality.exportReadiness).not.toBe('blocked');
    expect(result.model.features).toHaveLength(0);
    const { NO_CONTOUR_LINES } = await import('../src/terrain/contour/contourCopy');
    expect(p.exportProductStatus('contours')).toEqual({ ready: false, reason: NO_CONTOUR_LINES });
  });

  it('gives the reason the Analyse panel shows when the contour exports are disabled', async () => {
    const { p, result } = await panel(() => 50.25);
    expect(result.model.features).toHaveLength(0);
    const note = (p as unknown as { _exportNote: { textContent: string } })._exportNote.textContent;
    expect(note).toMatch(/^(Export disabled: |No contour lines were drawn, so there are none to export\.)/);
    expect(p.exportProductStatus('contours')).toEqual({ ready: false, reason: note });
    expect(p.exportProduct('contours')).toEqual({ ok: false, reason: note });
  });

  it('says a terrain analysis is needed when there is no result', async () => {
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    const p = new AnalysePanel({});
    expect(p.exportProduct('dem')).toEqual({ ok: false, reason: 'Run a terrain analysis first.' });
    expect(p.exportProductStatus('contours').ready).toBe(false);
  });

  it('reports the DEM package ready on a covered surface', async () => {
    const { p } = await panel((x, y) => 50 + 0.4 * x + 0.2 * y);
    expect(p.exportProductStatus('dem')).toEqual({ ready: true, reason: '' });
  });
});

describe('a DEM package whose chunk fails', () => {
  it('reports the failure to the lane, on the button pressed', async () => {
    const { p } = await panel((x, y) => 50 + 0.4 * x + 0.2 * y);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const inner = p as unknown as { _exportDemPackage: (b: unknown) => Promise<void> };
    const seen: unknown[] = [];
    inner._exportDemPackage = (b) => { seen.push(b); return Promise.reject(new TypeError('Failed to fetch dynamically imported module: http://h/d.js')); };
    const btn = {} as HTMLButtonElement;
    const out = await p.exportProduct('dem', btn);
    expect(seen).toEqual([btn]);
    expect(out).toMatchObject({ ok: false });
    expect((out as { reason: string }).reason).toMatch(/DEM export could not load\. Reload/);
    errors.mockRestore();
  });
});

describe('a terrain result older than the classes', () => {
  it('gives the Export lane a standing reason, and keeps the refusal for a press', async () => {
    const { FRESHNESS_REFUSALS, FRESHNESS_STANDING } = await import('../src/science/analysisFreshness');
    const { AnalysePanel } = await import('../src/ui/AnalysePanel');
    let epoch = 0;
    const p = new AnalysePanel({ getActiveScanId: () => 'scan-a', activeClassificationEpoch: () => epoch });
    const params: TerrainCoreParams = { cellSizeM: 1, crs: 'EPSG:32610', verticalUnitToMetres: 1 };
    p.update(contoursFromCore(computeTerrainCore(surface((x, y) => 50 + 0.4 * x + 0.2 * y), params), { intervalM: 0.5 }));
    expect(p.exportProductStatus('dem').ready).toBe(true);

    epoch = 1;
    for (const kind of ['dem', 'contours', 'contours-png'] as const) {
      const status = p.exportProductStatus(kind);
      expect(status).toEqual({ ready: false, reason: FRESHNESS_STANDING.classification });
      // Nothing was pressed, so nothing is reported as refused.
      expect(status.reason).not.toMatch(/nothing was written/);
      expect(status.reason).toMatch(/unavailable until Analyse is run again/);
    }
    expect(p.exportProduct('dem')).toEqual({ ok: false, reason: FRESHNESS_REFUSALS.classification });
  });
});
