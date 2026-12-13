/**
 * mapSheetIntervalUnit.test.ts: the map sheet dialog's Contour interval
 * options are in the scan's source vertical unit. On a foot scan they read
 * "2 ft contours", as Contour Studio and the sheet itself do, not "2 m".
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { computeTerrainCore, contoursFromCore } from '../src/terrain/contour/analyseContours';
import type { AnalyseContoursResult, TerrainCoreParams } from '../src/terrain/contour/analyseContours';

vi.mock('../src/io/download', async () => (await import('./helpers/mapSheetDialogHarness')).downloadModuleMock());
vi.mock('../src/ui/Modal', async () => (await import('./helpers/mapSheetDialogHarness')).modalModuleMock());
vi.mock('../src/lazyChunks', async (orig) => (await import('./helpers/mapSheetDialogHarness')).lazyChunksWithoutPreview(orig));

import { FakeEl } from './helpers/analysePanelDom';
import { installDialogListeners, recorded, settingsForm, slopePositions } from './helpers/mapSheetDialogHarness';

beforeAll(installDialogListeners);
beforeEach(() => { recorded.downloads.length = 0; recorded.modals.length = 0; });

interface Internals {
  _openMapPdfDialog(b: unknown): void;
}

async function intervalOptions(verticalUnitToMetres: number | undefined): Promise<string[]> {
  const { AnalysePanel } = await import('../src/ui/AnalysePanel');
  const p = new AnalysePanel({
    getActiveScanId: () => 'scan-a', getExportBasename: () => 'river',
    getMapContext: () => ({ worldOrigin: { x: 0, y: 0, z: 0 }, linearUnit: 'metre' as const, verticalUnitToMetres }),
  });
  const params: TerrainCoreParams = { cellSizeM: 1, crs: 'EPSG:32610', verticalUnitToMetres: verticalUnitToMetres ?? 1 };
  p.update(contoursFromCore(computeTerrainCore(slopePositions(), params), { intervalM: 0.5 }) as AnalyseContoursResult);
  (p as unknown as Internals)._openMapPdfDialog(new FakeEl('button'));
  const form = settingsForm(recorded.modals.at(-1)!.body as FakeEl);
  const selects = form.findByClass('olv-modal-input').filter((n) => n.tagName.toLowerCase() === 'select');
  const interval = selects.find((s) => s.children.some((o) => (o as unknown as { value: string }).value === '0.5'))!;
  return interval.children.map((o) => o.textContent);
}

describe('map sheet interval options carry the scan unit', { timeout: 60_000 }, () => {
  it('reads feet on a foot scan', async () => {
    const opts = await intervalOptions(0.3048);
    expect(opts.length).toBeGreaterThan(0);
    for (const t of opts) {
      expect(t).toMatch(/^[\d.]+ ft[ :]/);
      expect(t).not.toMatch(/ m\b/);
    }
  });

  it('reads metres on a metre scan, and says so when the unit is unknown', async () => {
    for (const t of await intervalOptions(1)) expect(t).toMatch(/^[\d.]+ m[ :]/);
    for (const t of await intervalOptions(undefined)) expect(t).toMatch(/^[\d.]+ \(vertical unit unverified\)[ :]/);
  });
});
