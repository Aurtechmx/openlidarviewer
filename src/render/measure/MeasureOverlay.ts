/**
 * MeasureOverlay.ts
 *
 * The SVG drawing layer for the measurement toolkit. It owns one `<svg>` and,
 * each frame, projects a measurement "draw model" — 3D polygons, edges,
 * vertices and labels — to screen space and renders crisp markers, fills and
 * anti-overlap labels.
 *
 * SVG (not three.js geometry) sidesteps the WebGPU one-pixel line/point limit
 * and renders identically on both GPU backends. Browser-bound: not imported in
 * Node tests.
 */

import { PerspectiveCamera, Vector3 } from 'three/webgpu';
import type { Vec3 } from '../navMath';
import { isLabelCoordDrawable, layoutLabels, selectLabelsToDraw } from './labelLayout';
import type { LabelBox } from './labelLayout';
import { labelOverlayCap } from './labelOverlayCap';
import { standaloneSvg, viewBoxSize } from '../snapshotSvg';
import { handleHitRadius } from '../touchTapGate';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Self-contained measurement styling for the screenshot export. The live
 * overlay is styled by the app stylesheet; a serialised SVG rasterised on its
 * own cannot reach it, so the snapshot carries these rules inline. Kept in
 * sync with the `.olv-measure-*` / `.olv-m-*` blocks in `style.css`, with the
 * accent colour resolved to its literal value.
 */
// stroke widths match the live CSS (≈10% bump over the
// original v0.2 measure values) so a baked-into-export measurement reads
// at the same weight the user sees on-screen.
const SNAPSHOT_CSS = [
  '.olv-measure-line{stroke:#00b2ff;stroke-width:1.75;stroke-dasharray:6 4}',
  '.olv-m-preview{opacity:0.5}',
  '.olv-measure-dot{fill:#00b2ff;stroke:#030817;stroke-width:1.65}',
  '.olv-measure-dot-pending{fill:none;stroke:#00b2ff;stroke-width:2.2}',
  '.olv-measure-dot-snap{fill:#00f0ff;stroke:#030817;stroke-width:1.65}',
  '.olv-measure-dot-station{fill:rgba(0,178,255,0.55);stroke:#030817;stroke-width:1}',
  '.olv-measure-dot-station.is-active{fill:rgba(0,178,255,0.98);stroke:#030817;stroke-width:1.4}',
  '.olv-measure-snap-ring{fill:none;stroke:#00f0ff;stroke-width:1.4;stroke-dasharray:3 3;opacity:0.85}',
  '.olv-m-fill{fill:rgba(0,178,255,0.14);stroke:#00b2ff;stroke-width:1.45;stroke-dasharray:5 4}',
  '.olv-m-leader{stroke:rgba(0,178,255,0.5);stroke-width:1.1}',
  '.olv-m-handle{fill:transparent}',
  '.olv-measure-label{fill:#00b2ff;font:600 12px ui-monospace,"SF Mono",Menlo,Consolas,monospace;',
  'paint-order:stroke;stroke:#030817;stroke-width:4px;stroke-linejoin:round}',
  '.olv-m-label-primary{font-size:13px}',
].join('');

/** A vertex marker. */
export interface OverlayVertex {
  p: Vec3;
  /**
   * `pending` = the most recently placed point of an in-progress
   * measurement.
   * `snap-target` = the first vertex of a polygon draft that is
   *   ready to close — rendered with a pulsing cyan snap ring so the
   *   user sees the "click here to finish" affordance from across the
   *   canvas. Set by the controller; consumed by the renderer.
   * `snap-preview` = where the next click would snap, drawn as a dashed ring
   *   around a small dot before the point is placed.
   */
  role: 'normal' | 'pending' | 'snap-target' | 'station' | 'snap-preview';
  /** When set, this vertex is a draggable edit handle. */
  handle?: { mid: string; vi: number };
  /**
   * `station` role only — the profile-station marker currently coupled to a
   * hovered chart tick / station-table row. Brightens the otherwise-dim dot
   * via an `is-active` class. A pure display flag set by the controller from
   * its single active-station index; the renderer never owns the state.
   */
  active?: boolean;
}

/** A line segment between two world points. */
export interface OverlayEdge {
  a: Vec3;
  b: Vec3;
  /** `preview` edges are faded rubber-bands toward the cursor. */
  style: 'solid' | 'preview';
}

/** A filled polygon (area measurement). */
export interface OverlayPolygon {
  points: Vec3[];
}

/** A value label anchored at a world point. */
export interface OverlayLabel {
  anchor: Vec3;
  text: string;
  /** Primary labels (the headline value) render larger. */
  primary: boolean;
  /** Drawn ahead of the per-frame label budget: the measurement in progress or being dragged. */
  priority?: boolean;
  /**
   * The measurement's short support word as the Measure panel grades it
   * ("Supported", "Caution", "Unverified"), printed after the figure.
   * Absent for an ungraded measurement and for a refusal.
   */
  support?: string;
}

/** The sheet's support word for a grade; the controller names a label's grade with it. */
export { supportWord } from '../../export/sheetKit/sheetMeasurement';

/** The text a label draws: its figure, then its support word when graded. */
export function drawnLabelText(l: Pick<OverlayLabel, 'text' | 'support'>): string {
  return l.support ? `${l.text} · ${l.support}` : l.text;
}

/** Everything to draw for one frame. */
export interface OverlayModel {
  polygons: OverlayPolygon[];
  edges: OverlayEdge[];
  vertices: OverlayVertex[];
  labels: OverlayLabel[];
}

/** A projected screen point. */
interface Projected {
  x: number;
  y: number;
  visible: boolean;
}

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** Rough on-screen width of a label, for the anti-overlap layout. */
function estimateWidth(text: string, primary: boolean): number {
  return text.length * (primary ? 7.6 : 6.3) + 14;
}

export class MeasureOverlay {
  /** The `<svg>` element — mount into the stage overlay. */
  readonly element: SVGSVGElement;

  private readonly _ndc = new Vector3();
  private readonly _cameraSpace = new Vector3();
  private readonly _world = new Vector3();
  /** Whether the primary pointer is a finger; read at each draw, so a tablet docked to a mouse follows. */
  private readonly _coarse = typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : null;

  constructor() {
    this.element = document.createElementNS(SVG_NS, 'svg');
    this.element.setAttribute('class', 'olv-measure-svg');
  }

  /** Project all measurement geometry and redraw. Call once per frame. */
  render(model: OverlayModel, camera: PerspectiveCamera, canvas: HTMLCanvasElement): void {
    // Per-frame DOM thrash bail. The renderer calls this every frame even when
    // the measure tool isn't active; without this guard we did SVG attribute
    // writes + per-vertex projection + `replaceChildren([])` on every frame at
    // 60 Hz against an empty model. Empty model + already-empty SVG → no-op.
    const isEmpty =
      model.polygons.length === 0 &&
      model.edges.length === 0 &&
      model.vertices.length === 0 &&
      model.labels.length === 0;
    if (isEmpty && this.element.childNodes.length === 0) {
      return;
    }

    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    this.element.setAttribute('viewBox', `0 0 ${w} ${h}`);

    const kids: SVGElement[] = [];

    // Filled polygons sit behind everything else.
    for (const poly of model.polygons) {
      const pts = poly.points.map((p) => this.project(p, camera, w, h));
      if (pts.length < 3 || pts.some((p) => !p.visible)) continue;
      kids.push(
        svg('polygon', {
          points: pts.map((p) => `${p.x},${p.y}`).join(' '),
          class: 'olv-m-fill',
        }),
      );
    }

    // Edges.
    for (const e of model.edges) {
      const a = this.project(e.a, camera, w, h);
      const b = this.project(e.b, camera, w, h);
      if (!a.visible || !b.visible) continue;
      kids.push(
        svg('line', {
          x1: a.x,
          y1: a.y,
          x2: b.x,
          y2: b.y,
          class: e.style === 'preview' ? 'olv-measure-line olv-m-preview' : 'olv-measure-line',
        }),
      );
    }

    // Vertices, with an invisible larger hit-circle for draggable
    // handles. Snap-target vertices (the first point of a closable
    // polygon) render with a pulsing cyan ring BEHIND the dot so the
    // user sees the "click here to finish" affordance at a glance.
    for (const vx of model.vertices) {
      const p = this.project(vx.p, camera, w, h);
      if (!p.visible) continue;
      if (vx.role === 'snap-target' || vx.role === 'snap-preview') {
        kids.push(
          svg('circle', {
            cx: p.x,
            cy: p.y,
            r: 11,
            class: 'olv-measure-snap-ring',
          }),
        );
      }
      let dotRadius: number;
      if (vx.role === 'pending') dotRadius = 5;
      else if (vx.role === 'snap-target') dotRadius = 5.5;
      else if (vx.role === 'station') dotRadius = 2.6;
      else if (vx.role === 'snap-preview') dotRadius = 2.4;
      else dotRadius = 4.2;
      let dotClass: string;
      if (vx.role === 'pending') dotClass = 'olv-measure-dot olv-measure-dot-pending';
      else if (vx.role === 'snap-target') dotClass = 'olv-measure-dot olv-measure-dot-snap';
      else if (vx.role === 'station') {
        dotClass = vx.active
          ? 'olv-measure-dot olv-measure-dot-station is-active'
          : 'olv-measure-dot olv-measure-dot-station';
      } else dotClass = 'olv-measure-dot';
      kids.push(svg('circle', { cx: p.x, cy: p.y, r: dotRadius, class: dotClass }));
      if (vx.handle) {
        const hit = svg('circle', { cx: p.x, cy: p.y, r: handleHitRadius(this._coarse?.matches === true), class: 'olv-m-handle' });
        hit.dataset.mid = vx.handle.mid;
        hit.dataset.vi = String(vx.handle.vi);
        kids.push(hit);
      }
    }

    // Labels — projected, then nudged apart so values never overlap. At most
    // the label overlay cap is drawn per frame (the measurement in progress
    // first, then those nearest the screen centre): one SVG node and one
    // layout slot per label per frame is otherwise unbounded in the number
    // of measurements. The cap is a setting (`labelOverlayCap.ts`), not a
    // constant, so it can be raised on a capable device or lowered on a weak
    // one.
    const visibleLabels = model.labels
      .map((l) => ({ l, p: this.project(l.anchor, camera, w, h) }))
      // A label far off screen (or non-finite) is not drawn, and is never laid out.
      .filter((x) => x.p.visible && isLabelCoordDrawable(x.p.x, x.p.y));
    const keep = selectLabelsToDraw(
      visibleLabels.map((x) => ({ x: x.p.x, y: x.p.y, priority: x.l.priority === true })),
      labelOverlayCap(),
      w / 2,
      h / 2,
    );
    const onScreen = keep.length === visibleLabels.length ? visibleLabels : keep.map((i) => visibleLabels[i]);
    const drawn = onScreen.map((x) => drawnLabelText(x.l));
    const boxes: LabelBox[] = onScreen.map((x, i) => ({
      x: x.p.x,
      y: x.p.y - 16,
      width: estimateWidth(drawn[i], x.l.primary),
      height: x.l.primary ? 18 : 15,
    }));
    const placed = layoutLabels(boxes);
    onScreen.forEach((x, i) => {
      const at = placed[i];
      if (at.displaced) {
        kids.push(
          svg('line', { x1: x.p.x, y1: x.p.y, x2: at.x, y2: at.y, class: 'olv-m-leader' }),
        );
      }
      const text = svg('text', {
        x: at.x,
        y: at.y,
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        class: x.l.primary ? 'olv-measure-label olv-m-label-primary' : 'olv-measure-label',
      });
      text.textContent = drawn[i];
      kids.push(text);
    });
    if (onScreen.length < visibleLabels.length) {
      const note = svg('text', {
        x: 10,
        y: h - 10,
        'text-anchor': 'start',
        class: 'olv-measure-label olv-m-label-note',
      });
      const msg = `Labels shown for ${onScreen.length} of ${visibleLabels.length} measurements`;
      note.textContent = msg;
      const tip = document.createElementNS(SVG_NS, 'title');
      tip.textContent = `${msg}: the rest are hidden to keep the view responsive. Zoom in to see more.`;
      note.append(tip);
      kids.push(note);
    }

    this.element.replaceChildren(...kids);
  }

  /** Clear all drawn geometry. */
  clear(): void {
    this.element.replaceChildren();
  }

  /**
   * Serialise the current frame's geometry to a standalone, self-styled SVG
   * string for the screenshot compositor. The document carries its own
   * `<style>` so it rasterises correctly without the app stylesheet.
   */
  toSVGString(): string {
    const [w, h] = viewBoxSize(this.element);
    const serializer = new XMLSerializer();
    let inner = '';
    for (const child of Array.from(this.element.children)) {
      inner += serializer.serializeToString(child);
    }
    return standaloneSvg(inner, w, h, SNAPSHOT_CSS);
  }

  /** Remove the SVG element from the DOM. */
  dispose(): void {
    this.element.remove();
  }

  /** Project a world point to canvas pixels; `visible` is false when behind. */
  project(
    p: Vec3,
    camera: PerspectiveCamera,
    w: number,
    h: number,
  ): Projected {
    this._world.set(p[0], p[1], p[2]);
    this._cameraSpace.copy(this._world).applyMatrix4(camera.matrixWorldInverse);
    const inFront = this._cameraSpace.z < 0; // the camera looks down -Z
    this._ndc.copy(this._world).project(camera);
    return {
      x: (this._ndc.x * 0.5 + 0.5) * w,
      y: (-this._ndc.y * 0.5 + 0.5) * h,
      visible: inFront,
    };
  }
}
