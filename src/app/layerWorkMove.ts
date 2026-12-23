/**
 * layerWorkMove.ts: the work on a layer follows it to another scene origin.
 *
 * A layer is drawn from its file's origin, or from the project's when its
 * coordinate system places it in the shared frame. Measurements, annotations
 * and saved views are local to that origin, so they are moved by the change
 * whenever the origin changes, and their survey positions stay. The move is a
 * float64 shift. The annotations an undo or a redo step holds move with the
 * list. A deleted measurement on a layer that moved is not brought back by an
 * Undo; one on another layer is. The work of a layer that closed moves when its
 * file opens again, and names the record it is open under then. The camera and the clip
 * box are moved by `sceneFollow.ts`.
 */
import type { Viewer } from '../render/Viewer';
import type { Annotation } from '../render/annotate/types';
import type { Measurement } from '../render/measure/types';
import { shiftAnnotation, shiftMeasurement, shiftSavedView, recordBase, type SessionLayerRecord } from '../io/sessionFrame';
import type { StoredView } from './appContext';
import type { MovedLayer } from './drawnLayers';
import { isPreviewRecord } from '../io/previewRecord';
import { handOverLayerWork, ownByStream, ownerIdsOf, relabelWorkLayer } from './measurementOwnership';
import { drawnFrom } from './sceneFollow';
import { openLayerRecord } from './sessionViewFrame';

type Vec3 = readonly [number, number, number];

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const alike = (a: Vec3, b: Vec3): boolean => minus(a, b).every((c) => Math.abs(c) < 1e-6);

export interface LayerWorkMoveDeps {
  readonly viewer: Viewer;
  readonly identity: Parameters<typeof openLayerRecord>[1];
  readonly views: readonly StoredView[];
  readonly showToast: (message: string) => void;
}

/** Move the work on each of `moved` with its layer. Work that also names another scan stays, and is counted in a message. */
export function moveLayerWork(moved: readonly MovedLayer[], deps: LayerWorkMoveDeps): void {
  const { viewer } = deps;
  const { measure, annotate } = viewer;
  /** By the record id the work names. */
  const by = new Map<string, { readonly d: Vec3; readonly from: Vec3; readonly record: SessionLayerRecord; readonly again: boolean }>();
  for (const { id, from, to, reopened } of moved) {
    const record = reopened?.record ?? openLayerRecord(viewer, deps.identity, id);
    if (record) by.set(reopened?.was ?? record.layerId, { d: minus(from, to), from, record, again: reopened !== undefined });
  }
  // Work that names no scan is on the one that is open.
  const [only, second] = viewer.clouds();
  const lone = only !== undefined && second === undefined && !viewer.streamingCloud ? deps.identity.recordFor?.(only)?.layerId : undefined;
  // A layer that has just opened has none.
  const sole = lone !== undefined && by.get(lone)?.again ? undefined : lone;
  const names = new Set<string>();
  let again = true;
  let left = 0;
  const layerOf = (ids: readonly string[]): string | undefined => {
    const all = ids.length > 0 ? ids : sole ? [sole] : [];
    const [id] = all;
    const on = all.map((i) => by.get(i));
    const at = on.find((m) => m !== undefined && !alike(m.d, [0, 0, 0]));
    if (id === undefined || !at) return undefined;
    if (on.every((m) => m !== undefined && alike(m.d, at.d))) return id;
    for (const m of on) if (m) { names.add(m.record.sourceName); again = again && m.again; }
    left++;
    return undefined;
  };
  /** A note that names no layer is on the file it names, when its survey position says it was drawn from there. */
  const noteLayer = (a: Annotation): string | undefined => {
    const w = a.worldPosition;
    if (a.owner?.layerId || !w || sole) return undefined;
    const l = a.localPosition;
    return [...by].find(([, m]) => m.record.sourceName === a.layerId && alike([w.x - l.x, w.y - l.y, w.z - l.z], m.from))?.[0];
  };
  const owned = <T extends Measurement | Annotation>(x: T, id: string): T =>
    x.owner?.layerId ? { ...x, owner: { ...x.owner, frame: 'project' as const } } : x.owner || id !== sole ? { ...x, owner: { layerId: id, frame: 'project' as const } } : x;

  /** The work a layer left goes on the record its file is open under. */
  const renamedOf = (x: Measurement | Annotation): string[] =>
    [...new Set([...ownerIdsOf(x), ...(x.owner?.layerId ? [x.owner.layerId] : [])])].filter((id) => (by.get(id)?.record.layerId ?? id) !== id);
  const rename = <T extends Measurement | Annotation>(item: T): T => {
    const from = renamedOf(item);
    if (from.length === 0) return item;
    const x = { ...item };
    for (const was of from) {
      const { layerId } = by.get(was)!.record;
      relabelWorkLayer([x], was, layerId);
      if (!isPreviewRecord(layerId)) { if (x.owner?.layerId === layerId) x.owner = { ...x.owner, frame: 'project' }; }
      else if (ownerIdsOf(x).every((id) => id === layerId)) ownByStream([x], layerId);
    }
    return x;
  };
  const isOn = (x: Measurement | Annotation): boolean => {
    const ids = ownerIdsOf(x);
    return ids.length > 0 ? ids.some((id) => by.has(id)) : sole !== undefined && by.has(sole);
  };

  // Loading a list drops the shape being drawn and closes the open card, on whichever scan they are.
  if (measure.drafting && (moved.some((m) => !m.reopened) || measure.getMeasurements().some(isOn))) measure.finishCurrent();
  const notes = annotate.getAnnotations().some((a) => isOn(a) || noteLayer(a) !== undefined);
  annotate.settleCard((id) => notes || (id === null ? sole !== undefined && by.has(sole) : by.has(id)));
  let changed = false;
  const measurements = measure.getMeasurements().map((m) => {
    const id = layerOf(ownerIdsOf(m));
    changed = changed || id !== undefined || renamedOf(m).length > 0;
    if (id === undefined) return rename(m);
    const { d, record } = by.get(id)!;
    return rename(shiftMeasurement(owned(m, id), d, record.upAxis === 'y' ? 'y' : 'z'));
  });
  const elsewhere = new Set([...by].filter(([id, m]) => !alike(m.d, [0, 0, 0]) || m.record.layerId !== id).map(([id]) => id));
  /** Whether a layer the work is on moved, or is open under another record. Work that names none may be on any layer. */
  const displaced = (x: Measurement): boolean => {
    const ids = ownerIdsOf(x);
    if (ids.length === 0) return sole ? elsewhere.has(sole) : elsewhere.size > 0;
    return ids.some((id) => elsewhere.has(id));
  };
  measure.layersMoved(changed ? measurements : null, displaced);
  annotate.moveAnnotations((a) => {
    const id = noteLayer(a) ?? layerOf(ownerIdsOf(a));
    return rename(id === undefined ? a : shiftAnnotation(owned(a, id), by.get(id)!.d));
  });
  // A view keeps the origins its camera and its clip box are drawn from in its records.
  let boxesLeft = 0;
  const drawnAs = (s: SessionLayerRecord): SessionLayerRecord => by.get(s.layerId)?.record ?? s;
  for (const v of deps.views) {
    const on = v.clipScans ?? (v.scan ? [v.scan] : []);
    const box = v.state?.clip;
    if (box && on.length > 0) {
      const [d, ...rest] = on.map((s) => minus(recordBase(s), recordBase(drawnAs(s))));
      if (rest.every((m) => alike(m, d!))) v.state = { ...v.state, clip: shiftSavedView({ name: v.name, camera: v.pose, clip: box }, d!).clip };
      else {
        boxesLeft++;
        for (const s of on) { const m = by.get(s.layerId); if (m) { names.add(m.record.sourceName); again = again && m.again; } }
      }
    }
    if (v.clipScans) v.clipScans = v.clipScans.map(drawnAs);
    if (!v.scan) continue;
    v.pose = shiftSavedView({ name: v.name, camera: v.pose }, minus(recordBase(v.scan), recordBase(drawnAs(v.scan)))).camera;
    v.scan = drawnAs(v.scan);
  }
  if (left + boxesLeft > 0) {
    const files = [...names].map((n) => `“${n}”`).join(' and ');
    const one = left + boxesLeft === 1;
    const what = [
      ...(left > 0 ? [`${left} measurement${left === 1 ? '' : 's'}`] : []),
      ...(boxesLeft > 0 ? [boxesLeft === 1 ? 'the clip box of 1 saved view' : `the clip boxes of ${boxesLeft} saved views`] : []),
    ].join(' and ');
    const why = again ? `than before ${names.size === 1 ? 'it was' : 'they were'} removed` : `under ${names.size === 1 ? 'its' : 'their'} new coordinate system`;
    deps.showToast(`${files} ${names.size === 1 ? 'is' : 'are'} drawn at another place in the scene ${why}, and the work on ${names.size === 1 ? 'it' : 'them'} moved with ${names.size === 1 ? 'it' : 'them'}. `
      + `${what[0]!.toUpperCase()}${what.slice(1)} ${one ? 'names' : 'name'} another scan too, so ${one ? 'it' : 'they'} did not move. Check ${one ? 'it' : 'them'}, or measure again.`);
  }
}

/**
 * Hand a reloaded layer's work to its replacement (`handOverLayerWork`). The
 * replacement may be drawn from another origin, when the coordinate system
 * picked for the layer does not reach it, so the work moves with it.
 */
export function handOverLayer(
  deps: Omit<LayerWorkMoveDeps, 'identity'> & { readonly identity: LayerWorkMoveDeps['identity'] & Parameters<typeof handOverLayerWork>[0] },
  fromViewerId: string,
  toViewerId: string,
  rows?: Parameters<typeof handOverLayerWork>[4],
): boolean {
  const { viewer } = deps;
  const from = drawnFrom(viewer, fromViewerId);
  const to = drawnFrom(viewer, toViewerId);
  return handOverLayerWork(deps.identity, viewer, fromViewerId, toViewerId, rows, deps.views, () => {
    if (from && to && !alike(from, to)) moveLayerWork([{ id: toViewerId, from, to }], deps);
  });
}
