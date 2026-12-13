/**
 * measurePanelRowLayout.test.ts: the headline row of a Measurements entry is
 * built so a narrow panel wraps whole items. The value, the "plane" chip and
 * the trust dot travel as one group; a figure and its unit are one unbroken
 * part of the value; the row's actions are quiet text buttons.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));

import { MeasurePanel } from '../src/ui/MeasurePanel';
import type { MeasurementSummary } from '../src/render/measure/MeasureController';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});

const areaMetrics = { horizontalM2: 256, planarM2: 256, perimeterM: 64, vertexCount: 4, mixedUnits: false };
const trust = { grade: 'green', caption: 'Well supported', reasons: [], presentable: true };
const rows = [
  { id: 'a', kind: 'area', name: 'Area 1', value: '256.00 m²', areaMetrics, trust },
  { id: 'b', kind: 'box', name: 'Box 1', value: '5.46 m × 11.53 m × 14.13 m · 889.54 m³' },
  { id: 'c', kind: 'distance', name: 'Distance 1', value: 'not combined: the points sit on layers with different up axes' },
] as unknown as MeasurementSummary[];

function mount() {
  const panel = new MeasurePanel({
    onDelete: () => {}, onRename: () => {}, onExport: () => {}, onImport: () => {},
    getUnitSystem: () => 'metric', onCopy: () => {}, onAnalyseArea: () => {}, onCheckAreaReceipt: () => {},
  });
  panel.update(rows);
  const root = panel.element as unknown as FakeEl;
  return { panel, root, row: (i: number) => root.querySelectorAll('.olv-mp-row')[i]! as unknown as FakeEl };
}
const has = (n: FakeEl, c: string): boolean => n.classList.contains(c);

describe('a Measurements headline row', () => {
  it('groups the value with its plane chip and trust dot, so they wrap as one item', () => {
    const { row } = mount();
    const area = row(0);
    const reading = area.children.find((c) => has(c, 'olv-mp-reading'))!;
    expect(reading).toBeDefined();
    expect(reading.children.map((c) => c.className.split(' ')[0])).toEqual(['olv-mp-value', 'olv-mp-value-kind', 'olv-mp-trust']);
    // Nothing of the group is left loose in the row.
    for (const c of ['olv-mp-value', 'olv-mp-value-kind', 'olv-mp-trust']) {
      expect(area.children.some((k) => has(k, c)), c).toBe(false);
    }
    // The row still reads name, reading, actions.
    const order = area.children.map((c) => c.className.split(' ')[0]);
    expect(order.indexOf('olv-mp-name')).toBeLessThan(order.indexOf('olv-mp-reading'));
    expect(order.indexOf('olv-mp-reading')).toBeLessThan(order.indexOf('olv-mp-profile-pdf'));
  });

  it('keeps each figure and its unit in one part of the value', () => {
    const { row } = mount();
    const nums = (i: number): string[] =>
      (row(i).querySelectorAll('.olv-mp-num') as unknown as FakeEl[]).map((n) => n.textContent);
    expect(nums(0)).toEqual(['256.00 m²']);
    expect(nums(1)).toEqual(['5.46 m', '11.53 m', '14.13 m', '889.54 m³']);
    expect(nums(2)).toEqual([]);
    expect(row(0).querySelectorAll('.olv-mp-value')[0]!.textContent).toBe('256.00 m²');
    expect(row(2).querySelectorAll('.olv-mp-value')[0]!.textContent).toBe('not combined: the points sit on layers with different up axes');
  });

  it('marks a saved measurement with a done dot that assistive tech skips', () => {
    const dot = mount().row(0).querySelectorAll('.olv-mp-kind')[0]! as unknown as FakeEl;
    expect(has(dot, 'olv-lt-dot')).toBe(true);
    expect(has(dot, 'is-done')).toBe(true);
    expect(dot.getAttribute('aria-hidden')).toBe('true');
    expect(dot.title).toBe('area');
  });

  it('draws the row actions as quiet buttons', () => {
    const { root } = mount();
    for (const c of ['olv-mp-copy', 'olv-mp-use-clip', 'olv-mp-analyse-area', 'olv-mp-check-receipt']) {
      const b = root.querySelectorAll(`.${c}`)[0] as unknown as FakeEl | undefined;
      if (c === 'olv-mp-use-clip') { expect(b).toBeUndefined(); continue; }
      expect(b && has(b, 'olv-lt-quiet'), c).toBe(true);
    }
  });
});

describe('the Chain switch', () => {
  it('reports its state as pressed, not by its look alone', () => {
    const { root } = mount();
    const chain = (root.querySelectorAll('.olv-mp-action') as unknown as FakeEl[]).find((b) => b.textContent === 'Chain')!;
    expect(chain.getAttribute('aria-pressed')).toBe('false');
    chain.dispatchEvent({ type: 'click' });
    expect(chain.getAttribute('aria-pressed')).toBe('true');
    chain.dispatchEvent({ type: 'click' });
    expect(chain.getAttribute('aria-pressed')).toBe('false');
  });
});
