/**
 * flightPathPlacement.ts: put a flight path read in world coordinates into
 * the scene, or say why it cannot be placed over the active scan.
 *
 * The path's coordinates are taken to be in the scan's coordinate system and
 * units; nothing is reprojected. Each position is moved to the scene in
 * float64 (world minus the scan's source origin, plus its placement offset)
 * before it is stored as a scene float.
 *
 * Pure data: no DOM, no I/O.
 */
import type { FlightPath } from '../io/flightPathCsv';
import type { ScanFrame } from './imageLayerPlacement';

export type FlightPathPlacement =
  | {
      readonly ok: true;
      /** Line-segment pairs in scene coordinates, three floats per end. */
      readonly verts: Float32Array;
      readonly segments: number;
      /** True when the path's extent and the scan's extent do not overlap. */
      readonly apart: boolean;
    }
  | { readonly ok: false; readonly reason: string };

export function placeFlightPath(path: FlightPath, frame: ScanFrame | null, scanWorldBounds: readonly [number, number, number, number] | null): FlightPathPlacement {
  if (!frame) return { ok: false, reason: 'Open a scan first; the path is drawn over the active scan.' };
  if (frame.upAxis === 'y') return { ok: false, reason: 'The path is drawn over Z-up scans.' };
  if (frame.crs?.kind === 'geographic') return { ok: false, reason: 'The scan is in geographic coordinates (degrees); the path is drawn over scans in a projected coordinate system.' };
  const [ox, oy, oz] = frame.sourceOrigin;
  const [lx, ly, lz] = frame.layerOffset;
  let segments = 0;
  for (const run of path.runs) segments += run.length / 3 - 1;
  const verts = new Float32Array(segments * 6);
  let o = 0;
  for (const run of path.runs) {
    for (let i = 0; i + 3 < run.length; i += 3) {
      for (let k = 0; k < 2; k++) {
        const j = i + k * 3;
        verts[o++] = run[j]! - ox + lx;
        verts[o++] = run[j + 1]! - oy + ly;
        verts[o++] = run[j + 2]! - oz + lz;
      }
    }
  }
  const b = path.bounds;
  const apart = scanWorldBounds !== null
    && (b[3] < scanWorldBounds[0] || b[0] > scanWorldBounds[2] || b[4] < scanWorldBounds[1] || b[1] > scanWorldBounds[3]);
  return { ok: true, verts, segments, apart };
}
