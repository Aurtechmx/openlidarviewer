/**
 * contourExportTrueNorthWkt.test.ts: the contour SVG and PNG exported from the
 * Analyse panel state true north under the arrow on a CRS OLV holds no
 * projection definition for, read from the WKT in the host's map context.
 * EPSG:2227 at E 6013000, N 2113000: true north 1.16° east of grid north
 * (PROJ 9.8.1).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import type { ContourExportPermit } from '../src/export/contourExportPermit';
import { trueNorthFromGridDeg } from '../src/export/sheetKit/trueNorth';
import { WKT1_2227 } from './helpers/wkt2227';

const hoisted = vi.hoisted(() => ({ files: [] as Blob[], pngSvgs: [] as string[] }));

vi.mock('../src/io/download', () => ({
  triggerDownload: (blob: Blob) => { hoisted.files.push(blob); },
  downloadBytes: () => {},
}));
vi.mock('../src/export/sheetKit/svgRaster', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/export/sheetKit/svgRaster')>()),
  // Drawing needs a browser; the SVG it would draw is what is checked.
  contourMapPng: async (svg: { content: string }) => {
    hoisted.pngSvgs.push(svg.content);
    return { blob: new Blob([]), filename: 'x.png' };
  },
}));

import { installAnalysePanelDom } from './helpers/analysePanelDom';

beforeAll(() => { installAnalysePanelDom({ ns: true }); });
beforeEach(() => {
  hoisted.files.length = 0;
  hoisted.pngSvgs.length = 0;
});

const grantedPermit = { ok: true, decision: {} } as unknown as ContourExportPermit;

function hill(): TerrainPoint[] {
  const pts: TerrainPoint[] = [];
  for (let x = 0; x <= 30; x++) for (let y = 0; y <= 30; y++) {
    const dx = x - 15, dy = y - 15;
    pts.push({ x, y, z: 6 * Math.exp(-(dx * dx + dy * dy) / 200) });
  }
  return pts;
}
const hillResult = () => analyseContours(hill(), { cellSizeM: 2, crs: 'EPSG:2227', horizontalEpsg: 2227 });

interface PanelInternals {
  _exportContourFormat(fmt: string, btn?: unknown, extra?: unknown): Promise<void>;
}
async function panel(wkt: string | null): Promise<PanelInternals> {
  const result = hillResult();
  const b = result.model.bbox!;
  // The map centre lands on E 6013000, N 2113000.
  const worldOrigin = { x: 6013000 - (b.minX + b.maxX) / 2, y: 2113000 - (b.minY + b.maxY) / 2, z: 0 };
  const { AnalysePanel } = await import('../src/ui/AnalysePanel');
  const p = new AnalysePanel({
    getActiveScanId: () => 'scan-a',
    getExportBasename: () => 'scan-a',
    getMapContext: () => ({ worldOrigin, linearUnit: 'us-survey-foot' as const, sceneUpAxis: 'z' as const, wkt }),
  });
  p.update(result);
  return p as unknown as PanelInternals;
}

describe('true north from the WKT on the Analyse panel contour export', () => {
  it('OLV holds no projection definition for EPSG:2227', () => {
    expect(trueNorthFromGridDeg(2227, 6013000, 2113000)).toBeNull();
  });

  it('the SVG prints the angle under the arrow, and none without the WKT', async () => {
    await (await panel(WKT1_2227))._exportContourFormat('svg', undefined, { permit: grantedPermit });
    expect(hoisted.files).toHaveLength(1);
    expect(await hoisted.files[0]!.text()).toContain('>true N 1.16° E of grid</text>');
    await (await panel(null))._exportContourFormat('svg', undefined, { permit: grantedPermit });
    expect(hoisted.files).toHaveLength(2);
    expect(await hoisted.files[1]!.text()).not.toContain('true N');
  }, 60_000);

  it('the PNG is drawn from an SVG with the angle, and none without the WKT', async () => {
    await (await panel(WKT1_2227))._exportContourFormat('png', undefined, { permit: grantedPermit });
    expect(hoisted.pngSvgs).toHaveLength(1);
    expect(hoisted.pngSvgs[0]).toContain('>true N 1.16° E of grid</text>');
    await (await panel(null))._exportContourFormat('png', undefined, { permit: grantedPermit });
    expect(hoisted.pngSvgs[1]).not.toContain('true N');
  }, 60_000);
});
