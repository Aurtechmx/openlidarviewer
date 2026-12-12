/**
 * reclassifyUi.ts
 *
 * The class-editing sections of the Classes page. "Auto-classify" holds the
 * whole-scan run: one button chosen from what the scan holds (Auto-classify
 * scan, or Fill unclassified points on a scan with its own classes and gaps),
 * the step line with Cancel while it runs, why a run did not apply, the
 * limits, and the result card a run leaves. "Fix by hand" holds the class
 * pickers, the lasso, Undo and Redo, then Clear classes and the cleared note.
 * Lazy-loaded with the legend, so it never enters the startup shell. It drives
 * the tested Viewer engine (`reclassifyLasso` / `undo|redoClassification`);
 * the editor logic and the undo/redo history live behind that seam.
 *
 * The lasso reuses the same freehand tool the volume lasso uses; on commit the
 * points inside the lasso are set to the picked class, the edit is recorded for
 * undo, and the cloud's edit epoch advances (so any stale analysis/grade is
 * invalidated downstream).
 */

import { chunkFailureText, classifyLoadError } from '../app/staleChunkReload';
import { classStepMessage } from '../render/measure/classEditHistory';
import { classColor } from '../render/colorModes';
import { el } from './dom';
import { isTouchFirstDevice } from './isMobileDevice';
import { LassoVolumeTool } from './LassoVolumeTool';
import { reclassifyOutcome } from './reclassifyOutcome';
import { noteEdit } from './undoRouter';
import { announcePolite } from './politeAnnounce';
import type { Viewer } from '../render/Viewer';
import { assignableClasses } from '../lasSemantics';
import { classificationLabel } from '../render/pointInfo';
import { AUTO_CLASSIFY_NAME, FILL_UNCLASSIFIED_NAME, classifyPhaseText } from '../render/class/classifyCopy';
import { createClassifyRunTrack } from './classifyRunTrack';
import { classifyOfferFor, type ClassActionContext, type ClassifyOffer } from '../render/class/classifyOffer';
import { createClassifyResultCard } from './classifyResultCard';
import type { ClassifyStatus, ClassifyResultSummary } from '../app/classifyActions';
import {
  AUTO_CLASSIFY_LIMITS,
  NEEDS_LOADED_SCAN,
  canRestoreOriginal,
  clearClassification,
  restoreOriginalClassification,
  type ClassLayerOutcome,
} from '../render/class/classLayer';

/** Why Clear / Restore did nothing, in the user's words. */
const NOT_RUN: Readonly<Record<Exclude<ClassLayerOutcome, 'ok'>, string>> = {
  'not-loaded': `Clear classes ${NEEDS_LOADED_SCAN}`,
  'no-classification': 'This scan carries no classification to clear.',
  already: 'Classes are already cleared. Undo or Restore earlier classes brings them back.',
  'no-original': 'No earlier classes to restore: the classes have not been cleared or replaced.',
};

/** `2 · Ground`: how the panel, the hint and the pill name a class, as the legend does. */
function classText(code: number, pdrf: number | undefined): string {
  return `${code} · ${classificationLabel(code, pdrf)}`;
}

/**
 * The target class last picked, kept for the session so a panel built again
 * (another scan, a reload of the page section) does not fall back to Ground.
 */
let sessionTarget = '2';

export interface ReclassifyUiOptions {
  readonly canvas: HTMLCanvasElement;
  readonly getViewer: () => Viewer | null;
  readonly getActiveId: () => string | null;
  /**
   * Bring the class legend back in step after an edit and report whether the
   * target class had to be revealed. The edit only touches visible points, so
   * reclassifying into a filtered-out class hid its own result.
   */
  readonly onReclassified?: (targetClass: number) => boolean;
  readonly onToast?: (msg: string) => void;
  /** The lasso armed or disarmed. */
  readonly onArmedChange?: () => void;
  /**
   * Run the whole-scan heuristic classifier (ground / vegetation / building).
   * Drives the primary "Auto-classify" button; the host owns the derive so the
   * panel stays a dumb view. Absent ⇒ the button is not shown. A run that is
   * refused resolves with the reason, which shows beside the button.
   */
  readonly onAutoClassify?: () => Promise<string | void> | void;
  /**
   * Run Fill unclassified points, the gaps-only derive. Offered in place of
   * Auto-classify on a scan with its own classes and some unclassified points.
   */
  readonly onFillUnclassified?: () => Promise<string | void> | void;
  /** Stop the run in flight. Absent: no Cancel. */
  readonly onCancelClassify?: () => void;
  /** Colour the scene by class, from the result card. */
  readonly onShowClassColours?: () => void;
  /** Whether the scene is coloured by class now. */
  readonly classColoursShown?: () => boolean;
  /** Class codes present in the active scan, listed first in the class pickers. */
  readonly presentClasses?: () => readonly number[];
  /**
   * Follow the classify run in flight, whichever control started it (the
   * button, the palette or the Data tab): the button shows it as busy, the
   * step line names its step, and the status that ends it carries the result
   * for the card or the reason nothing was applied.
   */
  readonly subscribeRunStatus?: (fn: (status: ClassifyStatus) => void) => void;
  /** The active scan's LAS point format, which decides the classes offered; undefined when unknown. */
  readonly pointFormat?: () => number | undefined;
  /** The active frame, so the caption never advises a step the classifier refuses in it. */
  readonly classifierFrame?: () => ClassActionContext['frame'];
}

export interface ReclassifyUi {
  readonly element: HTMLElement;
  setVisible(visible: boolean): void;
  /** Re-sync the undo/redo enabled state from the Viewer history. */
  refresh(): void;
  /** Disarm the lasso if it is armed. True when it had been armed. */
  disarm(): boolean;
  armed(): boolean;
  /** The active-tool pill's label, naming the target class. */
  pillLabel(): string;
  dispose(): void;
}

export function createReclassifyUi(opts: ReclassifyUiOptions): ReclassifyUi {
  // Named by its visible "Change to" label.
  const select = document.createElement('select');
  select.className = 'olv-reclass-select';
  select.setAttribute('data-tip', 'The class given to points you select with the lasso.');
  select.setAttribute('data-testid', 'reclass-class');
  // "Only change": limit an edit to points of one source class. "Any class"
  // (the empty value) keeps the old behaviour.
  const fromSelect = document.createElement('select');
  fromSelect.className = 'olv-reclass-select';
  fromSelect.setAttribute('data-tip', 'Change only points that carry this class. Any class changes every point inside the shape.');
  fromSelect.setAttribute('data-testid', 'reclass-from');
  const option = (value: string, text: string): HTMLOptionElement => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    return o;
  };
  const pdrf = (): number | undefined => opts.pointFormat?.();
  /** The codes the pickers offer now, for the active scan's point format. */
  let offered = new Set<number>();
  /** Fill a picker: the scan's own classes first, then the rest. */
  const fillClasses = (target: HTMLSelectElement, lead: HTMLOptionElement[], classes: ReadonlyArray<{ readonly code: number }>): void => {
    const keep = target.value;
    const present = new Set(opts.presentClasses?.() ?? []);
    const opt = ({ code }: { readonly code: number }) => option(String(code), classText(code, pdrf()));
    const inScan = classes.filter(({ code }) => present.has(code));
    target.textContent = '';
    if (inScan.length === 0) target.append(...lead, ...classes.map(opt));
    else {
      const group = (label: string, list: ReadonlyArray<{ readonly code: number }>): HTMLOptGroupElement => {
        const g = document.createElement('optgroup');
        g.setAttribute('label', label);
        g.append(...list.map(opt));
        return g;
      };
      target.append(...lead, group('In this scan', inScan), group('Other classes', classes.filter(({ code }) => !present.has(code))));
    }
    // A class the new format does not offer falls back rather than sticking.
    target.value = keep && offered.has(Number(keep)) ? keep : target === select ? '2' : '';
  };
  const fillPickers = (): void => {
    const classes = assignableClasses(pdrf());
    offered = new Set(classes.map((c) => c.code));
    fillClasses(select, [], classes);
    fillClasses(fromSelect, [option('', 'Any class')], classes);
  };
  fillPickers();
  select.value = offered.has(Number(sessionTarget)) ? sessionTarget : '2';
  fromSelect.value = '';
  // The chosen class's legend colour, beside the picker (a native option
  // cannot show a swatch reliably).
  const swatch = el('span', { className: 'olv-cl-swatch olv-reclass-swatch' });
  swatch.setAttribute('aria-hidden', 'true');
  swatch.setAttribute('data-testid', 'reclass-swatch');
  const paintSwatch = (): void => {
    const [r, g, b] = classColor(Number(select.value));
    swatch.style.background = `rgb(${r}, ${g}, ${b})`;
  };
  paintSwatch();

  // Every caller below overwrites this with a specific explanation; the
  // fallback only guards a future call site that forgets to.
  const mkBtn = (text: string, testid: string, extra = ''): HTMLButtonElement => {
    // The View rail's chip: one compact button shape across both rails.
    const b = el('button', { className: `olv-chip${extra ? ' ' + extra : ''}`, text }) as HTMLButtonElement;
    b.type = 'button';
    b.title = text;
    b.setAttribute('data-testid', testid);
    return b;
  };
  const armBtn = mkBtn('Draw to reclassify', 'reclass-arm', 'olv-reclass-go');
  armBtn.title = 'Draw around points to give them the class above. Points under a canopy change too; hide a class to keep it. The file is not changed.';
  armBtn.setAttribute('aria-pressed', 'false');
  const armedHint = el('div', { className: 'olv-reclass-autonote' });
  armedHint.classList.add('olv-hidden');
  armedHint.setAttribute('data-testid', 'reclass-armed-hint');
  // Touch has no Esc key: the pill's Cancel button stops the lasso there.
  const writeHint = (): void => {
    const target = classText(Number(select.value), pdrf());
    armedHint.textContent = isTouchFirstDevice()
      ? `Draw around points with one finger to make them ${target}. Points behind the visible surface change too. Tap Cancel to stop.`
      : `Draw around points to make them ${target}. Points behind the visible surface change too. Esc stops.`;
  };
  writeHint();
  // Keep drawing: the lasso stays armed after each stroke. On by default on
  // touch, where re-arming costs a scroll back to the panel; while it is on
  // the lasso owns one-finger input, so the pill's Cancel ends it.
  const keepInput = document.createElement('input');
  keepInput.type = 'checkbox';
  keepInput.checked = isTouchFirstDevice();
  keepInput.setAttribute('data-testid', 'reclass-keep');
  const keepLabel = el('label', { className: 'olv-reclass-keep' }, [keepInput, el('span', { text: 'Keep drawing' })]);
  keepLabel.setAttribute('data-tip', 'Leave the lasso on after each shape to draw the next one at once. Esc or Cancel stops it.');
  select.addEventListener('change', () => {
    sessionTarget = select.value;
    paintSwatch();
    writeHint();
    opts.onArmedChange?.(); // the pill names the class
  });
  const setArmed = (armed: boolean): void => {
    armBtn.classList.toggle('olv-mkind-active', armed);
    armBtn.setAttribute('aria-pressed', armed ? 'true' : 'false');
    armedHint.classList.toggle('olv-hidden', !armed);
    opts.onArmedChange?.();
  };
  const undoBtn = mkBtn('Undo', 'reclass-undo');
  undoBtn.title = 'Take back the last class change.';
  const redoBtn = mkBtn('Redo', 'reclass-redo');
  redoBtn.title = 'Put back the last change you undid.';
  // The whole-scan run. Only built when the host wires a handler, so the panel
  // degrades cleanly without it. One primary button shows at a time: Fill
  // unclassified points on a scan with its own classes and gaps, else
  // Auto-classify scan.
  const autoBtn = opts.onAutoClassify
    ? mkBtn(AUTO_CLASSIFY_NAME, 'reclass-auto', 'olv-reclass-auto')
    : null;
  const fillBtn = autoBtn && opts.onFillUnclassified
    ? mkBtn(FILL_UNCLASSIFIED_NAME, 'reclass-fill', 'olv-reclass-auto')
    : null;
  if (autoBtn) autoBtn.title = 'Estimate ground, vegetation and buildings for the whole scan. The result is labelled derived.';
  if (fillBtn) fillBtn.title = "Classify only the unclassified points, and keep the file's own classes.";
  // Why the button is not the usual one, before any click; the button points
  // to it, so a screen reader hears the reason with the button.
  const offerNote = el('div', { className: 'olv-reclass-hint olv-hidden' });
  offerNote.id = 'olv-reclass-offer-note';
  offerNote.setAttribute('data-testid', 'reclass-offer-note');
  // Why the last run did not apply, shown under the button until the next run.
  const autoNote = el('div', { className: 'olv-reclass-autonote' });
  autoNote.classList.add('olv-hidden');
  autoNote.setAttribute('data-testid', 'reclass-auto-note');
  // The step line: a live region that is always rendered (empty when idle),
  // so each step's text is announced. The percentage beside it is visual only.
  const statusText = el('span', { className: 'olv-reclass-status' });
  statusText.setAttribute('role', 'status');
  statusText.setAttribute('data-testid', 'reclass-status');
  const statusPct = el('span', { className: 'olv-reclass-status-pct' });
  statusPct.setAttribute('aria-hidden', 'true');
  const cancelBtn = mkBtn('Cancel', 'reclass-cancel', 'olv-reclass-cancel olv-hidden');
  cancelBtn.title = 'Stop the run. Nothing is changed.';
  cancelBtn.addEventListener('click', () => opts.onCancelClassify?.());
  // The run's steps as a small track over the step line.
  const runTrack = createClassifyRunTrack();
  const progress = el('div', { className: 'olv-reclass-progress is-idle' }, [runTrack.element, statusText, statusPct, ...(opts.onCancelClassify ? [cancelBtn] : [])]);

  let offer: ClassifyOffer = { kind: 'auto' };
  let busy = false;
  const showNote = (text: string | null): void => {
    autoNote.textContent = text ?? '';
    autoNote.classList.toggle('olv-hidden', !text);
  };
  /** Mark a button unavailable but keep it focusable, so focus is not lost mid-run. */
  const setAvailable = (b: HTMLButtonElement, on: boolean): void => {
    b.setAttribute('aria-disabled', on ? 'false' : 'true');
    b.classList.toggle('olv-reclass-unavailable', !on);
  };
  const paintRunButtons = (st?: ClassifyStatus): void => {
    if (!autoBtn) return;
    const showFill = !!fillBtn && offer.kind === 'fill';
    autoBtn.classList.toggle('olv-hidden', showFill);
    fillBtn?.classList.toggle('olv-hidden', !showFill);
    setAvailable(autoBtn, !busy && offer.kind === 'auto' && !offer.frameRefusal);
    if (fillBtn) setAvailable(fillBtn, !busy && offer.kind === 'fill' && !offer.frameRefusal);
    // The button in view carries the run, whichever action it is.
    const pct = st?.fraction === undefined ? '' : ` ${Math.round(st.fraction * 100)}%`;
    autoBtn.textContent = busy && !showFill ? `Classifying…${pct}` : AUTO_CLASSIFY_NAME;
    if (fillBtn) fillBtn.textContent = busy && showFill ? `Classifying…${pct}` : FILL_UNCLASSIFIED_NAME;
    autoBtn.classList.toggle('olv-reclass-auto-loading', busy && !showFill);
    fillBtn?.classList.toggle('olv-reclass-auto-loading', busy && showFill);
    const n = offer.unclassified ?? 0;
    const why = offer.frameRefusal
      ? offer.kind === 'fill'
        ? `This file has its own classes, so they stay. ${n.toLocaleString('en-US')} point${n === 1 ? ' is' : 's are'} unclassified. ${offer.frameRefusal}`
        : offer.frameRefusal
      : offer.kind === 'fill'
      ? fillBtn
        ? `This file has its own classes, so they stay. ${FILL_UNCLASSIFIED_NAME} classifies only its ${(offer.unclassified ?? 0).toLocaleString('en-US')} unclassified point${offer.unclassified === 1 ? '' : 's'}. To replace every class, press Clear classes first.`
        : 'This file has its own classes, so they stay. To replace them, press Clear classes first.'
      : offer.kind === 'none' ? offer.reason ?? null : null;
    offerNote.textContent = why ?? '';
    offerNote.classList.toggle('olv-hidden', !why);
    for (const b of [autoBtn, fillBtn]) {
      if (!b) continue;
      if (why) b.setAttribute('aria-describedby', offerNote.id);
      else b.removeAttribute('aria-describedby');
    }
  };
  const runFrom = (b: HTMLButtonElement, run: (() => Promise<string | void> | void) | undefined, label: string): void => {
    b.addEventListener('click', () => {
      if (b.getAttribute('aria-disabled') === 'true') return;
      busy = true;
      paintRunButtons({ running: true, label });
      showNote(null);
      void Promise.resolve(run?.()).then((refused) => {
        // A refusal is also announced by the toast; this keeps it in view
        // where the user clicked until the next run.
        showNote(refused || null);
      }).catch((err: unknown) => {
        const text = classifyLoadError(err) === 'stale-chunk' ? chunkFailureText(label) : `${label} could not run. ${err instanceof Error ? err.message : String(err)}`;
        showNote(text);
        opts.onToast?.(text);
      }).finally(() => {
        busy = false;
        paintRunButtons();
      });
    });
  };
  if (autoBtn) runFrom(autoBtn, opts.onAutoClassify, 'Auto-classify');
  if (fillBtn) runFrom(fillBtn, opts.onFillUnclassified, 'Fill unclassified');

  const toast = (m: string): void => opts.onToast?.(m);
  // Shown in place of the hand-edit controls' use on a scan with no classes.
  const needsClasses = el('div', {
    className: 'olv-reclass-hint',
    text: autoBtn ? `Hand edits need classes. Run ${AUTO_CLASSIFY_NAME} first.` : 'Hand edits need classes, and this scan has none.',
  });
  needsClasses.setAttribute('data-testid', 'reclass-needs-classes');

  // Clear classifications: every point to class 1 for this session, recorded
  // so Undo restores the codes exactly. Undoable, so no confirmation modal; the
  // level-1 inline note below carries Undo and Restore earlier classes.
  const clearBtn = mkBtn('Clear classes', 'reclass-clear');
  clearBtn.title = 'Set every point to class 1 (Unclassified) for this session. The source file is not changed; Undo brings the classes back.';
  const limits = el('div', { className: 'olv-reclass-hint', text: `Auto-classify ${AUTO_CLASSIFY_LIMITS}` });
  limits.setAttribute('data-testid', 'reclass-limits');
  const linkBtn = (text: string, testid: string, tip: string): HTMLButtonElement => {
    const b = el('button', { className: 'olv-reclass-link', text }) as HTMLButtonElement;
    b.type = 'button';
    b.title = tip;
    b.setAttribute('data-testid', testid);
    return b;
  };
  const noteText = el('span', { text: '' });
  const noteUndo = linkBtn('Undo', 'reclass-note-undo', 'Take back the last class change.');
  const noteRestore = linkBtn('Restore earlier classes', 'reclass-restore', 'Put back the classes held before the first clear or auto-classify since the scan opened, hand edits made before then included. Undo takes this back too.');
  const restoreSep = el('span', { text: ' · ' });
  const note = el('div', { className: 'olv-reclass-note' }, [noteText, el('span', { text: ' · ' }), noteUndo, restoreSep, noteRestore]);
  note.setAttribute('data-testid', 'reclass-cleared-note');
  const wholeScan = (run: () => ClassLayerOutcome | null, done: string): void => {
    const r = run();
    if (r === 'ok') {
      noteEdit('classification', opts.getActiveId() ?? undefined);
      toast(done);
    } else if (r) toast(NOT_RUN[r]);
    refresh();
  };
  const withActive = (fn: (v: Viewer, id: string) => ClassLayerOutcome): (() => ClassLayerOutcome | null) => () => {
    const v = opts.getViewer();
    const id = opts.getActiveId();
    return v && id ? fn(v, id) : null;
  };
  clearBtn.addEventListener('click', () => wholeScan(withActive(clearClassification),
    'Classes cleared: every point is class 1 for this session. Undo or Restore earlier classes brings them back.'));
  noteRestore.addEventListener('click', () => wholeScan(withActive(restoreOriginalClassification),
    'Earlier classes restored.'));
  noteUndo.addEventListener('click', () => undoBtn.click());

  // The result card a run leaves under its button. It describes the codes the
  // run applied, so it is shown only while the active scan still holds them.
  const handHead = el('div', { className: 'olv-reclass-head', text: 'Fix by hand' });
  handHead.id = 'olv-reclass-hand-head';
  const handSection = el('section', { className: 'olv-reclass-section olv-reclass-hand-section olv-lt-well' });
  handSection.setAttribute('aria-labelledby', handHead.id);
  const card = createClassifyResultCard({
    onShowClassColours: opts.onShowClassColours,
    classColoursShown: opts.classColoursShown,
    onFixByHand: () => {
      handSection.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
      select.focus();
    },
    onRestore: () => wholeScan(withActive(restoreOriginalClassification), 'Earlier classes restored.'),
    canRestore: () => {
      const v = opts.getViewer();
      const id = opts.getActiveId();
      return canRestoreOriginal(v && id ? v.getCloud(id) : undefined);
    },
  });
  /**
   * While the result card shows, it holds the panel's one bright button, so
   * the run button steps back to a quiet look (`is-quiet`).
   */
  const paintRunWeight = (): void => {
    const quiet = !!card.shown();
    for (const b of [autoBtn, fillBtn]) b?.classList.toggle('is-quiet', quiet);
  };
  /** Whether the card's run still describes the active scan's codes. */
  const resultStillShown = (r: ClassifyResultSummary | null): boolean => {
    const v = opts.getViewer();
    const id = opts.getActiveId();
    return !!r && !!v && id === r.scanId && v.classificationEpoch?.(id) === r.epoch;
  };

  const tool = new LassoVolumeTool(opts.canvas, {
    onCommit: (lasso) => {
      // Single-shot unless Keep drawing is on: disarm so the user returns to
      // navigation after one edit.
      if (!keepInput.checked) {
        tool.disable();
        setArmed(false);
      }
      const v = opts.getViewer();
      const id = opts.getActiveId();
      if (!v || !id) return;
      const cls = Number(select.value);
      const from = fromSelect.value === '' ? undefined : Number(fromSelect.value);
      const r = v.reclassifyLasso(id, lasso, cls, from);
      let revealed = false;
      if (r.changedCount > 0) {
        noteEdit('classification', id);
        revealed = opts.onReclassified?.(cls) ?? false;
      }
      toast(reclassifyOutcome(r, cls, revealed, r.changedCount > 0 ? v.colorModeOf(id) : undefined, from));
      refresh();
    },
    onCancel: () => {
      setArmed(false);
    },
  });

  armBtn.addEventListener('click', () => {
    if (armBtn.disabled) return;
    if (tool.enabled) {
      tool.disable();
      setArmed(false);
    } else {
      tool.enable();
      setArmed(true);
    }
  });
  undoBtn.addEventListener('click', () => {
    const v = opts.getViewer();
    const id = opts.getActiveId();
    const step = v && id ? v.undoClassification(id) : null;
    if (step) {
      toast(classStepMessage('undo', step));
      refresh();
    }
  });
  redoBtn.addEventListener('click', () => {
    const v = opts.getViewer();
    const id = opts.getActiveId();
    const step = v && id ? v.redoClassification(id) : null;
    if (step) {
      toast(classStepMessage('redo', step));
      refresh();
    }
  });

  // Undefined until the first refresh, so building the panel says nothing.
  let lastNoteSaid: string | null | undefined;
  // The offer reads every code once; it is kept until the scan or its codes move.
  let offerKey: { cloud: unknown; epoch: number | undefined; frame: unknown } | null = null;
  function refreshOffer(v: Viewer | null, id: string | null): void {
    if (!autoBtn) return;
    const cloud = v && id ? v.getCloud(id) : undefined;
    const epoch = v && id ? v.classificationEpoch?.(id) : undefined;
    const frame = opts.classifierFrame?.() ?? null;
    if (!offerKey || offerKey.cloud !== cloud || offerKey.epoch !== epoch || offerKey.frame !== frame || epoch === undefined) {
      // No resident scan: offer the button, and let the run say what it needs.
      offer = cloud ? classifyOfferFor(cloud, { frame }) : { kind: 'auto' };
      offerKey = { cloud, epoch, frame };
    }
    paintRunButtons();
  }
  function refresh(): void {
    fillPickers();
    paintSwatch();
    writeHint();
    const v = opts.getViewer();
    const id = opts.getActiveId();
    undoBtn.disabled = !(v && id && v.canUndoClassification(id));
    redoBtn.disabled = !(v && id && v.canRedoClassification(id));
    noteUndo.disabled = undoBtn.disabled;
    const cloud = v && id ? v.getCloud(id) : undefined;
    const prov = cloud?.classificationProvenance;
    const editedAfter = prov === 'cleared' && !!v && !!id && v.handEditedSinceWholeScan(id);
    clearBtn.disabled = !cloud?.classification || (prov === 'cleared' && !editedAfter);
    // Hand edits rewrite existing codes; a scan with none has nothing to edit,
    // and the lasso would only report an empty selection.
    const noClasses = !cloud?.classification;
    armBtn.disabled = select.disabled = fromSelect.disabled = keepInput.disabled = noClasses;
    needsClasses.classList.toggle('olv-hidden', !noClasses);
    if (noClasses && tool.enabled) { tool.disable(); setArmed(false); }
    const restorable = canRestoreOriginal(cloud);
    noteRestore.classList.toggle('olv-hidden', !restorable);
    restoreSep.classList.toggle('olv-hidden', !restorable);
    const noteShown = prov === 'cleared' || restorable;
    note.classList.toggle('olv-hidden', !noteShown);
    noteText.textContent = prov === 'cleared'
      ? `${cloud?.originalClassification ? 'Producer classes' : 'Classes'} cleared for this session${editedAfter ? ', then edited by hand' : ''}`
      : 'Classes derived for this session (heuristic)';
    // The note toggles display in the same tick its text changes, which a live
    // region on it would not announce reliably: say it through the shared one.
    const said = noteShown ? noteText.textContent : null;
    if (said && lastNoteSaid !== undefined && said !== lastNoteSaid) announcePolite(said);
    lastNoteSaid = said;
    refreshOffer(v, id);
    // An undo, a clear, a hand edit or another scan: the run's figures no
    // longer describe the classes shown.
    if (card.shown() && !resultStillShown(card.shown())) card.hide();
    else card.refresh();
    paintRunWeight();
  }

  // Two sections of the Classes panel. Auto-classify: the run's button, its
  // step line with Cancel, why it did not apply, the limits and the result
  // card. Fix by hand: the target class with its swatch, the source filter,
  // the lasso row with Undo and Redo at its end, the armed hint under that
  // row, then Clear classes and its note.
  const history = el('div', { className: 'olv-reclass-history', ariaLabel: 'Class edit history' }, [undoBtn, redoBtn]);
  history.setAttribute('role', 'group');
  let autoSection: HTMLElement | null = null;
  if (autoBtn) {
    const autoHead = el('div', { className: 'olv-reclass-head', text: 'Auto-classify' });
    autoHead.id = 'olv-reclass-auto-head';
    autoSection = el('section', { className: 'olv-reclass-section olv-reclass-auto-section' }, [
      autoHead,
      offerNote,
      el('div', { className: 'olv-reclass-actions olv-reclass-whole' }, [autoBtn, ...(fillBtn ? [fillBtn] : [])]),
      progress,
      autoNote,
      limits,
      card.element,
    ]);
    autoSection.setAttribute('aria-labelledby', autoHead.id);
    autoSection.setAttribute('aria-busy', 'false');
  }
  handSection.append(
    handHead,
    needsClasses,
    el('label', { className: 'olv-reclass-field' }, [el('span', { text: 'Change to' }), el('div', { className: 'olv-reclass-target' }, [swatch, select])]),
    el('label', { className: 'olv-reclass-from' }, [el('span', { text: 'Only change points that are' }), fromSelect]),
    el('div', { className: 'olv-reclass-actions' }, [armBtn, keepLabel, history]),
    armedHint,
    el('div', { className: 'olv-reclass-actions olv-reclass-more' }, [clearBtn]),
    note,
  );
  const element = el('div', { className: 'olv-reclass-panel' }, [...(autoSection ? [autoSection] : []), handSection]);

  // A run from any control: busy buttons and the step line while it goes; the
  // result card or the reason when it ends.
  opts.subscribeRunStatus?.((st) => {
    busy = st.running;
    autoSection?.setAttribute('aria-busy', String(st.running));
    statusText.textContent = st.running ? (st.phase ? classifyPhaseText(st.phase) : `${st.label ?? 'Auto-classify'} is starting…`) : '';
    statusPct.textContent = st.running && st.fraction !== undefined ? `${Math.round(st.fraction * 100)}%` : '';
    runTrack.set(st.running, st.phase);
    cancelBtn.classList.toggle('olv-hidden', !st.running);
    progress.classList.toggle('is-idle', !st.running);
    paintRunButtons(st.running ? st : undefined);
    if (st.running) return;
    if (st.result) {
      showNote(null);
      card.show(st.result);
      // The result may have landed while another scan became active.
      if (!resultStillShown(st.result)) card.hide();
      paintRunWeight();
    } else if (st.note) showNote(st.note);
  });
  refresh();

  return {
    disarm(): boolean {
      if (!tool.enabled) return false;
      tool.disable();
      setArmed(false);
      return true;
    },
    element,
    armed: () => tool.enabled,
    pillLabel: () => `Reclassify to ${classText(Number(select.value), pdrf())}: draw around points`,
    setVisible: (visible: boolean) => {
      element.classList.toggle('olv-hidden', !visible);
      if (!visible && tool.enabled) { tool.disable(); setArmed(false); }
    },
    refresh,
    dispose: () => {
      tool.disable();
      element.remove();
    },
  };
}
