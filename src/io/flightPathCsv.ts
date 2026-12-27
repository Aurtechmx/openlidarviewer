/**
 * flightPathCsv.ts: read a flight path from a delimited text file.
 *
 * The file needs a header row naming X, Y and Z columns (or easting,
 * northing and altitude), and may name a segment column. Rows are kept in
 * file order. The path breaks at a row whose coordinates cannot be read, at a
 * row with more fields than the header names, as a comma inside a number
 * (`100,75`) gives, and where the segment value changes, so no line joins two
 * segments or bridges a bad row. A row that leaves out its last value can hold
 * such a comma and still be as wide as the header: it is drawn, and `check`
 * names its line. Coordinates stay in float64 here; placement
 * subtracts the scan's origin before they become scene floats.
 *
 * Pure data: no DOM, no I/O.
 */
import { columnNamed, isPastHeader, maybeSplitNumbers, pastHeaderFix, readDelimitedTable, splitNumbers, type SplitNumbers } from '../validation/checkpointCsv';
import { lineList } from './delimitedText';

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
  /** Rows whose X, Y or Z could not be read, or with more fields than the header names. */
  readonly skipped: number;
  /** The first lines (counting from 1) that were skipped, at most five. */
  readonly skippedLines: readonly number[];
  /** The lines to check: two of their values may be one number with a comma inside. Absent when there are none. */
  readonly check?: SplitNumbers;
  /** World bounds of the drawn positions: [minX, minY, minZ, maxX, maxY, maxZ]. */
  readonly bounds: readonly [number, number, number, number, number, number];
}

/** Parse a flight path, or say why the file cannot be read as one. */
export function readFlightPath(text: string): FlightPath | { readonly refusal: string } {
  const table = readDelimitedTable(text, 'rows', MAX_FLIGHT_PATH_ROWS,
    (h) => [ALIASES.x, ALIASES.y, ALIASES.z].every((names) => columnNamed(h, names) >= 0));
  if ('refusal' in table) return table;
  const xi = columnNamed(table.header, ALIASES.x);
  const yi = columnNamed(table.header, ALIASES.y);
  const zi = columnNamed(table.header, ALIASES.z);
  if (xi < 0 || yi < 0 || zi < 0) {
    return { refusal: 'The header must name X, Y and Z columns (or easting, northing and altitude).' };
  }
  const si = columnNamed(table.header, ALIASES.segment);
  const runs: Float64Array[] = [];
  const skippedLines: number[] = [];
  const past: number[] = [];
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
    const tooMany = isPastHeader(table, row.fields);
    if (tooMany) past.push(row.line);
    if (tooMany || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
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
  if (points === 0) {
    const one = past.length === 1;
    const why = past.length > 0 ? ` ${past.length.toLocaleString('en-US')} ${one ? 'row has' : 'rows have'} more fields than the header names (line${one ? '' : 's'} ${lineList(past)}). ${pastHeaderFix(table)}` : '';
    return { refusal: `The file has no two consecutive rows with readable X, Y and Z, so there is no path to draw.${why}` };
  }
  const check = splitNumbers(maybeSplitNumbers(table, { x: xi, y: yi, z: zi }, true));
  return { runs, points, skipped, skippedLines, ...(check ? { check } : {}), bounds: b as unknown as FlightPath['bounds'] };
}
