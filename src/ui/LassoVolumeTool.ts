/**
 * LassoVolumeTool.ts
 *
 * Freehand lasso-on-canvas tool that drives the 3D volumetric volume
 * measurement.
 *
 * Mode of operation:
 *   1. `enable()` mounts a transparent SVG overlay on top of the canvas
 *      and attaches pointer-down / move / up handlers. The cursor flips
 *      to a crosshair.
 *   2. On pointerdown, a new lasso path starts; pointermove samples
 *      every input point and extends the polyline. The user sees a
 *      cyan path tracing their finger / mouse.
 *   3. On pointerup, the path is closed back to its first sample,
 *      `onCommit(lasso)` is invoked with the sampled vertices, and the
 *      tool stays armed (so the user can draw another lasso without
 *      re-toggling). `disable()` tears the overlay down.
 *
 * Escape cancels the in-progress lasso without firing `onCommit`. The
 * sampled vertices are CSS pixel coordinates relative to the canvas —
 * the same coordinate space `Viewer.computeLassoVolume` expects.
 */

import type { LassoEmptyReason, LassoSelectionBasis } from '../render/measure/lassoVolumeCompute';
import type { VolumeRecord } from '../render/measure/types';
import type { ToastAction } from './panelChrome';
import { isTouchFirstDevice } from './isMobileDevice';

/** A 2D point in CSS-pixel coordinates relative to the canvas. */
export interface LassoPoint {
  readonly x: number;
  readonly y: number;
}

/** Construction options. */
export interface LassoVolumeToolOptions {
  /**
   * Called when the user releases the pointer with a closed lasso of
   * at least 3 unique vertices. The tool stays enabled — call
   * `disable()` from inside the callback if you want a one-shot.
   *
   * `basis` is the selection basis armed at the moment of release, passed with
   * the path rather than read separately so the figure and the basis it was
   * measured on cannot be assembled from two different instants.
   */
  onCommit: (lasso: ReadonlyArray<LassoPoint>, basis: LassoSelectionBasis) => void;
  /** Called when the user hits Escape mid-draw. Defaults to a no-op. */
  onCancel?: () => void;
  /**
   * Called when a stroke is no use as drawn: `'too-small'` on release (a tap
   * or a scribble under {@link MIN_LASSO_PX}; nothing is committed and the
   * tool stays armed), `'crosses'` once per stroke while drawing when
   * {@link checkCrossing} is on (the stroke still commits on release).
   */
  onShapeProblem?: (problem: LassoShapeProblem) => void;
  /**
   * Watch for a stroke that crosses itself while it is drawn. The volume
   * lasso turns it on: a crossed ring is measured on the selection outline,
   * so the user is told before releasing.
   */
  checkCrossing?: boolean;
}

/** Why a stroke was flagged; see {@link LassoVolumeToolOptions.onShapeProblem}. */
type LassoShapeProblem = 'too-small' | 'crosses';

/** A stroke whose bounding box is under this many CSS px on both sides is too small to measure. */
const MIN_LASSO_PX = 12;
/** Radius of the start marker: 24 px across, big enough to see beside a fingertip. */
const START_MARKER_R = 12;
/** Within this many CSS px of the start, the marker fills: release here closes the shape cleanly. */
const CLOSE_SNAP_PX = 16;

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The lasso tool's lifecycle controller. */
export class LassoVolumeTool {
  private readonly _canvas: HTMLCanvasElement;
  private readonly _cb: LassoVolumeToolOptions;
  /** Transparent SVG overlay, mounted on top of the canvas during draw. */
  private _svg: SVGSVGElement | null = null;
  private _path: SVGPathElement | null = null;
  /** The ring at the stroke's first point, shown while drawing. */
  private _start: SVGCircleElement | null = null;
  /** The current stroke crossed itself (checked only with `checkCrossing`). */
  private _crossed = false;
  /** Current draw, in pointermove order. Cleared on commit/cancel. */
  private _points: LassoPoint[] = [];
  /** Canvas rect captured at pointerdown — fixed for the drag, so it isn't
   *  re-read (a forced reflow) on every pointermove. */
  private _dragRect: DOMRect | null = null;
  /** Accumulated `d` prefix (without the closing `Z`), grown one segment per
   *  sample so the path isn't rebuilt from scratch each move (was O(n²)). */
  private _pathD = '';
  /** True between pointerdown and pointerup. */
  private _drawing = false;
  /** Counts arms, so a commit that resolves late can tell the tool was disarmed or re-armed meanwhile. */
  private _arms = 0;
  /** The one pointer drawing the current stroke; events from any other are ignored. */
  private _pointerId: number | null = null;
  /**
   * The selection basis every commit is taken on. Defaults to the basis every
   * lasso volume was measured on before the depth test existed, so arming the
   * tool and drawing the same shape gives the same number it always gave.
   */
  private _basis: LassoSelectionBasis = 'through-surfaces';
  /** Bound listeners so we can detach them on disable. */
  private readonly _onPointerDown: (e: PointerEvent) => void;
  private readonly _onPointerMove: (e: PointerEvent) => void;
  private readonly _onPointerUp: (e: PointerEvent) => void;
  private readonly _onPointerCancel: (e: PointerEvent) => void;
  private readonly _onKeyDown: (e: KeyboardEvent) => void;

  constructor(canvas: HTMLCanvasElement, options: LassoVolumeToolOptions) {
    this._canvas = canvas;
    this._cb = options;
    this._onPointerDown = (e) => this._handlePointerDown(e);
    this._onPointerMove = (e) => this._handlePointerMove(e);
    this._onPointerUp = (e) => this._handlePointerUp(e);
    this._onPointerCancel = (e) => { if (e.pointerId === this._pointerId) this._dropStroke(); };
    this._onKeyDown = (e) => {
      if (e.key === 'Escape' && this._drawing) {
        this._abort();
      }
    };
  }

  /** Differs from any earlier value once the tool was disarmed or re-armed; -1 while disarmed. */
  get armToken(): number {
    return this._svg === null ? -1 : this._arms;
  }

  /** Whether the tool is currently armed (SVG mounted, listeners attached). */
  get enabled(): boolean {
    return this._svg !== null;
  }

  /**
   * The selection basis the next commit will be taken on.
   *
   * Held here rather than read at the call site because it decides what a
   * measurement MEANS: `'occluded-excluded'` measures only surfaces the camera
   * can see, `'through-surfaces'` measures every depth along the ray, and the
   * two give different volumes for the same drawn shape.
   */
  get selectionBasis(): LassoSelectionBasis {
    return this._basis;
  }

  set selectionBasis(basis: LassoSelectionBasis) {
    this._basis = basis;
  }

  /**
   * Arm the tool — mount the SVG overlay over the canvas, flip the
   * cursor to a crosshair, and start listening for pointer events.
   * Safe to call when already enabled (no-op).
   */
  enable(): void {
    if (this._svg !== null) return;
    const parent = this._canvas.parentElement;
    if (!parent) return;
    this._arms++;
    this._svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
    this._svg.setAttribute('class', 'olv-lasso-svg');
    // Box, cursor and stacking live in `.olv-lasso-svg` (60-measure-inspect.css):
    // the page CSP blocks a script-written `style` attribute.
    this._path = document.createElementNS(SVG_NS, 'path') as SVGPathElement;
    // Read the canonical accent token off :root so the lasso overlay
    // speaks the same colour language as the rest of the UI and tracks
    // theme switches (dark/light/high-contrast) instead of pinning the
    // dark-theme hex. Fallback guards a missing/empty custom property.
    const accent =
      getComputedStyle(document.documentElement)
        .getPropertyValue('--accent')
        .trim() || '#00b2ff';
    this._path.setAttribute('fill', accent);
    this._path.setAttribute('fill-opacity', '0.1');
    this._path.setAttribute('stroke', accent);
    this._path.setAttribute('stroke-width', '1.5');
    this._path.setAttribute('stroke-dasharray', '5 4');
    this._path.setAttribute('stroke-linejoin', 'round');
    this._path.setAttribute('stroke-linecap', 'round');
    this._start = document.createElementNS(SVG_NS, 'circle') as SVGCircleElement;
    this._start.setAttribute('class', 'olv-lasso-start olv-hidden');
    this._start.setAttribute('r', String(START_MARKER_R));
    this._svg.append(this._path, this._start);
    parent.append(this._svg);

    this._svg.addEventListener('pointerdown', this._onPointerDown);
    this._svg.addEventListener('pointermove', this._onPointerMove);
    this._svg.addEventListener('pointerup', this._onPointerUp);
    this._svg.addEventListener('pointercancel', this._onPointerCancel);
    window.addEventListener('keydown', this._onKeyDown);
  }

  /**
   * Tear the tool down — detach listeners, remove the SVG overlay,
   * clear any in-progress lasso. Safe to call when already disabled.
   */
  disable(): void {
    if (this._svg === null) return;
    this._svg.removeEventListener('pointerdown', this._onPointerDown);
    this._svg.removeEventListener('pointermove', this._onPointerMove);
    this._svg.removeEventListener('pointerup', this._onPointerUp);
    this._svg.removeEventListener('pointercancel', this._onPointerCancel);
    window.removeEventListener('keydown', this._onKeyDown);
    this._svg.remove();
    this._svg = null;
    this._path = null;
    this._start = null;
    this._points = [];
    this._drawing = false;
    this._pointerId = null;
  }

  // ── Pointer handlers ────────────────────────────────────────────

  private _handlePointerDown(e: PointerEvent): void {
    if (this._svg === null) return;
    e.preventDefault();
    // A second finger mid-stroke is a pinch attempt, not part of the shape:
    // drop the stroke, keep the tool armed.
    if (this._drawing) { this._dropStroke(); return; }
    // Only the primary mouse button draws; a right or middle drag does not.
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    this._svg.setPointerCapture(e.pointerId);
    this._drawing = true;
    this._pointerId = e.pointerId;
    this._dragRect = this._canvas.getBoundingClientRect();
    this._pathD = '';
    this._points = [this._toCanvasPoint(e)];
    this._setCrossed(false);
    const p0 = this._points[0];
    if (this._start) {
      this._start.setAttribute('cx', String(p0.x));
      this._start.setAttribute('cy', String(p0.y));
      this._start.setAttribute('class', 'olv-lasso-start');
    }
    this._renderPath();
  }

  private _handlePointerMove(e: PointerEvent): void {
    if (!this._drawing || e.pointerId !== this._pointerId) return;
    const p = this._toCanvasPoint(e);
    // Skip duplicate / near-duplicate samples — saves ~30% of the
    // path-d string growth on a slow drag and avoids the
    // `pointInPolygon2D` test repeating an identical vertex.
    const last = this._points.at(-1);
    if (last && Math.hypot(p.x - last.x, p.y - last.y) < 2) return;
    this._points.push(p);
    this._renderPath();
    const first = this._points[0];
    const closing = this._points.length > 3 && Math.hypot(p.x - first.x, p.y - first.y) <= CLOSE_SNAP_PX;
    this._start?.setAttribute('class', closing ? 'olv-lasso-start olv-lasso-start-closing' : 'olv-lasso-start');
    if (this._cb.checkCrossing && !this._crossed && newestSegmentCrosses(this._points)) {
      this._setCrossed(true);
      this._cb.onShapeProblem?.('crosses');
    }
  }

  private _handlePointerUp(e: PointerEvent): void {
    if (!this._drawing || e.pointerId !== this._pointerId) return;
    if (this._svg?.hasPointerCapture(e.pointerId)) {
      this._svg.releasePointerCapture(e.pointerId);
    }
    this._drawing = false;
    this._pointerId = null;
    const committed = this._points.slice();
    // Drop trivially small loops — fewer than 3 unique points cannot
    // form a polygon, and a shape under 12 px on both sides is almost
    // certainly an accidental tap. Say so: on touch a silent drop looks
    // like a broken tool. The tool stays armed.
    if (committed.length < 3 || lassoTooSmall(committed)) {
      this._clearPath();
      this._points = [];
      this._cb.onShapeProblem?.('too-small');
      return;
    }
    // Clear the path on screen — the next selection re-uses the SVG.
    this._clearPath();
    this._points = [];
    this._cb.onCommit(committed, this._basis);
  }

  /** End the stroke without a commit or a cancel callback: the tool stays armed. */
  private _dropStroke(): void {
    if (this._pointerId !== null && this._svg?.hasPointerCapture(this._pointerId)) this._svg.releasePointerCapture(this._pointerId);
    this._drawing = false;
    this._pointerId = null;
    this._points = [];
    this._clearPath();
  }

  private _abort(): void {
    this._drawing = false;
    this._points = [];
    this._clearPath();
    this._cb.onCancel?.();
  }

  // ── Helpers ─────────────────────────────────────────────────────

  /** Convert a pointer event's client position to canvas-space CSS px. */
  private _toCanvasPoint(e: PointerEvent): LassoPoint {
    // Reuse the rect captured at pointerdown; it can't change mid-drag, so
    // re-reading it per pointermove would force a synchronous reflow.
    const rect = this._dragRect ?? this._canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }

  /** Append the newest sample to the SVG path's `d`. Incremental (one segment
   *  per call) rather than rebuilding the whole string each move. */
  private _renderPath(): void {
    if (this._path === null || this._points.length === 0) return;
    const p = this._points[this._points.length - 1];
    this._pathD =
      this._points.length === 1 ? `M ${p.x} ${p.y}` : `${this._pathD} L ${p.x} ${p.y}`;
    // Close back to the first point once there are more than two samples — a
    // hint of the final selection shape during the drag. The `Z` is not stored
    // in `_pathD` so the growing prefix stays append-only.
    this._path.setAttribute('d', this._points.length > 2 ? `${this._pathD} Z` : this._pathD);
  }

  private _clearPath(): void {
    this._pathD = '';
    this._dragRect = null;
    if (this._path) this._path.setAttribute('d', '');
    this._start?.setAttribute('class', 'olv-lasso-start olv-hidden');
    this._setCrossed(false);
  }

  /** Mark the overlay while the stroke crosses itself (warning stroke colour). */
  private _setCrossed(on: boolean): void {
    this._crossed = on;
    this._svg?.setAttribute('class', on ? 'olv-lasso-svg olv-lasso-crossing' : 'olv-lasso-svg');
  }
}

/** Under {@link MIN_LASSO_PX} on both sides of its bounding box. */
function lassoTooSmall(pts: ReadonlyArray<LassoPoint>): boolean {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
  }
  return maxX - minX < MIN_LASSO_PX && maxY - minY < MIN_LASSO_PX;
}

/** Proper intersection of segments ab and cd (shared endpoints do not count). */
function segmentsCross(a: LassoPoint, b: LassoPoint, c: LassoPoint, d: LassoPoint): boolean {
  const o = (p: LassoPoint, q: LassoPoint, r: LassoPoint): number => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * Whether the newest segment crosses an earlier one, or the closing edge
 * (newest point back to the start) crosses the stroke. O(n) per sample; the
 * neighbouring segment, which shares an endpoint, is skipped.
 */
function newestSegmentCrosses(pts: ReadonlyArray<LassoPoint>): boolean {
  const n = pts.length;
  if (n < 4) return false;
  const a = pts[n - 2], b = pts[n - 1];
  for (let i = 0; i < n - 3; i++) if (segmentsCross(a, b, pts[i], pts[i + 1])) return true;
  const s = pts[0];
  for (let i = 1; i < n - 2; i++) if (segmentsCross(b, s, pts[i], pts[i + 1])) return true;
  return false;
}

/** Douglas-Peucker on an open polyline, keeping its two ends. */
function douglasPeucker(pts: ReadonlyArray<LassoPoint>, tol: number): LassoPoint[] {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = 1; keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [i, j] = stack.pop()!;
    const a = pts[i], b = pts[j];
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
    let best = -1, far = tol;
    for (let k = i + 1; k < j; k++) {
      const p = pts[k];
      const d = len === 0 ? Math.hypot(p.x - a.x, p.y - a.y) : Math.abs(dy * (p.x - a.x) - dx * (p.y - a.y)) / len;
      if (d > far) { far = d; best = k; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([i, best], [best, j]); }
  }
  return pts.filter((_, k) => keep[k] === 1);
}

/**
 * Thin a freehand ring in screen space before it is measured, so the result
 * and the saved Volume come from the SAME ring and the saved shape has tens of
 * handles to edit, not hundreds. The ring is split at its far point so the
 * closing edge is kept. A result with fewer than 3 points, or one that lost
 * the area, falls back to the drawn ring.
 */
export function simplifyLasso(ring: ReadonlyArray<LassoPoint>, tolerancePx = 1.5): ReadonlyArray<LassoPoint> {
  if (ring.length <= 3) return ring;
  const s = ring[0];
  let far = 0, fd = -1;
  ring.forEach((p, i) => { const d = Math.hypot(p.x - s.x, p.y - s.y); if (d > fd) { fd = d; far = i; } });
  const firstHalf = douglasPeucker(ring.slice(0, far + 1), tolerancePx);
  const secondHalf = douglasPeucker([...ring.slice(far), s], tolerancePx);
  const out = [...firstHalf, ...secondHalf.slice(1, -1)];
  const area = (p: ReadonlyArray<LassoPoint>): number => Math.abs(p.reduce((acc, a, i) => { const b = p[(i + 1) % p.length]; return acc + a.x * b.y - b.x * a.y; }, 0)) / 2;
  return out.length >= 3 && area(out) > 0 ? out : ring;
}

/** What arming and disarming the lasso touches besides the tool itself. */
export interface LassoArmingDeps {
  readonly tool: Pick<LassoVolumeTool, 'enabled' | 'enable' | 'disable'> & { readonly selectionBasis?: LassoSelectionBasis };
  /** The viewer, or null before its chunk resolved. */
  viewer(): { setLassoMode(on: boolean): void; clearSelectionHighlight(): void } | null;
  /** Mirror the tool's state on the measure dock's lasso button. */
  syncButton(): void;
  /** Drop the lasso result waiting on the toast's Save; with `gone`, only one it holds for. True when one was dropped. */
  clearPending(gone?: (waiting: LassoPendingSave) => boolean): boolean | void;
}

/** The lasso result waiting on the toast's Save. */
export interface LassoPendingSave {
  readonly polygon: ReadonlyArray<[number, number, number]>;
  readonly volume: VolumeRecord;
  readonly selectedCount: number;
  /** Streamed points went into the figure, so the saved volume carries the resident-only note. */
  readonly residentOnly: boolean;
  /** Viewer ids of the loaded layers with points in the figure. */
  readonly layers: readonly string[];
}

/** Stage a lasso result for Save, or null when its footprint cannot be saved. */
export function lassoPendingSave(
  out: {
    readonly polygon3D: ReadonlyArray<[number, number, number]>;
    readonly selectedCount: number;
    readonly stockpileInputs: { readonly options: { readonly streamingContributed?: boolean } };
    readonly selectionByCloudId?: ReadonlyMap<string, unknown>;
  },
  volume: VolumeRecord,
): LassoPendingSave | null {
  if (out.polygon3D.length < 3) return null;
  return { polygon: out.polygon3D, volume, selectedCount: out.selectedCount, residentOnly: out.stockpileInputs.options.streamingContributed === true, layers: [...(out.selectionByCloudId?.keys() ?? [])] };
}

/** What the lasso result toast is built from. */
interface LassoResultParts {
  readonly headline: string;
  /** The short volume clause from the stockpile chunk; the headline when it is missing. */
  readonly brief?: string;
  readonly footprintAreaM2: number;
  readonly selectedCount: number;
  readonly budgetCaption: string;
  readonly crsCaveat: string;
  readonly clause: string;
  readonly suffix: string;
  readonly streamed?: boolean;
  readonly hullFootprint?: boolean;
  /** Why the scan's coordinates are too coarse for the footprint and volume, as the saved row states it; null when they are not. */
  readonly unresolved?: string | null;
  /** The oblique-view caveat, for the line that states no figure; `brief` and `suffix` hold it already. */
  readonly obliqueClause?: string;
}

/** The lasso result sentence shown with Save. */
export function lassoVolumeToastText(p: {
  readonly headline: string;
  readonly footprintAreaM2: number;
  readonly selectedCount: number;
  readonly budgetCaption: string;
  readonly crsCaveat: string;
  readonly clause: string;
  readonly suffix: string;
  /** Streamed points went in; the highlight shows only loaded scans' points. */
  readonly streamed?: boolean;
  /** The drawn shape crossed itself, so area and volume use the selection outline. */
  readonly hullFootprint?: boolean;
}): string {
  const area = p.footprintAreaM2.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${p.headline} · footprint ${area} m²${p.hullFootprint ? ' from the selection outline' : ''} · ${p.selectedCount.toLocaleString('en-US')} points${p.streamed ? ' · streamed points not highlighted' : ''}${p.budgetCaption}${p.crsCaveat} · ${p.clause}${p.suffix}. Estimate from the point cloud, not survey-grade.`;
}

/**
 * The short result line the toast leads with: fill, cut and net once with the
 * grid's wording, the footprint, the point count and every caveat on the
 * figure. The cross-check, support, surface term and base are in Details
 * ({@link lassoVolumeToastText}). Coordinates too coarse for the figures give
 * the reason, the oblique-view caveat and no figure.
 */
export function lassoVolumeBriefText(p: LassoResultParts): string {
  if (p.unresolved) return `Lasso volume ${p.unresolved}. ${p.selectedCount.toLocaleString('en-US')} points${p.streamed ? ' · streamed points not highlighted' : ''}${p.budgetCaption} · ${p.clause}${p.obliqueClause ?? ''}.`;
  const area = p.footprintAreaM2.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${p.brief ?? p.headline}. Footprint ${area} m²${p.hullFootprint ? ' from the selection outline' : ''} · ${p.selectedCount.toLocaleString('en-US')} points${p.streamed ? ' · streamed points not highlighted' : ''}${p.budgetCaption}${p.crsCaveat} · ${p.clause}. Estimate from the point cloud, not survey-grade.`;
}

/**
 * Show a lasso result: the short line with Save (when saving is allowed),
 * Details (the full breakdown, with Save again) and Measure again, or Top view
 * when the shape was drawn in an oblique view. A result with its figures
 * withheld has no Details, because the breakdown there states those figures.
 */
export function showLassoResult(
  show: (message: string, actions?: readonly ToastAction[]) => void,
  p: LassoResultParts,
  act: { readonly save?: () => void; readonly again: () => void; readonly topView?: () => void },
): void {
  const save: ToastAction[] = act.save ? [{ label: 'Save to session', onClick: act.save }] : [];
  const retry: ToastAction = act.topView ? { label: 'Top view', onClick: act.topView } : { label: 'Measure again', onClick: act.again };
  const details: ToastAction[] = p.unresolved ? [] : [{ label: 'Details', onClick: () => show(lassoVolumeToastText(p), save) }];
  show(lassoVolumeBriefText(p), [...save, ...details, retry]);
}

/** The toast when a lasso volume found fewer than three points, by why. */
export function lassoEmptyReasonText(reason: LassoEmptyReason): string {
  switch (reason) {
    case 'hidden': return 'No visible points inside the shape. A clip box or hidden classes are hiding them.';
    case 'withheld-or-noise': return 'Only Withheld or noise points were inside the shape, and a volume leaves those out.';
    case 'occluded': return 'Points behind nearer surfaces were left out. Set the lasso selection basis to all depths to include them.';
    case 'locked': return 'The points inside the shape are on a locked scan, which a volume leaves out. Unlock it with the lock button on its row in Data.';
    case 'no-shared-frame': return 'No volume: the visible scans are not in one frame. In Data, click the scan to measure, then draw the shape again.';
    case 'left-out': return 'Fewer than 3 points of the measured scan inside the shape. To measure another visible scan, click it in Data, then draw the shape again.';
    default: return 'Fewer than 3 points inside the shape. Draw a larger shape around the points.';
  }
}

/** How the arm hint and the pill name a selection basis before a commit. */
const BASIS_HINT: Readonly<Record<LassoSelectionBasis, string>> = {
  'through-surfaces': 'Measures all depths along the ray.',
  'occluded-excluded': 'Measures visible surfaces, where they can be told apart.',
};

/** The arm hint: how to finish and stop on this device, and the basis. */
export function lassoArmText(basis: LassoSelectionBasis = 'through-surfaces', touch = isTouchFirstDevice()): string {
  return touch
    ? `Lasso volume: drag one finger around the area, lift to measure. Tap Cancel to stop. ${BASIS_HINT[basis]}`
    : `Lasso volume: drag around the area, release to measure. Esc cancels. ${BASIS_HINT[basis]}`;
}

/** The active-tool pill's label for the armed volume lasso. */
export function lassoPillLabel(basis: LassoSelectionBasis = 'through-surfaces'): string {
  return `Lasso volume, ${basis === 'occluded-excluded' ? 'visible surfaces' : 'all depths'}: drag around the area`;
}

/** The toast for a flagged volume-lasso stroke. */
export function lassoShapeProblemText(problem: LassoShapeProblem): string {
  return problem === 'too-small'
    ? 'Shape too small: drag around the area you want to measure.'
    : 'Line crosses itself, so the volume will use the selection outline.';
}

/** Arm the lasso: the overlay, the viewer's lasso mode and the dock button move together. */
export function armLasso(deps: LassoArmingDeps): void {
  deps.tool.enable();
  deps.viewer()?.setLassoMode(true);
  deps.syncButton();
}

/**
 * Disarm the lasso. Returns whether it was armed, so an Escape handler knows
 * it consumed the key. The button is synced either way. `clearHighlight`
 * drops the selected-point tint ('if-armed' keeps a committed result's tint
 * when the tool was already off); `clearPending` drops the result waiting on
 * the toast's Save, which a scene retire must do whether or not the tool was
 * armed, because the result was measured on the scan that is going.
 */
export function disarmLasso(deps: LassoArmingDeps, opts: { clearHighlight?: boolean | 'if-armed'; clearPending?: boolean } = {}): boolean {
  const wasArmed = deps.tool.enabled;
  if (wasArmed) {
    deps.tool.disable();
    deps.viewer()?.setLassoMode(false);
  }
  if (opts.clearHighlight === true || (opts.clearHighlight === 'if-armed' && wasArmed)) deps.viewer()?.clearSelectionHighlight();
  if (opts.clearPending) deps.clearPending();
  deps.syncButton();
  return wasArmed;
}

/**
 * The one lasso toggle behind the dock button, the L key and the palette:
 * disarming clears the last result's tint, arming needs a scan and keeps it.
 */
export function toggleLasso(deps: LassoArmingDeps, hasScan: () => boolean, toast: (message: string) => void): void {
  if (deps.tool.enabled) { disarmLasso(deps, { clearHighlight: true }); toast('Lasso off. Back to navigation.'); }
  else if (!hasScan()) toast('Open a scan first.');
  else { armLasso(deps); toast(lassoArmText(deps.tool.selectionBasis)); }
}

/** Measure again after a result: arm the lasso unless it already is. */
export function rearmLasso(deps: LassoArmingDeps, hasScan: () => boolean, toast: (message: string) => void): void {
  if (!deps.tool.enabled) toggleLasso(deps, hasScan, toast);
}

export interface ToolModeDisarm {
  disarmVolume(): void;
  disarmReclassify(): void;
}

/** A new tool owns the pointer, so a lasso overlay must not stay over it. */
export function toolModeChanged(prev: string, next: string, d: ToolModeDisarm): void {
  // Leaving lasso mode by any route (the Viewer's own Esc included) takes the overlay with it.
  if (next === 'none') { if (prev === 'lasso') d.disarmVolume(); return; }
  d.disarmReclassify();
  if (next !== 'lasso') d.disarmVolume();
}

/** Reclassify's controls are on the Classes page: leaving it ends the lasso. */
export function disarmReclassifyOffPage(
  route: { readonly mode: string; readonly page: string | null },
  ui: { disarm(): boolean } | null | undefined,
  toast: (message: string) => void,
): void {
  if (route.mode === 'data' && route.page === 'classes') return;
  if (ui?.disarm()) toast('Reclassify lasso off.');
}
