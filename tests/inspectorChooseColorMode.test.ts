/**
 * The result card's Show class colours picks the Class chip the way a press
 * on it would: the chip reads as chosen and the host's colour handler runs.
 * A mode the rail does not offer is refused, so nothing changes.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { Inspector } from '../src/ui/Inspector';
import { FakeEl } from './support/measurePanelDom';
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
  (globalThis as unknown as { window: Record<string, unknown> }).window.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
});

describe('Inspector.chooseColorMode', () => {
  it('chooses an offered mode as a chip press does', () => {
    const onColorMode = vi.fn();
    const ins = new Inspector({ ...fakeCallbacks(), onColorMode });
    ins.setColorModes(['elevation', 'rgb', 'classification'], 'rgb');
    expect(ins.chooseColorMode('classification')).toBe(true);
    expect(onColorMode).toHaveBeenCalledWith('classification');
    const pressed = (ins.element as unknown as FakeEl).querySelectorAll('button').filter((b) => b.getAttribute('aria-pressed') === 'true');
    expect(pressed.map((b) => b.textContent)).toContain('Class');
  });

  it('refuses a mode the rail does not offer', () => {
    const onColorMode = vi.fn();
    const ins = new Inspector({ ...fakeCallbacks(), onColorMode });
    ins.setColorModes(['elevation', 'rgb'], 'rgb');
    expect(ins.chooseColorMode('classification')).toBe(false);
    expect(onColorMode).not.toHaveBeenCalled();
  });
});
