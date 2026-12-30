/**
 * discardGuard.ts
 *
 * One question for every action that replaces what is on screen without being
 * the Close scan control: "is there work that would be lost, and does the user
 * want that?". Opening a streamed scan over an open one, and importing a
 * session over measurements, annotations or saved views, both ask here.
 *
 * It reuses the close-scan guard's work counts and the shared confirm dialog.
 * Save runs the session save first and then asks whether the file arrived, Replace keeps a recovery snapshot and then
 * lets the caller discard, Cancel changes nothing. With no work at risk it asks
 * nothing and answers `none`.
 */

import { openConfirmChoice, type ConfirmChoice, type ConfirmOptions } from '../ui/Modal';
import { confirmFileSaved, describeDiscardableWork, hasDiscardableWork, onClosedScan, OPEN_SHAPE_LINE, withoutScanLine, type DiscardableWork } from './closeScanGuard';
import { ATTACHED_FILES_NOTE } from './attachedFiles';
import { memoryCopyLine } from './memoryCopies';
import { joinLayerNames, keepClassEditsLine } from './classEditLayers';
import type { HeldLoss } from './pendingSessionRestore';
import { classChangesLeftOutLine, classChangesLeftOutOfLastSave } from './session/classChanges';

/** What is replacing the work: a scan opened over the current one, or a session file imported. */
export interface ReplaceRequest {
  readonly kind: 'scan' | 'import';
  /** File name shown in the question. */
  readonly name: string;
  /** The incoming session carries exactly the work already open, so nothing is lost. */
  readonly identical?: boolean;
  /**
   * Narrow the work counts to what this request actually discards, when that
   * is less than the whole scene (a stream replaced while static layers stay).
   */
  readonly scope?: (work: DiscardableWork) => DiscardableWork;
  /** The work is that of a session waiting for its scan, so no session can be saved and the question is about that session. */
  readonly noSave?: boolean;
  /** With `noSave`: the counts are the edits made to the waiting session, which its file does not hold. */
  readonly editsOnly?: boolean;
  /** The import takes the place of this session, which waits for its scan with edits. The question is about it alone, whatever is in the viewer. */
  readonly waiting?: string;
  /** Work waiting for scans that are not open that the import leaves out or holds in another state. */
  readonly held?: HeldLoss | null;
  /** With `held`: no scan is open, so a session cannot carry that work. */
  readonly noScan?: boolean;
}

/** `none`: nothing at risk, no question asked. `replace`: go ahead and discard. `cancel`: change nothing. */
export type ReplaceOutcome = 'none' | 'replace' | 'cancel';

export interface ReplaceGuardDeps {
  work(): DiscardableWork;
  /** Download the session file. Resolves true only once a file was written. */
  saveSession?(): Promise<boolean>;
  /** Keep the current work in the recovery journal, with `held` also the work that waits for other scans. Resolves true once it is stored. */
  snapshot?(held: boolean): Promise<boolean>;
  /** Tell the user something (save failed, snapshot kept). */
  notify?(message: string): void;
  /** The shared confirm dialog; replaceable in tests. */
  confirm?(opts: ConfirmOptions): Promise<ConfirmChoice>;
}

/**
 * The work an action would discard. An import replaces measurements,
 * annotations and saved views only; it leaves class edits, computed results,
 * the shape being drawn and the recovery journal alone.
 */
export function workAtRisk(work: DiscardableWork, kind: ReplaceRequest['kind']): DiscardableWork {
  if (kind === 'scan') return { ...work, results: 0 };
  return { ...work, classEdits: false, results: 0, ...(work.openShape ? { openShape: false } : {}) };
}

/** Whether the request would discard anything. */
export function wouldLoseWork(work: DiscardableWork, req: ReplaceRequest): boolean {
  return !!req.held || (!req.identical && hasDiscardableWork(requestedWork(work, req)));
}

/** The work at risk for `req`, narrowed by its scope when it has one. */
function requestedWork(work: DiscardableWork, req: ReplaceRequest): DiscardableWork {
  const atRisk = workAtRisk(work, req.kind);
  return req.scope ? req.scope(atRisk) : atRisk;
}

/** The question about a session that waits for its scan: about its work, or with `editsOnly` about the edits made to it. */
function waitingSessionQuestion(req: ReplaceRequest, what: string): ConfirmOptions {
  if (req.editsOnly) return {
    title: 'Discard the edits to the waiting session?',
    message: `Opening ${req.name} discards the edits made to the session that waits for its scan: ${what}.\nThis cannot be undone from the viewer.`,
    confirmLabel: 'Discard edits',
    confirmTip: 'Discard the edits and open the scan.',
    cancelLabel: 'Cancel',
    cancelTip: 'Keep the waiting session and its edits.',
    risk: true,
  };
  return {
    title: 'Replace the waiting session?',
    message: `${req.kind === 'scan' ? `Opening ${req.name} clears` : `Importing ${req.name} replaces`} the session that waits for its scan: ${what}.\nThe file it came from keeps the work it holds, without edits made since.`,
    confirmLabel: 'Replace',
    confirmTip: 'Clear the waiting session and continue.',
    cancelLabel: 'Cancel',
    cancelTip: 'Keep the waiting session as it is.',
    risk: true,
  };
}

/** The held work an import replaces, as one phrase. */
function describeHeld(h: HeldLoss): string {
  const what = describeDiscardableWork({ ...h, classEdits: false, results: 0 });
  return h.names.length > 0 ? `${what} waiting for ${h.names.map((n) => `“${n}”`).join(' and ')}` : `${what} waiting for a scan that is not open`;
}

let pending: Promise<ReplaceOutcome> | null = null;

/**
 * Ask when work would be lost. A request made while the question is open is
 * refused (`cancel`) rather than stacking a second dialog.
 */
export function requestReplace(req: ReplaceRequest, deps: ReplaceGuardDeps): Promise<ReplaceOutcome> {
  if (pending) return Promise.resolve('cancel');
  const run = async (): Promise<ReplaceOutcome> => {
    if (req.waiting !== undefined) {
      const answer = await (deps.confirm ?? openConfirmChoice)({
        title: 'Replace the waiting session?',
        message: `Importing ${req.name} replaces “${req.waiting}”, which waits for its scan with your edits.\nThis cannot be undone from the viewer.`,
        confirmLabel: 'Replace',
        confirmTip: 'Discard the waiting session and its edits, and continue.',
        cancelLabel: 'Cancel',
        cancelTip: 'Keep the waiting session and its edits.',
        risk: true,
      });
      return answer === 'cancel' ? 'cancel' : 'replace';
    }
    const work = requestedWork(deps.work(), req);
    if (!wouldLoseWork(deps.work(), req)) return 'none';
    const inScene = !req.identical && hasDiscardableWork(work);
    const keep = async (): Promise<void> => {
      let kept = false;
      try { kept = (await deps.snapshot?.(!!req.held)) === true; } catch { kept = false; }
      const without = joinLayerNames([work.attachedFiles ? 'its attached files' : '', work.classEdits ? 'its class edits' : '', work.draft ? 'the unsaved annotation edit' : '', work.openShape ? 'the unfinished measurement' : '', work.withoutScan ? onClosedScan(work.withoutScan) : ''].filter(Boolean));
      if (kept) deps.notify?.(`The replaced work is kept for recovery in this browser${without && `, without ${without}`}.`);
    };
    if (req.noSave && inScene) {
      const q = waitingSessionQuestion(req, describeDiscardableWork(work));
      if ((await (deps.confirm ?? openConfirmChoice)(req.held ? { ...q, message: `${q.message}\nIt also replaces ${describeHeld(req.held)}.` } : q)) === 'cancel') return 'cancel';
      if (req.held) await keep();
      return 'replace';
    }
    const storable = !req.noSave && ((!!req.held && !req.noScan) || work.measurements > 0 || work.annotations > 0 || work.views > 0 || work.classEdits);
    const save = storable ? deps.saveSession : undefined;
    const what = [inScene ? `${describeDiscardableWork(work)}${req.kind === 'import' ? ' in the viewer' : ''}` : '', req.held ? describeHeld(req.held) : ''].filter(Boolean).join(', and ');
    const lines = [
      req.kind === 'scan'
        ? `Opening ${req.name} replaces the open scan and discards ${what}.`
        : `Importing ${req.name} replaces ${what}.`,
    ];
    const counted = work.measurements > 0 || work.annotations > 0 || work.views > 0;
    if (!save) lines.push('This cannot be undone from the viewer.');
    else if (!work.classEdits) lines.push('Save the current session first to keep it.');
    else if (counted) lines.push('Save the current session first to keep the measurements, annotations and views.');
    if (save && work.withoutScan) lines.push(withoutScanLine(work.withoutScan));
    if (save && work.openShape) lines.push(OPEN_SHAPE_LINE);
    if (save && work.attachedFiles) lines.push(ATTACHED_FILES_NOTE);
    if (work.classEdits) lines.push(keepClassEditsLine(work.classEditLayers ?? []));
    if (work.memoryCopy && req.kind === 'scan') lines.push(memoryCopyLine(work.memoryCopy));
    const choice = await (deps.confirm ?? openConfirmChoice)({
      title: req.kind === 'scan' ? 'Replace the open scan?' : 'Replace the current work?',
      message: lines.join('\n'),
      confirmLabel: 'Replace',
      confirmTip: 'Discard the current work and continue.',
      cancelLabel: 'Cancel',
      cancelTip: 'Keep the current scan and work as they are.',
      risk: true,
      ...(save ? { alternateLabel: 'Save session, then replace', alternateTip: 'Download the current session file, then continue.' } : {}),
    });
    if (choice === 'cancel') return 'cancel';
    if (choice === 'alternate' && save) {
      let saved = false;
      try { saved = (await save()) === true; } catch { saved = false; }
      if (!saved) {
        deps.notify?.('Session not saved. The current scan and work are unchanged.');
        return 'cancel';
      }
      // The save was meant to keep the class changes; when it could not hold them, nothing is replaced.
      const leftOut = work.classEdits ? classChangesLeftOutOfLastSave() : [];
      if (leftOut.length > 0) {
        deps.notify?.(classChangesLeftOutLine(leftOut));
        return 'cancel';
      }
      if (!(await confirmFileSaved(deps.confirm ?? openConfirmChoice, 'the current work is replaced', 'Replace', 'Keep current work'))) return 'cancel';
      // The saved file holds no work that waits for a scan that is not open.
      if (req.held && req.noScan) await keep();
      return 'replace';
    }
    await keep();
    return 'replace';
  };
  pending = run().finally(() => { pending = null; });
  return pending;
}
