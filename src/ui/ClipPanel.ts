/**
 * ClipPanel.ts — the clip-box control.
 *
 * A compact left panel that drives the viewer's axis-aligned clip box. Its
 * controls sit in one card: the on/off switch in the card's head, Draw
 * clipping box (the one bright action until a box exists, quiet after), Keep
 * inside vs Keep outside as a two-option text control, and Fit to scan, Focus
 * clipped region, Turn off and Undo resize as one row of quiet actions, with a
 * live "kept of total" readout. The six numeric extents sit behind an Advanced
 * disclosure (a native <details>, collapsed by default, whose nodes are built
 * once and never recreated).
 *
 * Numeric edits: an arrow-key or wheel step on a focused field applies at
 * once (the fine step of its unit, ten times that with Shift). Typed text applies when it is
 * committed (Enter, or leaving the field); a field left holding a value that
 * cannot be applied returns to the last valid bound. Fields show three
 * decimals, and a field the user did not touch keeps the bound's full
 * precision when its axis is applied.
 *
 * The keep/cull decision and the count are the pure `clipBox` core; this panel
 * is only the DOM around it. The box itself is drawn in the scene by the
 * viewer (`onOutline`) while the clip is on or this page is open.
 */

import { el } from './dom';
import { goMark } from './litGo';
import type { ClipBox, ClipMode } from '../render/clip/clipBox';
import type { BoxBounds } from '../render/measure/geometry';
import { setClipOn, setClipReadoutShown, setClipScope, setClipTurnOff } from '../render/clip/clipScope';

export { fitBoundsInProject } from '../render/clip/fitBoundsInProject';

/** What a kept-point count knows about the scans under the clip. */
export interface ClipKeptCount {
  /** Points the clip keeps in the active scan (what a point-cloud export writes). */
  readonly kept: number;
  /** Points the active scan holds. */
  readonly total: number;
  /** The source file's declared point count when the active scan holds a display sample of it. */
  readonly sourceTotal?: number | null;
  /** Every scan is hidden, so the figures describe points that are not drawn. */
  readonly scansHidden?: boolean;
  /** The active scan is hidden while another is drawn, so the figures are for a scan not on screen. */
  readonly activeHidden?: boolean;
  /** Kept and total over every visible scan, when more than one is visible. */
  readonly visible?: { readonly kept: number; readonly total: number; readonly scans: number } | null;
  /** The active scan's name, shown when several scans are counted. */
  readonly name?: string | null;
}

export interface ClipPanelCallbacks {
  /** Apply the clip (or `null`/disabled to clear it) to the viewer. */
  onApply: (clip: ClipBox | null) => void;
  /** The visible scans' bounds, to seed the box from "Fit to scan". */
  fitBounds: () => BoxBounds | null;
  /** Move the camera to the region the clip keeps. Without it there is no Focus button. */
  onFocus?: () => void;
  /** Whether `onFocus` has a region to move to. */
  canFocus?: () => boolean;
  /** Exact kept/total count for a clip against the visible scans (CPU), or null when it cannot be counted. */
  keptCount: (clip: ClipBox) => ClipKeptCount | null;
  /**
   * Draw the box in the scene (`null` hides it); `active` is true while the
   * clip is on, `pageOpen` while the Clip page is on screen (its face handles
   * show only then).
   */
  onOutline?: (box: BoxBounds | null, active: boolean, pageOpen: boolean) => void;
  /** The scene frame's unit per axis: 'm', 'ft', '°', or '' when unknown. */
  units?: () => readonly [string, string, string];
  /** The scan that `units` and `origin` belong to, while another open scan is drawn from an origin of its own; null when all share one. */
  frameOf?: () => string | null;
  /** The scene origin in the CRS's own axes, or null when there is none to name. */
  origin?: () => { readonly value: readonly [number, number, number]; readonly labels: OriginLabels } | null;
  /** − and + buttons beside each bound (default: on a touch screen, which has no arrow keys or wheel). */
  touchSteps?: boolean;
}

/** The axis names and unit suffixes the origin line uses, as the Inspect card's World group has them. */
interface OriginLabels {
  readonly x: string;
  readonly y: string;
  readonly z: string;
  readonly xUnit: string;
  readonly yUnit: string;
  readonly zUnit: string;
}

type Axis = 0 | 1 | 2;
const AXES: ReadonlyArray<{ axis: Axis; label: string }> = [
  { axis: 0, label: 'X' },
  { axis: 1, label: 'Y' },
  { axis: 2, label: 'Z' },
];

const MODE_LABEL: Record<ClipMode, string> = { 'keep-inside': 'Keep inside', 'keep-outside': 'Keep outside' };
const ENABLE_LABEL = 'Clip the scan to this box';
/** The readout while clipping is off, by what the user has to do next. */
function offText(ownBox: boolean, canDraw: boolean): string {
  if (ownBox) return `Clipping is off. The box is kept. Tick "${ENABLE_LABEL}" to clip again.`;
  return canDraw
    ? 'Clipping is off. To clip to part of the scan, use Draw clipping box, then Isolate this box. Or type bounds under Advanced.'
    : `Clipping is off. Type bounds under Advanced, then tick "${ENABLE_LABEL}".`;
}
const ESC_BACK = 'Press Esc to put the fields back.';
const COUNTING_TEXT = 'Counting the kept points…';
const NO_COUNT_TEXT = 'The clip hides the points outside the box as they load. A kept-point count is not available for a streaming scan.';

export class ClipPanel {
  readonly element: HTMLElement;
  private readonly _cb: ClipPanelCallbacks;
  private _enabled = false;
  private _mode: ClipMode = 'keep-inside';
  private _min: [number, number, number] = [0, 0, 0];
  private _max: [number, number, number] = [1, 1, 1];
  /** Trailing timer for the kept-point count — see _scheduleCount. */
  private _countTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Bumped on every bounds / mode / enable change, on {@link invalidateCount}
   * (scan, placement or resident data changed), on hide and on dispose. A
   * scheduled count captures the value it was queued under and drops its
   * result when the value has moved on, so a stale count never overwrites a
   * newer one.
   */
  private _countGen = 0;
  /** True once a count has been shown for the current clip; a recount dims it rather than blanking it. */
  private _hasCount = false;
  private readonly _minInputs: HTMLInputElement[] = [];
  private readonly _maxInputs: HTMLInputElement[] = [];
  /** The text each field was last painted with: an untouched field keeps its bound's full precision. */
  private readonly _painted = new Map<HTMLInputElement, string>();
  private readonly _enableBox: HTMLInputElement;
  private readonly _modeBtns = new Map<ClipMode, HTMLButtonElement>();
  private readonly _readout: HTMLElement;
  /** Inline message for numeric edits that were not applied. */
  private readonly _error: HTMLElement;
  private readonly _fieldErrors = new Map<Axis, string>();
  private readonly _listeners = new Set<() => void>();
  private readonly _advanced: HTMLElement;
  private readonly _frame: HTMLElement;
  private readonly _origin: HTMLElement;
  /** A held step button: the long-press timer, then the repeat. */
  private _hold: ReturnType<typeof setTimeout> | null = null;
  /** The held button stepped by the Shift amount, so its trailing click adds no fine step. */
  private _heldStepped = false;
  private readonly _draw: HTMLButtonElement;
  private readonly _drawMark: HTMLElement;
  private readonly _drawHint: HTMLElement;
  private readonly _turnOff: HTMLButtonElement;
  private readonly _focus: HTMLButtonElement;
  private readonly _collapseBtn: HTMLElement;
  private readonly _undoResize: HTMLButtonElement;
  /** The box before the last face-handle drag, while Undo resize is offered. */
  private _undoBox: BoxBounds | null = null;
  private _onDrawBox: (() => void) | null = null;
  /** The box is one the user set (drawn, adopted, restored or typed), not the fitted scan. */
  private _ownBox = false;
  /** The box is the one fitted as a scan opened, and has not been turned on or resized. */
  private _autoFit = false;
  /** {@link placed}. */
  private _placed = 0;
  /** {@link _ownBox} and {@link _autoFit} before the handle drag in progress, so a cancelled drag puts them back too. */
  private _beforeDrag: { readonly own: boolean; readonly autoFit: boolean } | null = null;
  /** The Clip page is the one on screen: the box is drawn even while the clip is off. */
  private _pageOpen = false;
  /** Wheel travel not yet turned into a step (a trackpad sends many small deltas). */
  private _wheelTravel = 0;

  constructor(callbacks: ClipPanelCallbacks) {
    this._cb = callbacks;
    this.element = el('section', { className: 'olv-clip-panel' });

    const title = el('div', { className: 'olv-panel-title', text: 'Clip box' });
    const chevron = el('span', { className: 'olv-chevron', text: '▾' });
    const collapseBtn = el('button', { className: 'olv-collapse-toggle', title: 'Collapse this panel' });
    collapseBtn.setAttribute('type', 'button');
    collapseBtn.setAttribute('aria-label', 'Collapse Clip panel');
    collapseBtn.setAttribute('aria-expanded', 'true');
    collapseBtn.append(chevron);
    this._collapseBtn = collapseBtn;
    const head = el('div', { className: 'olv-panel-head' });
    head.append(title, collapseBtn);
    const toggle = (): void => { this._setCollapsed(!this.element.classList.contains('olv-collapsed')); };
    collapseBtn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
    head.addEventListener('click', (e) => { if (e.target === head || title.contains(e.target as Node)) toggle(); });

    // Enable
    // A checkbox drawn as a slim switch, at the right of the card's head.
    this._enableBox = el('input', { className: 'olv-lt-switch', type: 'checkbox' }) as HTMLInputElement;
    this._enableBox.addEventListener('change', () => {
      this._enabled = this._enableBox.checked;
      this._takeUp();
      this._apply();
    });
    const enableLabel = el('label', { className: 'olv-clip-enable' });
    enableLabel.append(el('span', { className: 'olv-clip-enable-text', text: ENABLE_LABEL }), this._enableBox);

    // Mode
    const modeRow = el('div', { className: 'olv-bc-pills olv-clip-mode olv-lt-pick' });
    modeRow.setAttribute('role', 'group');
    modeRow.setAttribute('aria-label', 'Clip mode');
    (['keep-inside', 'keep-outside'] as const).forEach((mode) => {
      const btn = el('button', {
        className: `olv-bc-pill olv-lt-pick-option${this._mode === mode ? ' is-active' : ''}`,
        type: 'button',
        text: MODE_LABEL[mode],
        title: mode === 'keep-inside' ? 'Show only the points inside the box' : 'Hide the points inside the box',
      }) as HTMLButtonElement;
      btn.setAttribute('aria-pressed', this._mode === mode ? 'true' : 'false');
      btn.addEventListener('click', () => this._setMode(mode));
      this._modeBtns.set(mode, btn);
      modeRow.append(btn);
    });

    // Extents grid. With touch steps each bound gets its own row, "X min [−][field][+]".
    const steps = callbacks.touchSteps ?? isCoarsePointer();
    const grid = el('div', { className: `olv-clip-grid${steps ? ' has-steps' : ''}` });
    for (const { axis, label } of AXES) {
      const mn = this._numInput(axis);
      const mx = this._numInput(axis);
      this._minInputs[axis] = mn;
      this._maxInputs[axis] = mx;
      mn.setAttribute('aria-label', `${label} min`);
      mx.setAttribute('aria-label', `${label} max`);
      if (steps) {
        for (const [input, side] of [[mn, 'min'], [mx, 'max']] as const) {
          grid.append(
            el('span', { className: 'olv-clip-axis', text: `${label} ${side}` }),
            el('span', { className: 'olv-clip-stepper' }, [this._stepButton(axis, input, -1), input, this._stepButton(axis, input, 1)]),
          );
        }
      } else {
        grid.append(el('span', { className: 'olv-clip-axis', text: label }), mn, mx);
      }
    }

    const fit = el('button', {
      className: 'olv-bc-pill olv-lt-quiet', type: 'button', text: 'Fit to scan',
      title: 'Reset the box to the full extent of the visible scans.',
    }) as HTMLButtonElement;
    fit.addEventListener('click', () => this._fit());
    this._turnOff = el('button', {
      className: 'olv-bc-pill olv-lt-quiet olv-clip-clear', type: 'button', text: 'Turn off',
      title: 'Turn the clip off and show the whole scan. The box and its bounds stay.',
    }) as HTMLButtonElement;
    this._turnOff.addEventListener('click', () => this.clear());
    this._focus = el('button', {
      className: `olv-bc-pill olv-lt-quiet olv-clip-focus${callbacks.onFocus ? '' : ' olv-hidden'}`, type: 'button', text: 'Focus clipped region',
      title: 'Move the view to the part of the scan the clip keeps. Needs a Keep inside clip that is on and reaches the scan.',
    }) as HTMLButtonElement;
    this._focus.addEventListener('click', () => { this._cb.onFocus?.(); this._syncActions(); });
    // After a face-handle drag: the whole drag back in one step.
    this._undoResize = el('button', {
      className: 'olv-bc-pill olv-lt-quiet olv-clip-undo olv-hidden', type: 'button', text: 'Undo resize',
      title: 'Put the box back as it was before the last handle drag.',
    }) as HTMLButtonElement;
    this._undoResize.setAttribute('type', 'button');
    this._undoResize.addEventListener('click', () => {
      const before = this._undoBox;
      if (before) this.previewBounds(before);
      this.offerUndoResize(null);
    });
    // The state strip's Turn off runs the same clear.
    setClipTurnOff(() => this.clear());
    const actions = el('div', { className: 'olv-bc-pills olv-clip-actions' }, [fit, this._focus, this._turnOff, this._undoResize]);

    this._drawMark = goMark('arrow');
    this._draw = el('button', {
      className: 'olv-bc-pill olv-clip-draw olv-hidden', type: 'button',
      title: 'Click two opposite corners on the scan, then press Isolate this box on the result card. The clip keeps that footprint at the scan\'s full height.',
    }, [this._drawMark, el('span', { text: 'Draw clipping box' })]) as HTMLButtonElement;
    this._draw.addEventListener('click', () => this._onDrawBox?.());
    // Announced politely; not a second status role beside the readout.
    this._drawHint = el('p', { className: 'olv-clip-draw-hint olv-hidden', text: '' });
    this._drawHint.setAttribute('aria-live', 'polite');

    this._readout = el('p', { className: 'olv-export-fullres-hint olv-clip-readout', text: '' });
    this._readout.setAttribute('role', 'status');
    this._readout.setAttribute('aria-live', 'polite');
    // While this readout is on screen it speaks each clip change; the state strip then stays quiet.
    setClipReadoutShown(() => rendered(this._readout));
    this._error = el('p', { className: 'olv-flow-selection-error olv-clip-error', text: '' });
    this._error.setAttribute('role', 'alert');
    this._frame = el('p', { className: 'olv-clip-frame', text: '' });
    this._origin = el('p', { className: 'olv-clip-frame olv-clip-origin olv-hidden', text: '' });

    // Advanced: the six numeric extents. A native disclosure, closed until opened.
    // The message for an edit that was not applied sits below the fields, so
    // showing or clearing it never moves the field being typed in.
    const advanced = el('details', { className: 'olv-clip-advanced' });
    advanced.append(
      el('summary', { className: 'olv-clip-advanced-summary', text: 'Advanced' }),
      this._frame,
      this._origin,
      el('div', { className: `olv-clip-grid-head${steps ? ' olv-hidden' : ''}` }, [
        el('span', { text: '' }), el('span', { text: 'min' }), el('span', { text: 'max' }),
      ]),
      grid,
      this._error,
    );
    this._advanced = advanced;
    // A wheel anywhere on the panel but the focused field ends that field's
    // edit, so scrolling the page can never step a bound the pointer has left.
    this.element.addEventListener('wheel', (e) => this._onPanelWheel(e as WheelEvent), { passive: true });

    const body = el('div', { className: 'olv-clip-body olv-lt-well' }, [
      enableLabel,
      this._draw,
      this._drawHint,
      el('div', { className: 'olv-clip-mode-row' }, [el('div', { className: 'olv-bc-section-label', text: 'Mode' }), modeRow]),
      actions,
      this._readout,
      advanced,
    ]);

    // Open from the start: the Clip page's Draw clipping box and Turn off are its
    // first controls, and a folded panel would hide them behind its own head.
    this.element.append(head, body);
    this._paintFrame();
    this.setVisible(false);
  }

  /**
   * Flip the clip on or off exactly as the panel's own checkbox does. The
   * Tools launcher's Clip row runs this, so there is one write path and the
   * checkbox, the clip state and the viewer can never disagree.
   */
  toggleEnabled(): boolean {
    this._enabled = !this._enabled;
    this._enableBox.checked = this._enabled;
    this._takeUp();
    this._apply();
    return this._enabled;
  }

  /** Whether the clip box is on. */
  get enabled(): boolean {
    return this._enabled;
  }

  /**
   * Give the Clip page its "Draw clipping box" entry point. The shell's
   * handler arms the existing Box measurement tool; until one is set the
   * button stays hidden.
   */
  setOnDrawBox(fn: (() => void) | null): void {
    this._onDrawBox = fn;
    this._draw.classList.toggle('olv-hidden', fn === null);
    if (!this._enabled) this._renderOff();
  }

  /**
   * The Box tool's corner hint while a clipping box is being drawn, shown on
   * this page under Draw clipping box; `null` when no box is being drawn.
   */
  setDrawHint(text: string | null): void {
    const on = text !== null && text !== '';
    if (this._drawHint.textContent !== (on ? text : '')) this._drawHint.textContent = on ? text : '';
    this._drawHint.classList.toggle('olv-hidden', !on);
    this._draw.classList.toggle('is-active', on);
    this._draw.setAttribute('aria-pressed', on ? 'true' : 'false');
    this._syncDraw();
  }

  /** Whether the Clip page is the page on screen; the box is drawn while it is. */
  setPageOpen(open: boolean): void {
    if (this._pageOpen === open) return;
    this._pageOpen = open;
    this._paintFrame();
    this._syncActions();
    this._syncOutline();
  }

  /** Which side the clip keeps. */
  get mode(): ClipMode {
    return this._mode;
  }

  /** Whether the Advanced numeric fields are showing. */
  get advancedOpen(): boolean {
    return (this._advanced as HTMLDetailsElement).open === true;
  }

  /**
   * Run `fn` after every change to the clip's on/off state or side, however it
   * came about (checkbox, Turn off, adopt, session restore, scan close). Returns
   * the unsubscribe. The active-clipping indicator is one subscriber.
   */
  subscribe(fn: () => void): () => void {
    this._listeners.add(fn);
    return () => { this._listeners.delete(fn); };
  }

  /** Turn the clip off, keeping the bounds, through the normal apply path. */
  clear(): void {
    this._enabled = false;
    this._enableBox.checked = false;
    this._apply();
  }

  private _emit(): void {
    for (const fn of [...this._listeners]) fn();
  }

  setVisible(on: boolean): void {
    this.element.style.display = on ? '' : 'none';
    if (!on) {
      // Hiding the panel (scan closed) clears the clip so it can't persist.
      this._cancelCount();
      this._hasCount = false;
      this._enabled = false;
      this._enableBox.checked = false;
      // The box was on the scan that closed, so it is not one set on the next scan.
      this._ownBox = false;
      this._cb.onApply(null);
      this._cb.onOutline?.(null, false, false);
      this.offerUndoResize(null);
      setClipScope(null);
      setClipOn(null);
      this._renderOff();
      this._emit();
    } else {
      this._paintFrame();
    }
  }

  /** Seed the box from the visible scans' bounds as a scan opens. */
  fitToScan(): void {
    if (this._fit()) this._autoFit = true;
  }

  /**
   * How many times the box was set anew: drawn, adopted, restored or fitted. A
   * resize is not counted, except the first use of the box fitted as a scan
   * opened. The box is on the scan that is current when this goes up.
   */
  get placed(): number {
    return this._placed;
  }

  /** The box fitted as a scan opened is turned on or resized for the first time. */
  private _takeUp(): void {
    if (!this._autoFit) return;
    this._autoFit = false;
    this._placed++;
  }

  /** The box is set anew. */
  private _place(): void {
    this._autoFit = false;
    this._placed++;
  }

  /**
   * Apply a clip built elsewhere (the Measurements panel's "Use as clipping
   * region") through the NORMAL apply path: unlike {@link setState} this fires
   * `onApply`, so the viewer, the checkbox, the numeric bounds, the mode pills,
   * the readout and the clip scope all move together. The panel copies the
   * bounds; nothing links it back to where they came from.
   */
  adoptBounds(clip: ClipBox): void {
    // The user just asked for this clip: show its bounds, not a folded header.
    this._setCollapsed(false);
    this._ownBox = true;
    this._place();
    this.offerUndoResize(null);
    this._enabled = clip.enabled;
    this._enableBox.checked = clip.enabled;
    this._mode = clip.mode;
    this._paintMode();
    this._min = [clip.box.min[0], clip.box.min[1], clip.box.min[2]];
    this._max = [clip.box.max[0], clip.box.max[1], clip.box.max[2]];
    this._paintExtents();
    this._apply();
  }

  /**
   * Bounds from a face-handle drag in the scene, applied as the drag goes:
   * the fields, the clip and the readout follow live (the count stays behind
   * its trailing timer). The mode and the on/off state are kept.
   */
  previewBounds(box: BoxBounds): void {
    this._beforeDrag ??= { own: this._ownBox, autoFit: this._autoFit };
    this._ownBox = true;
    this._takeUp();
    this._min = [box.min[0], box.min[1], box.min[2]];
    this._max = [box.max[0], box.max[1], box.max[2]];
    this._paintExtents();
    this._apply();
  }

  /** A handle drag was cancelled: put `before` back, and the readout as it was before the drag. */
  cancelPreview(before: BoxBounds): void {
    this._ownBox = this._beforeDrag?.own ?? this._ownBox;
    this._autoFit = this._beforeDrag?.autoFit ?? this._autoFit;
    this._beforeDrag = null;
    this._min = [before.min[0], before.min[1], before.min[2]];
    this._max = [before.max[0], before.max[1], before.max[2]];
    this._paintExtents();
    this._apply();
  }

  /** Offer Undo resize back to `before` (the box before a handle drag), or withdraw it with null. */
  offerUndoResize(before: BoxBounds | null): void {
    this._beforeDrag = null;
    this._undoBox = before ? { min: [...before.min], max: [...before.max] } : null;
    this._undoResize.classList.toggle('olv-hidden', this._undoBox === null);
  }

  /** Whether the Clip page is on screen. */
  get pageOpen(): boolean {
    return this._pageOpen;
  }

  /**
   * The data under the clip changed (active scan, a layer added or removed or
   * shown or hidden, placement, a reload at another density): drop any pending
   * count and, while the clip is on, count again. The last figure stays on
   * screen, dimmed, until the new one lands.
   */
  invalidateCount(): void {
    this._cancelCount();
    this._paintFrame();
    this._syncActions();
    if (this._enabled) {
      this._markCounting();
      this._scheduleCount();
    }
  }

  /** Drop pending work; the panel stays usable but no queued count lands. */
  dispose(): void {
    this._cancelCount();
    setClipTurnOff(null);
    setClipReadoutShown(null);
  }

  /**
   * Adopt an externally-restored clip (session import) WITHOUT firing
   * `onApply` — the caller has already pushed the clip to the viewer, and
   * re-applying through `_apply` while `_enabled` was still false is exactly
   * what used to clear a just-restored clip (clip-session finding, Critical).
   * Fills the internal state, the extent inputs, the mode pills, the enable
   * box, and the readout so the panel UI agrees with what the viewer is
   * actually clipping to.
   */
  setState(clip: ClipBox): void {
    // A pending count was queued for the PREVIOUS state — drop it.
    this._cancelCount();
    this._ownBox = true;
    this._place();
    this.offerUndoResize(null);
    this._enabled = clip.enabled;
    this._enableBox.checked = clip.enabled;
    this._mode = clip.mode;
    this._paintMode();
    this._min = [clip.box.min[0], clip.box.min[1], clip.box.min[2]];
    this._max = [clip.box.max[0], clip.box.max[1], clip.box.max[2]];
    this._paintExtents();
    this._syncOutline();
    // Same readout _apply would show, minus the onApply side effect. A restore
    // is a one-off, so its count is taken straight away.
    if (this._enabled) {
      this._showCount(this._cb.keptCount(this._current()));
    } else {
      this._renderOff();
      setClipScope(null);
      setClipOn(null);
    }
    this._emit();
  }

  /** The box as the fields hold it, kept while the clip is off. */
  get box(): BoxBounds {
    return { min: [...this._min], max: [...this._max] };
  }

  /** The box the user set, while the clip is off. Null while it is on, and for the box fitted to the scan. */
  get turnedOff(): ClipBox | null {
    return this._ownBox && !this._enabled ? this._current() : null;
  }

  /** The scan the box is on is drawn from another origin: move the bounds by `d`. The viewer already holds the moved clip. */
  moveBy(d: readonly [number, number, number]): void {
    const own = this._ownBox;
    const autoFit = this._autoFit;
    const placed = this._placed;
    const at = (p: readonly number[]): [number, number, number] => [p[0]! + d[0], p[1]! + d[1], p[2]! + d[2]];
    this.setState({ box: { min: at(this._min), max: at(this._max) }, mode: this._mode, enabled: this._enabled });
    // A box fitted to the scan is still not one the user set.
    this._ownBox = own;
    this._autoFit = autoFit;
    this._placed = placed;
    if (!this._enabled) this._renderOff();
  }

  private _numInput(axis: Axis): HTMLInputElement {
    const input = el('input', { className: 'olv-bc-input olv-clip-num olv-lt-fact', type: 'number' }) as HTMLInputElement;
    input.step = 'any'; // no decimal pad: on iOS it has no minus key, and bounds are often negative
    // Typed text (an InputEvent) waits for Enter or blur; a browser spin
    // (a plain Event from the spin buttons) applies at once.
    input.addEventListener('input', (e) => {
      if (typedInput(e)) input.classList.toggle('is-pending', input.value !== this._painted.get(input));
      else this._commitAxis(axis);
    });
    input.addEventListener('change', () => this._commitAxis(axis));
    input.addEventListener('keydown', (e) => this._onFieldKey(e as KeyboardEvent, axis, input));
    input.addEventListener('blur', (e) => this._onFieldBlur(e as FocusEvent, axis));
    input.addEventListener('wheel', (e) => this._onFieldWheel(e as WheelEvent, axis, input), { passive: false });
    return input;
  }

  /** Arrow keys step the focused bound and apply at once; Enter applies; Escape puts the axis back. */
  private _onFieldKey(e: KeyboardEvent, axis: Axis, input: HTMLInputElement): void {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      this._step(axis, input, e.key === 'ArrowUp' ? 1 : -1, e.shiftKey === true);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      this._commitAxis(axis);
    } else if (e.key === 'Escape' && this._axisDirty(axis)) {
      e.preventDefault();
      e.stopPropagation();
      this._restoreAxis(axis, null);
    }
  }

  /**
   * A wheel over the focused field steps it like an arrow key; over an
   * unfocused one it does nothing here, so the panel scrolls as usual.
   */
  private _onFieldWheel(e: WheelEvent, axis: Axis, input: HTMLInputElement): void {
    if (!isFocused(input)) return;
    e.preventDefault();
    this._wheelTravel += e.deltaY;
    if (Math.abs(this._wheelTravel) < WHEEL_STEP_TRAVEL) return;
    const dir = this._wheelTravel < 0 ? 1 : -1;
    this._wheelTravel = 0;
    this._step(axis, input, dir, e.shiftKey === true);
  }

  /** A wheel elsewhere on the panel ends the focused field's edit before it can step it. */
  private _onPanelWheel(e: WheelEvent): void {
    const active = typeof document === 'undefined' ? null : (document.activeElement as HTMLInputElement | null);
    if (!active || e.target === active) return;
    if (this._minInputs.includes(active) || this._maxInputs.includes(active)) active.blur();
  }

  /**
   * Leaving a field applies its axis. A value that cannot be applied returns
   * to the last valid bound, unless focus is moving to the axis's other field
   * (where the user is fixing the pair).
   */
  private _onFieldBlur(e: FocusEvent, axis: Axis): void {
    this._wheelTravel = 0;
    const next = e.relatedTarget as HTMLInputElement | null;
    const pair = [this._minInputs[axis], this._maxInputs[axis]];
    if (this._commitAxis(axis)) return;
    if (next && pair.includes(next)) return;
    this._restoreAxis(axis, this._fieldErrors.get(axis) ?? null);
  }

  /**
   * A − or + beside a bound. A tap steps it by the fine amount; a long press
   * steps by the Shift amount and repeats until the finger lifts or the
   * gesture is cancelled.
   */
  private _stepButton(axis: Axis, input: HTMLInputElement, dir: 1 | -1): HTMLButtonElement {
    const side = input === this._minInputs[axis] ? 'min' : 'max';
    const btn = el('button', { className: 'olv-bc-pill olv-clip-step', type: 'button', text: dir < 0 ? '−' : '+' }) as HTMLButtonElement;
    btn.setAttribute('type', 'button'); // never a form submit
    const name = (): string => `${AXES[axis].label} ${side} ${dir < 0 ? 'down' : 'up'} ${stepText(this._unit(axis))}`;
    btn.setAttribute('aria-label', name());
    const stop = (): void => {
      if (this._hold !== null) { clearTimeout(this._hold); this._hold = null; }
    };
    btn.addEventListener('pointerdown', () => {
      stop();
      this._heldStepped = false;
      const repeat = (): void => {
        this._heldStepped = true;
        this._step(axis, input, dir, true);
        this._hold = setTimeout(repeat, STEP_REPEAT_MS);
      };
      this._hold = setTimeout(repeat, LONG_PRESS_MS);
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(type, stop);
    btn.addEventListener('click', () => {
      stop();
      if (this._heldStepped) { this._heldStepped = false; return; }
      this._step(axis, input, dir, false);
    });
    // The unit can change (a CRS assigned later), so the name is read again on focus.
    btn.addEventListener('focus', () => btn.setAttribute('aria-label', name()));
    return btn;
  }

  /** Step a bound by the fine step of its unit (ten times that with Shift) from what the field shows, and apply. */
  private _step(axis: Axis, input: HTMLInputElement, dir: 1 | -1, coarse: boolean): void {
    const isMin = this._minInputs[axis] === input;
    const stored = isMin ? this._min[axis] : this._max[axis];
    const from = this._readField(input, stored);
    const base = Number.isFinite(from) ? from : stored;
    const step = stepFor(this._unit(axis)) * (coarse ? 10 : 1);
    const v = roundTo(base + dir * step, this._decimals(axis));
    input.value = this._fmt(axis, v);
    this._commitAxis(axis);
  }

  /** A field's value: the stored bound at full precision when the field still shows what was painted. */
  private _readField(input: HTMLInputElement, stored: number): number {
    if (input.value === this._painted.get(input)) return stored;
    const t = String(input.value ?? '').trim();
    return t === '' ? Number.NaN : Number(t);
  }

  private _axisDirty(axis: Axis): boolean {
    return [this._minInputs[axis], this._maxInputs[axis]].some((i) => i.value !== this._painted.get(i));
  }

  /**
   * Take a numeric edit on one axis. Both of the axis's fields are read
   * together: the pair is applied only when each is a number and min is not
   * above max. Otherwise the clip keeps its last valid bounds and the message
   * under the fields says so, instead of applying a box that keeps nothing.
   * Returns true when the axis holds a valid pair (applied, or unchanged).
   */
  private _commitAxis(axis: Axis): boolean {
    const lo = this._readField(this._minInputs[axis], this._min[axis]);
    const hi = this._readField(this._maxInputs[axis], this._max[axis]);
    const name = AXES[axis].label;
    let problem: string | null = null;
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) problem = `${name} min or max is empty or not a number.`;
    else if (lo > hi) problem = `${name} min is above ${name} max (${this._fmt(axis, lo)} > ${this._fmt(axis, hi)}).`;
    for (const input of [this._minInputs[axis], this._maxInputs[axis]]) {
      input.setAttribute('aria-invalid', problem ? 'true' : 'false');
    }
    if (problem) {
      this._fieldErrors.set(axis, `${problem} Not applied; the clip keeps ${name} ${this._fmt(axis, this._min[axis], -1)} to ${this._fmt(axis, this._max[axis], 1)}. ${ESC_BACK}`);
      this._paintErrors();
      return false;
    }
    this._fieldErrors.delete(axis);
    this._paintErrors();
    const changed = lo !== this._min[axis] || hi !== this._max[axis];
    if (changed) { this._ownBox = true; this._takeUp(); this.offerUndoResize(null); }
    this._min[axis] = lo;
    this._max[axis] = hi;
    this._paintAxis(axis);
    if (changed) this._apply();
    return true;
  }

  /** Put an axis's fields back to the last valid bounds; `note` says why, or null for none. */
  private _restoreAxis(axis: Axis, note: string | null): void {
    this._fieldErrors.delete(axis);
    this._paintAxis(axis);
    const name = AXES[axis].label;
    const back = note
      ? `${note.replace(/ Not applied;.*$/, '')} ${name} is back to ${this._fmt(axis, this._min[axis], -1)} to ${this._fmt(axis, this._max[axis], 1)}.`
      : '';
    this._error.textContent = [...this._fieldErrors.values(), back].filter(Boolean).join(' ');
  }

  private _paintErrors(): void {
    this._error.textContent = [...this._fieldErrors.values()].join(' ');
  }

  private _setMode(mode: ClipMode): void {
    this._mode = mode;
    this._paintMode();
    this._apply();
  }

  private _paintMode(): void {
    for (const [m, btn] of this._modeBtns) {
      btn.classList.toggle('is-active', m === this._mode);
      btn.setAttribute('aria-pressed', m === this._mode ? 'true' : 'false');
    }
  }

  private _paintAxis(axis: Axis): void {
    for (const [input, v, side] of [[this._minInputs[axis], this._min[axis], -1], [this._maxInputs[axis], this._max[axis], 1]] as const) {
      // Rounded outward, so the box the fields show always holds the box applied
      // (typing a shown value back never trims a point at the edge).
      const text = this._fmt(axis, v, side);
      input.value = text;
      this._painted.set(input, text);
      input.setAttribute('aria-invalid', 'false');
      input.classList.remove('is-pending');
    }
  }

  private _paintExtents(): void {
    // The fields are being set from a valid state, so any pending edit message is moot.
    this._fieldErrors.clear();
    this._error.textContent = '';
    for (const { axis } of AXES) this._paintAxis(axis);
  }

  /** The frame and unit the bounds are in, and how the fields step. */
  private _paintFrame(): void {
    const units = this._units();
    const scan = this._frameScan();
    const text = frameText(units, scan);
    if (this._frame.textContent !== text) this._frame.textContent = text;
    const o = this._originOf();
    const line = o ? originText(o.value, o.labels, scan) : '';
    if (this._origin.textContent !== line) this._origin.textContent = line;
    this._origin.classList.toggle('olv-hidden', line === '');
    // The fields' precision follows the unit: a CRS assigned since they were
    // painted (on the Data page) repaints every axis, not only the next one stepped.
    const key = units.join('|');
    const changed = this._frameUnits !== null && this._frameUnits !== key;
    this._frameUnits = key;
    if (changed) this._paintExtents();
  }

  /** The units the bound fields were last painted for; null before the first paint. */
  private _frameUnits: string | null = null;

  private _units(): readonly [string, string, string] {
    try {
      return this._cb.units?.() ?? ['', '', ''];
    } catch {
      return ['', '', ''];
    }
  }

  private _frameScan(): string | null {
    try {
      return this._cb.frameOf?.() ?? null;
    } catch {
      return null;
    }
  }

  private _originOf(): ReturnType<NonNullable<ClipPanelCallbacks['origin']>> {
    try {
      return this._cb.origin?.() ?? null;
    } catch {
      return null; // read before the shell has the scan's frame
    }
  }

  private _unit(axis: Axis): string {
    return this._units()[axis] ?? '';
  }

  private _decimals(axis: Axis): number {
    return this._unit(axis) === '°' ? 7 : 3;
  }

  /** A bound for display; `side` -1 rounds a minimum down, 1 a maximum up, 0 to nearest. */
  private _fmt(axis: Axis, v: number, side: -1 | 0 | 1 = 0): string {
    const d = this._decimals(axis);
    if (side === 0) return fmt(v, d);
    const k = 10 ** d;
    // The epsilon keeps floating-point noise (0.1 + 0.2) from moving a value a whole step.
    return fmt((side < 0 ? Math.floor(v * k + 1e-6) : Math.ceil(v * k - 1e-6)) / k, d);
  }

  /** Fit the box to the visible scans. False when none is shown. */
  private _fit(): boolean {
    const b = this._cb.fitBounds();
    if (!b) {
      // Every scan is hidden, so there is no extent to fit to; say so rather than do nothing.
      this._readout.classList.remove('is-stale');
      this._readout.textContent = 'Show a scan to fit the box to it.';
      return false;
    }
    this._ownBox = false;
    this._place();
    this.offerUndoResize(null);
    this._min = [b.min[0], b.min[1], b.min[2]];
    this._max = [b.max[0], b.max[1], b.max[2]];
    this._paintExtents();
    this._apply();
    return true;
  }

  /** Fold or unfold the panel; the collapse button says which. */
  private _setCollapsed(on: boolean): void {
    this.element.classList.toggle('olv-collapsed', on);
    this._collapseBtn.setAttribute('aria-expanded', on ? 'false' : 'true');
  }

  private _current(): ClipBox {
    return { box: { min: [...this._min], max: [...this._max] }, mode: this._mode, enabled: this._enabled };
  }

  /** Draw the box while the clip is on or this page is open; hide it otherwise. */
  private _syncOutline(): void {
    const show = this._enabled || this._pageOpen;
    this._cb.onOutline?.(show ? { min: [...this._min], max: [...this._max] } : null, this._enabled, this._pageOpen);
  }

  /**
   * Push the clip to the renderer NOW — the geometry is a handful of uniforms
   * and must follow every applied edit without lag — and move only the
   * expensive part, the O(N) kept-point count, behind a trailing timer so a
   * held arrow key on a big scan never stalls. Until the count lands the
   * previous figure stays, dimmed and marked busy, rather than reading as
   * current or blinking out.
   */
  private _apply(): void {
    const clip = this._current();
    this._cancelCount();
    this._cb.onApply(this._enabled ? clip : null);
    this._syncOutline();
    this._syncActions();
    this._emit();
    if (this._enabled) {
      // The clip scope keeps its last value until the new count lands, so its
      // consumers see one settled figure rather than a gap.
      setClipOn(this._mode);
      this._markCounting();
      this._scheduleCount();
    } else {
      this._hasCount = false;
      this._renderOff();
      setClipScope(null);
      setClipOn(null);
    }
  }

  /** Turn off has nothing to do while the clip is off, nor Focus with no kept region to move to. */
  private _syncActions(): void {
    this._syncDraw();
    this._turnOff.disabled = !this._enabled;
    this._turnOff.classList.toggle('is-disabled', !this._enabled);
    const focus = this._enabled && this._mode === 'keep-inside' && this._cb.canFocus?.() === true;
    this._focus.disabled = !focus;
    this._focus.classList.toggle('is-disabled', !focus);
  }

  /**
   * Draw clipping box is the card's one bright action while there is no box of
   * the user's own, and while one is being drawn; once a box exists it is a
   * quiet action like the others.
   */
  private _syncDraw(): void {
    const bright = !this._ownBox || this._draw.classList.contains('is-active');
    this._draw.classList.toggle('olv-lt-go', bright);
    this._draw.classList.toggle('olv-lt-quiet', !bright);
    this._drawMark.hidden = !bright;
  }

  private _renderOff(): void {
    this._readout.classList.remove('is-stale');
    this._readout.removeAttribute('aria-busy');
    this._readout.textContent = offText(this._ownBox, this._onDrawBox !== null);
    this._syncActions();
  }

  /** The count is being redone: dim the last figure, or say it is counting when there is none. */
  private _markCounting(): void {
    if (this._hasCount) {
      this._readout.classList.add('is-stale');
      this._readout.setAttribute('aria-busy', 'true');
    } else {
      this._readout.classList.remove('is-stale');
      this._readout.textContent = COUNTING_TEXT;
    }
  }

  private _cancelCount(): void {
    this._countGen++;
    if (this._countTimer !== null) { clearTimeout(this._countTimer); this._countTimer = null; }
  }

  private _scheduleCount(): void {
    const gen = this._countGen;
    this._countTimer = setTimeout(() => {
      this._countTimer = null;
      if (gen !== this._countGen || !this._enabled) return;
      const c = this._cb.keptCount(this._current());
      if (gen !== this._countGen) return; // superseded while counting
      this._showCount(c);
    }, CLIP_COUNT_DEBOUNCE_MS);
  }

  private _showCount(c: ClipKeptCount | null): void {
    this._readout.classList.remove('is-stale');
    this._readout.removeAttribute('aria-busy');
    this._readout.textContent = clipReadoutText(c, this._mode);
    this._hasCount = c !== null;
    this._syncActions();
    setClipScope(c ? { kept: c.kept, total: c.total, mode: this._mode } : null);
    // A streamed scan has no count, but the clip is on and the strip says so.
    setClipOn(this._enabled ? this._mode : null);
  }
}

/** Trailing quiet period before the kept-point count runs. */
export const CLIP_COUNT_DEBOUNCE_MS = 120;

/** Whether a node is rendered, so a screen reader hears a live region in it. */
function rendered(node: Element): boolean {
  if (!node.isConnected) return false;
  const check = (node as Element & { checkVisibility?: (o?: { visibilityProperty?: boolean }) => boolean }).checkVisibility;
  return typeof check === 'function' ? check.call(node, { visibilityProperty: true }) : node.getClientRects().length > 0;
}

/** Wheel travel (in pixels of deltaY) per step on a focused field. */
const WHEEL_STEP_TRAVEL = 50;

/** True for an input event that carries typed, pasted or deleted text (an InputEvent), not a spin. */
function typedInput(e: Event): boolean {
  const t = (e as InputEvent).inputType;
  return typeof t === 'string' && t !== '';
}

function isFocused(node: HTMLElement): boolean {
  return typeof document !== 'undefined' && document.activeElement === node;
}

/** A step button held this long steps by the Shift amount, then repeats at this rate. */
const LONG_PRESS_MS = 500;
const STEP_REPEAT_MS = 300;

function isCoarsePointer(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}

/** The fine step with its unit, for a step button's name: "0.1 m", "0.000001°", "0.1 scene units". */
function stepText(unit: string): string {
  if (unit === '°') return '0.000001°';
  return `0.1 ${unit || 'scene units'}`;
}

/**
 * The line under the frame text: the scene origin in the CRS's own axes, so a
 * local bound can be read as a world coordinate. Empty when there is no shift.
 * `scan` names the scan it holds for when others are drawn from other origins.
 */
export function originText(origin: readonly [number, number, number] | null, l: OriginLabels, scan: string | null = null): string {
  if (!origin || origin.every((v) => v === 0) || !origin.every(Number.isFinite)) return '';
  const v = (x: number, unit: string): string => `${fmt(x, unit.trim() === '°' ? 7 : 3)}${unit}`;
  return `Scene origin${scan ? ` of ${scan}` : ''}: ${l.x} ${v(origin[0], l.xUnit)}, ${l.y} ${v(origin[1], l.yUnit)}, ${l.z} ${v(origin[2], l.zUnit)}. Add it to a bound to read the world coordinate${scan ? ` in ${scan}` : ''}.`;
}

/** The fine arrow step for an axis unit: 0.1 of a linear unit, about 0.1 m in degrees. */
function stepFor(unit: string): number {
  return unit === '°' ? 0.000001 : 0.1;
}

/**
 * The line above the fields: which frame the bounds are in, in which unit,
 * and how they step. The frame is the scene's local one, the frame of the
 * Inspect card's Local X, Y, Z (three decimals there too). `scan` as in
 * {@link originText}.
 */
export function frameText(u: readonly [string, string, string], scan: string | null = null): string {
  const name = (x: string): string => (x === '°' ? '°' : x ? ` ${x}` : ' scene units');
  const fine = (x: string): string => (x === '°' ? '0.000001°' : `0.1${name(x)}`);
  const coarse = (x: string): string => (x === '°' ? '0.00001°' : `1${name(x)}`);
  const same = u[0] === u[1] && u[1] === u[2];
  const unit = same ? (u[0] === '°' ? 'degrees' : u[0] || 'scene units') : u.map((x) => x || 'scene units').join(', ');
  const step = same ? `${fine(u[0])}, Shift ${coarse(u[0])}` : `${fine(u[0])} across and ${fine(u[2])} up, Shift ten times that`;
  const of = scan && u.some(Boolean) ? `, the ${same ? 'unit' : 'units'} of ${scan}` : '';
  return `Bounds in local scene coordinates (${unit}${of}). Arrow keys step ${step}. Typed values apply on Enter.`;
}

function roundTo(v: number, decimals: number): number {
  const k = 10 ** decimals;
  return Math.round(v * k) / k;
}

/** A bound for display: fixed decimals, and never "-0.000". */
function fmt(v: number, decimals = 3): string {
  const s = v.toFixed(decimals);
  return /^-0\.?0*$/.test(s) ? s.slice(1) : s;
}

const count = (n: number): string => n.toLocaleString('en-US');

/** "151.1 M" for millions, otherwise the exact count. */
function approx(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} M` : count(Math.round(n));
}

/**
 * The readout under the Clip page's controls, from a kept-point count. Says
 * which points were counted (the shown display sample, several visible scans),
 * what a full-resolution export would keep, and why the figure is all or
 * nothing when it is.
 */
export function clipReadoutText(c: ClipKeptCount | null, mode: ClipMode): string {
  if (!c) return NO_COUNT_TEXT;
  const multi = c.visible && c.visible.scans > 1 ? c.visible : null;
  const sample = c.sourceTotal != null && c.sourceTotal > c.total ? c.sourceTotal : null;
  const kept = multi ? multi.kept : c.kept;
  const total = multi ? multi.total : c.total;
  const parts: string[] = [];
  if (c.scansHidden) parts.push('This scan is hidden, so nothing is drawn. The figures describe this hidden scan. A file export writes it; Points on screen does not.');
  const activeHidden = !c.scansHidden && c.activeHidden === true;
  if (activeHidden) parts.push(`The active scan${c.name ? ` (${c.name})` : ''} is hidden. The figures describe this hidden scan. A file export writes it; Points on screen does not.`);
  if (multi) {
    parts.push(`${count(kept)} of ${count(total)} ${sample ? 'shown ' : ''}points kept across ${multi.scans} visible scans.`);
    parts.push(`In the active scan${c.name ? ` (${c.name})` : ''}: ${count(c.kept)} of ${count(c.total)}; a point-cloud export writes these.`);
  } else {
    parts.push(`${count(kept)} of ${count(total)} ${sample ? 'shown ' : ''}points kept.`);
  }
  if (sample && c.total > 0 && c.kept > 0) {
    parts.push(`A full-resolution export keeps about ${approx((c.kept / c.total) * sample)} of the file's ${approx(sample)} points.`);
  }
  if (c.scansHidden || activeHidden) return parts.join(' '); // the box hints below describe a scan on screen
  const whole = multi ? 'every visible scan' : 'the whole scan';
  if (total > 0 && kept === total && mode === 'keep-inside') {
    parts.push(`The box covers ${whole}. Draw a clipping box, or edit the bounds under Advanced, to make it smaller.`);
  } else if (total > 0 && kept === 0 && mode === 'keep-outside') {
    parts.push(`The box covers ${whole} and Keep outside hides what is inside it. Draw a smaller box, or switch to Keep inside.`);
  } else if (total > 0 && kept === 0) {
    parts.push('No points are inside the box. Move or resize it, or use Fit to scan.');
  } else if (total > 0 && kept === total) {
    parts.push('No points are inside the box, so Keep outside hides nothing.');
  }
  return parts.join(' ');
}
