/**
 * closeScanGuard.ts
 *
 * Closing a scan removes every cloud, clears the layer state and drops the
 * scan's own crash-recovery entry, so measurements, annotations, saved views,
 * class edits and computed results go with it. Work held in the recovery
 * journal for a restore (from an earlier visit, another file or a Replace)
 * stays. This asks first when any of that
 * exists, and closes straight away when none does.
 *
 * The guard is for the user-facing Close scan control only. Programmatic
 * resets (opening a scan over another, a failed load) do not pass through it.
 */

import { openConfirmChoice, type ConfirmChoice, type ConfirmOptions } from '../ui/Modal';
import { ATTACHED_FILES_NOTE } from './attachedFiles';
import { memoryCopyLine } from './memoryCopies';
import { describeClassEdits, keepClassEditsLine } from './classEditLayers';
import { classChangesLeftOutLine, classChangesLeftOutOfLastSave } from './session/classChanges';

/** What closing would discard, as counts and flags read from the owners. */
export interface DiscardableWork {
  readonly measurements: number;
  readonly annotations: number;
  readonly views: number;
  /** Classes on a layer the action removes differ from its file. */
  readonly classEdits: boolean;
  /** Names of the layers whose class edits would be discarded, when known. */
  readonly classEditLayers?: readonly string[];
  /** Ready results held by the Analyse, Observatory, lab and findings owners. */
  readonly results: number;
  /** An annotation card with unsaved changes is open. The session file does not hold it. */
  readonly draft?: boolean;
  /** A shape of two or more points is being drawn. The session file does not hold it. */
  readonly openShape?: boolean;
  /**
   * File name of an open copy that exists only in memory. The session file
   * holds no points, so the question says how to keep them. A copy with no
   * work on it can be made again and asks nothing.
   */
  readonly memoryCopy?: string | null;
  /** Files attached to the counted annotations whose bytes are held. The session file does not hold them. */
  readonly attachedFiles?: number;
  /** How many of the counted measurements and annotations are on a scan that is not open. No session holds them. */
  readonly withoutScan?: number;
}

export interface CloseScanGuardDeps {
  work(): DiscardableWork;
  /** Remove the scan and its live recovery entry. */
  close(): void;
  /** Download the session file. Resolves true only once a file was written. Absent when there is no save action. */
  saveSession?(): Promise<boolean>;
  /** Tell the user the save did not happen and the scan is still open. */
  onSaveFailed?(): void;
  /** Tell the user why a saved session did not let the scan close. */
  notify?(message: string): void;
  /** The shared confirm dialog; replaceable in tests. */
  confirm?(opts: ConfirmOptions): Promise<ConfirmChoice>;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** `2 items on a scan that is not open`. */
export const onClosedScan = (n: number): string => `${plural(n, 'item')} on a scan that is not open`;
/** The line of a question that offers to save a session, for work the session leaves out. */
export const withoutScanLine = (n: number): string =>
  `${plural(n, 'item is', 'items are')} on a scan that is not open. The session file does not hold ${n === 1 ? 'it' : 'them'}.`;

/** Whether any kind of discardable work exists. */
export function hasDiscardableWork(w: DiscardableWork): boolean {
  return w.measurements > 0 || w.annotations > 0 || w.views > 0 || w.classEdits || w.results > 0 || w.draft === true || w.openShape === true;
}

/** One line naming what closing discards. */
export function describeDiscardableWork(w: DiscardableWork): string {
  const parts: string[] = [];
  if (w.measurements) parts.push(plural(w.measurements, 'measurement'));
  if (w.annotations) parts.push(plural(w.annotations, 'annotation'));
  if (w.views) parts.push(plural(w.views, 'saved view'));
  if (w.classEdits) parts.push(describeClassEdits(w.classEditLayers ?? []));
  if (w.results) parts.push(plural(w.results, 'computed result'));
  if (w.draft) parts.push('an unsaved annotation edit');
  if (w.openShape) parts.push('an unfinished measurement');
  return parts.join(', ');
}

/** The line of a question that offers to save a session, for a shape still being drawn. */
export const OPEN_SHAPE_LINE = 'The session file does not hold the unfinished measurement.';

/**
 * Asked after a session file went to the browser and before the work it holds
 * is removed. A page gets no event when a download is stored, denied or
 * cancelled. Resolves true to go on.
 */
export async function confirmFileSaved(
  confirm: (opts: ConfirmOptions) => Promise<ConfirmChoice>, before: string, goOn: string, stay: string,
): Promise<boolean> {
  return (await confirm({
    title: 'Is the session file saved?',
    message: `Check your downloads for the session file before ${before}.\nOpenLiDARViewer cannot tell whether the browser saved it.`,
    confirmLabel: goOn,
    confirmTip: 'The file is in your downloads.',
    cancelLabel: stay,
    cancelTip: 'The work stays open.',
    risk: true,
  })) === 'confirm';
}

/**
 * Build the guarded close. Resolves true when the scan was closed, false when
 * the user cancelled (or a save failed), leaving the scan, drafts and results
 * untouched. `still`, when given, runs right before the scan closes; false
 * keeps it. A request that joins an open dialog does not run its own.
 */
export function createCloseScanGuard(deps: CloseScanGuardDeps): (still?: () => Promise<boolean>) => Promise<boolean> {
  const confirm = deps.confirm ?? openConfirmChoice;
  let pending: Promise<boolean> | null = null;
  const run = async (still?: () => Promise<boolean>): Promise<boolean> => {
    const work = deps.work();
    const close = async (): Promise<boolean> => {
      if (still && !(await still())) return false;
      deps.close();
      return true;
    };
    if (!hasDiscardableWork(work)) return close();
    // The session file stores measurements, annotations, saved views and a loaded scan's class changes.
    const counted = work.measurements > 0 || work.annotations > 0 || work.views > 0;
    const storable = counted || work.classEdits;
    const save = storable ? deps.saveSession : undefined;
    const lines = [`Closing the scan discards ${describeDiscardableWork(work)}.`];
    if (counted) lines.push(save ? 'Save the session first to keep your measurements, annotations and views.' : 'This cannot be undone.');
    if (save && work.withoutScan) lines.push(withoutScanLine(work.withoutScan));
    if (save && work.openShape) lines.push(OPEN_SHAPE_LINE);
    if (save && work.attachedFiles) lines.push(ATTACHED_FILES_NOTE);
    if (work.classEdits) lines.push(keepClassEditsLine(work.classEditLayers ?? []));
    if (work.results > 0 && !storable) lines.push('Computed results can be recomputed by running the analysis again.');
    if (!storable && !work.classEdits && work.results === 0) lines.push('This cannot be undone.');
    if (work.memoryCopy) lines.push(memoryCopyLine(work.memoryCopy));
    const choice = await confirm({
      title: 'Close this scan?',
      message: lines.join('\n'),
      confirmLabel: 'Close without saving',
      confirmTip: 'Close the scan and discard this work.',
      cancelLabel: 'Cancel',
      cancelTip: 'Keep the scan open and leave everything as it is.',
      risk: true,
      ...(save ? { alternateLabel: 'Save session first', alternateTip: 'Download the session file, then close the scan.' } : {}),
    });
    if (choice === 'cancel') return false;
    if (choice === 'alternate' && save) {
      let saved = false;
      let why: string | null = null;
      try { saved = (await save()) === true; } catch (err) { saved = false; why = err instanceof Error && err.message ? err.message : null; }
      // A save that failed with a reason says it, and the scan stays open.
      if (!saved && why && deps.notify) { deps.notify(`Session not saved. The scan is still open. ${why}`); return false; }
      if (!saved) { deps.onSaveFailed?.(); return false; }
      // The save was meant to keep the class changes; when it could not hold them, nothing closes.
      const leftOut = work.classEdits ? classChangesLeftOutOfLastSave() : [];
      if (leftOut.length > 0) { deps.notify?.(classChangesLeftOutLine(leftOut)); return false; }
      if (!(await confirmFileSaved(confirm, 'the scan closes', 'Close scan', 'Keep scan open'))) return false;
    }
    return close();
  };
  // A second request while the dialog is open joins it rather than stacking another.
  return (still) => {
    if (!pending) pending = run(still).finally(() => { pending = null; });
    return pending;
  };
}
