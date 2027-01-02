/**
 * loadPts.ts
 *
 * PTS loader. A PTS file is an optional point-count line followed by point
 * lines. The column layout is one of the four standard PTS variants, detected
 * from the first data line:
 *
 *   x y z                  (3)
 *   x y z intensity        (4)
 *   x y z r g b            (6)
 *   x y z intensity r g b  (7)
 *
 * Note the column order: PTS puts intensity *before* RGB. In a file with
 * colour, RGB 0,0,0 is the format's marker for a point the camera did not
 * cover ("no color" in the Leica Cyclone PTS/PTX description), not measured
 * black. Malformed lines are
 * tolerated and skipped. A file whose rows switch between the 6- and
 * 7-column layouts is refused, since a row in the other layout cannot be
 * read by the first row's columns. Coordinates may be survey-scale, so the float64
 * coordinate bridge recentres them.
 *
 * The file is streamed line-by-line through {@link readTextLines}, so a very
 * large PTS stays within a bounded memory footprint.
 *
 * Pure (no DOM, no three.js) — runs in the parse worker.
 */

import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, PointCloud } from '../model/PointCloud';
import { sanitizeAndRecenter, withLoadWarning } from './sanitizeCloud';
import { LoadError } from './loadErrors';
import { pcdIntensityStore } from './pcdIntensity';
import type { SourceIntensityFacts } from './sourceSpectral';
import { readTextLines } from './textChunkReader';
import type { ProgressUpdate } from './loadProgress';
import type { Truncation } from './truncation';

/** A colour value written as a whole number: no decimal point, no exponent. */
const WHOLE = /^[+-]?\d+$/;

const RGB_LAYOUT = 'x y z r g b';
const INTENSITY_RGB_LAYOUT = 'x y z intensity r g b';

/** The colour layout a row's column count spells: 6 or 7 and more columns, else none. */
function colourLayout(cols: number): string | undefined {
  if (cols === 6) return RGB_LAYOUT;
  return cols >= 7 ? INTENSITY_RGB_LAYOUT : undefined;
}

/** What a column name in a PTS file means, without its unit. `other` is a number that is no coordinate. */
const NAMED: Readonly<Record<string, string>> = {
  x: 'x', easting: 'x', east: 'x', e: 'x', lon: 'x', longitude: 'x', long: 'x', lng: 'x',
  y: 'y', northing: 'y', north: 'y', n: 'y', lat: 'y', latitude: 'y',
  z: 'z', elevation: 'z', height: 'z', altitude: 'z', elev: 'z', alt: 'z', h: 'z', up: 'z',
  i: 'intensity', intensity: 'intensity', reflectance: 'intensity', reflectivity: 'intensity', amplitude: 'intensity', r: 'r', g: 'g', b: 'b', red: 'r', green: 'g', blue: 'b',
  id: 'other', pointid: 'other', point: 'other', pt: 'other', number: 'other', no: 'other', nr: 'other', index: 'other',
  time: 'other', gpstime: 'other', class: 'other', classification: 'other',
};
const AXES: readonly string[] = ['x', 'y', 'z'];

/** A unit that stands on its own (`[m]`), and one at the end of a name (`Y[m]`, `y_ft`). */
const UNIT_ALONE = /^[([{].*[)\]}]$/;
const UNIT_AT_END = /(?:[([{].*|[_.-](?:m|met(?:re|er)s?|us_?ft|ft|feet|foot|yd|in|km|cm|mm|deg))$/i;

/** What a name on the line of names means, or undefined. */
function meaningOf(name: string): string | undefined {
  if (name.length > 40) return undefined;
  return NAMED[name.replace(/^[([{"']+|[)\]}"']+$/g, '').replace(UNIT_AT_END, '').replace(/[_.-]/g, '').toLowerCase()];
}

/** The names on a line that names x, y and z, without a comment marker, a label (`columns:`) or a count. Null for any other line. */
function namesOnLine(line: string): string[] | null {
  const text = line.replace(/^[#%;/\s]+/, '').replace(/^\p{L}[\p{L}\p{N} _-]*:\s*/u, '').replace(/^\d+\s*[:=-]?\s*(?=\D)/, '');
  const words = text.split(/[\s,;]+/).filter((t) => t !== '' && !UNIT_ALONE.test(t));
  const meant = words.map(meaningOf);
  return AXES.every((axis) => meant.includes(axis)) && words.every((t) => !Number.isFinite(Number(t))) ? words : null;
}

/**
 * How a line of names compares with the order of a PTS row: it agrees, it names
 * another order, or it is unclear, as when it holds a word with no known
 * meaning or a different number of names. Prose with x, y and z in it agrees.
 */
function compareNames(names: readonly string[], cols: number): 'agrees' | 'differs' | 'unclear' {
  const order = rowLayout(cols);
  const meant = names.map(meaningOf);
  const fits = (list: readonly (string | undefined)[]): boolean => list.every((m, i) => i >= order.length || m === order[i]);
  // Past the values of the row, intensity and colour are names of columns that are not read.
  if (fits(meant) && meant.slice(order.length).every((m) => m === undefined || m === 'other')) return 'agrees';
  const exact = names.length === cols;
  if (fits(meant.slice(0, 3))) {
    return exact && meant.some((m, i) => i > 2 && i < order.length && m !== undefined && m !== 'other' && m !== order[i]) ? 'differs' : 'unclear';
  }
  const unknown = meant.filter((m) => m === undefined).length;
  const axesFirst = AXES.every((axis) => meant.slice(0, 3).includes(axis));
  const inOrder = fits([...new Set(meant.filter((m) => m !== undefined))]);
  if (!inOrder && (axesFirst || (exact && unknown < 2))) return 'differs';
  return exact || unknown < 2 ? 'unclear' : 'agrees';
}

/** True when a line of names holds column names only. */
function namesOnly(names: readonly string[]): boolean {
  return names.every((name) => meaningOf(name) !== undefined);
}

/** Most lines of names above the data that are compared with the order of a PTS row. */
const MAX_NAME_LINES = 16;

/** A value as a record holds it: a number, or a word that stands for one. */
function isValue(field: string): boolean {
  return Number.isFinite(Number(field)) || /^[+-]?(?:nan|inf|infinity)$/i.test(field);
}

/**
 * Whether a line above the first point that holds a number is a record whose
 * x, y or z cannot be read, or a title such as `Site A 2023`. A line that
 * starts with a value or a mark (`-`) and holds a second number is a record.
 * One with a single number, or one word and then only values, is a record if it
 * has as many fields as the first point (`same-width`).
 */
function damagedRecord(tok: readonly string[]): 'yes' | 'same-width' | 'no' {
  if (/^\p{L}/u.test(tok[0]!) && !isValue(tok[0]!)) return tok.slice(1).every(isValue) ? 'same-width' : 'no';
  return tok.filter((t) => Number.isFinite(Number(t))).length > 1 ? 'yes' : 'same-width';
}

/** The columns a PTS row of this width holds, in order. */
function rowLayout(cols: number): readonly string[] {
  return (colourLayout(cols) ?? (cols === 4 ? 'x y z intensity' : 'x y z')).split(' ');
}

/** Split a line into tokens on any run of whitespace. */
function tokenize(line: string): string[] {
  return line.split(/\s+/).filter((t) => t.length > 0);
}

/**
 * Load a `.pts` point cloud into a `PointCloud`.
 *
 * @param buffer     Raw file bytes.
 * @param name       Display name (defaults to `"cloud.pts"`).
 * @param onProgress Optional staged-progress callback for the chunked decode.
 */
export function loadPts(
  buffer: ArrayBuffer,
  name = 'cloud.pts',
  onProgress?: (u: ProgressUpdate) => void,
): Promise<PointCloud> {
  return new Promise((resolve) => resolve(loadPtsSync(buffer, name, onProgress)));
}

function loadPtsSync(
  buffer: ArrayBuffer,
  name: string,
  onProgress?: (u: ProgressUpdate) => void,
): PointCloud {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const intensityVals: number[] = [];
  const rgb: number[] = [];
  // Records whose colour is 0,0,0: the format's "no colour" marker.
  const noColour: number[] = [];
  // Points whose colour has a missing or non-numeric channel.
  const incompleteColour: number[] = [];
  // The column layout, fixed from the first data line.
  let hasIntensity = false;
  let hasColor = false;
  let layoutDecided = false;
  // The colour layout of the first data line, when it has one.
  let firstColourLayout: string | undefined;
  let colorIndex = 3;
  let colorMax = 0;
  // The colour scale follows how the values are written: a value with a
  // decimal point or an exponent is fractional. `wholeRecords` counts records
  // whose three colour values are all written as whole numbers.
  let fractionalColour = false;
  let wholeRecords = 0;
  // PTS may begin with a lone integer point-count line; it is skipped once.
  let countLineConsumed = false;
  // The value of that count line, kept only to reconcile against the decoded
  // total — a decoded count short of it is the fingerprint of a truncated file.
  let declaredCount: number | undefined;
  // The lines before the data that name x, y and z, the last one at the end.
  const names: string[][] = [];
  let namesNote: string | undefined;
  // The number of columns in the first data line.
  let columnCount = 0;
  // PTS fixes the column order. Names in another order contradict it, and the
  // rows would be read into the wrong values.
  const checkNames = (named: readonly string[]): void => {
    const verdict = compareNames(named, columnCount);
    if (verdict === 'agrees') return;
    const order = rowLayout(columnCount).join(', ');
    if (verdict === 'unclear') {
      namesNote ??= `The line of names (${named.join(', ')}) does not match a PTS row of ${columnCount} values. The columns were read as ${order}.`;
      return;
    }
    throw new LoadError(
      'malformed-file',
      `This PTS file names its columns ${named.join(', ')}, but a PTS row of ${columnCount} values holds ${order}. ` +
        'Save it with the .xyz extension, which reads the columns by name, or write them in the PTS order.',
      undefined,
      { userFacing: true },
    );
  };
  // Lines with a number in them whose x, y or z is not one.
  let unreadable = 0;
  // The lines above the first point that are records only if they have as many fields as it, by that number.
  const early = new Map<number, number>();

  readTextLines(
    buffer,
    (raw) => {
      const line = raw.trim();
      if (line === '') return;
      if (!layoutDecided) {
        const named = namesOnLine(line);
        if (named && names.push(named) > MAX_NAME_LINES) names.shift();
      }
      if (line.startsWith('#')) {
        const later = layoutDecided ? namesOnLine(line) : null;
        if (later) checkNames(later);
        return;
      }

      const tok = tokenize(line);
      // The optional first line is a lone non-negative integer — the point
      // count. It is informational; the actual points are counted as decoded.
      if (!countLineConsumed && tok.length === 1 && /^\d+$/.test(tok[0])) {
        declaredCount = Number(tok[0]);
        countLineConsumed = true;
        return;
      }
      countLineConsumed = true;

      const x = Number(tok[0]);
      const y = Number(tok[1]);
      const z = Number(tok[2]);
      // A non-numeric line (a stray header, a comment without `#`) is skipped.
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        if (tok.length >= 3 && tok.some((t) => Number.isFinite(Number(t)))) {
          const record = layoutDecided ? 'yes' : damagedRecord(tok);
          if (record === 'yes') unreadable++;
          else if (record === 'same-width') early.set(tok.length, (early.get(tok.length) ?? 0) + 1);
        }
        const later = layoutDecided ? namesOnLine(line) : null;
        if (later) checkNames(later);
        return;
      }

      if (!layoutDecided) {
        layoutDecided = true;
        const cols = tok.length;
        columnCount = cols;
        unreadable += early.get(cols) ?? 0;
        // The last line of names is the header. One above it in another order is refused as well, unless the
        // last holds column names only, as the words of a later line of prose can be x, y and z in order.
        const last = names.pop();
        if (last) checkNames(last);
        if (last && !namesOnly(last)) for (const other of names) if (compareNames(other, cols) === 'differs') checkNames(other);
        hasIntensity = cols === 4 || cols >= 7;
        hasColor = cols === 6 || cols >= 7;
        colorIndex = hasIntensity ? 4 : 3;
        firstColourLayout = colourLayout(cols);
      } else if (firstColourLayout !== undefined) {
        // A row in the other colour layout would put intensity in a colour
        // channel, or a colour channel in intensity.
        const rowLayout = colourLayout(tok.length);
        if (rowLayout !== undefined && rowLayout !== firstColourLayout) {
          throw new LoadError(
            'malformed-file',
            `This PTS file changes column layout at point ${(xs.length + 1).toLocaleString('en-US')}: ` +
              `earlier points are ${firstColourLayout}, this one is ${rowLayout}. Write every point in one layout.`,
            undefined,
            { userFacing: true },
          );
        }
      }

      xs.push(x);
      ys.push(y);
      zs.push(z);

      if (hasIntensity) {
        // A missing or non-numeric value stays NaN: the store marks it invalid.
        intensityVals.push(Number(tok[3] ?? Number.NaN));
      }
      if (hasColor) {
        const r = Number(tok[colorIndex] ?? Number.NaN);
        const g = Number(tok[colorIndex + 1] ?? Number.NaN);
        const b = Number(tok[colorIndex + 2] ?? Number.NaN);
        const rr = Number.isFinite(r) ? r : 0;
        const gg = Number.isFinite(g) ? g : 0;
        const bb = Number.isFinite(b) ? b : 0;
        rgb.push(rr, gg, bb);
        if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
          // A channel is missing: the colour is not a measurement.
          incompleteColour.push(xs.length - 1);
        } else if (r === 0 && g === 0 && b === 0) {
          // No colour measurement: it takes no part in choosing the scale.
          noColour.push(xs.length - 1);
        } else if (Math.min(r, g, b) >= 0 && Math.max(r, g, b) <= 255) {
          // A colour outside 0 to 255 is none, so it takes no part in choosing the scale of the others.
          colorMax = Math.max(colorMax, rr, gg, bb);
          const whole = [tok[colorIndex], tok[colorIndex + 1], tok[colorIndex + 2]].every((t) => t === undefined || WHOLE.test(t));
          if (whole) wholeRecords++;
          else fractionalColour = true;
        }
      }
    },
    {
      onProgress: onProgress
        ? (fraction) => onProgress({ stage: 'decoding', fraction })
        : undefined,
    },
  );

  const count = xs.length;
  if (count === 0) throw new Error('PTS file has no readable points');

  // Recentre via the float64 coordinate bridge so survey-scale coordinates
  // keep sub-metre precision.
  const global = new Float64Array(count * 3);
  for (let p = 0; p < count; p++) {
    global[p * 3] = xs[p];
    global[p * 3 + 1] = ys[p];
    global[p * 3 + 2] = zs[p];
  }

  // Intensity: PTS intensity has no fixed range and can be signed (the
  // format's documented range is −2048…2047). The display store shifts any
  // negative range up to start at 0 and rescales a 0–1 range to the full Uint16
  // span; a wider range is taken as a raw value. When the store changes a
  // measured value (a shift, a clamp, a rounding), the measured values are kept
  // in `sourceIntensity`, so a measured zero stays zero in every export
  // whatever else the file holds.
  let intensity: Uint16Array | undefined;
  let sourceIntensity: Float64Array | undefined;
  let intensityFacts: SourceIntensityFacts | undefined;
  let intensityInvalid: Uint8Array | undefined;
  if (hasIntensity) {
    const store = pcdIntensityStore(Float64Array.from(intensityVals), 'ascii', 0, { shiftNegative: true });
    intensity = store.intensity;
    sourceIntensity = store.sourceIntensity;
    intensityFacts = store.facts;
    intensityInvalid = store.invalid;
  }

  // Colour: 0–255 bytes, or 0–1 when every value is at or below 1 and some
  // value is written with a decimal point or an exponent. Whole numbers alone
  // are bytes, however dark, so a point keeps its colour whatever else the
  // file holds. Where the file could mean either, the load says which was used.
  let colors: Uint8Array | undefined;
  let attributeInvalid: Uint8Array | undefined;
  const colourNotes: string[] = [];
  const noColourCount = noColour.length;
  if (hasColor && noColourCount + incompleteColour.length === count) {
    colourNotes.push(incompleteColour.length === 0
      ? 'Every point has colour 0,0,0, which PTS reserves for no colour, so the file is read without colour.'
      : 'No point has a complete colour that is not 0,0,0 (PTS reserves 0,0,0 for no colour), so the file is read without colour.');
  } else if (hasColor) {
    const normalized = colorMax <= 1 && fractionalColour;
    if (colorMax > 0 && colorMax <= 1 && !fractionalColour) {
      colourNotes.push('Every colour value is a whole number no higher than 1, so colour was read as 0 to 255, not as 0 to 1.');
    } else if (normalized && wholeRecords > 0) {
      colourNotes.push(
        `${wholeRecords.toLocaleString('en-US')} point${wholeRecords === 1 ? ' has' : 's have'} whole-number colour values ` +
          `no higher than 1 in a file whose other colour values are fractional, so ` +
          `${wholeRecords === 1 ? 'it was' : 'they were'} read as 0 to 1 like the rest.`,
      );
    }
    colors = new Uint8Array(count * 3);
    let beyondByte = 0;
    for (let k = 0; k < count * 3; k++) {
      const v = Math.round(normalized ? rgb[k] * 255 : rgb[k]);
      if (v >= 0 && v <= 255) colors[k] = v;
      else {
        const p = Math.floor(k / 3);
        attributeInvalid ??= new Uint8Array(count);
        if (attributeInvalid[p] === 0) beyondByte++;
        attributeInvalid[p] = ATTR_COLOUR_INVALID;
      }
    }
    if (beyondByte > 0) {
      colourNotes.push(
        `${beyondByte.toLocaleString('en-US')} point${beyondByte === 1 ? ' has' : 's have'} a colour outside 0 to 255, ` +
          `so ${beyondByte === 1 ? 'its' : 'their'} colour is marked unavailable.`,
      );
    }
    if (noColourCount > 0) {
      attributeInvalid ??= new Uint8Array(count);
      for (const p of noColour) attributeInvalid[p] = ATTR_COLOUR_INVALID;
      colourNotes.push(
        `${noColourCount.toLocaleString('en-US')} point${noColourCount === 1 ? ' has' : 's have'} colour 0,0,0, ` +
          `which PTS reserves for no colour, so ${noColourCount === 1 ? 'its' : 'their'} colour is marked unavailable.`,
      );
    }
  }
  if (hasColor && colors && incompleteColour.length > 0) {
    attributeInvalid ??= new Uint8Array(count);
    for (const p of incompleteColour) attributeInvalid[p] |= ATTR_COLOUR_INVALID;
    const n = incompleteColour.length;
    colourNotes.push(
      `${n.toLocaleString('en-US')} point${n === 1 ? ' has' : 's have'} a missing or non-numeric colour channel, ` +
        `so ${n === 1 ? 'its' : 'their'} colour is marked unavailable.`,
    );
  }
  if (intensityInvalid) {
    attributeInvalid ??= new Uint8Array(count);
    let n = 0;
    for (let p = 0; p < count; p++) if (intensityInvalid[p]) { attributeInvalid[p] |= ATTR_INTENSITY_INVALID; n++; }
    colourNotes.push(
      `${n.toLocaleString('en-US')} point${n === 1 ? ' has' : 's have'} a missing or non-numeric intensity, ` +
        `so ${n === 1 ? 'its' : 'their'} intensity is marked unavailable, not read as 0.`,
    );
  }
  noColour.length = 0;
  incompleteColour.length = 0;

  // Release the JS number[] accumulators now the typed outputs are built —
  // the same memory-spike trim loadXyz does (avoids holding the boxed-number
  // arrays alongside the typed buffers on a large PTS scan).
  xs.length = 0; ys.length = 0; zs.length = 0;
  intensityVals.length = 0; rgb.length = 0;

  // The line reader already refuses a non-numeric x/y/z, so this is the shared
  // policy standing behind it rather than a second filter: it computes the
  // floored-min origin the survivors deserve and recentres in float64.
  const clean = sanitizeAndRecenter(global, { colors, intensity, sourceIntensity, attributeInvalid });

  // A declared count above the decoded total means point lines went missing:
  // a truncated or partly-malformed file. Every point that decoded is still
  // shown, and the shortfall is recorded as a truncation so every coverage
  // surface (the export point basis included) says how many were read.
  const short = declaredCount !== undefined && count < declaredCount;
  const truncation: Truncation | undefined = short ? { read: count, declared: declaredCount! } : undefined;
  let metadata = withLoadWarning(
    truncation ? { truncation } : undefined,
    short
      ? `PTS declared ${declaredCount} points but only ${count} were read: the ` +
          `file may be truncated or contain malformed lines.`
      : undefined,
  );
  if (unreadable > 0 && !short) {
    metadata = withLoadWarning(metadata, `${unreadable.toLocaleString('en-US')} record${unreadable === 1 ? ' was' : 's were'} skipped for an unreadable x, y or z.`);
  }
  metadata = withLoadWarning(metadata, namesNote);
  for (const n of colourNotes) metadata = withLoadWarning(metadata, n);
  metadata = withLoadWarning(metadata, clean.warning);
  if (intensityFacts && clean.attributes.sourceIntensity) {
    metadata = { ...metadata, spectral: { ...metadata?.spectral, intensity: intensityFacts } };
  }

  return new PointCloud({
    positions: clean.positions,
    colors: clean.attributes.colors,
    intensity: clean.attributes.intensity,
    sourceIntensity: clean.attributes.sourceIntensity,
    attributeInvalid: clean.attributes.attributeInvalid,
    origin: clean.origin,
    sourceFormat: 'pts',
    name,
    decodedPointCount: count,
    metadata,
  });
}
