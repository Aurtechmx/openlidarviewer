/**
 * clearAfterHandEdit.test.ts
 *
 * Clear classes, then lasso some points to a class: the scan is no longer all
 * class 1, so Clear must run again, and the note must not say the classes are
 * simply cleared. Undoing the hand edits back to the clear makes Clear a no-op
 * again.
 */
import { describe, it, expect } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import type { ClassState } from '../src/model/PointCloud';
import { ClassEditHistory, handEditedSinceWholeScan, recordClassEdit, stepClassEdit } from '../src/render/measure/classEditHistory';
import { clearClassification, type ClassLayerHost } from '../src/render/class/classLayer';

function rig() {
  const pc = new PointCloud({
    positions: new Float32Array(12).map((_, i) => i),
    origin: [0, 0, 0],
    sourceFormat: 'las',
    name: 'tile.las',
    classification: Uint8Array.from([2, 3, 5, 6]),
  });
  const history = new ClassEditHistory();
  const host: ClassLayerHost = {
    getCloud: () => pc,
    editClassification: (_id, edit, to?: ClassState) => { recordClassEdit(history, pc, edit, to); },
    handEditedSinceWholeScan: () => handEditedSinceWholeScan(history),
  };
  const handEdit = (): void => { recordClassEdit(history, pc, (buf) => { buf[0] = 2; }); };
  return { pc, history, host, handEdit };
}

describe('Clear after a hand edit', () => {
  it('a cleared scan with no later edit is already cleared', () => {
    const r = rig();
    expect(clearClassification(r.host, 'a')).toBe('ok');
    expect(handEditedSinceWholeScan(r.history)).toBe(false);
    expect(clearClassification(r.host, 'a')).toBe('already');
  });

  it('a hand edit after the clear lets Clear run again', () => {
    const r = rig();
    clearClassification(r.host, 'a');
    r.handEdit();
    expect(handEditedSinceWholeScan(r.history)).toBe(true);
    expect(clearClassification(r.host, 'a')).toBe('ok');
    expect([...r.pc.classification!]).toEqual([1, 1, 1, 1]);
    expect(handEditedSinceWholeScan(r.history)).toBe(false);
  });

  it('undoing the hand edit back to the clear makes Clear a no-op again', () => {
    const r = rig();
    clearClassification(r.host, 'a');
    r.handEdit();
    stepClassEdit(r.history, r.pc, 'undo');
    expect(handEditedSinceWholeScan(r.history)).toBe(false);
    expect(clearClassification(r.host, 'a')).toBe('already');
  });
});
