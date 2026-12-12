/**
 * measurePanelTrustWhy.test.ts
 *
 * The trust dot says why a result is graded as it is on every device. A title
 * tooltip never shows on a touch screen, so the dot is a button that opens the
 * caption and reasons in a line under the row. An area headline names which
 * area it is, as the label in the scene does.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));

import { MeasurePanel } from '../src/ui/MeasurePanel';
import type { MeasurementSummary } from '../src/render/measure/MeasureController';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});

const panel = () => new MeasurePanel({ onDelete: () => {}, onRename: () => {}, onExport: () => {}, onImport: () => {}, getUnitSystem: () => 'metric' });
const trust = { grade: 'yellow', caption: 'Loosely supported', reasons: ['Sparse returns near an endpoint', 'No coordinate system'], presentable: true };

describe('the trust dot', () => {
  it('is a button that opens the caption and reasons inline, and stays open across an update', () => {
    const p = panel();
    const rows = [{ id: 'a', kind: 'distance', name: 'Distance 1', value: '4 m', trust }] as unknown as MeasurementSummary[];
    p.update(rows);
    const root = p.element as unknown as FakeEl;
    const dot = root.querySelectorAll('.olv-mp-trust')[0]!;
    expect(dot.tagName).toBe('button');
    expect(dot.getAttribute('aria-expanded')).toBe('false');
    expect(dot.getAttribute('aria-label')).toBe('Trust yellow: Loosely supported. Show why');
    const why = () => root.querySelectorAll('.olv-mp-trust-why')[0]! as unknown as FakeEl & { hidden: boolean };
    expect(why().hidden).toBe(true);
    dot.dispatchEvent({ type: 'click' });
    expect(why().hidden).toBe(false);
    expect(dot.getAttribute('aria-expanded')).toBe('true');
    expect(why().textContent).toContain('Loosely supported');
    expect(why().textContent).toContain('Sparse returns near an endpoint');
    expect(why().textContent).toContain('No coordinate system');
    p.update(rows);
    expect(why().hidden).toBe(false);
    expect(root.querySelectorAll('.olv-mp-trust')[0]!.getAttribute('aria-expanded')).toBe('true');
    root.querySelectorAll('.olv-mp-trust')[0]!.dispatchEvent({ type: 'click' });
    expect(why().hidden).toBe(true);
  });
});

describe('an area headline', () => {
  it('says it is the plane area, without changing the figure', () => {
    const p = panel();
    const areaMetrics = { horizontalM2: 12, planarM2: 12, perimeterM: 14, vertexCount: 4, mixedUnits: false };
    p.update([{ id: 'r', kind: 'area', name: 'Area 1', value: '12.0 m²', areaMetrics }] as unknown as MeasurementSummary[]);
    const root = p.element as unknown as FakeEl;
    expect(root.querySelectorAll('.olv-mp-value')[0]!.textContent).toBe('12.0 m²');
    expect(root.querySelectorAll('.olv-mp-value-kind')[0]!.textContent).toBe('plane');
  });

  it('adds nothing to an area that reports no number', () => {
    const p = panel();
    p.update([{ id: 'r', kind: 'area', name: 'Area 1', value: 'no area: the ring crosses itself' }] as unknown as MeasurementSummary[]);
    expect((p.element as unknown as FakeEl).querySelectorAll('.olv-mp-value-kind')).toHaveLength(0);
  });
});
