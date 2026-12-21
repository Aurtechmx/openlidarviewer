/**
 * scanConvergence.ts: the grid convergence at the centre of the open scan, as
 * the compass and the sun shading controls state it.
 *
 * The centre is the middle of the visible scene bounds plus the scene origin,
 * which places it in CRS coordinates, the frame measurements use for the
 * same angle. A scene whose layers disagree on an origin has no position, and
 * gets no figure.
 */
import type { CrsKind } from '../geo/CoordinateTypes';
import { convergenceSentence, gridConvergenceAt, type GridConvergence } from '../geo/gridConvergence';

/** What the scan-centre convergence reads from the live scene. */
export interface ScanConvergenceSource {
  /** The active scan's horizontal CRS shape, EPSG code and WKT. */
  crs(): { readonly kind: CrsKind; readonly epsg?: number | null; readonly wkt?: string | null };
  /** The scene origin in CRS coordinates; null when not known or the layers disagree. */
  sceneOrigin(): readonly number[] | null | undefined;
  /** Visible scene bounds, min x, y, z then max x, y, z, in the scene frame; null with nothing open. */
  sceneBounds(): readonly number[] | null | undefined;
  /** Whether the scene is Z-up. */
  upIsZ(): boolean;
}

/**
 * The CRS fields the convergence reads from a CRS service: the context's shape
 * and code, and the resolved CRS's WKT.
 */
export function northFrameOf(crs: {
  context(): { readonly kind: CrsKind; readonly epsg?: number | null };
  current?(): { readonly wkt?: string | null } | null | undefined;
}): { readonly kind: CrsKind; readonly epsg: number | null; readonly wkt: string | null } {
  const c = crs.context();
  return { kind: c.kind, epsg: c.epsg ?? null, wkt: crs.current?.()?.wkt ?? null };
}

/** The convergence at the scan centre, or why there is none. */
export function scanConvergence(src: ScanConvergenceSource): GridConvergence {
  const crs = src.crs();
  const o = src.sceneOrigin();
  const b = src.sceneBounds();
  const centre = o && o.length >= 2 && b && b.length >= 6
    ? { x: (b[0]! + b[3]!) / 2 + o[0]!, y: (b[1]! + b[4]!) / 2 + o[1]! }
    : null;
  return gridConvergenceAt({ kind: crs.kind, epsg: crs.epsg ?? null, wkt: crs.wkt ?? null, upIsZ: src.upIsZ(), centre });
}

/**
 * The scan-centre sentence, worked out again only when the CRS, the up axis or
 * the centre (to the nearest unit) changes. The compass reads it every frame.
 */
export function scanConvergenceNote(src: ScanConvergenceSource): () => string {
  let key = '';
  let wkt: string | null = null;
  let text = '';
  return () => {
    const crs = src.crs();
    const o = src.sceneOrigin();
    const b = src.sceneBounds();
    const cx = o && b ? Math.round((b[0]! + b[3]!) / 2 + o[0]!) : null;
    const cy = o && b ? Math.round((b[1]! + b[4]!) / 2 + o[1]!) : null;
    const k = `${crs.kind}|${crs.epsg ?? ''}|${src.upIsZ()}|${cx}|${cy}`;
    const w = crs.wkt ?? null;
    if (k !== key || w !== wkt) {
      key = k;
      wkt = w;
      text = convergenceSentence(scanConvergence(src));
    }
    return text;
  };
}
