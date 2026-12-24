/**
 * utmRing.ts: an outline in WGS 84 longitude and latitude on one UTM grid.
 *
 * An edge of the outline is a straight line in longitude and latitude, which
 * the grid bends. Each edge is halved in longitude and latitude until the
 * middle of every piece lies within `maxDeviation` of the piece's straight
 * line and no piece is longer than `maxChord`. An edge gives the same points
 * whichever end it is read from, so two outlines that share an edge share them.
 *
 * Every position is converted on its own and must fall in the scan's zone and
 * hemisphere; one that does not is refused, not converted to a neighbour's grid.
 *
 * Pure: no DOM, no rendering.
 */
import { latLonToUtm, utmLatitudeFailure } from './UtmConverter';

/** How edges are split. Recorded with every projected outline. */
export interface BoundaryTransform {
  readonly version: number;
  /** Metres the middle of a piece may lie from the piece's straight line. */
  readonly maxDeviation: number;
  /** Longest piece, metres. */
  readonly maxChord: number;
  /** Times one edge may be halved. */
  readonly maxDepth: number;
  /** Vertices of the projected outline. */
  readonly maxVertices: number;
}

export const BOUNDARY_TRANSFORM: BoundaryTransform = { version: 1, maxDeviation: 0.01, maxChord: 1000, maxDepth: 16, maxVertices: 1024 };

/** Where an analysed outline came from; kept with the run and in its receipt. */
export interface ImportedOutline {
  /** SHA-256 of the polygon as its file writes it. */
  readonly geometrySha256: string;
  readonly from: 'WGS 84 longitude and latitude (OGC:CRS84)';
  /** The scan's EPSG code, which the outline was projected to. */
  readonly toEpsg: number;
  /** Vertices in the file, without the closing position. */
  readonly fileVertices: number;
  readonly transform: BoundaryTransform;
}

export interface UtmGrid {
  readonly zone: number;
  readonly hemisphere: 'N' | 'S';
}

export interface ProjectedRing {
  /** Easting and northing in metres, without a closing position. */
  readonly ring: ReadonlyArray<readonly [number, number]>;
  readonly transform: BoundaryTransform;
}

export interface ProjectionRefusal {
  readonly code: 'frame.unsupported' | 'budget.exceeded';
  readonly refusal: string;
}

interface Placed { readonly lon: number; readonly lat: number; readonly e: number; readonly n: number }

class Refused extends Error {
  readonly code: ProjectionRefusal['code'];
  constructor(code: ProjectionRefusal['code'], message: string) {
    super(message);
    this.code = code;
  }
}

function place(lon: number, lat: number, grid: UtmGrid, where: string, verb: string): Placed {
  const outside = utmLatitudeFailure(lat);
  if (outside) throw new Refused('frame.unsupported', `${where}: ${outside}`);
  const p = latLonToUtm(lat, lon);
  if (p.zone !== grid.zone || p.hemisphere !== grid.hemisphere) {
    throw new Refused('frame.unsupported', `${where} ${verb} UTM zone ${p.zone}${p.hemisphere}, and the scan is in zone ${grid.zone}${grid.hemisphere}. A boundary in the scan's own zone is read.`);
  }
  return { lon, lat, e: p.easting, n: p.northing };
}

/** Whether the piece from `a` to `b`, with the projected middle `m`, is too long or too bent. */
function tooCoarse(a: Placed, b: Placed, m: Placed, s: BoundaryTransform): boolean {
  const dx = b.e - a.e;
  const dy = b.n - a.n;
  const chord = Math.hypot(dx, dy);
  if (chord > s.maxChord) return true;
  const px = m.e - a.e;
  const py = m.n - a.n;
  const along = chord > 0 ? Math.min(1, Math.max(0, (px * dx + py * dy) / (chord * chord))) : 0;
  return Math.hypot(px - along * dx, py - along * dy) > s.maxDeviation;
}

/** Project an open outline of longitude and latitude, or say why it has no place on the grid. */
export function projectRingToUtm(
  ring: ReadonlyArray<readonly [lon: number, lat: number]>,
  grid: UtmGrid,
  settings: BoundaryTransform = BOUNDARY_TRANSFORM,
): ProjectedRing | ProjectionRefusal {
  const out: Array<readonly [number, number]> = [];
  const add = (p: Placed): void => {
    if (out.length >= settings.maxVertices) {
      throw new Refused('budget.exceeded', `On the scan's grid the boundary needs more than ${settings.maxVertices.toLocaleString('en-US')} vertices to follow its edges to ${settings.maxDeviation} m. Use a smaller or simpler boundary.`);
    }
    out.push([p.e, p.n]);
  };
  try {
    const corners = ring.map(([lon, lat], i) => place(lon, lat, grid, `Vertex ${i + 1}`, 'is in'));
    corners.forEach((from, i) => {
      const to = corners[(i + 1) % corners.length]!;
      const edge = `The edge from vertex ${i + 1} to vertex ${((i + 1) % corners.length) + 1}`;
      // The points strictly between `a` and `b`, in order.
      const between = (a: Placed, b: Placed, depth: number): Placed[] => {
        const m = place((a.lon + b.lon) / 2, (a.lat + b.lat) / 2, grid, edge, 'passes through');
        if (!tooCoarse(a, b, m, settings)) return [];
        if (depth >= settings.maxDepth) throw new Refused('budget.exceeded', `${edge} still bends too far after it was halved ${settings.maxDepth} times. Use a smaller boundary.`);
        return [...between(a, m, depth + 1), m, ...between(m, b, depth + 1)];
      };
      add(from);
      // One direction for every edge, so rounding cannot split it differently from its other end.
      const forward = from.lon < to.lon || (from.lon === to.lon && from.lat < to.lat);
      const inner = forward ? between(from, to, 0) : between(to, from, 0).reverse();
      inner.forEach(add);
    });
  } catch (err) {
    if (err instanceof Refused) return { code: err.code, refusal: err.message };
    throw err;
  }
  return { ring: out, transform: settings };
}
