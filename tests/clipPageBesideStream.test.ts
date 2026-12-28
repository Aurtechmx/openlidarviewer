/**
 * clipPageBesideStream.test.ts
 *
 * The Clip page states the unit of its bounds and the origin to add for a world
 * coordinate. Both are those of the active scan. While another open scan is
 * drawn from its own origin, the lines name the scan they hold for.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));

import { mountClip, type ClipMountDeps } from '../src/app/clipMount';
import { FakeEl } from './support/measurePanelDom';
import { COLORADO_FEET, gridTile, installPage, openMixedScene, UTM31, UTM33, type MixedScene } from './support/mixedScene';

beforeAll(() => {
  installPage();
  (globalThis as unknown as Record<string, unknown>).HTMLInputElement ??= class {};
});

const a = () => gridTile('a.las', [500_000, 4_500_000, 100], UTM33);
const ORIGIN = 'Easting 500000.000 m, Northing 4500000.000 m, Height (datum unknown) 100.000 m.';

/** The Clip page of `s` as the app mounts it, open. `lines` are what it says after the next drawn frame. */
function clipPage(s: MixedScene) {
  const drawn: (() => void)[] = [];
  const parts: Record<string, unknown> = {
    setClip: () => {}, getClip: () => null, setClipOutline: () => {}, anyPointShown: () => null, clipKeptCounts: () => [],
    onDrawnFrame: (fn: () => void) => { drawn.push(fn); return () => {}; },
  };
  for (const [k, value] of Object.entries(parts)) Object.defineProperty(s.viewer, k, { value, writable: true, configurable: true });
  const { clipPanel } = mountClip({
    viewer: () => s.viewer, activeId: () => s.scans.activeId, overlay: new FakeEl('div'), ready: () => true, activeLayerId: () => null, openPage: () => {}, measurePanel: () => null,
    deleteMeasurement: () => false, toast: () => {}, crs: s.crs, workflow: { capture: () => {} }, sceneOrigin: () => s.viewer.getCloud(s.scans.activeId!)!.sourceOrigin,
    emptyView: { classes: { isFiltered: () => false, showAll: () => {} }, ranges: { elevation: () => false, intensity: () => false, clear: () => {} } },
  } as unknown as ClipMountDeps);
  clipPanel.setVisible(true);
  const root = clipPanel.element as unknown as FakeEl;
  const lines = () => {
    for (const fn of drawn) fn();
    const [frame, origin] = ['.olv-clip-frame', '.olv-clip-origin'].map((c) => root.querySelectorAll(c)[0]!);
    return { frame: frame!.textContent.split('. Arrow keys')[0], origin: origin!.textContent };
  };
  return { lines };
}

const ALONE = {
  frame: 'Bounds in local scene coordinates (m)',
  origin: `Scene origin: ${ORIGIN} Add it to a bound to read the world coordinate.`,
};
const NAMED = {
  frame: 'Bounds in local scene coordinates (m, the unit of a.las)',
  origin: `Scene origin of a.las: ${ORIGIN} Add it to a bound to read the world coordinate in a.las.`,
};

describe('the frame lines of the Clip page', () => {
  it('name the loaded scan while a large file is streamed beside it', () => {
    const s = openMixedScene();
    s.open(a());
    const page = clipPage(s);
    expect(page.lines()).toEqual(ALONE);
    s.stream(UTM31, [400_000, 4_600_000, 80], { name: 'big.las' });
    expect(page.lines()).toEqual(NAMED);
    s.closeStream();
    expect(page.lines()).toEqual(ALONE);
  });

  it('name the active one of two loaded scans in two coordinate systems', () => {
    const s = openMixedScene();
    const first = s.open(a());
    const second = s.open(gridTile('b.las', [3_000_000, 1_700_000, 5_000], COLORADO_FEET));
    const page = clipPage(s);
    s.activate(second);
    expect(page.lines().frame).toBe('Bounds in local scene coordinates (ft, the unit of b.las)');
    expect(page.lines().origin).toMatch(/^Scene origin of b\.las: Easting 3000000\.000 ft, .* in b\.las\.$/);
    s.activate(first);
    expect(page.lines()).toEqual(NAMED);
    s.remove(second);
    expect(page.lines()).toEqual(ALONE);
  });

  it('name none while the loaded scans share one frame', () => {
    const s = openMixedScene();
    s.open(a());
    s.open(gridTile('b.las', [500_030, 4_500_000, 100], UTM33));
    expect(clipPage(s).lines().frame).toBe(ALONE.frame);
  });
});
