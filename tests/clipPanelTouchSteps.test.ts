/**
 * clipPanelTouchSteps.test.ts: stepping and reading the bounds on a phone.
 *
 *   - On a touch screen each bound has − and + buttons: a tap steps by the fine
 *     amount and applies, a long press steps by the Shift amount and repeats
 *     until the finger lifts or the gesture is cancelled.
 *   - Without touch steps the grid is unchanged (six fields, no buttons).
 *   - Under the frame line, the scene origin is named in the CRS's own axes so
 *     a local bound can be read as a world coordinate; no line when there is
 *     no origin.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import type { ClipBox } from '../src/render/clip/clipBox';
import { FakeEl, installFakeDom } from './support/measurePanelDom';
import { originText } from '../src/ui/ClipPanel';

beforeAll(() => {
  installFakeDom();
  (globalThis as unknown as Record<string, unknown>).HTMLInputElement ??= class {};
});
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

type Field = FakeEl & { value: string };
const BOX: ClipBox = { box: { min: [0, 0, 0], max: [10, 10, 10] }, mode: 'keep-inside', enabled: true };

async function make(touchSteps: boolean, units: readonly [string, string, string] = ['m', 'm', 'm']) {
  const { ClipPanel } = await import('../src/ui/ClipPanel');
  const applied: (ClipBox | null)[] = [];
  const panel = new ClipPanel({
    onApply: (c) => applied.push(c),
    fitBounds: () => ({ min: [0, 0, 0], max: [10, 10, 10] }),
    keptCount: () => ({ kept: 1, total: 2 }),
    units: () => units,
    touchSteps,
  });
  panel.adoptBounds(BOX);
  applied.length = 0;
  const root = panel.element as unknown as FakeEl;
  const nums = root.querySelectorAll('.olv-clip-num') as Field[];
  const steps = root.querySelectorAll('.olv-clip-step');
  const byLabel = (l: string) => steps.find((b) => b.getAttribute('aria-label') === l)!;
  return { panel, applied, root, nums, steps, byLabel };
}

describe('touch step buttons', () => {
  it('puts a − and + beside each of the six bounds, named with the step', async () => {
    const t = await make(true);
    expect(t.nums).toHaveLength(6);
    expect(t.steps).toHaveLength(12);
    expect(t.byLabel('X min down 0.1 m')).toBeTruthy();
    expect(t.byLabel('Z max up 0.1 m')).toBeTruthy();
    for (const b of t.steps) expect(b.getAttribute('type')).toBe('button');
  });

  it('a tap steps the bound by the fine amount and applies', async () => {
    const t = await make(true);
    t.byLabel('X min up 0.1 m').click();
    expect(t.nums[0].value).toBe('0.100');
    expect(t.applied.at(-1)?.box.min[0]).toBeCloseTo(0.1);
    t.byLabel('Y max down 0.1 m').click();
    expect(t.nums[3].value).toBe('9.900');
  });

  it('a long press steps by the Shift amount and repeats until the finger lifts', async () => {
    const t = await make(true);
    const plus = t.byLabel('X max up 0.1 m');
    plus.dispatchEvent({ type: 'pointerdown', pointerId: 1, button: 0 });
    vi.advanceTimersByTime(500);
    expect(t.nums[1].value).toBe('11.000');
    vi.advanceTimersByTime(300);
    expect(t.nums[1].value).toBe('12.000');
    plus.dispatchEvent({ type: 'pointerup', pointerId: 1 });
    // The click that follows a long press does not add a fine step.
    plus.click();
    vi.advanceTimersByTime(1000);
    expect(t.nums[1].value).toBe('12.000');
  });

  it('a cancelled press stops repeating', async () => {
    const t = await make(true);
    const minus = t.byLabel('Z min down 0.1 m');
    minus.dispatchEvent({ type: 'pointerdown', pointerId: 1, button: 0 });
    vi.advanceTimersByTime(500);
    minus.dispatchEvent({ type: 'pointercancel', pointerId: 1 });
    vi.advanceTimersByTime(2000);
    expect(t.nums[4].value).toBe('-1.000');
  });

  it('a long press is not a tap: lifting early gives one fine step from the click', async () => {
    const t = await make(true);
    const plus = t.byLabel('X min up 0.1 m');
    plus.dispatchEvent({ type: 'pointerdown', pointerId: 1, button: 0 });
    vi.advanceTimersByTime(200);
    plus.dispatchEvent({ type: 'pointerup', pointerId: 1 });
    plus.click();
    vi.advanceTimersByTime(1000);
    expect(t.nums[0].value).toBe('0.100');
  });

  it('names the degree step in degrees', async () => {
    const t = await make(true, ['°', '°', 'm']);
    expect(t.byLabel('X min down 0.000001°')).toBeTruthy();
    expect(t.byLabel('Z min down 0.1 m')).toBeTruthy();
  });

  it('adds nothing without touch steps', async () => {
    const t = await make(false);
    expect(t.nums).toHaveLength(6);
    expect(t.steps).toHaveLength(0);
  });
});

describe('the scene origin under the frame line', () => {
  it('names the origin in the CRS axes', () => {
    expect(originText([512000, 4180000, 0], { x: 'Easting', y: 'Northing', z: 'Height (datum unknown)', xUnit: ' m', yUnit: ' m', zUnit: ' m' }))
      .toBe('Scene origin: Easting 512000.000 m, Northing 4180000.000 m, Height (datum unknown) 0.000 m. Add it to a bound to read the world coordinate.');
  });

  it('keeps degrees for a geographic frame', () => {
    expect(originText([-105.25, 40.5, 1600], { x: 'Longitude', y: 'Latitude', z: 'Height (datum unknown)', xUnit: '°', yUnit: '°', zUnit: ' m' }))
      .toBe('Scene origin: Longitude -105.2500000°, Latitude 40.5000000°, Height (datum unknown) 1600.000 m. Add it to a bound to read the world coordinate.');
  });

  it('says nothing with no origin shift', () => {
    expect(originText(null, { x: 'X', y: 'Y', z: 'Z', xUnit: '', yUnit: '', zUnit: '' })).toBe('');
    expect(originText([0, 0, 0], { x: 'X', y: 'Y', z: 'Z', xUnit: '', yUnit: '', zUnit: '' })).toBe('');
  });

  it('shows the line in Advanced when the panel is given an origin', async () => {
    const { ClipPanel } = await import('../src/ui/ClipPanel');
    const panel = new ClipPanel({
      onApply: () => undefined,
      fitBounds: () => null,
      keptCount: () => null,
      units: () => ['m', 'm', 'm'],
      origin: () => ({ value: [100, 200, 0], labels: { x: 'Easting', y: 'Northing', z: 'Z', xUnit: ' m', yUnit: ' m', zUnit: ' m' } }),
    });
    panel.setVisible(true);
    const line = (panel.element as unknown as FakeEl).querySelectorAll('.olv-clip-origin')[0];
    expect(line.textContent).toMatch(/^Scene origin: Easting 100\.000 m, Northing 200\.000 m, Z 0\.000 m\./);
    expect(line.classList.contains('olv-hidden')).toBe(false);
  });
});
