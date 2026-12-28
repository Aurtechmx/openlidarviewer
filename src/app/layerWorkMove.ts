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
 * file opens again, and names the record it is open under then. The shape being
 * drawn stays open and moves with its layer; one with points on scans that moved
 * apart, or on a scan that is not open, is cleared with a message. The shape an
 * Undo of a save opens again has each point where its scan is drawn. The card of
 * a new note stays open and goes on when its layer is read again at another
 * density, and when the file it names opens again under another record or from
 * another origin. The camera and the clip box are moved by `sceneFollow.ts`.
 */
import type { Viewer } from '../render/Viewer';
import type { Annotation } from '../render/annotate/types';
import { scansByPoint, type OpenShape } from '../render/measure/openShape';
import type { Measurement } from '../render/measure/types';
import { shiftAnnotation, shiftMeasurement, shiftSavedView, recordBase, type SessionLayerRecord } from '../io/sessionFrame';
import type { StoredView } from './appContext';
import type { MovedLayer } from './drawnLayers';
import { isPreviewRecord, streamRecordOf } from '../io/previewRecord';
import { handOverLayerWork, ownByStream, ownerIdsOf, pickedScanId, relabelWorkLayer } from './measurementOwnership';
import { drawnFrom } from './sceneFollow';
import { openLayerRecord } from './sessionViewFrame';

type Vec3 = readonly [number, number, number];

const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const plus = (a: Vec3, b: Vec3): [number, number, number] => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const alike = (a: Vec3, b: Vec3): boolean => minus(a, b).every((c) => Math.abs(c) < 1e-6);
const NOT_MOVED: Vec3 = [0, 0, 0];

export interface LayerWorkMoveDeps {
  readonly viewer: Viewer;
  readonly identity: Parameters<typeof openLayerRecord>[1];
  readonly views: readonly StoredView[];
  readonly showToast: (message: string) => void;
  /** In a hand-over: the record id that work made on the replacement names until then. That scan is open and stays. */
  readonly copy?: string;
}

/**
 * The card of a new note goes on with the scan that takes the place of the one
 * its point was picked on: it stays open, and Save makes the note at the same
 * survey position there. `next` gives that scan by the record id of the one
 * before it. True when the card is on one of them.
 */
function cardGoesOn({ viewer, identity }: LayerWorkMoveDeps, next: (was: string) => { readonly id: string; readonly d: Vec3 } | undefined): boolean {
  const { annotate } = viewer;
  const picked = annotate.draftScan;
  if (picked === undefined) return false;
  const was = pickedScanId(viewer, (id) => identity.recordFor?.(id)?.layerId ?? null, picked) ?? annotate.cardLayer;
  const to = was === null ? undefined : next(was);
  if (!to) return false;
  const cloud = viewer.getCloud(to.id);
  const scan = cloud ?? viewer.streamingCloud;
  // A point picked on the copy before the hand-over is drawn from there already.
  annotate.moveDraft(cloud ? { pickedCloud: cloud } : { pickedStream: scan }, scan === picked ? NOT_MOVED : to.d);
  return true;
}

/** Move the work on each of `moved` with its layer. Work that also names another scan stays, and is counted in a message. */
export function moveLayerWork(moved: readonly MovedLayer[], deps: LayerWorkMoveDeps): void {
  const { viewer } = deps;
  const { measure, annotate } = viewer;
  /** By the record id the work names. */
  const by = new Map<string, { readonly id: string; readonly d: Vec3; readonly from: Vec3; readonly record: SessionLayerRecord; readonly again: boolean }>();
  for (const { id, from, to, reopened } of moved) {
    const record = reopened?.record ?? openLayerRecord(viewer, deps.identity, id);
    if (record) by.set(reopened?.was ?? record.layerId, { id, d: minus(from, to), from, record, again: reopened !== undefined });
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

  const elsewhere = new Set([...by].filter(([id, m]) => !alike(m.d, [0, 0, 0]) || m.record.layerId !== id).map(([id]) => id));
  /** Whether a layer the work is on moved, or is open under another record. Work that names none may be on any layer. */
  const displaced = (x: Measurement): boolean => {
    const ids = ownerIdsOf(x);
    if (ids.length === 0) return sole ? elsewhere.has(sole) : elsewhere.size > 0;
    return ids.some((id) => elsewhere.has(id));
  };
  measure.putVertexBack(displaced);

  // Notes that move close the open card, on whichever scan it is. The card of a new note goes on with a scan that is read or opened again.
  const notes = annotate.getAnnotations().some((a) => isOn(a) || noteLayer(a) !== undefined);
  const goesOn = cardGoesOn(deps, (was) => { const m = by.get(was); return m?.again || deps.copy !== undefined ? m : undefined; });
  if (!goesOn) annotate.settleCard((id) => notes || (id === null ? sole !== undefined && by.has(sole) : by.has(id)));
  let changed = false;
  const measurements = measure.getMeasurements().map((m) => {
    const id = layerOf(ownerIdsOf(m));
    changed = changed || id !== undefined || renamedOf(m).length > 0;
    if (id === undefined) return rename(m);
    const { d, record } = by.get(id)!;
    return rename(shiftMeasurement(owned(m, id), d, record.upAxis === 'y' ? 'y' : 'z'));
  });
  const isOpen = (id: string): boolean => id === deps.copy || streamRecordOf(viewer.streamingCloud)?.layerId === id || viewer.clouds().some((v) => deps.identity.recordFor?.(v)?.layerId === id);
  /** Where the points of a shape that is cleared were; empty while it goes on. */
  let cleared = '';
  /**
   * The shape being drawn where its scans are drawn: the same record when they
   * stay, null when they moved apart or one is not open. With `undo`, the shape
   * an Undo opens again: each point goes with its own scan, or stays when that
   * is not open, and it is null when one point is on scans that moved apart.
   */
  const placed = (open: OpenShape, undo: boolean): OpenShape | null => {
    const scans = scansByPoint(open);
    const [id = sole] = [...ownerIdsOf(open), ...scans.flatMap((s) => s.ids)];
    /** By point, how far each scan it is on moved: null for one that is not open. */
    const shifts = scans.map(({ ids }) => (ids.length > 0 ? ids : [open.owner?.layerId ?? sole])
      .map((on): Vec3 | null => (on === undefined ? NOT_MOVED : by.get(on)?.d ?? (isOpen(on) ? NOT_MOVED : null))));
    const apart = (of: readonly (Vec3 | null)[]): boolean => of.some((d) => !alike(d ?? NOT_MOVED, of[0] ?? NOT_MOVED));
    const all = shifts.flat();
    if (!undo) cleared = all.includes(null) ? 'on a scan that is not open' : apart(all) ? 'on scans that moved apart' : '';
    if (undo ? shifts.some(apart) : cleared) return null;
    if (id === undefined || (all.every((d) => alike(d ?? NOT_MOVED, NOT_MOVED)) && renamedOf(open).length === 0)) return open;
    return rename({ ...owned(open, id), points: open.points.map((p, i) => plus(p, shifts[i]![0] ?? NOT_MOVED)) });
  };
  measure.layersMoved(changed ? measurements : null, displaced, placed);
  // One message at a time is on screen, so what is said of the shape and of the work that stays is one.
  const said = cleared ? [`The shape being drawn had points ${cleared}, so it was cleared. Draw it again.`] : [];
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
    said.push(`${files} ${names.size === 1 ? 'is' : 'are'} drawn at another place in the scene ${why}, and the work on ${names.size === 1 ? 'it' : 'them'} moved with ${names.size === 1 ? 'it' : 'them'}. `
      + `${what[0]!.toUpperCase()}${what.slice(1)} ${one ? 'names' : 'name'} another scan too, so ${one ? 'it' : 'they'} did not move. Check ${one ? 'it' : 'them'}, or measure again.`);
  }
  if (said.length > 0) deps.showToast(said.join(' '));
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
  return handOverLayerWork(deps.identity, viewer, fromViewerId, toViewerId, rows, deps.views, ({ kept, released }) => {
    if (from && to && !alike(from, to)) moveLayerWork([{ id: toViewerId, from, to }], { ...deps, copy: released });
    else cardGoesOn(deps, (was) => (was === kept ? { id: toViewerId, d: NOT_MOVED } : undefined));
  });
}
