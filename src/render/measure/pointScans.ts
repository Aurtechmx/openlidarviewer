/**
 * pointScans.ts: the scans each point of a measurement is on.
 *
 * `Measurement.pickLayers` names the scans of the whole measurement and is
 * saved with it. An Undo, a vertex move and a layer drawn from another origin
 * need them by point: the scan of a point that is taken back, or moved off it,
 * is not one the measurement is on. The shape being drawn holds them itself
 * (`openShape.ts`). For a saved measurement they are kept beside it, since a
 * session stores the names only, so a point of a measurement from a session may
 * be on any scan the measurement names.
 *
 * Pure: no DOM, no three.js.
 */
import type { Vec3 } from '../navMath';
import { oppositeCornerIndex, type BoxCornerIndex } from './boxEdit';
import { boxCorners, boxFromCorners } from './geometry';
import type { Measurement } from './types';

/** The scans one point is on: two or more when it was snapped onto work across scans, none when they are not known. */
export interface PointScans {
  readonly ids: readonly string[];
  /** Whether the measurement names them for this point. A pick while one scan is open names none. */
  readonly named: boolean;
}

/** Name in `m` the scans its points are on. All points on the one open scan name none. */
export function nameScans(m: Measurement, scans: readonly PointScans[]): void {
  const ids = [...new Set(scans.flatMap((s) => s.ids))];
  const [id, second] = ids;
  if (id !== undefined && (second !== undefined || scans.some((s) => s.named) || (m.owner?.layerId ?? id) !== id)) m.pickLayers = ids;
  else delete m.pickLayers;
}

/** The scans of the points of saved measurements. */
export class SavedPointScans {
  private readonly _kept = new WeakMap<Measurement, readonly PointScans[]>();

  /** The scans each point of `m` is on: any that `m` names, or its owner, for a point with no record of its own. */
  of(m: Measurement): PointScans[] {
    const named = !!m.pickLayers && m.pickLayers.length > 0;
    const names = named ? [...m.pickLayers!] : m.owner?.layerId ? [m.owner.layerId] : [];
    const kept = this._kept.get(m);
    const ids = new Set(kept?.flatMap((s) => s.ids));
    // A layer that is opened again under another id is renamed in `m` alone.
    const holds = kept?.length === m.points.length && ids.size === names.length && names.every((id) => ids.has(id));
    return m.points.map((_, i) => ({ ids: holds && kept![i]!.ids.length > 0 ? kept![i]!.ids : names, named }));
  }

  /** Keep the scans of the points of `m`, which names them already. */
  keep(m: Measurement, scans: readonly PointScans[]): void {
    this._kept.set(m, scans);
  }
}

/**
 * The scans of the two corners that store a box, once its handle `corner` is at
 * `picked`, a point on the scans `on`. The corner across from the handle stays. If
 * it is one of the two points `start`, it is on the scans of that point. Otherwise
 * it takes coordinates from both and is on the scans of both. `was` holds the
 * scans of `start`.
 */
export function boxCornerScans(start: readonly Vec3[], was: readonly PointScans[], corner: BoxCornerIndex, picked: Vec3, on: PointScans, up: Vec3): PointScans[] {
  const same = (a: Vec3, b: Vec3): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  const both = (scans: readonly PointScans[]): PointScans => ({ ids: scans.flatMap((s) => s.ids), named: scans.some((s) => s.named) });
  const fixed = boxCorners(boxFromCorners(start[0]!, start[1]!), up)[oppositeCornerIndex(corner)]!;
  const held = was[start.findIndex((p) => same(p, fixed))] ?? both(was);
  const { min, max } = boxFromCorners(fixed, picked);
  return [min, max].map((p) => (same(p, picked) ? on : same(p, fixed) ? held : both([held, on])));
}
