/**
 * editHistoryActions.ts — the global Undo and Redo, lifted out of main.ts.
 *
 * The viewer keeps two edit histories, annotations and classification.
 * `undoRouter` decides which one a chord targets; this runs the choice through
 * the viewer with the router's edit-notes suppressed, refreshes the class UI
 * when a class edit moved, and says in a toast what was undone or redone. A
 * chord with nothing to act on does nothing and says nothing: the toast is
 * for a change that happened.
 */

import type { Viewer } from '../render/Viewer';
import { lastClassEditScan, pickRedo, pickUndo, withSuppressed } from '../ui/undoRouter';
import { classStepMessage, type ClassStepSummary } from '../render/measure/classEditHistory';

/** The viewer surface the two histories live on. `Viewer` satisfies it structurally. */
export type EditHistoryViewer = Pick<
  Viewer,
  'annotate' | 'canUndoClassification' | 'canRedoClassification' | 'undoClassification' | 'redoClassification'
>;

export interface EditHistoryDeps {
  readonly viewer: () => EditHistoryViewer;
  /** The active scan, whose class history the chord may target; null with none. */
  readonly activeId: () => string | null;
  /** True while a dialog that owns the keys is open (Help), so the chord is left alone. */
  readonly blocked: () => boolean;
  /** Repaint the reclassify controls after a class edit moved. */
  readonly refreshClassUi: () => void;
  readonly toast: (message: string) => void;
}

/** An open note with unsaved changes is asked about first, so the annotations stay as they are until the answer. */
function asksAboutOpenNote(viewer: EditHistoryViewer, pick: 'annotation' | 'classification'): boolean {
  return pick === 'annotation' && viewer.annotate.hasUnsavedEdit;
}

/** Undo the most recent annotation or class edit. True when something was undone. */
export function undoLastEdit(d: EditHistoryDeps): boolean {
  if (d.blocked()) return false;
  const viewer = d.viewer();
  const id = d.activeId();
  // The class edit touched last is on another scan: say so rather than undo an annotation instead.
  const elsewhere = lastClassEditScan();
  if (elsewhere && elsewhere !== id && viewer.canUndoClassification(elsewhere)) {
    d.toast('The last class edit is on another scan. Make that scan active to undo it.');
    return false;
  }
  const pick = pickUndo(viewer.annotate.canUndo, !!id && viewer.canUndoClassification(id));
  if (!pick) return false;
  let step: ClassStepSummary | null = null;
  const asks = asksAboutOpenNote(viewer, pick);
  withSuppressed(() => {
    if (pick === 'classification' && id) step = viewer.undoClassification(id) ?? null;
    else viewer.annotate.undo();
  });
  if (asks) return false;
  if (pick === 'classification') d.refreshClassUi();
  d.toast(pick === 'classification' ? classStepMessage('undo', step) : 'Undid annotation edit.');
  return true;
}

/** Redo the most recently undone annotation or class edit. True when something was redone. */
export function redoLastEdit(d: EditHistoryDeps): boolean {
  if (d.blocked()) return false;
  const viewer = d.viewer();
  const id = d.activeId();
  const pick = pickRedo(viewer.annotate.canRedo, !!id && viewer.canRedoClassification(id));
  if (!pick) return false;
  let step: ClassStepSummary | null = null;
  const asks = asksAboutOpenNote(viewer, pick);
  withSuppressed(() => {
    if (pick === 'classification' && id) step = viewer.redoClassification(id) ?? null;
    else viewer.annotate.redo();
  });
  if (asks) return false;
  if (pick === 'classification') d.refreshClassUi();
  d.toast(pick === 'classification' ? classStepMessage('redo', step) : 'Redid annotation edit.');
  return true;
}

export interface DeleteSelectionDeps {
  readonly annotate: () => Pick<Viewer['annotate'], 'selectedId' | 'remove'>;
  /** True while a dialog that owns the keys is open (Help). */
  readonly blocked: () => boolean;
  /** Measure, Inspect, a lasso or a reclassify owns the clicks: Delete is that tool's key, not the annotation's. */
  readonly otherToolActive: () => boolean;
  readonly toast: (message: string) => void;
}

/** Delete or Backspace: remove the selected annotation and say how to bring it back. True when one was removed. */
export function deleteSelectedAnnotation(d: DeleteSelectionDeps): boolean {
  const annotate = d.annotate();
  const id = annotate.selectedId;
  if (!id || d.blocked() || d.otherToolActive()) return false;
  annotate.remove(id);
  d.toast('Annotation deleted. Press Ctrl/Cmd+Z to undo.');
  return true;
}
