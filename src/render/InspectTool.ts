/**
 * InspectTool.ts
 *
 * Point inspection. With the tool active the user clicks a point on the scan;
 * the tool drops a glowing marker on it and shows a compact floating card with
 * the point's coordinates and attributes, plus a one-click Copy button.
 *
 * The marker is an **SVG overlay** projected from 3D each
 * frame rather than a scene object — this sidesteps the WebGPU one-pixel point
 * limit and keeps the marker crisp at any depth. The picked-point data shape
 * and its serialisations live in the pure, unit-tested `pointInfo.ts`.
 *
 * Browser-bound (DOM + three.js camera) — not imported in Node tests.
 */

import { clamp } from '../numeric';
import { Camera, Vector3 } from 'three/webgpu';
import { el, announcePolite, politeStatus, copyToClipboard } from '../ui/dom';
import {
  type PointFrame,
  type PointInfo,
  classificationText,
  intensityText,
  rgbText,
  returnText,
  pointSourceIdText,
  gpsTimeText,
  normalText,
  pointInfoCopyText,
  splitPointCoords,
  worldCoordLabels,
  cameraDistanceText,
  type WorldCoordLabels,
  pointHeight,
  heightRowLabel,
} from './pointInfo';
import { heightReferenceNote } from '../geo/height';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { decodeUtmEpsg, latLonToUtm, utmLatitudeFailure, utmConverter } from '../geo/UtmConverter';
import { ownCodeUnitConflict } from '../convert/epsgUnitConflict';
import { buildPatchView } from './patchView';
import { sourcePositions, renderLocalPositions, type DecodedChunkPositions } from '../model/pointFrames';
import type { PointCloud } from '../model/PointCloud';
import { colorProvenance, formatColorProvenance } from './colorProvenance';
import type { PointFieldsAnswer, PointFieldsRequest } from '../io/lasScalarFields';
import { FIELDS_CLOSED, FIELDS_FAILED, FIELDS_PENDING, pointFieldRows } from './pointFieldRows';

/**
 * The pieces of cloud / CRS context the inspector needs to compute
 * world and geographic coordinates from the local point position.
 *
 *   - `origin` is the world-space shift the loader applied to recentre
 *     positions (Float32 precision savings). World coord = local + origin.
 *   - `crs` is the resolved CRS of the scan. Drives whether
 *     lat / lon rows appear and which converter handles them.
 *
 * Both are `undefined` until a scan loads.
 */
export interface CoordinateContext {
  readonly origin?: readonly [number, number, number];
  readonly crs?: ResolvedCrs;
}

/** Where the frame of a point's scan is read. The app supplies it, since it resolves the CRS of each scan. */
export interface PickFrames {
  /** The frame of the loaded layer with this viewer id, or of the streamed scan for undefined. Undefined when it is not open. */
  of(layerId: string | undefined): PointFrame | undefined;
  /** Call `fn` whenever the CRS of a scan can have changed. */
  onChange(fn: () => void): void;
}

/** Raw buffers for the photometric witness, and the picked point's index in them. */
interface WitnessData {
  readonly positions: Float32Array;
  readonly colorsU8: Uint8Array;
  readonly pointIndex: number;
}

/**
 * Find the buffers the photometric witness reads for a picked point.
 *
 * A static pick carries a layer id and is looked up by it, never by display
 * name, since two layers can share a file name. A streaming pick carries an
 * index local to its own node, so the node is found by matching the point's
 * render position, the resident nodes are joined, and the index is offset into
 * the joined arrays. Returns null when the point cannot be found or has no
 * colour, so the card hides the witness instead of showing another point.
 */
export function resolveWitnessSource(
  info: PointInfo,
  staticById: (id: string) => PointCloud | undefined,
  streaming: Iterable<DecodedChunkPositions & { readonly rgb?: Uint8Array | null }>,
  streamingOrigin: readonly [number, number, number] | undefined,
): WitnessData | null {
  if (info.layerId !== undefined) {
    // The pick index is into this layer's own buffer, so the patch is built in
    // its source-local frame. Only relative positions matter to the patch.
    const cloud = staticById(info.layerId);
    if (!cloud || !cloud.colors || cloud.colors.length === 0) return null;
    return { positions: sourcePositions(cloud), colorsU8: cloud.colors, pointIndex: info.index };
  }
  // Streaming nodes are all decoded in the one render-local frame, so they can
  // be joined, and the picked point is matched in that frame.
  const o = streamingOrigin ?? [0, 0, 0];
  const tx = info.x - o[0], ty = info.y - o[1], tz = info.z - o[2];
  const nodes: { xyz: Float32Array; rgb: Uint8Array }[] = [];
  let total = 0;
  let matchOffset = -1;
  let bestSq = 1e-4; // 1 cm squared: covers display rounding and float32 storage
  for (const n of streaming) {
    const xyz = renderLocalPositions(n);
    if (!xyz || xyz.length === 0 || !n.rgb || n.rgb.length === 0) continue;
    const i = info.index * 3;
    if (i + 2 < xyz.length) {
      const dx = xyz[i] - tx, dy = xyz[i + 1] - ty, dz = xyz[i + 2] - tz;
      const d = dx * dx + dy * dy + dz * dz;
      if (d <= bestSq) { bestSq = d; matchOffset = total; }
    }
    nodes.push({ xyz, rgb: n.rgb });
    total += xyz.length;
  }
  if (matchOffset < 0) return null;
  const joined = new Float32Array(total);
  const colorsU8 = new Uint8Array(total);
  let off = 0;
  for (const n of nodes) {
    joined.set(n.xyz, off);
    colorsU8.set(n.rgb, off);
    off += n.xyz.length;
  }
  return { positions: joined, colorsU8, pointIndex: matchOffset / 3 + info.index };
}

/** True when two contexts carry the same origin and the same CRS content. */
function sameCoordinateContext(a: CoordinateContext, b: CoordinateContext): boolean {
  const ao = a.origin, bo = b.origin;
  if (Boolean(ao) !== Boolean(bo)) return false;
  if (ao && bo && (ao[0] !== bo[0] || ao[1] !== bo[1] || ao[2] !== bo[2])) return false;
  return JSON.stringify(a.crs ?? null) === JSON.stringify(b.crs ?? null);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Touch devices have no mouse — the instructions say "Tap" rather than
 * "Click", and point at the on-screen Done button instead of the Esc key.
 */
const COARSE_POINTER =
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(pointer: coarse)').matches;
const PICK_VERB = COARSE_POINTER ? 'Tap' : 'Click';
const FINISH_HINT = COARSE_POINTER ? 'tap Done to finish' : 'Esc to finish';
/** The hint for a click on a drawn, locked scan, which the pick skips. */
export const INSPECT_LOCKED_HINT = 'That scan is locked, so its points cannot be read. Unlock it with the lock button on its row in Data.';
/** The first hint: how to pick, how to move the view without leaving, and how to finish. */
const START_HINT = COARSE_POINTER
  ? 'Tap a point to read it · Move view to orbit · Done to finish'
  : 'Click a point to read it · hold Space to orbit · Esc to finish';

/** Hooks the tool calls back into. */
export interface InspectCallbacks {
  /** The user dismissed the tool (the "Done" button). */
  onExit: () => void;
  /**
   * Move view was pressed: `true` hands the pointer to the camera while the
   * tool stays armed (the touch counterpart of holding Space). The viewer
   * answers through {@link InspectTool.setMoveView}.
   */
  onMoveView?: (on: boolean) => void;
}

/** Create an SVG element with attributes set. */
function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** One label/value line in the info card. */
function infoRow(label: string, value: string, title?: string): HTMLElement {
  return el('div', { className: 'olv-inspect-row' }, [
    el('span', { className: 'olv-inspect-row-label', text: label }),
    el('span', { className: 'olv-inspect-row-value', text: value, title }),
  ]);
}

/**
 * A small uppercase header that visually groups the rows beneath it.
 * Used by the inspector card to separate Local / World / Geographic /
 * Attributes sections so the user reads four distinct intents instead
 * of a single long list.
 */
function coordGroupHeader(text: string): HTMLElement {
  return el('div', { className: 'olv-inspect-group', text });
}

/**
 * A single label / value row inside the photometric-witness section.
 * Slightly tighter than `infoRow` so the patch + values block stays
 * compact within the inspector card's width budget.
 */
function witnessRow(label: string, value: string): HTMLElement {
  return el('div', { className: 'olv-witness-row' }, [
    el('span', { className: 'olv-witness-row-label', text: label }),
    el('span', { className: 'olv-witness-row-value', text: value }),
  ]);
}

/**
 * WGS84 lat/lon — the target CRS for the geographic conversion the
 * inspector card surfaces. EPSG:4326. Kept as a local constant so the
 * card doesn't have to import the registry helpers.
 */
const WGS84_GEOGRAPHIC: ResolvedCrs = {
  kind: 'geographic',
  name: 'WGS 84',
  epsg: 4326,
  linearUnit: 'unknown',
  linearUnitToMetres: 1,
  source: 'default-assumption',
  confidence: 'high',
  userConfirmed: false,
};

/**
 * Route a message to the app's single polite live region (see
 * politeAnnounce.ts). A no-op where `document.querySelector` doesn't exist —
 * the recording DOM stubs this module's unit tests build cover only the
 * element surface InspectTool touches, not a full document.
 */
function announce(message: string): void {
  if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
    announcePolite(message);
  }
}

export class InspectTool {
  /** SVG layer drawing the selected-point marker — append to the overlay. */
  readonly overlay: SVGSVGElement;
  /** The top-centre instruction bar — append to the overlay. */
  readonly hint: HTMLElement;
  /** The floating point-info card — append to the overlay. */
  readonly card: HTMLElement;

  /** The camera the pick ran through: the orthographic follower in ortho view. */
  private readonly _camera: () => Camera;
  private readonly _canvas: HTMLCanvasElement;
  private readonly _cb: InspectCallbacks;
  private readonly _hintText: HTMLElement;
  private readonly _phoneHint: HTMLElement;
  private readonly _cardBody: HTMLElement;
  private readonly _copyBtn: HTMLButtonElement;
  private readonly _copyNote: HTMLElement;
  private readonly _title: HTMLElement;
  private readonly _moveBtn: HTMLButtonElement;
  /** The camera has the pointer (Move view, or Space held); picks wait. */
  private _moving = false;
  /** Whether the Render-local disclosure was left open, so the next pick keeps it. */
  private _localOpen = false;
  /** Whether the witness section was left open; the card is filled again on each pick. */
  private _witnessOpen = false;
  private readonly _onKey = (e: KeyboardEvent): void => { this.copyKey(e); };

  private _active = false;
  /** The currently selected point, or null when nothing is picked. */
  private _selected: { info: PointInfo; world: Vector3 } | null = null;
  private _copyTimer: number | null = null;
  /** The selected point's Extra Bytes: being read, or the answer. Null when its file declares none. */
  private _fields: PointFieldsAnswer | 'reading' | null = null;
  /** Cancels the read behind {@link _fields}. */
  private _fieldsRead: AbortController | null = null;
  /** The card's Extra Bytes section, filled again when the answer arrives. */
  private readonly _fieldsBox = el('div', { className: 'olv-inspect-fields' });
  /**
   * Active class-filter scope stamp — e.g. `"Ground + Building · 2 of 5
   * classes"`. Empty string when the view is full / unfiltered, in which case
   * the copied text + JSON stay byte-identical to the pre-feature output.
   * main.ts pushes this in via {@link setClassScopeStamp} whenever the legend
   * filter changes, so a point copied while filtering is self-describing.
   */
  private _classScopeStamp = '';
  /** The active scan's origin + CRS: the frame of a point whose own scan gives none. */
  private _coordContext: CoordinateContext = {};
  /** Where the frame of a point's scan is read, once the app has set it. */
  private _frames: PickFrames | null = null;
  /**
   * Patch-view provider — injected by the Viewer once a scan is attached.
   * Given a cloud layer + a point index inside that layer, returns the
   * raw positions + sRGB Uint8 colours so the inspector can build a
   * photometric witness for the picked point. `null` when the layer
   * does not carry per-point RGB (intensity-only, classification-only).
   *
   * Returning `null` from the function is safe — the inspector then
   * skips the witness section and renders the classic numeric card.
   */
  private _patchProvider: ((info: PointInfo) => WitnessData | null) | null = null;

  private readonly _ndc = new Vector3();
  private readonly _cameraSpace = new Vector3();

  constructor(
    camera: Camera | (() => Camera),
    canvas: HTMLCanvasElement,
    callbacks: InspectCallbacks,
  ) {
    this._camera = typeof camera === 'function' ? camera : () => camera;
    this._canvas = canvas;
    this._cb = callbacks;

    this.overlay = document.createElementNS(SVG_NS, 'svg');
    this.overlay.setAttribute('class', 'olv-measure-svg');

    // ── Top-centre instruction bar — reuses the measure-hint styling ───────
    this._hintText = politeStatus(el('span', { className: 'olv-measure-hint-text' }));
    this._phoneHint = politeStatus(el('div', { className: 'olv-measure-phone-hint olv-phone-hint-wide olv-hidden' }));
    const done = el('button', { className: 'olv-measure-done', text: 'Done' });
    done.addEventListener('click', () => {
      done.blur();
      this._cb.onExit();
    });
    // A phone has no Space key to hold, so Move view is its way to orbit mid-inspection.
    this._moveBtn = el('button', {
      className: `olv-measure-done olv-inspect-move${COARSE_POINTER ? '' : ' olv-hidden'}`,
      text: 'Move view',
      title: 'Orbit, pan and zoom without leaving Inspect. Press again to pick points.',
    }) as HTMLButtonElement;
    this._moveBtn.setAttribute('type', 'button');
    this._moveBtn.setAttribute('aria-pressed', 'false');
    this._moveBtn.addEventListener('click', () => {
      this._moveBtn.blur();
      this._cb.onMoveView?.(!this._moving);
    });
    this.hint = el('div', { className: 'olv-measure-hint olv-hidden' }, [
      el('div', { className: 'olv-measure-hint-row' }, [
        el('span', { className: 'olv-measure-badge', text: 'Inspect' }),
        this._hintText,
      ]),
      el('div', { className: 'olv-measure-actions' }, [this._moveBtn, done]),
    ]);

    // ── Floating info card ────────────────────────────────────────────────
    this._cardBody = el('div', { className: 'olv-inspect-rows' });
    // Text is set per-copy in `_copy()` (success and failure read differently
    // and both are announced), so none is fixed at construction.
    this._copyNote = el('span', { className: 'olv-inspect-copied olv-hidden' });
    this._copyBtn = el('button', { className: 'olv-inspect-copy olv-lt-quiet', text: 'Copy', title: 'Copy point data (Ctrl+C or ⌘C)' });
    this._copyBtn.addEventListener('click', () => {
      this._copyBtn.blur();
      void this._copy();
    });
    this._title = el('div', { className: 'olv-inspect-card-title', text: 'Point' });
    this.card = el('div', { className: 'olv-inspect-card olv-hidden' }, [
      this._title,
      this._cardBody,
      el('div', { className: 'olv-inspect-card-foot' }, [this._copyBtn, this._copyNote]),
    ]);
  }

  /** Whether inspection mode is currently on. */
  get active(): boolean {
    return this._active;
  }

  /**
   * Set where the frame of a point's scan is read. The card's World, Lat / Lon
   * and Local rows are in that frame, whichever scan is active. The card closes
   * when the scan of its point gets another CRS.
   */
  setPickFrames(frames: PickFrames): void {
    this._frames = frames;
    frames.onChange(() => {
      const held = this._selected?.info;
      const frame = held && frames.of(held.layerId);
      if (frame && !sameCoordinateContext(held.frame ?? this._coordContext, frame)) this._dropPoint();
    });
  }

  /** The frame a point is read in: that of the scan it is on, else the active scan's. */
  frameOf(info: Pick<PointInfo, 'layerId' | 'frame'>): PointFrame {
    return this._frames?.of(info.layerId) ?? info.frame ?? this._coordContext;
  }

  /**
   * Set the active scan's origin + CRS, the frame of a point whose own scan
   * gives none. Called by main.ts after every scan-load and every CRS override.
   */
  setCoordinateContext(ctx: CoordinateContext): void {
    const changed = !sameCoordinateContext(this._coordContext, ctx);
    this._coordContext = ctx;
    if (!this._selected) return;
    if (changed) {
      // Another CRS, or another layer made active, asks for a new pick. A point
      // read in this frame was rounded for the old one, and relabelling it would
      // show wrong values.
      this._dropPoint();
      return;
    }
    // Same frame sent again: repaint so the card stays current.
    this._fillCard(this._selected.info);
  }

  /** Clear the held point: the card closes and the hint asks for a point. */
  private _dropPoint(): void {
    this._selected = null;
    this._readFields(undefined);
    this.card.classList.add('olv-hidden');
    if (this._active) this._setHint(START_HINT);
    this.render();
  }

  /**
   * Set the active class-filter scope stamp. When a class filter narrows the
   * view, the copied text and JSON payload carry this stamp so an exported /
   * pasted point is self-describing about the filter it was taken under. Pass
   * an empty string (or omit) to clear it — the no-filter copy / JSON output
   * is then byte-identical to the pre-feature shape. main.ts calls this from
   * the class-legend change handler and on scan load / close.
   */
  setClassScopeStamp(stamp: string): void {
    this._classScopeStamp = stamp;
  }

  /**
   * Wire the patch-view provider — the Viewer calls this once a scan
   * attaches. Pass `null` on scan close so the inspector falls back to
   * the classic numeric card.
   */
  setPatchProvider(provider: ((info: PointInfo) => WitnessData | null) | null): void {
    this._patchProvider = provider;
  }

  /** Enter or leave inspection mode. */
  setActive(on: boolean): void {
    this._active = on;
    this.hint.classList.toggle('olv-hidden', !on);
    if (!this._phoneHint.isConnected && this.hint.parentElement) this.hint.parentElement.insertBefore(this._phoneHint, this.hint.nextSibling);
    this._phoneHint.classList.toggle('olv-hidden', !on);
    this._canvas.style.cursor = on ? 'crosshair' : '';
    this._setMoving(false);
    if (on) {
      this._setHint(START_HINT);
    } else {
      // Leaving the tool clears the selection, marker and card.
      this._selected = null;
      this._readFields(undefined);
      this.card.classList.add('olv-hidden');
    }
    // Ctrl or Cmd+C copies the held point while the tool is on.
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.removeEventListener('keydown', this._onKey);
      if (on) window.addEventListener('keydown', this._onKey);
    }
    this.render();
  }

  /**
   * The viewer's answer to Move view or a held Space: while `on`, the camera
   * has the pointer and the hint says how to get back to picking.
   */
  setMoveView(on: boolean): void {
    if (!this._active || this._moving === on) return;
    this._setMoving(on);
    if (on) this._setHint(`Moving the view. ${COARSE_POINTER ? 'Tap Move view again' : 'Release Space'} to pick points.`);
    else this._setHint(this._selected ? `${PICK_VERB} another point, or ${FINISH_HINT}` : START_HINT);
  }

  private _setMoving(on: boolean): void {
    this._moving = on;
    this._moveBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    this._moveBtn.classList.toggle('is-active', on);
  }

  /**
   * Ctrl or Cmd+C while a point is held copies it, as the Copy button does.
   * A field with focus, selected text or another chord keeps the browser's
   * own copy. Returns true when the key was taken.
   */
  copyKey(e: KeyboardEvent): boolean {
    if (!this._active || !this._selected) return false;
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || (e.key !== 'c' && e.key !== 'C')) return false;
    const t = e.target as (HTMLElement & { isContentEditable?: boolean }) | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable === true)) return false;
    const sel = typeof getSelection === 'function' ? getSelection() : null;
    if (sel && sel.toString() !== '') return false;
    e.preventDefault();
    void this._copy();
    return true;
  }

  /**
   * Show data for a picked point. Pass `null` when a click missed the cloud so
   * the tool can prompt the user; a new point replaces any previous selection.
   * `fields` reads the point's Extra Bytes; it runs here, once per pick.
   */
  showPoint(info: PointInfo | null, world: Vector3 | null, lockedMiss = false, fields?: PointFieldsRequest): void {
    if (!this._active) return;
    if (!info || !world) {
      // A miss (between sparse points) keeps the point being read; only the hint changes.
      // A miss over a drawn, locked layer (the pick skips locked layers) says so.
      this._setHint(lockedMiss ? INSPECT_LOCKED_HINT : `No point there. ${PICK_VERB} on the point cloud, or ${FINISH_HINT}.`);
      this.render();
      return;
    }
    this._selected = { info, world: world.clone() };
    this._readFields(fields);
    this._fillCard(info);
    this.card.classList.remove('olv-hidden');
    this._setHint(`${PICK_VERB} another point, or ${FINISH_HINT}`);
    // The card title names the layer; say it once per new pick, not on every repaint.
    announce(`Point on ${info.layer}`);
    this.render();
  }

  /**
   * Cancel the read of the previous point and start `request`, if any. The
   * answer is shown only when this read is still the current one and the scan
   * it was picked on is open.
   */
  private _readFields(request: PointFieldsRequest | undefined): void {
    this._fieldsRead?.abort();
    this._fieldsRead = null;
    this._fields = null;
    if (!request) return;
    const read = new AbortController();
    this._fieldsRead = read;
    this._fields = 'reading';
    void request.read(read.signal).catch(() => FIELDS_FAILED).then((answer) => {
      if (this._fieldsRead !== read || read.signal.aborted) return;
      this._fields = request.held() ? answer : FIELDS_CLOSED;
      this._fieldsBox.replaceChildren(...pointFieldRows(this._fields));
      this.render();
    });
  }

  /** Re-project the marker and reposition the card. Call once per frame. */
  render(): void {
    // Per-frame DOM thrash bail. Inspect mode is opt-in; until a point is
    // selected we used to write `viewBox`, call `replaceChildren()`, and
    // read `card.offsetWidth/offsetHeight` (which forces layout) every frame
    // at 60 Hz with nothing to draw. No selection → early-out; only clear
    // the overlay once on the transition.
    if (!this._selected) {
      if (this.overlay.childNodes.length > 0) {
        this.overlay.replaceChildren();
      }
      return;
    }
    const w = this._canvas.clientWidth;
    const h = this._canvas.clientHeight;
    this.overlay.setAttribute('viewBox', `0 0 ${w} ${h}`);
    const p = this._project(this._selected.world);
    if (!p.visible) {
      // The point is behind the camera — hide the marker and card.
      this.overlay.replaceChildren();
      this.card.classList.add('olv-hidden');
      return;
    }
    if (this._active) this.card.classList.remove('olv-hidden');
    // Marker: a soft halo behind a bright dot.
    this.overlay.replaceChildren(
      svg('circle', { cx: p.x, cy: p.y, r: 11, class: 'olv-inspect-halo' }),
      svg('circle', { cx: p.x, cy: p.y, r: 4, class: 'olv-inspect-dot' }),
    );
    this._positionCard(p.x, p.y, w, h);
  }

  /**
   * Visual Export Studio — serialise the marker SVG so the snapshot
   * pipeline can composite it onto the exported PNG, mirroring how
   * `MeasureController.overlaySVG()` and `AnnotateController.markerSVG()`
   * already feed into the same path. Returns an empty SVG with the correct
   * viewBox when no point is selected, so the call site doesn't need to
   * special-case "nothing to draw" — the empty SVG layers cleanly.
   */
  overlaySVG(): string {
    return new XMLSerializer().serializeToString(this.overlay);
  }

  /**
   * Visual Export Studio — the selected point + its projected
   * screen position, or `null` when no point is picked. The Studio export
   * pipeline uses this to draw the point-info card onto the export canvas
   * (the live `card` is HTML, not directly compositable into a 2-D canvas,
   * so it gets rebuilt as a canvas-drawn card during compose). Returns the
   * info in render coordinates so the export can place the card without
   * having to re-project the world position itself.
   */
  selectionForExport(): { info: PointInfo; screen: { x: number; y: number }; labels: WorldCoordLabels; distanceText: string } | null {
    if (!this._selected) return null;
    const p = this._project(this._selected.world);
    if (!p.visible) return null;
    const { crs } = this.frameOf(this._selected.info);
    return {
      info: this._selected.info,
      screen: { x: p.x, y: p.y },
      labels: worldCoordLabels(crs),
      distanceText: cameraDistanceText(this._selected.info.distance, crs),
    };
  }

  /** Free DOM references. */
  dispose(): void {
    this._readFields(undefined);
    if (this._copyTimer !== null) clearTimeout(this._copyTimer);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('keydown', this._onKey);
    this._canvas.style.cursor = '';
    this.overlay.remove();
    this.hint.remove();
    this._phoneHint.remove();
    this.card.remove();
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  private _setHint(text: string): void {
    if (this._hintText.textContent !== text) this._hintText.textContent = text;
    if (this._phoneHint.textContent !== text) this._phoneHint.textContent = text;
  }

  /** Populate the card rows from a point's data. */
  private _fillCard(info: PointInfo): void {
    const rows: HTMLElement[] = [];
    // The layer the value came from, at the top; a long name ends in an ellipsis (CSS) and shows whole on hover.
    this._title.textContent = `Point · ${info.layer}`;
    this._title.title = info.layer;

    // ── Coordinate frames ───────────────────────────────────────────────────
    // Frame convention: `makePointInfo` already added the load-time origin
    // back, so `info.x/y/z` ARE world coordinates. The local (recentred
    // render-buffer) values are `info − origin`. v0.4.3 added the origin a
    // second time here, doubling every easting/northing and feeding the
    // doubled values into the geographic projection below.
    const { origin, crs } = this.frameOf(info);
    const split = splitPointCoords(info, origin);
    const worldLabels = worldCoordLabels(crs);
    // Geographic eastings/northings are degrees, not metres — use the
    // CRS-aware unit suffix so a lon/lat scan never reads "-122.4 m".
    // The world position is what the card is opened for: it sits in a well,
    // set apart from the attribute list under it.
    const coords = el('div', { className: 'olv-inspect-coords olv-lt-well' }, [
      coordGroupHeader(worldLabels.heading),
      infoRow(worldLabels.x, `${split.world.x}${worldLabels.xUnit}`),
      infoRow(worldLabels.y, `${split.world.y}${worldLabels.yUnit}`),
    ]);
    rows.push(coords);
    // Z / height row. The label is datum-aware via an explicit HeightValue: a
    // projected or geographic scan with no declared vertical datum reads
    // "Height (datum unknown)" instead of "Elevation" (which would assert a
    // sea-level datum the file never carried). The displayed value and unit
    // suffix are unchanged — this only stops the label implying a reference.
    const height = pointHeight(split.world.z, crs);
    coords.append(
      infoRow(
        heightRowLabel(crs),
        `${split.world.z}${worldLabels.zUnit}`,
        heightReferenceNote(height.reference),
      ),
    );

    // Local group — only when an origin shift exists; otherwise local ==
    // world and a second identical group would be noise. It is the render
    // frame (the Clip page's bounds use it), so it sits in a closed disclosure.
    let localGroup: HTMLElement | null = null;
    if (split.local) {
      // Local is the render-recentred point in the SAME source units as the
      // World group — so it must carry the same CRS-aware unit suffix, not a
      // hardcoded "m" that reads "152.400 m" beside World's "500.00 ft".
      // Degrees keep seven decimals, as the World group does.
      const xy = crs?.kind === 'geographic' ? 7 : 3;
      const details = document.createElement('details');
      details.className = 'olv-inspect-local';
      details.open = this._localOpen;
      details.addEventListener('toggle', () => { this._localOpen = details.open; });
      const summary = document.createElement('summary');
      summary.className = 'olv-inspect-local-summary';
      summary.textContent = 'Render-local coordinates';
      details.append(
        summary,
        infoRow('X', `${split.local.x.toFixed(xy)}${worldLabels.xUnit}`),
        infoRow('Y', `${split.local.y.toFixed(xy)}${worldLabels.yUnit}`),
        infoRow('Z', `${split.local.z.toFixed(3)}${worldLabels.zUnit}`),
      );
      localGroup = details;
    }

    // ── Geographic coordinates — when CRS supports projection to WGS84 ────
    // ── UTM grid — derived from the geographic position regardless of
    //              the source CRS, so an analyst always has a UTM
    //              reading on hand for tie-ins to other surveys.
    let lat: number | undefined;
    let lon: number | undefined;
    let elev: number | undefined;
    if (crs && utmConverter.canConvert(crs, WGS84_GEOGRAPHIC) === true && ownCodeUnitConflict(crs) === null) {
      // Source is a projected UTM zone — convert the WORLD position
      // (info.x/y/z, already origin-restored) to WGS-84 lat/lon for the
      // Geographic row, then derive a fresh UTM zone from that lat/lon
      // for the UTM row (it'll match the source zone).
      const geo = utmConverter.toGeographic(
        { x: split.world.x, y: split.world.y, z: split.world.z },
        crs,
      );
      if (geo.ok) {
        lat = geo.value.lat;
        lon = geo.value.lon;
        elev = geo.value.elevation;
      }
    } else if (crs?.kind === 'geographic') {
      // Source is already geographic — World row carried lon/lat
      // directly; reuse them for the UTM derivation.
      lat = split.world.y;
      lon = split.world.x;
      elev = split.world.z;
    }

    if (typeof lat === 'number' && typeof lon === 'number') {
      // Geographic group — render unless the World group already
      // carried it (i.e. the source CRS is geographic, in which case
      // the World row IS the lat/lon and we skip the redundancy).
      if (!(crs?.kind === 'geographic')) {
        // NAD83 UTM zones are converted as if they were WGS 84 (about 1 to
        // 2 m off), so the heading must not claim a datum the maths never used.
        const nad83 = typeof crs?.epsg === 'number' && crs.epsg >= 26901 && crs.epsg <= 26923;
        // The height is the World group's; it is not repeated here.
        rows.push(
          coordGroupHeader(nad83 ? 'Geographic (NAD83, treated as WGS 84)' : 'Geographic (WGS 84)'),
          infoRow('Latitude', `${lat.toFixed(7)}°`),
          infoRow('Longitude', `${lon.toFixed(7)}°`),
        );
      }
      // UTM grid — always shown when a geographic position exists.
      // The zone is derived from the position so the row is correct
      // regardless of the source CRS.
      // UTM covers 80°S to 84°N. Past those limits the maths still returns
      // finite numbers, so a polar point used to show an easting and northing
      // that look ordinary and match no other tool. Say there is no UTM grid
      // here instead of printing a coordinate from outside the system.
      const outsideUtm = utmLatitudeFailure(lat);
      if (outsideUtm) {
        rows.push(
          coordGroupHeader('UTM'),
          infoRow('Grid', 'not defined at this latitude'),
          infoRow('Reason', outsideUtm),
        );
      } else {
        const utm = latLonToUtm(lat, lon, elev);
        // A UTM source in the same zone: the World group already is this
        // reading. In another zone (near a zone edge) the group says the zone
        // was derived, so it does not read as a conversion error.
        const source = typeof crs?.epsg === 'number' ? decodeUtmEpsg(crs.epsg) : null;
        const same = source !== null && source.zone === utm.zone && source.hemisphere === utm.hemisphere;
        if (!same) {
          const zone = `${utm.zone}${utm.hemisphere}`;
          rows.push(
            coordGroupHeader(source ? `UTM (zone ${zone}, derived; source is ${source.zone}${source.hemisphere})` : `UTM (zone ${zone})`),
            infoRow('Easting', `${utm.easting.toFixed(3)} m`),
            infoRow('Northing', `${utm.northing.toFixed(3)} m`),
          );
        }
      }
    }

    if (localGroup) rows.push(localGroup);

    // ── Existing attribute rows ────────────────────────────────────────────
    rows.push(
      coordGroupHeader('Attributes'),
      infoRow('Distance', cameraDistanceText(info.distance, crs)),
      infoRow('Intensity', intensityText(info)),
      infoRow('Classification', classificationText(info)),
      infoRow('RGB', rgbText(info)),
    );
    // The LAS inspection extras get a row only when the cloud carries them —
    // a non-LAS scan shows no empty "Not available" clutter.
    const ret = returnText(info);
    if (ret) rows.push(infoRow('Return', ret));
    const source = pointSourceIdText(info);
    if (source) rows.push(infoRow('Point source', source));
    const gps = gpsTimeText(info);
    if (gps) rows.push(infoRow('GPS time', gps, gps));
    const normal = normalText(info);
    if (normal) rows.push(infoRow('Normal', normal, normal));
    rows.push(
      infoRow('Layer', info.layer, info.layer),
      infoRow('Index', info.index.toLocaleString('en-US')),
    );
    // Refining-hint — "still refining" hint. Only present on streaming picks that
    // landed on a node coarser than the deepest currently-resident one.
    if (info.streamingRefining) {
      rows.push(
        infoRow(
          'Detail',
          'still refining',
          'A finer-detail version of this region is still loading.',
        ),
      );
    }
    if (this._fields) {
      this._fieldsBox.replaceChildren(...pointFieldRows(this._fields));
      rows.push(this._fieldsBox);
    }
    // ── Photometric witness — patch view + colour provenance ──────────────
    // The witness only renders when the cloud actually carries per-point
    // RGB (which the patch provider returns null for otherwise) and the
    // point's colour was reported on the PointInfo record. Section is
    // collapsible by <details> so it doesn't dominate the inspector
    // card; closed by default until the analyst opens it the first time.
    const witnessSection = this._buildWitnessSection(info);
    if (witnessSection) rows.push(witnessSection);

    this._cardBody.replaceChildren(...rows);
    this._copyNote.classList.add('olv-hidden');
    this._copyBtn.textContent = 'Copy';
  }

  /**
   * Build the photometric-witness section — a patch-view thumbnail and
   * the colour-provenance rows (scanner sRGB / linear / display sRGB).
   * Returns null when the cloud carries no RGB or the patch provider is
   * unset; the inspector then ships the classic numeric card unchanged.
   */
  private _buildWitnessSection(info: PointInfo): HTMLElement | null {
    if (!this._patchProvider) return null;
    if (!info.rgb) return null;
    const data = this._patchProvider(info);
    if (!data) return null;
    // Build the patch — the data layer enforces bounds, so we just hand
    // it the index and let it return null on degenerate inputs.
    const patch = buildPatchView({
      pointIndex: data.pointIndex,
      positions: data.positions,
      colorsU8: data.colorsU8,
      size: 64,
      k: 64,
      splatRadius: 1.75,
    });
    if (!patch) return null;
    const cp = colorProvenance(info.rgb[0], info.rgb[1], info.rgb[2]);
    const fmt = formatColorProvenance(cp);

    // Render the patch into a small <canvas> for inline display.
    const canvas = document.createElement('canvas');
    canvas.width = patch.size;
    canvas.height = patch.size;
    canvas.className = 'olv-witness-canvas';
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const imageData = new ImageData(
        new Uint8ClampedArray(patch.rgba),
        patch.size,
        patch.size,
      );
      ctx.putImageData(imageData, 0, 0);
    }

    // Build the section — collapsible <details> so first-paint stays compact.
    const summary = document.createElement('summary');
    summary.className = 'olv-witness-summary';
    summary.textContent = 'Photometric witness';
    const grid = el('div', { className: 'olv-witness-grid' }, [
      canvas,
      el('div', { className: 'olv-witness-values' }, [
        witnessRow('Scanner', fmt.scanner),
        witnessRow('Linear', fmt.linear),
        witnessRow('Display', fmt.display),
        witnessRow(
          'Coverage',
          `${(patch.coverage * 100).toFixed(0)} %  ·  ${patch.hits} points`,
        ),
      ]),
    ]);
    const details = document.createElement('details');
    details.className = 'olv-witness-details';
    details.open = this._witnessOpen;
    details.addEventListener('toggle', () => { this._witnessOpen = details.open; });
    details.append(summary, grid);
    return details;
  }

  /**
   * Copy the selected point's data to the clipboard, then confirm briefly —
   * both visually and, for a screen-reader user who cannot see the button's
   * text or the fading note, through the shared live region.
   */
  private async _copy(): Promise<void> {
    if (!this._selected) return;
    const ok = await copyToClipboard(
      pointInfoCopyText(this._selected.info, this._classScopeStamp, { crs: this.frameOf(this._selected.info).crs }, this._fields === 'reading' ? FIELDS_PENDING : this._fields),
    );
    const message = ok ? 'Point info copied' : 'Copy failed: try again';
    this._copyNote.textContent = message;
    this._copyNote.classList.remove('olv-hidden');
    this._copyBtn.textContent = ok ? 'Copied' : 'Copy';
    announce(message);
    if (this._copyTimer !== null) clearTimeout(this._copyTimer);
    this._copyTimer = window.setTimeout(() => {
      this._copyNote.classList.add('olv-hidden');
      this._copyBtn.textContent = 'Copy';
      this._copyTimer = null;
    }, 1800);
  }

  /** Project a world point to canvas pixels, flagging if it is in front. */
  private _project(p: Vector3): { x: number; y: number; visible: boolean } {
    const camera = this._camera();
    this._cameraSpace.copy(p).applyMatrix4(camera.matrixWorldInverse);
    const inFront = this._cameraSpace.z < 0; // the camera looks down -Z
    this._ndc.copy(p).project(camera);
    return {
      x: (this._ndc.x * 0.5 + 0.5) * this._canvas.clientWidth,
      y: (-this._ndc.y * 0.5 + 0.5) * this._canvas.clientHeight,
      visible: inFront,
    };
  }

  /** Place the card beside the marker, flipping and clamping to stay in view and above the tool dock. */
  private _positionCard(px: number, py: number, w: number, h: number): void {
    const cw = this.card.offsetWidth || 210;
    let left = px + 20;
    if (left + cw > w - 12) left = px - 20 - cw; // flip to the marker's left
    left = clamp(left, 12, w - cw - 12);
    const bottom = cardBottom(this._dockBox(), left, cw, h);
    const cap = bottom < h ? `${bottom - 24}px` : '';
    if (this.card.style.maxHeight !== cap) this.card.style.maxHeight = cap;
    const ch = this.card.offsetHeight || 220;
    const top = clamp(py - ch / 2, 12, Math.max(12, bottom - ch - 12));
    this.card.style.left = `${left}px`;
    this.card.style.top = `${top}px`;
  }

  /** The tool dock's box in the card's own coordinates, or null when there is none. */
  private _dockBox(): DockBox | null {
    const stage = this.card.parentElement;
    const dock = stage?.querySelector<HTMLElement>('.olv-dock');
    if (!stage || !dock) return null;
    const s = stage.getBoundingClientRect();
    const d = dock.getBoundingClientRect();
    return { left: d.left - s.left, right: d.right - s.left, top: d.top - s.top };
  }
}

/** The sides of the tool dock that can meet the card. */
export interface DockBox { readonly left: number; readonly right: number; readonly top: number }

/**
 * The lowest edge a card at `left`, `width` wide, may use in a view `height`
 * tall. The dock is drawn over the card, so where it lies across the bottom
 * the card ends at its top and the Copy button stays clickable. A dock that
 * starts in the upper half is a side rail and does not limit the height.
 */
export function cardBottom(dock: DockBox | null, left: number, width: number, height: number): number {
  if (!dock || dock.top < height / 2 || dock.right <= left || dock.left >= left + width) return height;
  return Math.min(height, dock.top);
}
