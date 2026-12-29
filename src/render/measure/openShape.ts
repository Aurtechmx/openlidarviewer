/**
 * openShape.ts: the shape being drawn, and the scans each of its points is on.
 *
 * A shape names the scans of the points it has (`Measurement.pickLayers`). While
 * it is open it keeps them by point, so a point that is taken back, or dragged
 * onto another scan, takes its scan with it, and each point can follow its scan
 * to another place in the scene. `pointScans.ts` keeps those of a saved
 * measurement.
 */
import type { Vec3 } from '../navMath';
import { nameScans, type PointScans } from './pointScans';
import { isFull, type Measurement } from './types';

/** `pointScans[i]` holds the scans of `points[i]`. */
export interface OpenShape extends Measurement {
  pointScans?: PointScans[];
}

const NOT_KNOWN: PointScans = { ids: [], named: false };

/** The scans of each point of `m`. */
export const scansByPoint = (m: OpenShape): PointScans[] => m.points.map((_, i) => m.pointScans?.[i] ?? NOT_KNOWN);

/** Record the scans of each point of `m`, and update the scans `m` names. */
export function setPointScans(m: OpenShape, scans: PointScans[]): void {
  m.pointScans = scans;
  nameScans(m, scans);
}

/** Add `p`, on the scans `on`, as the last point of `m`. */
export function addShapePoint(m: OpenShape, p: Vec3, on: PointScans): void {
  const scans = [...scansByPoint(m), on];
  m.points.push([p[0], p[1], p[2]]);
  setPointScans(m, scans);
}

/** Take the last point of `m` back. */
export function takeShapePoint(m: OpenShape): void {
  m.points.pop();
  setPointScans(m, scansByPoint(m));
}

/**
 * Every point picked while one scan was open is on the scan `layerId`. A point
 * with no known scan is put on it too when that scan owns the shape.
 */
export function claimShapePoints(m: OpenShape, layerId: string): void {
  const on = { ids: [layerId], named: true };
  setPointScans(m, scansByPoint(m).map((s) => (s.named || (s.ids.length === 0 && m.owner?.layerId !== layerId) ? s : on)));
}

/**
 * The shape an Undo of the save of `m` opens. A fixed-count kind saved itself on
 * its last point, which goes; a shape saved by Finish comes back whole (a
 * polyline closed on its start loses the repeated start).
 */
export function shapeBeforeSave(m: OpenShape): OpenShape {
  const points = m.points.map((p): Vec3 => [p[0], p[1], p[2]]);
  const loop = m.kind === 'polyline' && points.length >= 4 && points[0]!.every((c, i) => c === points[points.length - 1]![i]);
  const open: OpenShape = {
    id: m.id, kind: m.kind, name: m.name, points, closed: false, pointScans: scansByPoint(m),
    ...(m.pickLayers ? { pickLayers: m.pickLayers.slice() } : {}), ...(m.owner ? { owner: m.owner } : {}),
  };
  if (isFull(m) || loop) takeShapePoint(open);
  return open;
}

/** `m` as it is, kept while a vertex of it is dragged. */
export const shapeAsItIs = (m: OpenShape): OpenShape => ({ ...m, points: m.points.map((p): Vec3 => [p[0], p[1], p[2]]), ...(m.pickLayers ? { pickLayers: m.pickLayers.slice() } : {}) });

/** `kept`, the shape before the save of `m`, as it is opened again. It has the name of `m`, and names no scan when `m` names none. */
export function reopenedShape(kept: OpenShape, m: Measurement): OpenShape {
  const open: OpenShape = { ...kept, name: m.name };
  if (m.owner) open.owner = m.owner;
  else delete open.owner;
  setPointScans(open, scansByPoint(kept).map((s) => (m.pickLayers ? s : { ids: s.ids, named: false })));
  return open;
}
