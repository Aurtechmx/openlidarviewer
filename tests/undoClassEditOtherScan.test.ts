/**
 * undoClassEditOtherScan.test.ts
 *
 * Class history is kept per scan. When the last edit was a class edit on a
 * scan that is no longer active, Ctrl+Z must not quietly undo an annotation
 * instead: it says where the class edit is.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { undoLastEdit, type EditHistoryDeps, type EditHistoryViewer } from '../src/app/editHistoryActions';
import { noteEdit, _resetUndoRouter } from '../src/ui/undoRouter';

function rig(activeId: string) {
  const v = {
    annotate: { canUndo: true, canRedo: false, undo: vi.fn(), redo: vi.fn() },
    canUndoClassification: vi.fn((id: string) => id === 'scan-a'),
    canRedoClassification: vi.fn(() => false),
    undoClassification: vi.fn(),
    redoClassification: vi.fn(),
  };
  const toast = vi.fn();
  const d: EditHistoryDeps = { viewer: () => v as unknown as EditHistoryViewer, activeId: () => activeId, blocked: () => false, refreshClassUi: vi.fn(), toast };
  return { v, d, toast };
}

beforeEach(() => _resetUndoRouter());

describe('undo after switching scans', () => {
  it('names the other scan instead of undoing an annotation', () => {
    const r = rig('scan-b');
    noteEdit('classification', 'scan-a');
    expect(undoLastEdit(r.d)).toBe(false);
    expect(r.v.annotate.undo).not.toHaveBeenCalled();
    expect(r.v.undoClassification).not.toHaveBeenCalled();
    expect(r.toast).toHaveBeenCalledWith('The last class edit is on another scan. Make that scan active to undo it.');
  });

  it('undoes the class edit when its scan is active', () => {
    const r = rig('scan-a');
    noteEdit('classification', 'scan-a');
    expect(undoLastEdit(r.d)).toBe(true);
    expect(r.v.undoClassification).toHaveBeenCalledWith('scan-a');
  });

  it('an annotation edit after it moves undo back to annotations', () => {
    const r = rig('scan-b');
    noteEdit('classification', 'scan-a');
    noteEdit('annotation');
    expect(undoLastEdit(r.d)).toBe(true);
    expect(r.v.annotate.undo).toHaveBeenCalledTimes(1);
  });
});
