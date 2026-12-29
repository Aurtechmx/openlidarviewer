/**
 * sessionFrame.ts: the session v8 project frame.
 *
 * Through v7 a session described ONE scan: a single origin, a single scan
 * summary, and measurement and annotation collections with nothing to say about
 * which layer they came from. That is exactly why multi-layer mounting is
 * disabled (`MULTI_LAYER_MOUNT_ENABLED`, `app/LayerService.ts`). The file
 * cannot express which layer a saved measurement belongs to, so mounting could
 * move or mis-attribute it.
 *
 * v8 adds the missing structure: one project origin, plus one record per layer
 * holding the layer's stable id, the source fingerprint that id is anchored on,
 * the display name kept separate from the identity, the layer's own source
 * origin, its Float64 transform into the project frame, its resolved CRS and its
 * up axis. Saved work then names its owner (`model/workOwnership.ts`) and is
 * read back through that layer's origin rather than through a single global one.
 *
 * Two rules run through the whole module:
 *
 *   • Float64 everywhere. These numbers are frame data, not render data. A
 *     transform that has been through a 32-bit slot has lost the millimetre the
 *     mount budget exists to protect.
 *   • Refuse rather than guess. A frame whose declared numbers contradict each
 *     other is rejected on read AND on write, because a coerced frame does not
 *     fail visibly. It silently relocates every measurement resolved through
 *     it. This is the same reasoning `parseUpAxis` already applies in
 *     `session.ts`, applied to the other half of the coordinate contract.
 *
 * Pure (no DOM, no three.js), so it is unit-tested in Node.
 */

import { nameAndCount } from '../model/layerFingerprintKey';
import { sessionContentFingerprint, sessionContentsDiffer } from './sourceFingerprint';
import { parseResolvedCrs, type SerializedResolvedCrs } from './sessionCrs';
import { isPreviewRecord } from './previewRecord';
import type { WorkOwnership } from '../model/workOwnership';
import type { Measurement } from '../render/measure/types';
import type { Annotation } from '../render/annotate/types';
import type { ClipBox } from '../render/clip/clipBox';
import type { SavedView, ViewOrigin } from './session';
import { buildViewState, type ViewStateBundle } from './viewState';
import { sameViewStyle, styleMissing } from './viewStyle';

export type { SerializedResolvedCrs };

type Vec3 = readonly [number, number, number];

/** The vertical axis of a layer's own source frame. */
export type FrameUpAxis = 'x' | 'y' | 'z';

/**
 * One layer, as a session records it.
 *
 * `layerId` is the identity and `sourceName` is the label; they are separate
 * fields because a rename must not change what work belongs to, and two scans
 * dropped under one filename must not become one layer.
 */
export interface SessionLayerRecord {
  /** Stable layer identity, never derived from a name (see `model/layerIdentity.ts`). */
  readonly layerId: string;
  /** The canonical source-fingerprint key the id is anchored on. */
  readonly sourceFingerprint: string;
  readonly contentFingerprint?: string;
  /** SHA-256 of the whole source file, when it was computed. */
  readonly sha256?: string;
  /** The display label at export time. Disclosure only; never an identity. */
  readonly sourceName: string;
  /** Set when the layer was an unsaved copy of a clip, held only in memory: the scan it was made from. */
  readonly unsavedCopyOf?: string;
  /** The content fingerprint of that scan, when it has one. */
  readonly unsavedCopyFingerprint?: string;
  /** The clip box of that copy, local to the scan it was made from: minimum X, Y, Z, then maximum. */
  readonly unsavedCopyBox?: readonly number[];
  /** The layer's own origin, as its FILE declared it, in source-CRS units (Float64). */
  readonly sourceOrigin: Vec3;
  /**
   * source-local → project-local, Float64. Either `sourceOrigin − projectOrigin`
   * (the layer is placed in the project frame) or all-zero (the layer keeps its
   * own frame). A horizontal-only placement carries the X/Y offset and a zero Z,
   * which is what a layer with an unproven vertical datum is given.
   */
  readonly sourceToProject: Vec3;
  /** The layer's resolved CRS, when it declared one. */
  readonly crs?: SerializedResolvedCrs;
  /** The layer's own vertical axis. */
  readonly upAxis: FrameUpAxis;
}

/**
 * A layer's source identity without a placement: what a session records for a
 * layer it names outside any project frame (a group member), so a fresh page
 * can find the same source among its open layers.
 */
export type SessionLayerSource = Omit<SessionLayerRecord, 'sourceToProject'>;

/**
 * Read one stored {@link SessionLayerSource}, or null when it is malformed.
 * Checked by the same rules as a frame record, with no placement to check.
 */
export function parseSessionLayerSource(raw: unknown): SessionLayerSource | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const layer = { ...(raw as Record<string, unknown>), sourceToProject: [0, 0, 0] };
  const frame = { projectOrigin: [0, 0, 0], layers: [layer] };
  if (validateSessionProjectFrame(frame).length > 0) return null;
  const { sourceToProject: _placement, ...source } = normalizeRecord(layer);
  return source;
}

/** The project's shared frame and every layer expressed in it. */
export interface SessionProjectFrame {
  /** The one origin every placed layer maps into, in source-CRS units (Float64). */
  readonly projectOrigin: Vec3;
  readonly layers: readonly SessionLayerRecord[];
}

/** What a caller supplies to build a record; the transform is derived, not trusted. */
export interface SessionFrameLayerInput {
  readonly layerId: string;
  readonly sourceFingerprint: string;
  readonly contentFingerprint?: string;
  /** SHA-256 of the whole source file, when it was computed. */
  readonly sha256?: string;
  readonly sourceName: string;
  readonly unsavedCopyOf?: string;
  readonly unsavedCopyFingerprint?: string;
  readonly unsavedCopyBox?: readonly number[];
  readonly sourceOrigin: Vec3;
  readonly crs?: SerializedResolvedCrs;
  readonly upAxis: FrameUpAxis;
  /** True when the layer is placed in the project frame. Default false (own frame). */
  readonly placed?: boolean;
  /**
   * False when the placement is horizontal only: the layer shares X/Y but its
   * vertical reference is unproven, so its Z stays on its own origin. Default
   * true, matching a fully verified placement.
   */
  readonly placedVertically?: boolean;
}

export interface SessionFrameInput {
  readonly projectOrigin: Vec3;
  readonly layers: readonly SessionFrameLayerInput[];
}

const AXES: ReadonlySet<FrameUpAxis> = new Set(['x', 'y', 'z']);

/**
 * Cap on the number of layer records a project frame may declare. One record per
 * loaded layer, so a real project has a handful; 512 is far beyond any genuine
 * frame while bounding how much a hostile file can make the validator allocate
 * and walk. Over-cap is refused, like any other self-inconsistent frame.
 */
export const MAX_FRAME_LAYERS = 512;

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every(isFiniteNumber);
}

function toVec3(v: Vec3): Vec3 {
  return [v[0], v[1], v[2]];
}

/**
 * Every way a declared frame contradicts itself, most structural first. An
 * empty list means the frame is internally consistent; it does NOT mean the
 * frame describes the scans currently open, which is a separate question the
 * scan-identity guard answers.
 */
export function validateSessionProjectFrame(frame: unknown): string[] {
  const reasons: string[] = [];
  if (typeof frame !== 'object' || frame === null || Array.isArray(frame)) {
    return ['the project frame is not an object'];
  }
  const raw = frame as Record<string, unknown>;
  const origin = raw.projectOrigin;
  if (!isVec3(origin)) {
    reasons.push('the project origin is not three finite numbers');
  }
  const layers = raw.layers;
  if (!Array.isArray(layers) || layers.length === 0) {
    reasons.push('the frame declares no layers');
    return reasons;
  }
  // Refuse an unbounded layer count up front, before the per-layer walk below —
  // a hostile frame can't make the validator chew through millions of records.
  if (layers.length > MAX_FRAME_LAYERS) {
    reasons.push(`the frame declares ${layers.length} layers, above the ${MAX_FRAME_LAYERS} cap`);
    return reasons;
  }
  const seen = new Set<string>();
  layers.forEach((entry, i) => {
    const where = `layer ${i + 1}`;
    if (typeof entry !== 'object' || entry === null) {
      reasons.push(`${where} is not a record`);
      return;
    }
    const l = entry as Record<string, unknown>;
    const id = l.layerId;
    if (typeof id !== 'string' || id.length === 0) {
      reasons.push(`${where} has no layer id`);
    } else if (seen.has(id)) {
      reasons.push(`duplicate layer id "${id}"`);
    } else {
      seen.add(id);
    }
    const named = typeof id === 'string' && id.length > 0 ? `layer "${id}"` : where;
    if (typeof l.sourceFingerprint !== 'string' || l.sourceFingerprint.length === 0) {
      reasons.push(`${named} has no source fingerprint`);
    }
    if (typeof l.sourceName !== 'string') {
      reasons.push(`${named} has no source name`);
    }
    if (typeof l.upAxis !== 'string' || !AXES.has(l.upAxis as FrameUpAxis)) {
      reasons.push(`${named} declares up axis ${JSON.stringify(l.upAxis)}; expected "x", "y" or "z"`);
    }
    const sourceOrigin = l.sourceOrigin;
    const sourceToProject = l.sourceToProject;
    if (!isVec3(sourceOrigin)) {
      reasons.push(`${named} has no finite source origin`);
    }
    if (!isVec3(sourceToProject)) {
      reasons.push(`${named} has no finite transform`);
    }
    if (!isVec3(origin) || !isVec3(sourceOrigin) || !isVec3(sourceToProject)) return;

    // The transform is derivable from the two origins, so it is checked rather
    // than believed. Per axis it may be the offset into the project frame, or
    // zero, the layer keeping its own frame on that axis, which is what a
    // horizontal-only placement does with Z.
    const delta: Vec3 = [
      sourceOrigin[0] - origin[0],
      sourceOrigin[1] - origin[1],
      sourceOrigin[2] - origin[2],
    ];
    for (let axis = 0; axis < 3; axis++) {
      const v = sourceToProject[axis];
      if (v !== delta[axis] && v !== 0) {
        reasons.push(
          `${named} declares a transform of ${v} on ${'XYZ'[axis]}, which neither places it `
            + `in the project frame (${delta[axis]}) nor leaves it in its own (0)`,
        );
      }
    }
    // A placement is applied to X and Y together. There is no such thing as a
    // layer that shares an easting but not a northing.
    if (delta[0] !== 0 && delta[1] !== 0) {
      const placedX = sourceToProject[0] === delta[0];
      const placedY = sourceToProject[1] === delta[1];
      if (placedX !== placedY) {
        reasons.push(`${named} is placed on one horizontal axis only`);
      }
    }
  });
  return reasons;
}

function refuse(reasons: readonly string[]): never {
  throw new Error(
    `Session project frame is inconsistent: ${reasons.join('; ')}. `
      + 'The file is not opened: the frame decides where every saved measurement '
      + 'and annotation is read back.',
  );
}

/** The scan an unsaved copy was made from, its fingerprint and the clip box, as a file states them; a value that is not a name, not a fingerprint or not six numbers is left out. */
export function unsavedCopyFrom(raw: Record<string, unknown>): { unsavedCopyOf?: string; unsavedCopyFingerprint?: string; unsavedCopyBox?: readonly number[] } {
  const { unsavedCopyOf: of, unsavedCopyBox: box } = raw;
  if (typeof of !== 'string' || of.length === 0 || of.length > 500) return {};
  const fingerprint = sessionContentFingerprint(raw.unsavedCopyFingerprint);
  return { unsavedCopyOf: of, ...(fingerprint ? { unsavedCopyFingerprint: fingerprint } : {}), ...(Array.isArray(box) && box.length === 6 && box.every(isFiniteNumber) ? { unsavedCopyBox: [...box] } : {}) };
}

/** Normalise a validated record: known fields only, Float64 copies, CRS re-parsed. */
function normalizeRecord(raw: Record<string, unknown>): SessionLayerRecord {
  const crs = parseResolvedCrs(raw.crs);
  const contentFingerprint = sessionContentFingerprint(raw.contentFingerprint);
  const record: SessionLayerRecord = {
    layerId: raw.layerId as string,
    sourceFingerprint: raw.sourceFingerprint as string,
    ...(contentFingerprint ? { contentFingerprint } : {}),
    ...(typeof raw.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(raw.sha256) ? { sha256: raw.sha256.toLowerCase() } : {}),
    sourceName: raw.sourceName as string,
    ...unsavedCopyFrom(raw),
    sourceOrigin: toVec3(raw.sourceOrigin as Vec3),
    sourceToProject: toVec3(raw.sourceToProject as Vec3),
    ...(crs ? { crs } : {}),
    upAxis: raw.upAxis as FrameUpAxis,
  };
  return record;
}

/**
 * Read a stored project frame, refusing an inconsistent one.
 *
 * Deliberately NOT the tolerant "drop what is malformed" path the display
 * fields use. Dropping a broken clip box costs a visual setting; dropping or
 * repairing a broken frame changes where saved geometry lands, with nothing on
 * screen to say it happened.
 */
export function parseSessionProjectFrame(raw: unknown): SessionProjectFrame {
  const reasons = validateSessionProjectFrame(raw);
  if (reasons.length > 0) refuse(reasons);
  const doc = raw as { projectOrigin: Vec3; layers: readonly Record<string, unknown>[] };
  return {
    projectOrigin: toVec3(doc.projectOrigin),
    layers: doc.layers.map(normalizeRecord),
  };
}

/**
 * The document form of a frame, refusing to write an inconsistent one. A
 * session this app writes has to be readable by the version that wrote it, so
 * the write side runs the same check as the read side.
 */
export function serializeSessionProjectFrame(frame: SessionProjectFrame): SessionProjectFrame {
  const reasons = validateSessionProjectFrame(frame);
  if (reasons.length > 0) refuse(reasons);
  return {
    projectOrigin: toVec3(frame.projectOrigin),
    layers: frame.layers.map((l) => normalizeRecord(l as unknown as Record<string, unknown>)),
  };
}

/**
 * Build a frame from the layers currently loaded, deriving each transform from
 * the origins rather than accepting one from the caller. Two sources for the
 * same number is how a frame becomes internally inconsistent.
 */
export function buildSessionProjectFrame(input: SessionFrameInput): SessionProjectFrame {
  const origin = input.projectOrigin;
  const layers = input.layers.map((l): SessionLayerRecord => {
    const placed = l.placed === true;
    const vertical = l.placedVertically !== false;
    const dx = l.sourceOrigin[0] - origin[0];
    const dy = l.sourceOrigin[1] - origin[1];
    const dz = l.sourceOrigin[2] - origin[2];
    const sourceToProject: Vec3 = placed ? [dx, dy, vertical ? dz : 0] : [0, 0, 0];
    return {
      layerId: l.layerId,
      sourceFingerprint: l.sourceFingerprint,
      ...(l.contentFingerprint ? { contentFingerprint: l.contentFingerprint } : {}),
      ...(l.sha256 ? { sha256: l.sha256 } : {}),
      sourceName: l.sourceName,
      ...(l.unsavedCopyOf ? { unsavedCopyOf: l.unsavedCopyOf, ...(l.unsavedCopyFingerprint ? { unsavedCopyFingerprint: l.unsavedCopyFingerprint } : {}), ...(l.unsavedCopyBox ? { unsavedCopyBox: l.unsavedCopyBox } : {}) } : {}),
      sourceOrigin: toVec3(l.sourceOrigin),
      sourceToProject,
      ...(l.crs ? { crs: l.crs } : {}),
      upAxis: l.upAxis,
    };
  });
  const frame: SessionProjectFrame = { projectOrigin: toVec3(origin), layers };
  const reasons = validateSessionProjectFrame(frame);
  if (reasons.length > 0) refuse(reasons);
  return frame;
}

/** One layer's record, or null when the frame does not contain it. */
export function frameLayer(
  frame: SessionProjectFrame,
  layerId: string | undefined,
): SessionLayerRecord | null {
  if (!layerId) return null;
  return frame.layers.find((l) => l.layerId === layerId) ?? null;
}

/**
 * The layer sitting on the project origin, when exactly one does: the layer
 * legacy work is attributed to. Null when none or several do, because "the
 * anchor" is then not a fact about this frame and guessing at it is how work
 * gets attributed to the wrong scan.
 */
export function frameAnchorLayerId(frame: SessionProjectFrame): string | null {
  const o = frame.projectOrigin;
  const on = frame.layers.filter(
    (l) => l.sourceOrigin[0] === o[0] && l.sourceOrigin[1] === o[1] && l.sourceOrigin[2] === o[2],
  );
  return on.length === 1 ? on[0].layerId : null;
}

/**
 * The frame with one layer removed.
 *
 * The project origin and every surviving record are carried across UNCHANGED.
 * that is the whole guarantee. Recomputing the origin from the remaining layers
 * would move every measurement that resolves through it, which is precisely the
 * failure the audit names: removing a layer must not move saved work.
 */
export function withoutFrameLayer(
  frame: SessionProjectFrame,
  layerId: string,
): SessionProjectFrame {
  const layers = frame.layers.filter((l) => l.layerId !== layerId);
  if (layers.length === frame.layers.length) return frame;
  if (layers.length === 0) {
    refuse(['the frame declares no layers once that one is removed']);
  }
  return { projectOrigin: frame.projectOrigin, layers };
}

/**
 * The frame with its layers in a different order. Order is presentation: the
 * records themselves are carried across untouched, so nothing that resolves
 * through the frame moves.
 */
export function withFrameLayerOrder(
  frame: SessionProjectFrame,
  order: readonly string[],
): SessionProjectFrame {
  const byId = new Map(frame.layers.map((l) => [l.layerId, l]));
  if (order.length !== frame.layers.length || new Set(order).size !== order.length) {
    throw new Error(
      'Layer order must name every layer in the frame exactly once; '
        + `got ${order.length} for ${frame.layers.length} layers.`,
    );
  }
  const layers: SessionLayerRecord[] = [];
  for (const id of order) {
    const layer = byId.get(id);
    if (!layer) {
      throw new Error(`Layer order names "${id}", which is not in the frame.`);
    }
    layers.push(layer);
  }
  return { projectOrigin: frame.projectOrigin, layers };
}

/** One piece of saved work, for the cross-check below. */
export interface OwnedItemRef {
  readonly id: string;
  readonly owner?: WorkOwnership;
}

/**
 * Refuse a session whose work names a layer its own frame does not contain.
 *
 * An owner pointing at nothing is not a tolerable gap: read back, that work
 * either vanishes or gets re-homed onto whichever layer is open, and both are
 * silent. The file is internally inconsistent, so it is refused the same way an
 * inconsistent transform is.
 */
export function assertOwnershipWithinFrame(
  frame: SessionProjectFrame,
  items: readonly OwnedItemRef[],
  kind: string,
): void {
  const ids = new Set(frame.layers.map((l) => l.layerId));
  const orphans = items.filter(
    (i) => i.owner?.frame === 'source-local' && !ids.has(i.owner.layerId ?? ''),
  );
  if (orphans.length === 0) return;
  const named = orphans
    .slice(0, 3)
    .map((o) => `${o.id} → ${o.owner?.layerId ?? '(none)'}`)
    .join(', ');
  throw new Error(
    `Session ${kind} name a layer the project frame does not contain (${named}). `
      + 'The file is not opened: work without its layer would be read in whatever '
      + 'frame is open.',
  );
}

// --- moving work between frames ----------------------------------------------

/**
 * A measurement with every stored coordinate moved by `d`. Elevation-only
 * values move by the component along the axis they were cut along
 * (`derivedUpAxis`), else `upAxis`.
 */
export function shiftMeasurement(m: Measurement, d: Vec3, upAxis: 'y' | 'z'): Measurement {
  if (d[0] === 0 && d[1] === 0 && d[2] === 0) return { ...m, points: m.points.map((p) => [p[0], p[1], p[2]]) };
  const elev = (m.derivedUpAxis ?? upAxis) === 'z' ? d[2] : d[1];
  const next: Measurement = { ...m, points: m.points.map((p) => [p[0] + d[0], p[1] + d[1], p[2] + d[2]]) };
  if (m.profileChart) {
    next.profileChart = m.profileChart.map((s) => ({ ...s, height: Number.isFinite(s.height) ? s.height + elev : s.height }));
  }
  if (m.volume) next.volume = { ...m.volume, referenceZ: m.volume.referenceZ + elev };
  return next;
}

/** An annotation with its local anchor and jump-to camera moved by `d`. Its world position does not move. */
export function shiftAnnotation(a: Annotation, d: Vec3): Annotation {
  const next: Annotation = {
    ...a,
    localPosition: { x: a.localPosition.x + d[0], y: a.localPosition.y + d[1], z: a.localPosition.z + d[2] },
  };
  if (a.cameraState) {
    const c = a.cameraState;
    next.cameraState = {
      ...c,
      position: [c.position[0] + d[0], c.position[1] + d[1], c.position[2] + d[2]],
      target: [c.target[0] + d[0], c.target[1] + d[1], c.target[2] + d[2]],
    };
  }
  return next;
}

/**
 * A saved view with its camera moved by `d`, and its clip box by `clipBy`: by
 * `d` too, unless the box is on another scan (`SavedView.clipLayerId`).
 */
export function shiftSavedView(v: SavedView, d: Vec3, clipBy: Vec3 = v.clipLayerId ? [0, 0, 0] : d): SavedView {
  const move = (p: Vec3): [number, number, number] => [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
  return {
    ...v,
    camera: { ...v.camera, position: move(v.camera.position), target: move(v.camera.target) },
    ...(v.clip ? { clip: shiftClip(v.clip, clipBy) } : {}),
  };
}

/** A clip box moved by `d`. */
export function shiftClip(c: ClipBox, d: Vec3): ClipBox {
  const move = (p: Vec3): [number, number, number] => [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
  return { ...c, box: { min: move(c.box.min), max: move(c.box.max) } };
}

/**
 * A saved view held for a scan that is not open, local to that layer record's
 * source origin. A clip box on another scan (`view.clipLayerId`) is local to the
 * source origin of that scan's record.
 */
export interface HeldView {
  readonly layerId: string;
  readonly view: SavedView;
}

/** The layer records a held view is read through: its camera's, and its clip box's when that is another. */
export function heldViewLayers(v: HeldView): string[] {
  return [v.layerId, ...(v.view.clipLayerId ? [v.view.clipLayerId] : [])];
}

/** A view as the saved-view list holds it. */
interface ListedView {
  name: string;
  pose: SavedView['camera'];
  state?: ViewStateBundle;
  scan?: SessionLayerRecord | null;
  clipScans?: readonly SessionLayerRecord[];
  importedFrom?: readonly ViewOrigin[];
}

/** A saved view with the records of the scans it is placed on (`StoredView.scan`, `StoredView.clipScans`). */
export type PlacedView = Omit<SavedView, 'layerId' | 'clipLayerId'> & { readonly scan?: SessionLayerRecord | null; readonly clipScans?: readonly SessionLayerRecord[] };

/** A placed view as the saved-view list holds it. */
export function listedView({ name, camera, scan, clipScans, importedFrom, ...state }: PlacedView): ListedView {
  return { name, pose: camera, state: buildViewState(state), ...(scan !== undefined ? { scan } : {}), ...(clipScans && state.clip ? { clipScans } : {}), ...(importedFrom ? { importedFrom } : {}) };
}

/** The scan the clip box of a view is on: its own first one, which is the one a session keeps, else the scan of the camera. */
const boxScansOf = (v: { readonly scan?: SessionLayerRecord | null; readonly clipScans?: readonly SessionLayerRecord[] }): string =>
  (v.clipScans ?? (v.scan ? [v.scan] : []))[0]?.layerId ?? '';

/** Whether the view in the list under the name `listed` can be the view `name`: a name that is taken gets a number, as in "Slope (2)". */
export const listedAs = (listed: string, name: string): boolean =>
  listed === name || (listed.startsWith(`${name} (`) && /^\d+\)$/.test(listed.slice(name.length + 2)));

/**
 * The saved-view list with `views` added after it. A name already in the list
 * gets a number. A view already listed on the same scan, with the same name
 * (or that name with the number a list adds, as in "Slope (2)"), camera, lens,
 * projection, display state and scan of the clip box, is not added again: the
 * listed one gains what only the other states, and stands for it
 * (`importedFrom`).
 */
export function withSavedViews<V extends ListedView>(list: readonly V[], views: readonly PlacedView[]): Array<V | ListedView> {
  const out: Array<V | ListedView> = [...list];
  const used = new Set(list.map((v) => v.name));
  const spot = (scan: SessionLayerRecord, c: SavedView['camera']): string => [scan.layerId, ...[...c.position, ...c.target].map((x) => Math.round(x * 1e4))].join();
  /** The places in the list of the views at each spot. */
  const listed = new Map<string, number[]>();
  list.forEach((v, i) => { if (v.scan) { const k = spot(v.scan, v.pose); listed.set(k, [...(listed.get(k) ?? []), i]); } });
  // The next number to try for each name, so many views with one name stay fast.
  const next = new Map<string, number>();
  for (const view of views) {
    const { name, camera, scan } = view;
    const copies = (scan && listed.get(spot(scan, camera)) || []).filter((i) => {
      const v = out[i]!;
      // Two clip boxes on different scans are two views, whatever their numbers.
      const oneBox = !v.state?.clip || !view.clip || boxScansOf(v) === boxScansOf(view);
      return listedAs(v.name, name) && oneBox && sameViewStyle({ ...v.state, camera: v.pose }, view);
    });
    if (copies.length > 0) {
      const lacks = copies.map((i) => styleMissing(out[i]!.state ?? {}, view));
      const whole = lacks.indexOf(null);
      const at = copies[Math.max(whole, 0)]!;
      const more = whole < 0 ? lacks[0] : null;
      const v = out[at]!;
      if (more || view.importedFrom) {
        out[at] = {
          ...v,
          ...(more ? { state: { ...v.state, ...more } } : {}),
          ...(more?.clip ? { clipScans: view.clipScans } : {}),
          ...(view.importedFrom ? { importedFrom: [...(v.importedFrom ?? []), ...view.importedFrom] } : {}),
        };
      }
      continue;
    }
    let free = name;
    let n = next.get(name) ?? 2;
    while (used.has(free)) {
      free = `${name} (${n})`;
      n++;
    }
    next.set(name, n);
    used.add(free);
    out.push({ ...listedView(view), name: free });
  }
  return out;
}

/**
 * Restored work whose layer is not open: kept exactly as the file stated it,
 * with the frame records it is read through, so the next save writes it back.
 */
export interface HeldSessionWork {
  readonly upAxis: 'y' | 'z';
  /** The project origin of the file the work came from. */
  readonly projectOrigin: Vec3;
  /** The records of every layer the held work names. */
  readonly layers: readonly SessionLayerRecord[];
  readonly measurements: readonly Measurement[];
  readonly annotations: readonly Annotation[];
  /** Views saved on a scan that is not open. Absent when there are none. */
  readonly views?: readonly HeldView[];
  /** The ids of records with work that was taken out of the scene when their layer was removed. */
  readonly fromScene?: readonly string[];
}

/**
 * Whether a session's summary is of a scan streamed beside static layers. A
 * file that does not state that scan's render origin shows it by an up frame,
 * written only with a static layer active, beside a summary without bounds,
 * which a static layer's always has.
 */
export function streamedBesideLayers(session: { readonly scanSummary?: { readonly streamOrigin?: Vec3; readonly boundsMin?: Vec3 }; readonly upFrame?: unknown }): boolean {
  const s = session.scanSummary;
  return !!s && (!!s.streamOrigin || (!s.boundsMin && !!session.upFrame));
}

/** The origin a record's project-frame work is local to: `sourceOrigin - sourceToProject`. */
export function recordBase(r: SessionLayerRecord): Vec3 {
  return [r.sourceOrigin[0] - r.sourceToProject[0], r.sourceOrigin[1] - r.sourceToProject[1], r.sourceOrigin[2] - r.sourceToProject[2]];
}

/** Whether two layer records are of one file read at any density: its sampled content, name and declared point count. */
const sameSampledFile = (a: SessionLayerRecord, b: SessionLayerRecord): boolean =>
  isPreviewRecord(a.layerId) === isPreviewRecord(b.layerId) && !!a.contentFingerprint && a.contentFingerprint === b.contentFingerprint
  && nameAndCount(a.sourceFingerprint) === nameAndCount(b.sourceFingerprint);

export const sameOrigin = (a: Vec3, b: Vec3): boolean => [0, 1, 2].every((k) => Math.abs(a[k]! - b[k]!) <= 1e-6);

/**
 * Whether the origin in a record differs from the origin of a layer only on axes
 * where the record states 0. A session of version 0.7.2 or earlier states 0 for a
 * point list with rows 0 0 0; the reader takes the origin from the other points
 * (`sanitizeCloud.ts`). The sampled content has to be the same. A record without
 * sampled content, as in version 0.7.0, is compared by key: `key`, the layer's,
 * is written about 0, where the extents are Float32 coordinates, and has to equal
 * the key of the record.
 */
export function recordedAtZero(rec: SessionLayerSource, l: { readonly contentFingerprint?: string; readonly sourceOrigin: Vec3 | null }, key: string): boolean {
  const [from, at] = [l.sourceOrigin, rec.sourceOrigin];
  if (!from?.every((v, k) => at[k] === 0 || Math.abs(v - at[k]!) <= 1e-6)) return false;
  if (rec.contentFingerprint) return rec.contentFingerprint === l.contentFingerprint;
  const parts = key.split('\0');
  from.forEach((v, k) => { if (at[k] === 0 && v !== 0) parts[3 + k] = Math.fround(Number(parts[3 + k])).toFixed(6); });
  parts[9] = at.map((c) => c.toFixed(3)).join(',');
  return parts.join('\0') === rec.sourceFingerprint;
}

/** Whether a record has the key of a layer or, when it states no sampled content, that key written about 0 ({@link recordedAtZero}). */
export const sameKey = (rec: SessionLayerSource, l: Parameters<typeof recordedAtZero>[1], key: string): boolean =>
  key === rec.sourceFingerprint || (!rec.contentFingerprint && recordedAtZero(rec, l, key));

/**
 * Write held work into the frame being saved.
 *
 * A held layer's record is re-expressed against the new project origin with the
 * same placement it had (horizontal and vertical placement kept as recorded),
 * and its work is moved by exactly the change of the origin it is local to, so
 * every world coordinate is unchanged. When one layer of the new frame carries
 * the same source (fingerprint, origin and axis, or the same file read at another
 * density, its record at zero included), the held work is that layer's and is
 * written under its id, with no second record. The layer
 * with the record's own id is taken before another copy of the file.
 */
export function carryHeldSessionWork(
  frame: SessionProjectFrame,
  held: HeldSessionWork,
): { readonly frame: SessionProjectFrame; readonly measurements: Measurement[]; readonly annotations: Annotation[]; readonly views: SavedView[] } {
  const P = frame.projectOrigin;
  const P1 = held.projectOrigin;
  const taken = new Set(frame.layers.map((l) => l.layerId));
  const added: SessionLayerRecord[] = [];
  const idOf = new Map<string, string>();
  const oldRec = new Map(held.layers.map((r) => [r.layerId, r]));
  const newRec = new Map<string, SessionLayerRecord>();
  for (const r of held.layers) {
    // Work on another revision keeps its own record, so a later restore still asks.
    const alike = frame.layers.filter((l) => (sameKey(r, l, l.sourceFingerprint) ? !sessionContentsDiffer(l.contentFingerprint, r.contentFingerprint) : sameSampledFile(l, r)) && (sameOrigin(l.sourceOrigin, r.sourceOrigin) || recordedAtZero(r, l, l.sourceFingerprint)) && l.upAxis === r.upAxis);
    const byDigest = alike.filter((l) => l.sha256 === r.sha256);
    const same = alike.find((l) => l.layerId === r.layerId && (!l.sha256 || !r.sha256 || l.sha256 === r.sha256)) ?? (byDigest.length === 1 ? byDigest[0] : undefined);
    if (same) {
      idOf.set(r.layerId, same.layerId);
      newRec.set(r.layerId, same);
      continue;
    }
    // Views and work of a streamed large file always go through its file origin.
    const streamed = isPreviewRecord(r.layerId);
    const placedH = streamed || r.sourceToProject[0] !== 0 || r.sourceToProject[1] !== 0
      || (r.sourceOrigin[0] === P1[0] && r.sourceOrigin[1] === P1[1]);
    const placedV = streamed || r.sourceToProject[2] !== 0 || r.sourceOrigin[2] === P1[2];
    let id = r.layerId;
    while (taken.has(id)) id = `${id}~held`;
    taken.add(id);
    const rec: SessionLayerRecord = {
      ...r,
      layerId: id,
      sourceToProject: [
        placedH ? r.sourceOrigin[0] - P[0] : 0,
        placedH ? r.sourceOrigin[1] - P[1] : 0,
        placedV ? r.sourceOrigin[2] - P[2] : 0,
      ],
    };
    idOf.set(r.layerId, id);
    newRec.set(r.layerId, rec);
    added.push(rec);
  }
  const rename = (v: string): string => idOf.get(v) ?? v;
  /** Old and new origin the stored coordinates are local to. */
  const shiftFor = (owner: WorkOwnership | undefined): Vec3 => {
    if (!owner) return [P1[0] - P[0], P1[1] - P[1], P1[2] - P[2]];
    const o = owner.layerId ? oldRec.get(owner.layerId) : undefined;
    const n = owner.layerId ? newRec.get(owner.layerId) : undefined;
    if (!o || !n) return [0, 0, 0];
    const from = owner.frame === 'project' ? recordBase(o) : o.sourceOrigin;
    const to = owner.frame === 'project' ? recordBase(n) : n.sourceOrigin;
    return [from[0] - to[0], from[1] - to[1], from[2] - to[2]];
  };
  const owned = <T extends { owner?: WorkOwnership }>(x: T): T =>
    x.owner?.layerId ? { ...x, owner: { ...x.owner, layerId: rename(x.owner.layerId) } } : x;
  const measurements = held.measurements.map((m) => {
    const next = owned(shiftMeasurement(m, shiftFor(m.owner), held.upAxis));
    if (m.pickLayers) next.pickLayers = m.pickLayers.map(rename);
    if (m.profileProvenance) {
      next.profileProvenance = { ...m.profileProvenance, sources: m.profileProvenance.sources.map((x) => ({ ...x, layerId: rename(x.layerId) })) };
    }
    return next;
  });
  const annotations = held.annotations.map((a) => owned(shiftAnnotation(a, shiftFor(a.owner))));
  const views = (held.views ?? []).flatMap(({ layerId, view }) => {
    const o = oldRec.get(layerId)?.sourceOrigin;
    const n = newRec.get(layerId);
    if (!o || !n) return [];
    const move = (from: Vec3, r: SessionLayerRecord): Vec3 => { const to = recordBase(r); return [from[0] - to[0], from[1] - to[1], from[2] - to[2]]; };
    const box = view.clipLayerId ? newRec.get(view.clipLayerId) : undefined;
    if (!view.clipLayerId || !box) return [{ ...shiftSavedView(view, move(o, n)), layerId: rename(layerId) }];
    return [{ ...shiftSavedView(view, move(o, n), move(oldRec.get(view.clipLayerId)!.sourceOrigin, box)), layerId: rename(layerId), clipLayerId: box.layerId }];
  });
  return { frame: added.length > 0 ? { projectOrigin: P, layers: [...frame.layers, ...added] } : frame, measurements, annotations, views };
}
