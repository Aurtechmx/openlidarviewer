/**
 * clipHandles.ts: face handles that resize the clip box in the scene.
 *
 * While the Clip page is open, each of the box's six faces has a round handle
 * at its centre. Dragging a handle moves that face along its own axis, by how
 * far the pointer travels along the axis as it appears on screen. Nothing is
 * re-picked on the surface, so a face never snaps to the ground under the
 * pointer, and nothing snaps to a grid.
 *
 *   - Mouse and touch: the handle takes pointer capture on press and stops
 *     the press from reaching the camera, so dragging a handle never orbits.
 *     Presses anywhere else are left alone.
 *   - The box keeps a minimum size on the dragged axis.
 *   - Each move is passed on (`onDrag`, coalesced to one per frame) so the
 *     Clip page's numeric fields and the clip follow live. A drag ends with
 *     `onEnd(before, after)` (one undo step); Esc or a cancelled gesture ends
 *     it with `after` null, and the caller puts `before` back.
 *
 * The DOM is plain elements in the stage overlay; the projection is the
 * camera's own matrices, so this module needs no three.js import.
 */

import type { BoxBounds } from '../measure/geometry';
import type { Vec3 } from '../navMath';
import { makeLassoProjector, type Matrix4Elements } from '../measure/lassoProjector';

/** A box face: the axis it is normal to and which side (-1 the minimum face, 1 the maximum). */
interface ClipFace {
  readonly axis: 0 | 1 | 2;
  readonly side: -1 | 1;
}

const AXIS_NAME = ['X', 'Y', 'Z'] as const;
const CLIP_FACES: readonly ClipFace[] = [0, 1, 2].flatMap((axis) => ([-1, 1] as const).map((side) => ({ axis: axis as 0 | 1 | 2, side })));

/** The centre of a face, where its handle sits. */
export function faceCentre(box: BoxBounds, f: ClipFace): Vec3 {
  const c: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
  c[f.axis] = f.side < 0 ? box.min[f.axis] : box.max[f.axis];
  return c;
}

/**
 * The smallest extent a drag leaves on an axis: a small share of that axis's
 * own extent, so it is in that axis's unit (degrees on X and Y of a geographic
 * scan, metres on Z) and never more than the extent the drag starts from.
 * Never zero.
 */
export function minClipSize(box: BoxBounds, axis: 0 | 1 | 2): number {
  const e = box.max[axis] - box.min[axis];
  return Math.max(e * 0.005, 1e-9);
}

/**
 * `start` with face `f` moved by `t` scene units along the positive axis,
 * keeping at least `minSize` between the face and the one opposite it.
 */
export function moveFace(start: BoxBounds, f: ClipFace, t: number, minSize = minClipSize(start, f.axis)): BoxBounds {
  const min: Vec3 = [start.min[0], start.min[1], start.min[2]];
  const max: Vec3 = [start.max[0], start.max[1], start.max[2]];
  const a = f.axis;
  if (f.side > 0) max[a] = Math.max(start.max[a] + t, start.min[a] + minSize);
  else min[a] = Math.min(start.min[a] + t, start.max[a] - minSize);
  return { min, max };
}

/**
 * The scene length along an axis used to read its direction on screen: the
 * box's extent on that axis, in that axis's own unit. A flat axis (zero
 * extent) borrows the smallest other extent, and 1 when every extent is zero.
 */
export function axisUnit(box: BoxBounds, axis: 0 | 1 | 2): number {
  const e = box.max[axis] - box.min[axis];
  if (e > 0) return e;
  const others = [0, 1, 2].filter((a) => a !== axis).map((a) => box.max[a] - box.min[a]).filter((x) => x > 0);
  return others.length ? Math.min(...others) : 1;
}

/** A point on the overlay, in CSS pixels. */
interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

/**
 * How many scene units along the axis a pointer travel `(dx, dy)` means, given
 * the screen positions of the face centre (`s0`) and of a point `unit` scene
 * units further along the axis (`s1`). Null when the axis points nearly
 * straight at the camera, where its screen length is too short to read.
 */
export function travelAlongAxis(s0: ScreenPoint, s1: ScreenPoint, unit: number, dx: number, dy: number): number | null {
  const ax = s1.x - s0.x;
  const ay = s1.y - s0.y;
  const len2 = ax * ax + ay * ay;
  if (!(len2 >= 4)) return null; // under 2 px for the whole unit
  return ((dx * ax + dy * ay) / len2) * unit;
}

/** Shortest on-screen length, in pixels, of a face's axis (over the box's size along it) for its handle to show. */
const MIN_AXIS_PX = 8;

/**
 * Where a face's handle sits on screen (`s0`), and where a point `unit` scene
 * units further along its axis lands (`s1`). Null when the face is behind the
 * camera or its axis is too short on screen to drag along.
 */
function axisOnScreen(box: BoxBounds, f: ClipFace, project: (p: Vec3) => ScreenPoint | null): { s0: ScreenPoint; s1: ScreenPoint; unit: number } | null {
  const c = faceCentre(box, f);
  const unit = axisUnit(box, f.axis);
  const far: Vec3 = [c[0], c[1], c[2]];
  far[f.axis] += unit;
  const s0 = project(c);
  const s1 = project(far);
  if (!s0 || !s1 || Math.hypot(s1.x - s0.x, s1.y - s0.y) < MIN_AXIS_PX) return null;
  return { s0, s1, unit };
}

/** The camera matrices the projection reads (a three.js camera has both). */
interface ClipHandleCamera {
  readonly matrixWorldInverse: { readonly elements: Matrix4Elements };
  readonly projectionMatrix: { readonly elements: Matrix4Elements };
}

interface ClipHandleDeps {
  /** The stage overlay the handles float in; its size is the canvas size. */
  readonly host: HTMLElement;
  /** The camera the scene is drawn through, or null before there is one. */
  readonly camera: () => ClipHandleCamera | null;
  /** False while something else owns the pointer (a picking tool): the handles hide. */
  readonly enabled?: () => boolean;
  /** The box as dragged so far: apply it live. */
  readonly onDrag: (box: BoxBounds) => void;
  /** The drag is over: `after` is the final box, or null when it was cancelled. */
  readonly onEnd: (before: BoxBounds, after: BoxBounds | null) => void;
}

interface Drag {
  readonly face: ClipFace;
  readonly pointerId: number;
  readonly start: BoxBounds;
  readonly x0: number;
  readonly y0: number;
  readonly s0: ScreenPoint;
  readonly s1: ScreenPoint;
  readonly unit: number;
  last: BoxBounds;
}

export class ClipHandles {
  private readonly _d: ClipHandleDeps;
  private readonly _els = new Map<ClipFace, HTMLElement>();
  private _box: BoxBounds | null = null;
  private _drag: Drag | null = null;
  private _pending: BoxBounds | null = null;
  private _frame = 0;
  private readonly _onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this._drag) {
      e.preventDefault();
      e.stopPropagation();
      this._finish(false);
    }
  };

  constructor(deps: ClipHandleDeps) {
    this._d = deps;
  }

  /** Whether a handle is being dragged. */
  get dragging(): boolean {
    return this._drag !== null;
  }

  /** The box to edit, or null to hide the handles. A drag in progress keeps its own start. */
  setBox(box: BoxBounds | null): void {
    this._box = box && [...box.min, ...box.max].every(Number.isFinite) ? { min: [...box.min], max: [...box.max] } : null;
    if (!this._box && this._drag) this._finish(false);
    this.update();
  }

  /**
   * Put each handle over its face centre (call after each drawn frame); hide
   * what is behind the camera or outside the view, so a handle never covers
   * the overlay's panels.
   */
  update(): void {
    const box = this._box;
    const project = box && this._d.enabled?.() !== false ? this._projector() : null;
    if (!box || !project) {
      for (const el of this._els.values()) el.hidden = true;
      return;
    }
    const w = this._d.host.clientWidth;
    const h = this._d.host.clientHeight;
    for (const f of CLIP_FACES) {
      const el = this._els.get(f) ?? this._make(f);
      const on = axisOnScreen(box, f, project);
      // A face seen edge-on to its axis (Z faces from straight above) cannot be dragged, so its handle hides.
      const a = on && on.s0.x >= 0 && on.s0.x <= w && on.s0.y >= 0 && on.s0.y <= h ? on : null;
      el.hidden = a === null;
      if (a) el.style.transform = `translate(${a.s0.x.toFixed(1)}px, ${a.s0.y.toFixed(1)}px)`;
    }
  }

  dispose(): void {
    if (this._drag) this._finish(false);
    for (const el of this._els.values()) el.remove();
    this._els.clear();
    this._box = null;
  }

  private _projector(): ((p: Vec3) => ScreenPoint | null) | null {
    const cam = this._d.camera();
    const w = this._d.host.clientWidth;
    const h = this._d.host.clientHeight;
    if (!cam || !(w > 0) || !(h > 0)) return null;
    const toScreen = makeLassoProjector(cam.matrixWorldInverse.elements, cam.projectionMatrix.elements, w, h);
    return (p) => toScreen(p[0], p[1], p[2]);
  }

  private _make(f: ClipFace): HTMLElement {
    const el = document.createElement('button');
    el.className = 'olv-clip-handle';
    el.setAttribute('type', 'button');
    el.tabIndex = -1; // pointer only: the Clip page's fields are the keyboard way to set a bound
    el.setAttribute('aria-label', `Resize the clip box: ${AXIS_NAME[f.axis]} ${f.side < 0 ? 'min' : 'max'} face`);
    el.title = `Drag to move the ${AXIS_NAME[f.axis]} ${f.side < 0 ? 'min' : 'max'} face. Esc puts it back.`;
    // Only a press on a handle is taken; the camera keeps every other press.
    el.addEventListener('pointerdown', (e) => this._down(f, el, e as PointerEvent));
    el.addEventListener('pointermove', (e) => this._move(e as PointerEvent));
    el.addEventListener('pointerup', (e) => { if (this._drag?.pointerId === (e as PointerEvent).pointerId) { e.stopPropagation(); this._finish(true); } });
    el.addEventListener('pointercancel', (e) => { if (this._drag?.pointerId === (e as PointerEvent).pointerId) this._finish(false); });
    el.addEventListener('lostpointercapture', (e) => { if (this._drag?.pointerId === (e as PointerEvent).pointerId) this._finish(true); });
    el.hidden = true;
    this._d.host.append(el);
    this._els.set(f, el);
    return el;
  }

  private _down(f: ClipFace, el: HTMLElement, e: PointerEvent): void {
    // A picking tool armed since the last frame owns the pointer, even while the handle still shows.
    if (this._drag || !this._box || this._d.enabled?.() === false || (e.button !== undefined && e.button !== 0)) return;
    const project = this._projector();
    if (!project) return;
    const start: BoxBounds = { min: [...this._box.min], max: [...this._box.max] };
    const a = axisOnScreen(start, f, project);
    if (!a) return; // left to the camera
    const { s0, s1, unit } = a;
    e.preventDefault();
    e.stopPropagation();
    try { el.setPointerCapture(e.pointerId); } catch { /* moves still arrive while over the handle */ }
    this._drag = { face: f, pointerId: e.pointerId, start, x0: e.clientX, y0: e.clientY, s0, s1, unit, last: start };
    el.classList.add('is-dragging');
    if (typeof window !== 'undefined') window.addEventListener('keydown', this._onKey, true);
  }

  private _move(e: PointerEvent): void {
    const d = this._drag;
    if (!d || e.pointerId !== d.pointerId) return;
    e.stopPropagation();
    const t = travelAlongAxis(d.s0, d.s1, d.unit, e.clientX - d.x0, e.clientY - d.y0);
    if (t === null) return;
    d.last = moveFace(d.start, d.face, t);
    this._queue(d.last);
  }

  /** One live update per frame, however many moves arrive. */
  private _queue(box: BoxBounds): void {
    this._pending = box;
    if (typeof requestAnimationFrame !== 'function') { this._flush(); return; }
    if (!this._frame) this._frame = requestAnimationFrame(() => { this._frame = 0; this._flush(); });
  }

  private _flush(): void {
    const b = this._pending;
    this._pending = null;
    if (b) this._d.onDrag(b);
  }

  private _finish(keep: boolean): void {
    const d = this._drag;
    if (!d) return;
    this._drag = null;
    if (this._frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._frame);
    this._frame = 0;
    this._pending = null;
    if (typeof window !== 'undefined') window.removeEventListener('keydown', this._onKey, true);
    const el = this._els.get(d.face);
    el?.classList.remove('is-dragging');
    try { el?.releasePointerCapture(d.pointerId); } catch { /* already released */ }
    const moved = d.last !== d.start;
    if (keep && moved) {
      this._d.onDrag(d.last);
      this._d.onEnd(d.start, d.last);
    } else if (moved) {
      this._d.onEnd(d.start, null);
    }
  }
}
