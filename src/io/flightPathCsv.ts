/**
 * flightPathCsv.ts: read a flight path from a delimited text file.
 *
 * The file needs a header row naming X, Y and Z columns (or easting,
 * northing and altitude), and may name a segment column. Rows are kept in
 * file order. The path breaks at a row whose coordinates cannot be read and
 * where the segment value changes, so no line joins two segments or bridges
 * a bad row. Coordinates stay in float64 here; placement subtracts the scan's
 * origin before they become scene floats.
 *
 * Pure data: no DOM, no I/O.
 */
import { readDelimitedTable } from '../validation/checkpointCsv';

/** Most rows read from one file. */
export const MAX_FLIGHT_PATH_ROWS = 1_000_000;

const ALIASES = {
  x: ['x', 'e', 'east', 'easting'],
  y: ['y', 'n', 'north', 'northing'],
  z: ['z', 'h', 'alt', 'altitude', 'elev', 'elevation', 'height', 'ellipsoid_height'],
  segment: ['segment', 'segment_id', 'line', 'line_id', 'flight_line', 'strip', 'strip_id'],
} as const;

export interface FlightPath {
  /** One run of world XYZ triples per unbroken part of the path. */
  readonly runs: readonly Float64Array[];
  /** Positions drawn, in runs of two or more. */
  readonly points: number;
  /** Rows whose X, Y or Z could not be read. */
  readonly skipped: number;
  /** The first lines (counting from 1) that were skipped, at most five. */
  readonly skippedLines: readonly number[];
  /** World bounds of the drawn positions: [minX, minY, minZ, maxX, maxY, maxZ]. */
  readonly bounds: readonly [number, number, number, number, number, number];
}

function columnOf(header: readonly string[], names: readonly string[]): number {
  const norm = header.map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  return norm.findIndex((h) => names.includes(h));
}

/** Parse a flight path, or say why the file cannot be read as one. */
export function readFlightPath(text: string): FlightPath | { readonly refusal: string } {
  const table = readDelimitedTable(text, 'rows', MAX_FLIGHT_PATH_ROWS,
    (h) => [ALIASES.x, ALIASES.y, ALIASES.z].every((names) => columnOf(h, names) >= 0));
  if ('refusal' in table) return table;
  const xi = columnOf(table.header, ALIASES.x);
  const yi = columnOf(table.header, ALIASES.y);
  const zi = columnOf(table.header, ALIASES.z);
  if (xi < 0 || yi < 0 || zi < 0) {
    return { refusal: 'The header must name X, Y and Z columns (or easting, northing and altitude).' };
  }
  const si = columnOf(table.header, ALIASES.segment);
  const runs: Float64Array[] = [];
  const skippedLines: number[] = [];
  let skipped = 0;
  let current: number[] = [];
  let segment: string | null = null;
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const close = (): void => {
    if (current.length >= 6) {
      runs.push(Float64Array.from(current));
      for (let i = 0; i < current.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          b[k] = Math.min(b[k]!, current[i + k]!);
          b[k + 3] = Math.max(b[k + 3]!, current[i + k]!);
        }
      }
    }
    current = [];
  };
  const num = (s: string | undefined): number => (s === undefined || s.trim() === '' ? NaN : Number(s));
  for (const row of table.rows) {
    const x = num(row.fields[xi]);
    const y = num(row.fields[yi]);
    const z = num(row.fields[zi]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      skipped++;
      if (skippedLines.length < 5) skippedLines.push(row.line);
      close();
      continue;
    }
    const seg = si >= 0 ? (row.fields[si] ?? '').trim() : null;
    if (seg !== segment) {
      close();
      segment = seg;
    }
    current.push(x, y, z);
  }
  close();
  const points = runs.reduce((n, r) => n + r.length / 3, 0);
  if (points === 0) return { refusal: 'The file has no two consecutive rows with readable X, Y and Z, so there is no path to draw.' };
  return { runs, points, skipped, skippedLines, bounds: b as unknown as FlightPath['bounds'] };
}
