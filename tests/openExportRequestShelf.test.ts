/**
 * openExportRequestShelf.test.ts: Contour Studio's blocked card asks for the
 * DEM package through openExportRequest, and the results shelf answers on
 * its own Export path: it opens the Export mode first, then marks the
 * product. When Export has no such product yet it says so, as the shelf's own
 * Export buttons do, rather than opening on nothing marked without a word.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { installLiveFakeDom } from './helpers/liveFakeDom';
import { mountResultsShelf, type ShelfExportPanel } from '../src/app/results/resultsShelfMount';
import { hasOpenExportListener, requestOpenExport } from '../src/app/results/openExportRequest';
import type { ResultExportProduct } from '../src/app/results/resultsIndex';

beforeAll(installLiveFakeDom);

function mount(selects: boolean) {
  const calls: string[] = [];
  const exportPanel: ShelfExportPanel = {
    element: document.createElement('div'),
    select: (product: ResultExportProduct) => { calls.push(`select ${product}`); return selects; },
    setTerrainExports: () => {},
    findingsLedger: () => null,
    watchFindings: () => () => {},
  };
  const navigate = vi.fn((route: { mode: string }) => { calls.push(`navigate ${route.mode}`); });
  const notify = vi.fn();
  const mounted = mountResultsShelf({
    viewer: {
      measure: { getMeasurements: () => [] },
      clouds: () => ['a'],
      getCloud: (id) => ({ name: `${id}.laz` }),
      getCameraPose: () => ({ position: [0, 0, 10], target: [0, 0, 0] }),
      applyCameraPose: () => {},
    },
    identity: { stableIdFor: (id) => id },
    scans: { activeExportTargetId: () => 'a', onActiveChange: () => () => {} },
    terrainRunner: { getContourLayers: () => null, subscribeDerivedLayers: () => () => {} },
  }, () => null, exportPanel, navigate, undefined, undefined, undefined, notify);
  return { mounted, calls, notify };
}

describe('the DEM package request through the results shelf', () => {
  it('opens the Export mode, then marks the DEM package', () => {
    const { mounted, calls, notify } = mount(true);
    expect(hasOpenExportListener()).toBe(true);
    expect(requestOpenExport('terrain-dem')).toBe(true);
    expect(calls).toEqual(['navigate output', 'select terrain-dem']);
    expect(notify).not.toHaveBeenCalled();
    mounted.dispose();
    expect(hasOpenExportListener()).toBe(false);
  });

  it('says when Export has no DEM package yet', () => {
    const { mounted, calls, notify } = mount(false);
    requestOpenExport('terrain-dem');
    expect(calls).toEqual(['navigate output', 'select terrain-dem']);
    expect(notify).toHaveBeenCalledWith('Export opened. The DEM package: no export here yet.');
    mounted.dispose();
  });
});
