/**
 * clipPanelApply.test.ts — ClipPanel's apply path (spec 6B) and its public
 * `adoptBounds` entry used by "Use as clipping region" (spec 3).
 *
 *   - geometry reaches the renderer on EVERY applied edit, immediately;
 *   - only the kept-point count is debounced; meanwhile the last figure stays,
 *     dimmed and marked busy (never the old number as current), or the
 *     readout says it is counting when there is no figure yet;
 *   - a generation token drops a pending count on any newer change, hide,
 *     invalidation or dispose, so a stale count never lands;
 *   - adoptBounds syncs checkbox, numeric bounds, mode and readout.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import type { ClipBox } from '../src/render/clip/clipBox';
import { clipOn, clipReadoutShown, clipScope, clipTurnOff } from '../src/render/clip/clipScope';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom();
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement ??= class {};
});
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function make() {
  const { ClipPanel, CLIP_COUNT_DEBOUNCE_MS } = await import('../src/ui/ClipPanel');
  const applied: (ClipBox | null)[] = [];
  let counts = 0;
  let kept = 10;
  const panel = new ClipPanel({
    onApply: (c) => applied.push(c),
    fitBounds: () => ({ min: [0, 0, 0], max: [10, 10, 10] }),
    keptCount: () => { counts++; return { kept, total: 100 }; },
  });
  const root = panel.element as unknown as FakeEl;
  const readout = root.querySelectorAll('.olv-export-fullres-hint')[0];
  const inputs = root.querySelectorAll('.olv-clip-num') as unknown as (FakeEl & { value: string })[];
  const checkbox = root.querySelectorAll('.olv-clip-enable')[0].querySelectorAll('input')[0] as unknown as { checked: boolean };
  applied.length = 0;
  return {
    panel, applied, readout, inputs, checkbox, wait: CLIP_COUNT_DEBOUNCE_MS,
    counts: () => counts, setKept: (k: number) => { kept = k; },
  };
}

const clip = (min: number[], max: number[], mode: ClipBox['mode'] = 'keep-inside'): ClipBox =>
  ({ box: { min: min as [number, number, number], max: max as [number, number, number] }, mode, enabled: true });

describe('ClipPanel.turnedOff', () => {
  it('is the box the user set, once the clip is off, and none while it is on', async () => {
    const t = await make();
    t.panel.adoptBounds(clip([1, 2, 3], [4, 5, 6], 'keep-outside'));
    expect(t.panel.turnedOff).toBeNull();
    t.panel.clear();
    expect(t.panel.turnedOff).toEqual({ ...clip([1, 2, 3], [4, 5, 6], 'keep-outside'), enabled: false });
    t.panel.setState({ ...clip([7, 7, 7], [8, 8, 8]), enabled: false });
    expect(t.panel.turnedOff!.box.min).toEqual([7, 7, 7]);
  });

  it('is none once the scan is closed, whether the clip was on or off', async () => {
    for (const on of [true, false]) {
      const t = await make();
      t.panel.adoptBounds(clip([1, 2, 3], [4, 5, 6]));
      if (!on) t.panel.clear();
      t.panel.setVisible(false);
      expect(t.panel.turnedOff).toBeNull();
    }
  });

  it('is none for the box fitted to the scan', async () => {
    const t = await make();
    t.panel.fitToScan();
    expect(t.panel.turnedOff).toBeNull();
  });
});

describe('ClipPanel.adoptBounds', () => {
  it('goes through the normal apply path and syncs every control', async () => {
    const t = await make();
    t.panel.adoptBounds(clip([1, 2, 3], [4, 5, 6]));
    expect(t.applied).toEqual([clip([1, 2, 3], [4, 5, 6])]);
    expect(t.panel.enabled).toBe(true);
    expect(t.panel.element.classList.contains('olv-collapsed')).toBe(false);
    expect(t.checkbox.checked).toBe(true);
    // min/max inputs are laid out X min, X max, Y min, ...; three decimals.
    expect(t.inputs.map((i) => i.value)).toEqual(['1.000', '4.000', '2.000', '5.000', '3.000', '6.000']);
    vi.advanceTimersByTime(t.wait);
    expect(t.readout.textContent).toBe('10 of 100 points kept.');
    expect(clipScope()).toEqual({ kept: 10, total: 100, mode: 'keep-inside' });
  });

  it('then behaves like any clip: Outside switch and numeric edits re-apply', async () => {
    const t = await make();
    t.panel.adoptBounds(clip([0, 0, 0], [1, 1, 1]));
    const outside = (t.panel.element as unknown as FakeEl).querySelectorAll('.olv-bc-pill').find((b) => b.textContent === 'Keep outside')!;
    outside.click();
    expect(t.applied.at(-1)?.mode).toBe('keep-outside');
    t.inputs[1].value = '7';
    t.inputs[1].dispatchEvent({ type: 'change' });
    expect(t.applied.at(-1)?.box.max[0]).toBe(7);
    expect(t.applied.at(-1)?.mode).toBe('keep-outside');
  });
});

describe('ClipPanel.moveBy', () => {
  it('moves the bounds and the fields, and applies nothing: the viewer holds the moved clip', async () => {
    const t = await make();
    t.panel.adoptBounds(clip([1, 2, 3], [4, 5, 6]));
    t.applied.length = 0;
    t.panel.moveBy([10, 20, 30]);
    expect(t.applied).toEqual([]);
    expect(t.panel.enabled).toBe(true);
    expect(t.panel.box).toEqual({ min: [11, 22, 33], max: [14, 25, 36] });
    expect(t.inputs.map((i) => i.value)).toEqual(['11.000', '14.000', '22.000', '25.000', '33.000', '36.000']);
  });

  it('moves the box kept while the clip is off, which is applied when the clip is turned on', async () => {
    const t = await make();
    t.panel.adoptBounds(clip([1, 2, 3], [4, 5, 6]));
    t.panel.clear();
    const text = t.readout.textContent;
    t.panel.moveBy([10, 20, 30]);
    expect(t.readout.textContent).toBe(text);
    t.panel.toggleEnabled();
    expect(t.applied.at(-1)).toEqual(clip([11, 22, 33], [14, 25, 36]));
  });

  it('leaves a box fitted to the scan as one the user did not set', async () => {
    const t = await make();
    t.panel.fitToScan();
    const text = t.readout.textContent;
    t.panel.moveBy([1, 0, 0]);
    expect(t.readout.textContent).toBe(text);
  });
});

describe('ClipPanel responsiveness (spec 6B)', () => {
  it('applies geometry immediately on every step and counts once after a burst', async () => {
    const t = await make();
    t.panel.adoptBounds(clip([0, 0, 0], [1, 1, 1]));
    const base = t.counts();
    t.applied.length = 0;
    // A browser spin (a plain input event, no inputType) applies at once.
    for (const v of ['2', '3', '4']) {
      t.inputs[1].value = v;
      t.inputs[1].dispatchEvent({ type: 'input' });
    }
    expect(t.applied.map((c) => c?.box.max[0])).toEqual([2, 3, 4]);
    // No figure has landed yet for this clip, so the readout says it is counting.
    expect(t.readout.textContent).toBe('Counting the kept points…');
    vi.advanceTimersByTime(t.wait);
    expect(t.counts()).toBe(base + 1);
    expect(t.readout.textContent).toBe('10 of 100 points kept.');
  });

  it('a recount keeps the last figure on screen, dimmed and busy, until the new one lands', async () => {
    const t = await make();
    t.panel.adoptBounds(clip([0, 0, 0], [1, 1, 1]));
    vi.advanceTimersByTime(t.wait);
    const ro = t.readout as unknown as FakeEl;
    expect(ro.classList.contains('is-stale')).toBe(false);
    t.setKept(55);
    t.panel.adoptBounds(clip([0, 0, 0], [2, 2, 2]));
    // The old figure stays, but marked as not current.
    expect(t.readout.textContent).toBe('10 of 100 points kept.');
    expect(ro.classList.contains('is-stale')).toBe(true);
    expect(ro.getAttribute('aria-busy')).toBe('true');
    vi.advanceTimersByTime(t.wait - 1);
    t.setKept(77);
    t.panel.adoptBounds(clip([0, 0, 0], [3, 3, 3]));
    vi.advanceTimersByTime(t.wait);
    expect(t.readout.textContent).toBe('77 of 100 points kept.');
    expect(ro.classList.contains('is-stale')).toBe(false);
    expect(ro.getAttribute('aria-busy')).toBeNull();
  });

  it('hide, dispose and setState drop a pending count', async () => {
    for (const kill of ['hide', 'dispose', 'restore'] as const) {
      const t = await make();
      t.panel.adoptBounds(clip([0, 0, 0], [1, 1, 1]));
      const before = t.counts();
      if (kill === 'hide') t.panel.setVisible(false);
      else if (kill === 'dispose') t.panel.dispose();
      else t.panel.setState({ ...clip([0, 0, 0], [1, 1, 1]), enabled: false });
      vi.advanceTimersByTime(t.wait * 2);
      expect(t.counts()).toBe(before);
    }
  });

  it('records that the clip is on and its side even before a count lands, and clears it when off', async () => {
    const t = await make();
    t.panel.adoptBounds(clip([0, 0, 0], [1, 1, 1], 'keep-outside'));
    expect(clipOn()).toBe('keep-outside');
    t.panel.clear();
    expect(clipOn()).toBeNull();
  });

  it('registers the strip Turn off, and dispose clears the registration', async () => {
    const t = await make();
    t.panel.adoptBounds(clip([0, 0, 0], [1, 1, 1]));
    expect(clipTurnOff()).toBeTypeOf('function');
    clipTurnOff()!();
    expect(t.panel.enabled).toBe(false);
    t.panel.dispose();
    expect(clipTurnOff()).toBeNull();
  });

  it('registers whether its polite readout is on screen, and dispose clears the registration', async () => {
    const t = await make();
    const readout = t.readout as unknown as { isConnected: boolean; checkVisibility: () => boolean };
    let visible = true;
    readout.isConnected = true;
    readout.checkVisibility = () => visible;
    expect(clipReadoutShown()).toBe(true);
    visible = false;
    expect(clipReadoutShown()).toBe(false);
    visible = true;
    readout.isConnected = false;
    expect(clipReadoutShown()).toBe(false);
    readout.isConnected = true;
    t.panel.dispose();
    expect(clipReadoutShown()).toBe(false);
  });

  it('invalidateCount recounts against the new data', async () => {
    const t = await make();
    t.panel.adoptBounds(clip([0, 0, 0], [1, 1, 1]));
    vi.advanceTimersByTime(t.wait);
    t.setKept(3);
    t.panel.invalidateCount();
    expect(t.readout.textContent).toBe('10 of 100 points kept.');
    expect((t.readout as unknown as FakeEl).classList.contains('is-stale')).toBe(true);
    vi.advanceTimersByTime(t.wait);
    expect(t.readout.textContent).toBe('3 of 100 points kept.');
  });

  it('invalidateCount with the clip off counts nothing', async () => {
    const t = await make();
    t.panel.adoptBounds({ ...clip([0, 0, 0], [1, 1, 1]), enabled: false });
    const before = t.counts();
    t.panel.invalidateCount();
    vi.advanceTimersByTime(t.wait * 2);
    expect(t.counts()).toBe(before);
  });
});
