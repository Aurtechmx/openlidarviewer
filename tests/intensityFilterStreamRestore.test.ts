/**
 * A streamed scan reports its intensity range from the nodes loaded so far.
 * That range is a sample, so it cannot show that a window hides nothing: a
 * window the user or a saved view set stays applied on the renderer and in
 * the saved state, whichever of the window and the first range arrives first.
 * A range read from whole scans still decides whether a window filters.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Inspector } from '../src/ui/Inspector';
import { installInspectorFakeDom, fakeCallbacks } from './helpers/inspectorLazyHarness';
import { createInspectorVisualCoordinator } from '../src/app/inspectorVisualCoordinator';
import { createViewStateCoordinator } from '../src/app/viewStateCoordinator';

vi.mock('../src/lazyChunks', () => ({
  loadLayerHealthCard: vi.fn(() => new Promise(() => {})),
  loadLayerGroupsPanel: vi.fn(() => new Promise(() => {})),
  loadRenderProvenance: vi.fn(() => new Promise(() => {})),
  loadRenderReport: vi.fn(() => new Promise(() => {})),
  loadRenderCrs: vi.fn(() => new Promise(() => {})),
}));

beforeAll(() => {
  installInspectorFakeDom();
  (globalThis as unknown as { window: Record<string, unknown> }).window.localStorage = {
    getItem: () => null, setItem: () => {}, removeItem: () => {},
  };
});

type Pair = readonly [number, number];

/** The Inspector, both coordinators and a renderer that records its window, wired as main.ts wires them. */
function rig(streaming: boolean) {
  const state: { gpu: Pair | null; saved: Pair | null } = { gpu: null, saved: null };
  const viewer = { hasStreamingCloud: streaming, setIntensityFilter: (r?: Pair) => { state.gpu = r ?? null; } };
  const inspector = new Inspector({
    ...fakeCallbacks(),
    onIntensityFilter: (range) => { viewer.setIntensityFilter(range ?? undefined); state.saved = range; },
  });
  // The legend marks a range read from the loaded nodes of a streamed scan.
  const extent = streaming ? { min: 100, max: 300, sample: true as const } : { min: 100, max: 300 };
  const source = {
    hasStreamingCloud: () => streaming, elevationExtent: () => null,
    streamingRangesSeeded: () => ({ intensity: true }), intensityExtent: () => extent,
  };
  const visuals = createInspectorVisualCoordinator({ source, view: inspector } as unknown as Parameters<typeof createInspectorVisualCoordinator>[0]);
  const views = createViewStateCoordinator({
    inspector, getViewer: () => viewer, getActiveScanId: () => (streaming ? null : 'scan'),
    onIntensityFilterRestored: (r: Pair | null) => { state.saved = r; },
  } as unknown as Parameters<typeof createViewStateCoordinator>[0]);
  return { state, inspector, visuals, restore: (r: Pair) => views.apply({ pointFilters: { intensity: [r[0], r[1]] } }) };
}

describe('intensity window on a streamed scan', () => {
  for (const timing of ['before', 'after'] as const) {
    it(`a restored window wider than the loaded range stays applied when restored ${timing} the first range`, () => {
      const r = rig(true);
      if (timing === 'before') r.restore([0, 400]);
      r.visuals.seedStreamingFilterExtents();
      if (timing === 'after') r.restore([0, 400]);
      r.visuals.seedStreamingFilterExtents();
      expect(r.state).toEqual({ gpu: [0, 400], saved: [0, 400] });
    });
  }

  it('clearing the restored window turns the filter off', () => {
    const r = rig(true);
    r.visuals.seedStreamingFilterExtents();
    r.restore([0, 400]);
    r.inspector.restoreIntensityFilter(null);
    expect(r.state).toEqual({ gpu: null, saved: null });
  });

  it('seeding the loaded range with no window set applies no filter', () => {
    const r = rig(true);
    r.visuals.seedStreamingFilterExtents();
    expect(r.state).toEqual({ gpu: null, saved: null });
  });
});

describe('intensity window on scans held whole', () => {
  it('a window as wide as the exact range hides nothing and is not applied', () => {
    const r = rig(false);
    r.inspector.setIntensityExtent({ min: 100, max: 300, layers: 1 });
    r.inspector.restoreIntensityFilter([0, 400]);
    expect(r.state.gpu).toBeNull();
  });

  it('a narrower window is applied', () => {
    const r = rig(false);
    r.inspector.setIntensityExtent({ min: 100, max: 300, layers: 1 });
    r.inspector.restoreIntensityFilter([150, 400]);
    expect(r.state.gpu).toEqual([150, 400]);
  });
});

describe('intensity window when the streamed scan is gone', () => {
  it('a window that hides nothing of the whole scans left stops filtering', () => {
    const r = rig(true);
    r.restore([0, 400]);
    r.visuals.seedStreamingFilterExtents();
    expect(r.state.gpu).toEqual([0, 400]);
    // The same bounds, read from whole scans: the window is known to hide nothing.
    r.inspector.setIntensityExtent({ min: 100, max: 300 });
    expect(r.state.gpu).toBeNull();
  });
});
