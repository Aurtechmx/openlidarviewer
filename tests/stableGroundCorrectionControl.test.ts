/**
 * stableGroundCorrectionControl.test.ts: the Inspector's "Remove the
 * stable-ground offset" checkbox. Hidden until a comparison offers it, checked
 * only as the comparison states, reports each change, and is hidden again
 * when a new comparison starts.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Inspector } from '../src/ui/Inspector';
import { installInspectorFakeDom, fakeCallbacks } from './helpers/inspectorLazyHarness';
import type { FakeEl } from './support/measurePanelDom';

beforeAll(installInspectorFakeDom);

/** The row: the label element whose text names the control. */
function row(ins: Inspector): FakeEl {
  const r = (ins as unknown as { _stableOffsetRow: FakeEl | null })._stableOffsetRow;
  if (!r) throw new Error('no row');
  return r;
}

describe('Remove the stable-ground offset control', () => {
  it('shows the offered label unchecked, reports changes, and hides on null and on a new run', () => {
    const ins = new Inspector(fakeCallbacks());
    ins.setLayerCompareAvailable(true);
    expect(row(ins).classList.contains('olv-hidden')).toBe(true);
    const seen: boolean[] = [];
    ins.setStableOffsetOption({ label: 'Remove the stable-ground offset (+0.150 m, 400 stable cells)', applied: false, onChange: (on) => seen.push(on) });
    expect(row(ins).classList.contains('olv-hidden')).toBe(false);
    expect(row(ins).textContent).toContain('Remove the stable-ground offset (+0.150 m, 400 stable cells)');
    const box = row(ins).children[0]!;
    expect(box.checked).toBe(false);
    box.checked = true;
    box.dispatchEvent({ type: 'change' });
    expect(seen).toEqual([true]);
    ins.setStableOffsetOption(null);
    expect(row(ins).classList.contains('olv-hidden')).toBe(true);
    ins.setStableOffsetOption({ label: 'x', applied: true, onChange: () => {} });
    expect(row(ins).children[0]!.checked).toBe(true);
    ins.beginCompareRun([], () => undefined);
    expect(row(ins).classList.contains('olv-hidden')).toBe(true);
  });
});
