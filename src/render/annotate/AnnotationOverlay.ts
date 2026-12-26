/**
 * AnnotationOverlay.ts
 *
 * The SVG marker layer for annotations. Unlike the measurement overlay, which
 * rebuilds its DOM every frame, this overlay keeps one persistent `<g>` per
 * annotation: a frame only updates each marker's `transform` and visibility —
 * a compositor-only change, no layout — so 250+ markers cost no frame budget.
 *
 * SVG renders identically on the WebGPU and WebGL 2 backends and is naturally
 * screen-space (markers stay a fixed pixel size at any zoom). Browser-bound —
 * not imported in Node tests.
 */

import { PerspectiveCamera, Vector3 } from 'three/webgpu';
import type { Annotation, AnnotationType } from './types';
import { standaloneSvg, viewBoxSize } from '../snapshotSvg';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Marker disc radius in CSS pixels — fixed screen-space, zoom-stable. */
const MARKER_R = 11;

/** The invisible hit circle's radius: a 44 px target, live only on a coarse pointer (see the stylesheet). */
const HIT_R = 22;

/** How long a press on a marker is held before it opens the card. */
const LONG_PRESS_MS = 500;

/** How far a press may wander, in CSS pixels, and still count as held. */
const LONG_PRESS_SLOP_PX = 8;

/**
 * Self-contained marker styling for the screenshot export. The live overlay is
 * styled by the app stylesheet; a serialised SVG rasterised on its own cannot
 * reach it, so the snapshot carries these rules inline. The fixed values match
 * the `.olv-anno-*` block in `70-measurement-panels.css`; the warning and issue
 * fills are theme tokens, read from the page at export time (`read`), with the
 * base tokens as the fallback. The transient hover/selected states are
 * deliberately omitted — a static evidence export should not single one out.
 */
export function annotationSnapshotCss(read: (token: string) => string = readThemeToken): string {
  const token = (name: string, fallback: string): string => read(name).trim() || fallback;
  return [
    '.olv-anno-halo{fill:rgba(8,13,20,0.82)}',
    '.olv-anno-disc{stroke:rgba(8,13,20,0.9);stroke-width:1}',
    '.olv-anno-num{font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;',
    `font-size:${token('--text-sm', '12px')};font-weight:600}`,
    '.olv-anno-note .olv-anno-disc{fill:#5b9bd5}',
    '.olv-anno-info .olv-anno-disc{fill:#22dcff}',
    `.olv-anno-warning .olv-anno-disc{fill:${token('--rating-good', '#fbbf24')}}`,
    `.olv-anno-issue .olv-anno-disc{fill:${token('--rating-weak', '#f87171')}}`,
    '.olv-anno-note .olv-anno-num,.olv-anno-info .olv-anno-num,',
    '.olv-anno-warning .olv-anno-num,.olv-anno-issue .olv-anno-num{fill:#06121a}',
  ].join('');
}

/** A custom property as the page resolves it now; empty when there is no page to ask. */
function readThemeToken(name: string): string {
  // The themes set their tokens on <body>, which inherits the base ones from :root.
  const host = typeof document === 'undefined' ? null : document.body ?? document.documentElement;
  if (!host || typeof getComputedStyle !== 'function') return '';
  return getComputedStyle(host).getPropertyValue(name);
}

/** The persistent DOM for one annotation marker. */
interface Marker {
  group: SVGGElement;
  label: SVGTextElement;
  /** The annotation's local position, cached for per-frame projection. */
  pos: Vector3;
  type: AnnotationType;
}

/** The CSS class carrying a type's colour. */
function typeClass(t: AnnotationType): string {
  return `olv-anno-${t}`;
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  return document.createElementNS(SVG_NS, tag);
}

export class AnnotationOverlay {
  /** The `<svg>` element — mount into the stage overlay. */
  readonly element: SVGSVGElement;

  private readonly _markers = new Map<string, Marker>();
  private readonly _ndc = new Vector3();
  private readonly _cam = new Vector3();
  private _onMarkerClick: ((id: string) => void) | null = null;
  private _onMarkerEdit: ((id: string, x: number, y: number) => void) | null = null;
  /** The press being held on a marker, until it opens the card or is let go. */
  private _press: { id: string; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null = null;
  /** A long press opened the card: the click the release makes is not also a select. Cleared on the next press. */
  private _swallowClick = false;

  constructor() {
    this.element = svgEl('svg');
    this.element.setAttribute('class', 'olv-anno-svg');
    const idOf = (e: Event): string | null => (e.target as Element | null)?.closest('[data-aid]')?.getAttribute('data-aid') ?? null;
    // A click anywhere inside a marker group resolves to its annotation id.
    this.element.addEventListener('click', (e) => {
      if (this._swallowClick) { this._swallowClick = false; return; }
      const id = idOf(e);
      if (id) this._onMarkerClick?.(id);
    });
    // Double-click, or a long press on a touch screen, opens the card. The
    // event stops here so it never reaches the scene or the active tool.
    this.element.addEventListener('dblclick', (e) => {
      const id = idOf(e);
      if (!id) return;
      e.stopPropagation();
      this._onMarkerEdit?.(id, e.clientX, e.clientY);
    });
    this.element.addEventListener('pointerdown', (e) => {
      // A new press: a long press that got no click from the browser must not eat this tap.
      this._swallowClick = false;
      this._cancelPress();
      const id = idOf(e);
      if (!id || e.pointerType === 'mouse') return;
      const press = { id, x: e.clientX, y: e.clientY, timer: setTimeout(() => {
        this._press = null;
        this._swallowClick = true;
        this._onMarkerEdit?.(press.id, press.x, press.y);
      }, LONG_PRESS_MS) };
      this._press = press;
    });
    this.element.addEventListener('pointermove', (e) => {
      const p = this._press;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > LONG_PRESS_SLOP_PX) this._cancelPress();
    });
    for (const type of ['pointerup', 'pointercancel'] as const) this.element.addEventListener(type, () => this._cancelPress());
    this.element.addEventListener('contextmenu', (e) => { if (this._swallowClick) e.preventDefault(); });
  }

  private _cancelPress(): void {
    if (this._press) clearTimeout(this._press.timer);
    this._press = null;
  }

  /** Register the handler called with an annotation id and a screen point to edit it (double-click or long press). */
  setOnMarkerEdit(cb: (id: string, x: number, y: number) => void): void {
    this._onMarkerEdit = cb;
  }

  /** Register the handler called with an annotation id when its marker is clicked. */
  setOnMarkerClick(cb: (id: string) => void): void {
    this._onMarkerClick = cb;
  }

  /**
   * Reconcile the marker elements with the annotation list — create groups for
   * new annotations, drop them for deleted ones, refresh index numbers and
   * type/selection styling. Called on change, never per frame.
   */
  sync(annotations: Annotation[], selectedId: string | null): void {
    const seen = new Set<string>();
    annotations.forEach((a, i) => {
      seen.add(a.id);
      let m = this._markers.get(a.id);
      if (!m) {
        m = this._createMarker(a);
        this._markers.set(a.id, m);
        this.element.append(m.group);
      }
      m.label.textContent = String(i + 1);
      m.pos.set(a.localPosition.x, a.localPosition.y, a.localPosition.z);
      if (m.type !== a.type) {
        m.group.classList.remove(typeClass(m.type));
        m.group.classList.add(typeClass(a.type));
        m.type = a.type;
      }
      m.group.classList.toggle('olv-anno-selected', a.id === selectedId);
    });
    for (const [id, m] of this._markers) {
      if (!seen.has(id)) {
        m.group.remove();
        this._markers.delete(id);
      }
    }
  }

  /** Per-frame: project each marker and update its transform and visibility. */
  render(camera: PerspectiveCamera, canvas: HTMLCanvasElement): void {
    // Per-frame DOM thrash bail. Most sessions never use annotations; without
    // this guard we wrote `viewBox` and walked an empty Map every frame at
    // 60 Hz. No markers → nothing to project.
    if (this._markers.size === 0) {
      return;
    }
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    this.element.setAttribute('viewBox', `0 0 ${w} ${h}`);
    for (const m of this._markers.values()) {
      // Behind the camera (the camera looks down -Z) — hide the marker.
      this._cam.copy(m.pos).applyMatrix4(camera.matrixWorldInverse);
      if (this._cam.z >= 0) {
        m.group.style.display = 'none';
        continue;
      }
      this._ndc.copy(m.pos).project(camera);
      const x = (this._ndc.x * 0.5 + 0.5) * w;
      const y = (-this._ndc.y * 0.5 + 0.5) * h;
      if (x < -40 || y < -40 || x > w + 40 || y > h + 40) {
        m.group.style.display = 'none';
        continue;
      }
      m.group.style.display = '';
      m.group.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
    }
  }

  /** Set the hovered marker (pass `null` to clear). */
  setHovered(id: string | null): void {
    for (const [mid, m] of this._markers) {
      m.group.classList.toggle('olv-anno-hover', mid === id);
    }
  }

  /**
   * Serialise the on-screen markers to a standalone, self-styled SVG string
   * for the screenshot compositor. Only markers visible this frame are
   * included; the document carries its own `<style>` so it rasterises with the
   * correct type colours without the app stylesheet. With `ids`, only their
   * markers are drawn, numbered by their place in `ids`.
   */
  toSVGString(ids?: readonly string[]): string {
    const [w, h] = viewBoxSize(this.element);
    const serializer = new XMLSerializer();
    let inner = '';
    for (const [i, id] of (ids ?? [...this._markers.keys()]).entries()) {
      const m = this._markers.get(id);
      // Skip markers culled behind the camera or off-screen this frame.
      if (!m || m.group.style.display === 'none') continue;
      const onScreen = m.label.textContent;
      if (ids) m.label.textContent = String(i + 1);
      inner += serializer.serializeToString(m.group);
      m.label.textContent = onScreen;
    }
    return standaloneSvg(inner, w, h, annotationSnapshotCss());
  }

  /** Remove the SVG element and drop all marker references. */
  dispose(): void {
    this._cancelPress();
    this._markers.clear();
    this.element.remove();
  }

  private _createMarker(a: Annotation): Marker {
    const group = svgEl('g');
    group.setAttribute('class', `olv-anno-marker ${typeClass(a.type)}`);
    group.dataset.aid = a.id;
    // Hidden until `render` has placed it: with no transform it would sit in the corner.
    group.style.display = 'none';

    // A finger-sized target, transparent inline so a screenshot, which does
    // not carry the stylesheet, draws nothing for it.
    const hit = svgEl('circle');
    hit.setAttribute('r', String(HIT_R));
    hit.setAttribute('fill', 'transparent');
    hit.setAttribute('class', 'olv-anno-hit');
    // Dark halo for readability over a dense, bright cloud, then the type disc.
    const halo = svgEl('circle');
    halo.setAttribute('r', String(MARKER_R + 1.5));
    halo.setAttribute('class', 'olv-anno-halo');
    const disc = svgEl('circle');
    disc.setAttribute('r', String(MARKER_R));
    disc.setAttribute('class', 'olv-anno-disc');

    const label = svgEl('text');
    label.setAttribute('class', 'olv-anno-num');
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('dominant-baseline', 'central');
    label.textContent = '1';

    group.append(hit, halo, disc, label);
    return {
      group,
      label,
      pos: new Vector3(a.localPosition.x, a.localPosition.y, a.localPosition.z),
      type: a.type,
    };
  }
}
