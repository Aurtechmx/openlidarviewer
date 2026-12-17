/**
 * savedViewRename.test.ts
 *
 * Renaming a saved view rebuilt the whole list, so the Go or Delete button
 * under the pointer was replaced between mousedown and click and the click
 * was lost. A rename now updates that row in place.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { Inspector, type InspectorCallbacks } from '../src/ui/Inspector';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom();
  const g = globalThis as unknown as Record<string, unknown>;
  (g.document as Record<string, unknown>).createElementNS = (_ns: string, tag: string): FakeEl => new FakeEl(tag);
  g.window = { setTimeout, clearTimeout, localStorage: undefined, confirm: () => true };
  g.HTMLSelectElement = class {};
  g.HTMLTextAreaElement = class {};
});

function rig() {
  const noop = (): void => {};
  const names = ['View 1', 'View 2'];
  const calls: string[] = [];
  let inspector!: Inspector;
  const cb = {
    onColorMode: noop, onHeightPercentileTrim: noop, onPointSize: noop, onToggleVisible: noop, onRemove: noop,
    onSaveView: noop, onEdlToggle: noop,
    onEdlStrength: noop, onPointSizeMode: noop, onAntialiasing: noop, onLabelOverlayCap: noop, onTwoFingerTwist: noop,
    onNavigationPrefsChange: noop, onRgbAppearancePreset: noop, onEdlPreset: noop, onSkyPreset: noop,
    onWhiteBalance: noop, onAutoBalance: noop, onSplatMode: noop, onTerrainWorkflowPreset: noop,
    onApplyView: (i: number) => calls.push(`go:${i}`),
    onDeleteView: (i: number) => { calls.push(`delete:${i}`); names.splice(i, 1); inspector.setViews([...names]); },
    // As main.ts does: update the store, then hand the list back.
    onRenameView: vi.fn((i: number, name: string) => { names[i] = name; inspector.setViews([...names]); }),
  } as unknown as InspectorCallbacks;
  inspector = new Inspector(cb);
  inspector.setViews([...names]);
  const list = (inspector as unknown as { _viewList: FakeEl })._viewList;
  const rows = (): FakeEl[] => list.children.filter((c) => c.classList.contains('olv-view-row'));
  return { inspector, list, rows, calls, cb, names };
}

const part = (row: FakeEl, i: number): FakeEl => row.children[i] as FakeEl;

describe('renaming a saved view', () => {
  it('keeps the same row and button elements and updates their names', () => {
    const { rows, cb } = rig();
    const before = rows();
    const input = part(before[0]!, 0) as FakeEl & { value: string };
    input.value = 'Bench 1';
    input.dispatchEvent({ type: 'change' });
    expect(cb.onRenameView).toHaveBeenCalledWith(0, 'Bench 1');
    const after = rows();
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(part(after[0]!, 1).getAttribute('aria-label')).toBe('Go to Bench 1');
    expect(part(after[0]!, 2).getAttribute('aria-label')).toBe('Delete Bench 1');
    expect(part(after[0]!, 1).title).toBe('Glide the camera back to Bench 1');
  });

  it('the next click on Go or Delete acts once', () => {
    const { rows, calls } = rig();
    const input = part(rows()[0]!, 0) as FakeEl & { value: string };
    input.value = 'Bench 1';
    input.dispatchEvent({ type: 'change' });
    part(rows()[1]!, 1).click();
    expect(calls).toEqual(['go:1']);
    part(rows()[1]!, 2).click();
    expect(calls).toEqual(['go:1', 'delete:1']);
    expect(rows()).toHaveLength(1);
  });

  it('a second rename compares with the new name, and an empty name restores it', () => {
    const { rows, cb } = rig();
    const input = part(rows()[0]!, 0) as FakeEl & { value: string };
    input.value = 'Bench 1';
    input.dispatchEvent({ type: 'change' });
    input.value = 'Bench 1';
    input.dispatchEvent({ type: 'change' });
    expect(cb.onRenameView).toHaveBeenCalledTimes(1);
    input.value = '   ';
    input.dispatchEvent({ type: 'change' });
    expect(input.value).toBe('Bench 1');
  });

  it('a list of a different length is rebuilt', () => {
    const { inspector, rows } = rig();
    const first = rows()[0];
    inspector.setViews(['View 1', 'View 2', 'View 3']);
    expect(rows()).toHaveLength(3);
    expect(rows()[0]).not.toBe(first);
  });
});
