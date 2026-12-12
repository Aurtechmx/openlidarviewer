/**
 * analysePanelScanIdentity.test.ts
 *
 * A terrain result is cleared only when the session resets. Opening a SECOND
 * scan additively leaves the first scan's contours, DEM and report on screen
 * while the host's map context and filename have already moved to the new scan —
 * so an export written then carries A's geometry with B's world origin, CRS,
 * linear unit and name. No race is involved: it reproduces every time.
 *
 * These tests pin the binding that stops it — the result remembers the scan it
 * was computed on, and every export path refuses when that is no longer the
 * active scan — and pin that the refusal is a refusal, not a silent clear: the
 * user's analysis stays on screen with the reason shown.
 *
 * Driven with a REAL analysis result (same approach as
 * analysePanelCoverageTile.test.ts) in the node environment via a DOM stub.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { TERRAIN_RESULT_FOREIGN_SCAN_REFUSAL } from '../src/export/exportScanIdentity';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import type { ContourExportPermit } from '../src/export/contourExportPermit';

const hoisted = vi.hoisted(() => ({ downloads: [] as string[] }));

vi.mock('../src/io/download', () => ({
  triggerDownload: (_blob: unknown, filename: string) => { hoisted.downloads.push(filename); },
  downloadBytes: (filename: string) => { hoisted.downloads.push(filename); },
}));

import { FakeEl, installAnalysePanelDom } from './helpers/analysePanelDom';

beforeAll(() => {
  installAnalysePanelDom({ ns: true });
});

beforeEach(() => { hoisted.downloads.length = 0; });

/** A small hill, enough for a real analysis with contours. */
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

/** The private export surface these tests drive directly (no Studio mount). */
interface ExportInternals {
  _resultScanId: string | null;
  _refuseForeignScanExport(): boolean;
  _exportDemPackage(btn: unknown): Promise<void>;
  _exportTerrainReport(btn: unknown): Promise<void>;
  _exportContourFormat(fmt: string, btn?: unknown, extra?: unknown): Promise<void>;
  _exportCompletePackage(permit: unknown, intent: unknown): Promise<void>;
}

/** A panel holding an analysis of scan A, plus the levers to move the session. */
async function panelWithResultForScanA() {
  const { AnalysePanel } = await import('../src/ui/AnalysePanel');
  let activeId: string | null = 'scan-a';
  let basename = 'scan-a';
  /** Every map-context read, so a test can prove a refusal happened FIRST. */
  const mapContextReads: string[] = [];
  const panel = new AnalysePanel({
    getActiveScanId: () => activeId,
    getExportBasename: () => basename,
    getMapContext: () => {
      mapContextReads.push(basename);
      return { worldOrigin: { x: 1, y: 2, z: 3 }, linearUnit: 'metre' as const };
    },
  });
  panel.update(analyseContours(hillScene(), {
    cellSizeM: 2,
    crs: 'EPSG:32610',
    verticalDatum: 'EPSG:5703',
  }));
  return {
    panel,
    internals: panel as unknown as ExportInternals,
    root: panel.element as unknown as FakeEl,
    mapContextReads,
    /** The additive open of a second scan: active id + basename both move. */
    openScanB: (): void => { activeId = 'scan-b'; basename = 'scan-b'; },
    setActiveId: (id: string | null): void => { activeId = id; },
  };
}

const grantedPermit = { ok: true, decision: {} } as unknown as ContourExportPermit;

function noticeText(root: FakeEl): string {
  return root.findByClass('olv-analyse-stale-notice')[0]?.textContent ?? '';
}

describe('AnalysePanel — a result belongs to the scan it was computed on', () => {
  it('stamps the active scan onto the result when it lands', async () => {
    const { internals } = await panelWithResultForScanA();
    expect(internals._resultScanId).toBe('scan-a');
  });

  it('keeps the name the result was computed on after another scan becomes active', async () => {
    // The Results shelf titled a retained terrain result with whichever scan
    // was selected, while its source line still named the scan it came from.
    const { panel, openScanB } = await panelWithResultForScanA();
    openScanB();
    const ref = panel.resultRef()!;
    expect(ref.filename).toBe('scan-a');
    expect(ref.scanId).toBe('scan-a');
    expect(ref.fresh).toBe(false);
  });

  it('clears the stamp when the result is cleared', async () => {
    const { panel, internals } = await panelWithResultForScanA();
    panel.update(null);
    expect(internals._resultScanId).toBe(null);
  });

  it('refuses the DEM package once another scan is active', async () => {
    const { internals, root, mapContextReads, openScanB } = await panelWithResultForScanA();
    mapContextReads.length = 0;
    openScanB();
    await internals._exportDemPackage(new FakeEl('button'));

    expect(hoisted.downloads, 'a raster was written for the wrong scan').toEqual([]);
    // Refused BEFORE the frame was read: had it been read, the .prj / README
    // would already be describing scan B.
    expect(mapContextReads).toEqual([]);
    expect(noticeText(root)).toBe(TERRAIN_RESULT_FOREIGN_SCAN_REFUSAL);
  });

  it('refuses the intelligence report once another scan is active', async () => {
    const { internals, root, openScanB } = await panelWithResultForScanA();
    openScanB();
    await internals._exportTerrainReport(new FakeEl('button'));
    expect(hoisted.downloads).toEqual([]);
    expect(noticeText(root)).toBe(TERRAIN_RESULT_FOREIGN_SCAN_REFUSAL);
  });

  it('refuses a contour vector export once another scan is active', async () => {
    const { internals, root, mapContextReads, openScanB } = await panelWithResultForScanA();
    mapContextReads.length = 0;
    openScanB();
    await internals._exportContourFormat('geojson', undefined, { permit: grantedPermit });
    expect(hoisted.downloads).toEqual([]);
    expect(mapContextReads).toEqual([]);
    expect(noticeText(root)).toBe(TERRAIN_RESULT_FOREIGN_SCAN_REFUSAL);
  });

  it('refuses the complete deliverable once another scan is active', async () => {
    const { internals, root, openScanB } = await panelWithResultForScanA();
    openScanB();
    await internals._exportCompletePackage(grantedPermit, {
      shapeStyle: 'analytical',
      methodTag: 'analytical',
      purpose: 'survey-review',
    });
    expect(hoisted.downloads).toEqual([]);
    expect(noticeText(root)).toBe(TERRAIN_RESULT_FOREIGN_SCAN_REFUSAL);
  });

  it('keeps the analysis on screen rather than discarding the user\'s work', async () => {
    const { panel, internals, openScanB } = await panelWithResultForScanA();
    openScanB();
    await internals._exportDemPackage(new FakeEl('button'));
    // Refuse, do not clear: re-running the analysis is the user's decision.
    expect(panel.currentResult()).not.toBeNull();
    expect(internals._resultScanId).toBe('scan-a');
  });

  it('gives the Dataset Story and Export review no facts from a run on another scan', async () => {
    // The story and the Export tab review read storyFacts; a run on scan A
    // must not hand scan B its tier, products or CRS and datum.
    const { panel, openScanB, setActiveId } = await panelWithResultForScanA();
    const onA = panel.storyFacts();
    expect(onA).not.toBeNull();
    expect(onA!.crsKnown).toBe(true);
    openScanB();
    expect(panel.storyFacts()).toBeNull();
    setActiveId('scan-a');
    expect(panel.storyFacts()).toEqual(onA);
  });

  it('hides the result body while another scan is active and shows it again on return', async () => {
    // The Terrain page read scan B as not analysed in its header and Dataset
    // Story while the body below still showed scan A's verdict and products.
    const { panel, root, openScanB, setActiveId } = await panelWithResultForScanA();
    const region = root.findByClass('olv-analyse-results')[0]!;
    const status = root.findByClass('olv-analyse-status')[0]!;
    const runBtn = root.findByClass('olv-analyse-run')[0]!;
    // The run's causes and fixes live in the hosted Why slot, outside the region.
    const why = panel.hostWhy();
    panel.setStatus('Terrain core restored from the on-device cache.');
    panel.syncForeignScan();
    expect(region.style.display).toBe('');
    expect(why.hidden).toBe(false);
    expect(runBtn.textContent).toBe('Re-run analysis');
    openScanB();
    // Refreshing the Dataset Story on the switch is what carries the body along.
    panel.setDatasetStory(null);
    expect(region.style.display).toBe('none');
    expect(why.hidden).toBe(true);
    expect(runBtn.textContent).toBe('Run terrain analysis');
    expect(status.style.display).toBe('');
    expect(status.textContent).toContain('No terrain result yet.');
    // Kept, for the return and for the export refusal.
    expect(panel.currentResult()).not.toBeNull();
    setActiveId('scan-a');
    panel.syncForeignScan();
    expect(region.style.display).toBe('');
    expect(why.hidden).toBe(false);
    expect(runBtn.textContent).toBe('Re-run analysis');
    expect(status.textContent).toBe('Terrain core restored from the on-device cache.');
  });

  it('a run that lands on the new scan shows its own result', async () => {
    const { panel, root, openScanB } = await panelWithResultForScanA();
    const region = root.findByClass('olv-analyse-results')[0]!;
    openScanB();
    panel.syncForeignScan();
    expect(region.style.display).toBe('none');
    expect(panel.hostWhy().hidden).toBe(true);
    panel.update(panel.currentResult());
    expect(panel.runIsForOtherScan()).toBe(false);
    expect(region.style.display).toBe('');
    expect(panel.hostWhy().hidden).toBe(false);
    panel.syncForeignScan();
    expect(region.style.display).toBe('');
  });

  it('allows the export while the originating scan is still active', async () => {
    const { internals } = await panelWithResultForScanA();
    expect(internals._refuseForeignScanExport()).toBe(false);
  });

  it('treats a streaming scan (null id) as a target of its own', async () => {
    // null is a value, not a wildcard: a result computed while a streaming scan
    // was active must not be exportable against a static scan that opened after.
    const { internals, setActiveId } = await panelWithResultForScanA();
    setActiveId(null);
    expect(internals._refuseForeignScanExport()).toBe(true);
  });
});
