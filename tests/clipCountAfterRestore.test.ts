/**
 * clipCountAfterRestore.test.ts: the kept-point count of a clip that a session
 * puts in the scene follows the scans under it.
 */
import { beforeAll, expect, it, vi } from 'vitest';
import type { ClipBox } from '../src/render/clip/clipBox';
import type { ClipMountDeps } from '../src/app/clipMount';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom();
  (globalThis as unknown as Record<string, unknown>).HTMLInputElement ??= class {};
});

const BOX: ClipBox = { box: { min: [0, 0, 0], max: [5, 5, 5] }, mode: 'keep-inside', enabled: true };

it('is taken when a scan opens under a clip that was set with no scan open', async () => {
  vi.useFakeTimers();
  try {
    const { mountClip } = await import('../src/app/clipMount');
    const { clipScope } = await import('../src/render/clip/clipScope');
    const scans = new Map<string, { kept: number; total: number; visible: boolean }>();
    let active: string | null = null;
    let frame = (): void => {};
    const viewer = {
      getClip: () => BOX, setClip: vi.fn(), setClipOutline: vi.fn(), clouds: () => [...scans.keys()], isCloudVisible: (id: string) => scans.get(id)!.visible,
      getCloud: (id: string) => ({ name: id, pointCount: scans.get(id)!.total }), layerProjectOffset: () => null, mergedVisibleBounds: () => null,
      hasStreamingCloud: false, anyPointShown: () => null, onDrawnFrame: (fn: () => void) => { frame = fn; return () => {}; },
      clipKeptCounts: () => [...scans].map(([id, s]) => ({ id, ...s })),
    };
    // The page is built before the viewer has loaded.
    let loaded = false;
    const { clipPanel } = mountClip({
      viewer: () => (loaded ? viewer : null), activeId: () => active, overlay: new FakeEl('div'), ready: () => true, activeLayerId: () => active, openPage: () => {}, measurePanel: () => null,
      deleteMeasurement: () => false, toast: () => {}, crs: { current: () => null, context: () => ({}) }, workflow: { capture: () => {} },
      emptyView: { classes: { isFiltered: () => false, showAll: () => {} }, ranges: { elevation: () => false, intensity: () => false, clear: () => {} } },
    } as unknown as ClipMountDeps);
    loaded = true;
    clipPanel.setState(BOX);
    expect(clipScope()).toBeNull();
    scans.set('a', { kept: 40, total: 100, visible: true });
    active = 'a';
    frame();
    vi.runAllTimers();
    expect(clipScope()).toEqual({ kept: 40, total: 100, mode: 'keep-inside' });
  } finally {
    vi.useRealTimers();
  }
});
