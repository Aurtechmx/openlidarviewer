/**
 * clipPanelOnOpen.test.ts: what the Clip panel shows when a scan opens, and
 * after the clip box of a refused session was cleared from an open scan.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { showClipPanel } from '../src/app/clipMount';
import type { ClipBox } from '../src/render/clip/clipBox';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom();
  (globalThis as unknown as Record<string, unknown>).HTMLInputElement ??= class {};
});

const OWN: ClipBox = { box: { min: [2, 2, 2], max: [6, 6, 6] }, mode: 'keep-inside', enabled: true };

async function scene() {
  const { ClipPanel } = await import('../src/ui/ClipPanel');
  let clip: ClipBox | null = null;
  let extent = 10;
  const panel = new ClipPanel({ onApply: (c) => { clip = c; }, fitBounds: () => ({ min: [0, 0, 0], max: [extent, extent, extent] }), keptCount: () => null });
  const viewer = { getClip: () => clip };
  return {
    panel, clip: () => clip,
    display: () => (panel.element as unknown as FakeEl & { style: { display: string } }).style.display,
    /** A scan opens, and the visible scans reach `to`. True when the box was fitted. */
    open: (to: number) => { extent = to; return showClipPanel(viewer, panel); },
  };
}

describe('the Clip panel when a scan opens', () => {
  it('is shown with the box fitted to the first scan, and refitted when another opens', async () => {
    const s = await scene();
    expect(s.open(10)).toBe(true);
    expect(s.display()).toBe('');
    expect(s.panel.box.max).toEqual([10, 10, 10]);
    expect(s.open(50)).toBe(true);
    expect(s.panel.box.max).toEqual([50, 50, 50]);
  });

  it('keeps a box the user set and turned off', async () => {
    const s = await scene();
    s.open(10);
    s.panel.adoptBounds(OWN);
    s.panel.clear();
    expect(s.open(50)).toBe(false);
    expect(s.panel.box).toEqual(OWN.box);
    expect(s.panel.enabled).toBe(false);
    expect(s.panel.turnedOff).toEqual({ ...OWN, enabled: false });
  });

  it('keeps a clip that is on', async () => {
    const s = await scene();
    s.open(10);
    s.panel.adoptBounds(OWN);
    expect(s.open(50)).toBe(false);
    expect(s.clip()).toEqual(OWN);
  });

  it('refits a fitted box that was only turned on and off', async () => {
    const s = await scene();
    s.open(10);
    s.panel.toggleEnabled();
    s.panel.toggleEnabled();
    expect(s.open(50)).toBe(true);
    expect(s.panel.box.max).toEqual([50, 50, 50]);
  });

  it('is shown again with a fitted box after the scene state was cleared', async () => {
    const s = await scene();
    s.open(10);
    s.panel.setState({ ...OWN, enabled: false });
    s.panel.setVisible(false);
    expect(s.display()).toBe('none');
    expect(s.open(10)).toBe(true);
    expect(s.display()).toBe('');
    expect(s.panel.box.max).toEqual([10, 10, 10]);
    expect(s.panel.turnedOff).toBeNull();
  });
});
