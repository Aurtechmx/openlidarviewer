/**
 * clipPanelGuidance.test.ts: what the Clip page tells the user to do next.
 *
 *   - With clipping off, the readout names the first useful step: draw a box
 *     while the box is still the fitted scan, or turn the clip back on once a
 *     box of the user's own is held.
 *   - A pair that was not applied says what was typed and that Esc puts it back.
 *   - The collapse button reports whether the panel is open, and the mode pills
 *     sit in a named group.
 *   - The toast after a box becomes the clip says the box stays in Measurements.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import type { ClipBox } from '../src/render/clip/clipBox';
import { FakeEl, installFakeDom } from './support/measurePanelDom';
import { boxClipToast, useBoxAsClip } from '../src/app/boxToClip';

beforeAll(() => {
  installFakeDom();
  (globalThis as unknown as Record<string, unknown>).HTMLInputElement ??= class {};
});
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

type Field = FakeEl & { value: string };

async function make(withDraw = true) {
  const { ClipPanel } = await import('../src/ui/ClipPanel');
  const panel = new ClipPanel({
    onApply: () => undefined,
    fitBounds: () => ({ min: [0, 0, 0], max: [10, 10, 10] }),
    keptCount: () => ({ kept: 1, total: 2 }),
    units: () => ['m', 'm', 'm'],
  });
  if (withDraw) panel.setOnDrawBox(() => undefined);
  const root = panel.element as unknown as FakeEl;
  const readout = () => root.querySelectorAll('.olv-clip-readout')[0].textContent;
  const nums = root.querySelectorAll('.olv-clip-num') as Field[];
  const error = () => root.querySelectorAll('.olv-clip-error')[0].textContent;
  return { panel, root, readout, nums, error };
}

const OFF: ClipBox = { box: { min: [1, 1, 1], max: [5, 5, 5] }, mode: 'keep-inside', enabled: false };

describe('the readout while clipping is off', () => {
  it('points at Draw clipping box while the box is the fitted scan', async () => {
    const t = await make();
    t.panel.fitToScan();
    expect(t.readout()).toBe('Clipping is off. To clip to part of the scan, use Draw clipping box, then Isolate this box. Or type bounds under Advanced.');
  });

  it('points at Advanced alone when there is no Draw clipping box', async () => {
    const t = await make(false);
    t.panel.fitToScan();
    expect(t.readout()).toBe('Clipping is off. Type bounds under Advanced, then tick "Clip the scan to this box".');
  });

  it('says the box is kept once the user has a box of their own', async () => {
    const t = await make();
    t.panel.adoptBounds({ ...OFF, enabled: true });
    t.panel.clear();
    expect(t.readout()).toBe('Clipping is off. The box is kept. Tick "Clip the scan to this box" to clip again.');
  });

  it('goes back to the draw step after Fit to scan', async () => {
    const t = await make();
    t.panel.adoptBounds(OFF);
    t.panel.fitToScan();
    expect(t.readout()).toMatch(/use Draw clipping box/);
  });

  it('keeps the draw step after a handle drag that was cancelled', async () => {
    const t = await make();
    t.panel.fitToScan();
    t.panel.previewBounds({ min: [0, 0, 0], max: [12, 10, 10] });
    t.panel.cancelPreview({ min: [0, 0, 0], max: [10, 10, 10] });
    expect(t.readout()).toMatch(/use Draw clipping box/);
    expect(t.nums[1].value).toBe('10.000');
  });

  it('counts a finished handle drag as a box of the user\'s own', async () => {
    const t = await make();
    t.panel.fitToScan();
    t.panel.previewBounds({ min: [0, 0, 0], max: [12, 10, 10] });
    t.panel.offerUndoResize({ min: [0, 0, 0], max: [10, 10, 10] });
    expect(t.readout()).toMatch(/The box is kept/);
  });

  it('counts typed bounds as a box of the user\'s own', async () => {
    const t = await make();
    t.panel.fitToScan();
    t.nums[0].value = '2';
    t.nums[0].dispatchEvent({ type: 'change' });
    expect(t.readout()).toMatch(/The box is kept/);
  });
});

describe('a pair that was not applied', () => {
  it('repeats the typed values and names Esc', async () => {
    const t = await make();
    t.panel.adoptBounds({ ...OFF, enabled: true });
    t.nums[0].value = '6';
    t.nums[0].dispatchEvent({ type: 'change' });
    expect(t.error()).toBe('X min is above X max (6.000 > 5.000). Not applied; the clip keeps X 1.000 to 5.000. Press Esc to put the fields back.');
  });

  it('names Esc for an empty field too', async () => {
    const t = await make();
    t.panel.adoptBounds({ ...OFF, enabled: true });
    t.nums[1].value = '';
    t.nums[1].dispatchEvent({ type: 'change' });
    expect(t.error()).toMatch(/is empty or not a number\. Not applied; .* Press Esc to put the fields back\.$/);
  });
});

describe('screen-reader state', () => {
  it('the collapse button reports open and folded', async () => {
    const t = await make();
    const btn = t.root.querySelectorAll('.olv-collapse-toggle')[0];
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    btn.dispatchEvent({ type: 'click', stopPropagation() {} });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    t.panel.adoptBounds(OFF);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
  });

  it('the mode pills sit in a named group', async () => {
    const t = await make();
    const row = t.root.querySelectorAll('.olv-clip-mode')[0];
    expect(row.getAttribute('role')).toBe('group');
    expect(row.getAttribute('aria-label')).toBe('Clip mode');
  });
});

describe('the toast after a box becomes the clip', () => {
  it('says the box stays in Measurements, by name', () => {
    expect(boxClipToast('footprint', 'Box 3')).toMatch(/Box 3 stays in Measurements\. Deleting it does not change the clip\.$/);
    expect(boxClipToast(null, 'Box 1')).toMatch(/Box 1 stays in Measurements/);
    expect(boxClipToast('flat')).toMatch(/The box stays in Measurements\. Deleting it does not change the clip\.$/);
  });

  it('takes the name from the measurement', () => {
    const toasts: string[] = [];
    useBoxAsClip({
      measurements: () => [{ id: 'm1', kind: 'box', name: 'Box 2', points: [[0, 0, 0], [4, 4, 4]] }],
      activeLayerId: () => null, layerCount: () => 1,
      adoptClip: () => undefined, openClipPage: () => undefined, toast: (m) => toasts.push(m),
    }, 'm1');
    expect(toasts[0]).toMatch(/Box 2 stays in Measurements/);
  });
});
