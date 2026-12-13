/**
 * The Inspector's intensity filter names its scope (every scan, range from the
 * visible scans) and keeps a window the user set when that range moves.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { Inspector, intensityScopeText } from '../src/ui/Inspector';
import { FakeEl, byClass } from './support/measurePanelDom';
import { installInspectorFakeDom, fakeCallbacks } from './helpers/inspectorLazyHarness';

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
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };
});

function harness() {
  const onInten = vi.fn();
  const ins = new Inspector({ ...fakeCallbacks(), onIntensityFilter: onInten });
  const root = ins.element as unknown as FakeEl;
  const scope = byClass(root, 'olv-range-scope')!;
  let section: FakeEl | null = scope;
  while (section && !section.classList.contains('olv-section')) section = section.parent;
  const inputs = section!.querySelectorAll('input');
  return {
    ins,
    onInten,
    scope,
    hidden: () => section!.classList.contains('olv-hidden'),
    active: () => section!.classList.contains('olv-filter-active'),
    min: inputs[0]!,
    max: inputs[1]!,
  };
}

describe('intensity filter scope line', () => {
  it('names the range and how many visible scans it covers', () => {
    expect(intensityScopeText({ min: 100.4, max: 3999.2, layers: 2 })).toBe('Range 100 to 4000 from 2 visible scans');
    expect(intensityScopeText({ min: 0, max: 255, layers: 1 })).toBe('Range 0 to 255 from 1 visible scan');
    expect(intensityScopeText({ min: 0, max: 255 })).toBe('Range 0 to 255');
  });

  it('is hidden with no extent and shown with the scope once seeded', () => {
    const h = harness();
    expect(h.hidden()).toBe(true);
    h.ins.setIntensityExtent({ min: 100, max: 4000, layers: 2 });
    expect(h.hidden()).toBe(false);
    expect(h.scope.textContent).toBe('Range 100 to 4000 from 2 visible scans');
    expect(h.scope.title).toContain('every scan');
    expect(h.min.value).toBe('100');
    expect(h.max.value).toBe('4000');
    h.ins.setIntensityExtent(null);
    expect(h.hidden()).toBe(true);
  });

  it('updates the count when the range is unchanged but the scan count moves', () => {
    const h = harness();
    h.ins.setIntensityExtent({ min: 0, max: 255, layers: 1 });
    h.ins.setIntensityExtent({ min: 0, max: 255, layers: 3 });
    expect(h.scope.textContent).toBe('Range 0 to 255 from 3 visible scans');
  });

  it('keeps an active window when the range moves and shows the new bounds', () => {
    const h = harness();
    h.ins.setIntensityExtent({ min: 100, max: 400, layers: 1 });
    h.ins.restoreIntensityFilter([150, 300]);
    expect(h.onInten).toHaveBeenLastCalledWith([150, 300]);
    h.ins.setIntensityExtent({ min: 100, max: 4000, layers: 2 });
    expect(h.onInten).toHaveBeenLastCalledWith([150, 300]); // the window was not cleared
    expect(h.min.value).toBe('150');
    expect(h.max.value).toBe('300');
    expect(h.active()).toBe(true);
    expect(h.scope.textContent).toBe('Range 100 to 4000 from 2 visible scans');
  });

  it('reseeds the fields when no window is active', () => {
    const h = harness();
    h.ins.setIntensityExtent({ min: 100, max: 400, layers: 1 });
    h.ins.setIntensityExtent({ min: 100, max: 4000, layers: 2 });
    expect(h.min.value).toBe('100');
    expect(h.max.value).toBe('4000');
    expect(h.active()).toBe(false);
  });

  it('does not apply a window that covers the whole range, so points with no intensity stay drawn', () => {
    const h = harness();
    h.ins.setIntensityExtent({ min: 100, max: 300, layers: 1 });
    h.ins.restoreIntensityFilter([0, 400]);
    expect(h.onInten).toHaveBeenLastCalledWith(null);
    expect(h.active()).toBe(false);
    h.ins.restoreIntensityFilter([0, 1]);
    expect(h.onInten).toHaveBeenLastCalledWith([0, 1]);
    expect(h.active()).toBe(true);
  });

  it('turns a kept window off when the range moves inside it', () => {
    const h = harness();
    h.ins.setIntensityExtent({ min: 100, max: 4000, layers: 2 });
    h.ins.restoreIntensityFilter([150, 300]);
    expect(h.active()).toBe(true);
    h.ins.setIntensityExtent({ min: 160, max: 250, layers: 1 });
    expect(h.onInten).toHaveBeenLastCalledWith(null);
    expect(h.active()).toBe(false);
  });
});
