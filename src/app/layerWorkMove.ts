/**
 * layerWorkMove.ts: the work on a layer follows it to another scene origin.
 *
 * A layer is drawn from its file's origin, or from the project's when its
 * coordinate system places it in the shared frame. Measurements, annotations,
 * saved views, the camera and the clip box are local to that origin, so they
 * are moved by the change whenever the origin changes, and their survey
 * positions stay. The move is a float64 shift. The work of a layer that closed
 * moves when its file opens again, and names the record it is open under then.
 */
import type { Viewer } from '../render/Viewer';
import type { Annotation } from '../render/annotate/types';
import type { Measurement } from '../render/measure/types';
import { shiftAnnotation, shiftMeasurement, shiftSavedView, recordBase, type SessionLayerRecord } from '../io/sessionFrame';
import type { StoredView } from './appContext';
import type { MovedLayer } from './drawnLayers';
import { isPreviewRecord } from '../io/previewRecord';
import { handOverLayerWork, ownByStream, ownerIdsOf, relabelWorkLayer } from './measurementOwnership';
import { openLayerRecord } from './sessionViewFrame';

type Vec3 = readonly [number, number, number];

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const alike = (a: Vec3, b: Vec3): boolean => minus(a, b).every((c) => Math.abs(c) < 1e-6);

export interface LayerWorkMoveDeps {
  readonly viewer: Viewer;
  readonly identity: Parameters<typeof openLayerRecord>[1];
  readonly views: readonly StoredView[];
  readonly activeId: string | null;
  /** Mirrors the clip box in its panel. */
  readonly clipPanel?: { setState(clip: NonNullable<ReturnType<Viewer['getClip']>>): void };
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
  const rename = <T extends Measurement | Annotation>(x: T): T => {
    for (const was of renamedOf(x)) {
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
  if (changed) measure.loadMeasurements(measurements);
  changed = false;
  const annotations = annotate.getAnnotations().map((a) => {
    const id = noteLayer(a) ?? layerOf(ownerIdsOf(a));
    changed = changed || id !== undefined || renamedOf(a).length > 0;
    return rename(id === undefined ? a : shiftAnnotation(owned(a, id), by.get(id)!.d));
  });
  if (changed) annotate.loadAnnotations(annotations);
  // An undo step must not bring a note back at the place its layer was drawn before.
  else annotate.forgetHistoryOf(isOn);
  // A view keeps the origin it is drawn from in its record.
  for (const v of deps.views) {
    const to = v.scan ? by.get(v.scan.layerId)?.record : undefined;
    if (!v.scan || !to) continue;
    const { camera, clip } = shiftSavedView({ name: v.name, camera: v.pose, ...(v.state?.clip ? { clip: v.state.clip } : {}) }, minus(recordBase(v.scan), recordBase(to)));
    v.pose = camera;
    if (clip) v.state = { ...v.state, clip };
    v.scan = to;
  }
  // The camera and the clip box are on the streamed scan while one is open, else on the active layer.
  // They were not on a layer that was closed.
  const active = viewer.streamingCloud ? undefined : moved.find((m) => m.id === deps.activeId && !m.reopened);
  if (active) {
    const d = minus(active.from, active.to);
    viewer.moveCameraBy(d);
    const clip = viewer.getClip();
    if (clip) {
      const at = (p: Vec3): [number, number, number] => [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
      const next = { ...clip, box: { min: at(clip.box.min), max: at(clip.box.max) } };
      viewer.setClip(next);
      deps.clipPanel?.setState(next);
    }
  }
  if (left > 0) {
    const files = [...names].map((n) => `“${n}”`).join(' and ');
    const one = left === 1;
    const why = again ? `than before ${names.size === 1 ? 'it was' : 'they were'} removed` : `under ${names.size === 1 ? 'its' : 'their'} new coordinate system`;
    deps.showToast(`${files} ${names.size === 1 ? 'is' : 'are'} drawn at another place in the scene ${why}, and the work on ${names.size === 1 ? 'it' : 'them'} moved with ${names.size === 1 ? 'it' : 'them'}. `
      + `${left} measurement${one ? ' names' : 's name'} another scan too, so ${one ? 'it' : 'they'} did not move. Check ${one ? 'it' : 'them'}, or measure again.`);
  }
}

/**
 * Hand a reloaded layer's work to its replacement (`handOverLayerWork`). The
 * replacement may be drawn from another origin, when the coordinate system
 * picked for the layer does not reach it, so the work moves with it.
 */
export function handOverLayer(
  deps: Omit<LayerWorkMoveDeps, 'activeId' | 'clipPanel' | 'identity'> & { readonly identity: LayerWorkMoveDeps['identity'] & Parameters<typeof handOverLayerWork>[0] },
  fromViewerId: string,
  toViewerId: string,
  rows?: Parameters<typeof handOverLayerWork>[4],
): boolean {
  const { viewer } = deps;
  const at = (id: string): Vec3 | null => {
    const so = viewer.getCloud(id)?.sourceOrigin;
    return so ? minus([so[0], so[1], so[2]], viewer.layerProjectOffset(id) ?? [0, 0, 0]) : null;
  };
  const from = at(fromViewerId);
  const to = at(toViewerId);
  return handOverLayerWork(deps.identity, viewer, fromViewerId, toViewerId, rows, deps.views, () => {
    // The camera is on the replacement already.
    if (from && to && !alike(from, to)) moveLayerWork([{ id: toViewerId, from, to }], { ...deps, activeId: null });
  });
}
