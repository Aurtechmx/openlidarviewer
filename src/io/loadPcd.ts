/**
 * loadPcd.ts
 *
 * PCD (Point Cloud Data) loader. PCD has three body encodings — `ascii`,
 * `binary`, and `binary_compressed` (the last LZF-compressed). Rather than
 * re-implement the LZF decompressor, decoding is delegated to three.js's vetted
 * `PCDLoader`; this module adapts its output into the viewer's `PointCloud` —
 * recentred through the coordinate bridge, with attributes normalised to the
 * viewer's typed-array conventions.
 *
 * Two exceptions. `PCDLoader` parses positions into a Float32Array, which
 * rounds ascii bodies and binary or compressed bodies with an 8-byte float or
 * a 32-bit integer axis before the origin could be subtracted. For those the
 * x/y/z columns are re-read in f64, each axis at its declared type and width
 * (`pcdColumns.ts`), and a file that cannot be re-read is refused. It also
 * stores labels as int32, so the label field is re-read the same way and
 * placed by `pcdLabels.ts`. It reads colour only from a field named `rgb`, so
 * a packed `rgba` field is read by `pcdRgba.ts`. And it starts a body one
 * character after the DATA encoding word, so it is given a copy whose DATA
 * line ends in a single LF (`pcdDataLine.ts`).
 *
 * `PCDLoader.parse` builds only data (no DOM), so this runs in the parse worker.
 */

import { Color, SRGBColorSpace } from 'three';
import { PCDLoader } from 'three/addons/loaders/PCDLoader.js';
import { PointCloud } from '../model/PointCloud';
import { sourcePositions } from '../model/pointFrames';
import { LoadError } from './loadErrors';
import type { CloudMetadata } from '../model/PointCloud';
import {
  sanitizeAndRecenter,
  withLoadWarning,
  outputRecordFor,
  RECORD_DROPPED,
  RECORD_NOT_WITNESSED,
  type CompactionWitness,
} from './sanitizeCloud';
import { sourceFloat32Step } from './sourceFloat32';
import {
  CellState,
  NO_RECORD,
  cellIndexOf,
  pcdCellFromOrdinal,
  tallyCellStates,
  type AcquisitionPose,
  type OrganizedRangeFrame,
  type OrganizedRangeSet,
} from '../model/OrganizedRange';
import type { AcquisitionStationSet } from '../model/AcquisitionStations';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID } from '../model/PointCloud';
import { pcdFieldWiderThanFloat32, readPcdColumns, walkPcdLzf, type PcdBodyLayout } from './pcdColumns';
import { pcdExtraFields, pcdFieldInventory, pcdScanColumns } from './pcdScanFields';
import { pcdLabelChannel } from './pcdLabels';
import { pcdIntensityStore, pcdLoaderIntensity } from './pcdIntensity';
import type { SourceIntensityFacts, SourceSpectral } from './sourceSpectral';
import { pcdDataLine, pcdFieldSpacing, pcdLoaderInput } from './pcdDataLine';
import { isPackedColour, pcdAlphaWarning, readPcdRgba } from './pcdRgba';
import { truncationText, type Truncation } from './truncation';

/** Round and clamp a value into the 0–255 byte range. */
function clampByte(v: number): number {
  if (v < 0) return 0;
  if (v > 255) return 255;
  return Math.round(v);
}

/**
 * The acquisition viewpoint a PCD header declares.
 *
 * PCD writes it as `tx ty tz qw qx qy qz`: a translation followed by a
 * quaternion whose SCALAR COMPONENT COMES FIRST. The scalar-first order is
 * carried in the field names rather than a comment, because the alternative —
 * a four-number tuple — reads identically whichever convention produced it.
 */
interface PcdViewpoint {
  readonly translation: readonly [number, number, number];
  readonly rotation: {
    readonly w: number;
    readonly x: number;
    readonly y: number;
    readonly z: number;
  };
}

/** The subset of PCD header facts the f64 position path needs. */
interface PcdHeaderFacts extends PcdBodyLayout {
  /** Body encoding — `ascii`, `binary` or `binary_compressed`. */
  data: string;
  /** Field names in record order, lower-cased. */
  fields: string[];
  sizes: number[];
  types: string[];
  counts: number[];
  points: number;
  /** Declared columns. For an unorganized cloud this is the whole point count. */
  width: number;
  /** Declared rows. `1` for an unorganized cloud. */
  height: number;
  /**
   * The declared viewpoint, or `undefined` when the header carries no
   * VIEWPOINT line. The default `0 0 0 1 0 0 0` and an absent line are kept
   * apart: one is the file stating where the sensor was, the other is the file
   * saying nothing.
   */
  viewpoint?: PcdViewpoint;
  /** Offset of the first body byte: just past the whole DATA line. */
  bodyOffset: number;
  /** Offset just past the encoding word on the DATA line. */
  tokenEnd: number;
  /** Why the header cannot be read the same way by every reader, or undefined. */
  ambiguity?: string;
}

/** The header keys PCDLoader reads, each by an anchored regex. */
const HEADER_KEYS = ['VERSION', 'FIELDS', 'SIZE', 'TYPE', 'COUNT', 'WIDTH', 'HEIGHT', 'VIEWPOINT', 'POINTS'] as const;

/**
 * Parse the PCD text header. The header is decoded one byte per character,
 * so character offsets into it are byte offsets into the buffer even when a
 * comment holds non-ASCII text.
 * Returns `null` when the header cannot be resolved — the caller falls back
 * to PCDLoader's positions.
 */
function parsePcdHeaderFacts(buffer: ArrayBuffer): PcdHeaderFacts | null {
  // Decode only the header — up to and including the DATA line — never the
  // body. A fixed 4 KiB probe silently truncated here: a valid header with many
  // FIELDS or long comments can push DATA past it, and a miss returned null,
  // which switched the f64 precision path OFF and let PCDLoader's f32 positions
  // through with no warning — quantising a UTM easting to a few centimetres.
  // PCDLoader scans the WHOLE buffer for DATA, so matching that is what keeps
  // the two parsers agreeing on every file both accept.
  const line = pcdDataLine(buffer);
  // Non-ASCII characters read as `?`, as PCDLoader is given them (pcdDataLine.ts).
  // eslint-disable-next-line no-control-regex
  const probe = new TextDecoder('latin1').decode(new Uint8Array(buffer, 0, line.bodyOffset)).replace(/[^\x00-\x7f]/g, '?');
  // The pattern PCDLoader uses to find the encoding word. The body does NOT
  // start where its match ends: the match takes one character after the word,
  // and a CRLF or a trailing space leaves the rest of the line in front of the
  // payload. The body starts after the whole DATA line (pcdDataLine.ts).
  const m = /[\r\n]DATA\s(\S*)\s/i.exec(probe);
  if (!m) return null;

  const facts: PcdHeaderFacts = {
    data: m[1].toLowerCase(),
    fields: [],
    sizes: [],
    types: [],
    counts: [],
    points: 0,
    width: 0,
    height: 0,
    bodyOffset: line.bodyOffset,
    tokenEnd: m.index + m[0].length - 1,
  };
  if (line.ending === 'lone-cr' && facts.data !== 'ascii') {
    facts.ambiguity =
      'the DATA line ends with a carriage return and no line feed, so readers would start the points at different bytes.';
  }
  // Read the header with PCDLoader's own rules. Its header string runs through
  // the DATA line, has the lines that start with `#` blanked, and each key is
  // found by an anchored, case-insensitive, non-global regex: the key at the
  // start of a line, ONE space, then the rest of the line. Only the first such
  // line counts, and a value is split on single spaces and read with parseInt.
  // Reading the same facts the same way is what keeps this guard and the loader
  // looking at one POINTS, SIZE and COUNT.
  const header = probe.slice(0, facts.tokenEnd + 1).replace(/^#.*/gm, '');
  const value = (key: string): string | null => new RegExp(`^${key} (.*)`, 'im').exec(header)?.[1] ?? null;
  const ints = (v: string, radix?: number): number[] => v.split(' ').map((x) => parseInt(x, radix ?? 10));

  const fields = value('FIELDS');
  const sizes = value('SIZE');
  const types = value('TYPE');
  const counts = value('COUNT');
  const points = value('POINTS');
  const width = value('WIDTH');
  const height = value('HEIGHT');
  const viewpoint = value('VIEWPOINT');
  if (fields !== null) facts.fields = fields.split(' ').map((f) => f.toLowerCase());
  if (sizes !== null) facts.sizes = ints(sizes);
  if (types !== null) facts.types = types.split(' ').map((t) => t.toUpperCase());
  if (counts !== null) facts.counts = ints(counts);
  if (points !== null) facts.points = parseInt(points, 10);
  if (width !== null) facts.width = parseInt(width);
  if (height !== null) facts.height = parseInt(height);
  if (viewpoint !== null) {
    const v = viewpoint.trim().split(/\s+/).map(Number);
    // A partial or non-numeric VIEWPOINT is not a viewpoint. Reading it as
    // one would place the sensor at a position the file never gave.
    if (v.length === 7 && v.every((n) => Number.isFinite(n))) {
      facts.viewpoint = {
        translation: [v[0], v[1], v[2]],
        rotation: { w: v[3], x: v[4], y: v[5], z: v[6] },
      };
    }
  }
  // A line that names a key but is not in the form the loader reads (indented,
  // or tab-separated from its value) is skipped by PCDLoader and may be read by
  // another reader, so two readers would take two values for one fact. Refuse
  // it rather than choose between them.
  for (const key of HEADER_KEYS) {
    const strict = new RegExp(`^${key} `, 'i');
    let spelled = 0;
    let read = 0;
    for (const line of header.split(/[\r\n]+/)) {
      if (line.trim().split(/\s+/)[0].toUpperCase() !== key) continue;
      spelled++;
      if (strict.test(line)) read++;
    }
    if (spelled !== read) {
      facts.ambiguity =
        `a ${key} line is not written as "${key} <value>" at the start of a line with one space, so readers would take different values for it.`;
      break;
    }
  }
  // COUNT is optional and defaults to 1 per field; POINTS to WIDTH × HEIGHT.
  if (facts.counts.length === 0) facts.counts = facts.fields.map(() => 1);
  if (points === null) facts.points = facts.width * facts.height;
  return facts;
}

/**
 * The encodings whose record walk is tested record for record, so a grid cell
 * can name the record it came from: ascii, and binary with x, y and z all
 * 8-byte floats. docs/acquisition-grid.md lists the others as not claimed.
 */
function identityEncoding(facts: PcdHeaderFacts): boolean {
  if (facts.data === 'ascii') return true;
  if (facts.data !== 'binary') return false;
  return ['x', 'y', 'z'].every((name) => {
    const i = facts.fields.indexOf(name);
    return i >= 0 && facts.types[i] === 'F' && facts.sizes[i] === 8;
  });
}

/** What the header claims about organization, once the records have their say. */
type PcdOrganization =
  | { readonly kind: 'none' }
  | { readonly kind: 'refused'; readonly warning: string }
  | { readonly kind: 'grid'; readonly width: number; readonly height: number };

/**
 * Decide whether an organized grid can be recorded for this file.
 *
 * A declared grid is a CLAIM, and the sidecar costs about nine bytes per cell,
 * so the claim is never what sizes the allocation. The bound is the DECODED
 * RECORD COUNT: the grid is accepted only when `WIDTH × HEIGHT` equals the
 * number of records the file actually supplied, which is also the only case
 * where a cell has a record to correspond to. A header reading `100000 1000`
 * over an 87-byte body therefore allocates nothing, rather than 900 MB.
 *
 * `HEIGHT > 1` is PCL's own test for an organized dataset (`PointCloud::at`
 * throws `UnorganizedPointCloudException` below it), so a HEIGHT of 1 is an
 * ordinary unorganized cloud and not a one-row grid.
 */
function pcdOrganization(facts: PcdHeaderFacts, decodedCount: number): PcdOrganization {
  const { width, height } = facts;
  if (!Number.isInteger(width) || !Number.isInteger(height)) return { kind: 'none' };
  if (!(width > 0) || !(height > 1)) return { kind: 'none' };
  const cells = width * height;
  if (!Number.isSafeInteger(cells) || cells !== decodedCount) {
    return {
      kind: 'refused',
      warning:
        `The header declares an organized ${width} × ${height} grid ` +
        `(${cells} cells), and ${decodedCount} records were read from the file. ` +
        `No acquisition grid is recorded: a grid the records contradict cannot ` +
        `be mapped to them without inventing the correspondence.`,
    };
  }
  return { kind: 'grid', width, height };
}

/**
 * Build the acquisition grid for a file whose records line up with its header.
 *
 * `linked` is what separates the two encodings families. For ascii and 8-byte
 * float binary bodies OLV walks the records itself, so ordinal `i` in the grid
 * IS display record `i`, and the linkage is exact. For 4-byte float binary and
 * `binary_compressed` bodies both the count and the ORDER come from three.js's
 * PCDLoader, which OLV does not test record for record; inferring an ordering
 * from it would be exactly the invented correspondence this sidecar exists to
 * prevent. Those files keep the topology and the pose and claim no identity.
 */
function buildPcdFrame(
  grid: { readonly width: number; readonly height: number },
  global: Float64Array,
  viewpoint: PcdViewpoint | undefined,
  linked: boolean,
): OrganizedRangeFrame {
  const { width, height } = grid;
  const cells = width * height;
  const cellState = new Uint8Array(cells).fill(CellState.NOT_DECODED);
  const cellToRecord = new Int32Array(cells).fill(NO_RECORD);
  if (linked) {
    for (let i = 0; i < cells; i++) {
      const cell = pcdCellFromOrdinal(i, width);
      const ci = cellIndexOf(cell.row, cell.column, width);
      const finite =
        Number.isFinite(global[i * 3]) &&
        Number.isFinite(global[i * 3 + 1]) &&
        Number.isFinite(global[i * 3 + 2]);
      // A non-finite record is SOURCE_INVALID: the file holds a record here and
      // declares it unusable. It is NOT a no-return. PCD has no no-return
      // semantics — nothing in the format says the sensor looked along a
      // direction and got nothing back — so this loader must never produce
      // CellState.NO_RETURN, whatever a cell's contents look like.
      cellState[ci] = finite ? CellState.VALID_RETURN : CellState.SOURCE_INVALID;
      if (finite) cellToRecord[ci] = i;
    }
  }
  const pose: AcquisitionPose | undefined = viewpoint
    ? {
        worldTranslation: viewpoint.translation,
        // PCD declares one viewpoint and no second, scanner-frame position, so
        // there is no `localPosition` here to be readable or malformed.
        localPositionSource: 'not-applicable',
        rotation: viewpoint.rotation,
        rotationSource: 'source-declared',
      }
    : undefined;
  return {
    id: 'pcd-grid',
    sourceKind: 'pcd-organized',
    width,
    height,
    cellState,
    cellToRecord,
    acquisitionPose: pose,
    linkage: linked
      ? { kind: 'exact' }
      : { kind: 'unavailable', reason: 'source-record-identity-unavailable' },
    diagnostics: tallyCellStates(cellState),
  };
}

/**
 * Rewrite a frame's record indices from pre-sanitation to display indices.
 *
 * Returns `null` when the witness cannot answer for an index the frame claims,
 * which the caller turns into the honest degrade rather than a guess.
 */
function remapPcdFrame(
  frame: OrganizedRangeFrame,
  witness: CompactionWitness,
): OrganizedRangeFrame | null {
  const cellState = new Uint8Array(frame.cellState);
  const cellToRecord = new Int32Array(frame.cellToRecord);
  for (let ci = 0; ci < cellToRecord.length; ci++) {
    const source = cellToRecord[ci];
    if (source === NO_RECORD) continue;
    const output = outputRecordFor(witness, source);
    if (output === RECORD_NOT_WITNESSED) return null;
    if (output === RECORD_DROPPED) {
      cellToRecord[ci] = NO_RECORD;
      cellState[ci] = CellState.NOT_DECODED;
      continue;
    }
    cellToRecord[ci] = output;
  }
  return { ...frame, cellState, cellToRecord, diagnostics: tallyCellStates(cellState) };
}

/**
 * Load a `.pcd` point cloud into a `PointCloud`.
 *
 * @param buffer Raw file bytes.
 * @param name   Display name (defaults to `"cloud.pcd"`).
 */
/**
 * LZF's best case: a three-byte back-reference emits at most 264 bytes, so no
 * honest `binary_compressed` chunk inflates past 88 times its compressed size.
 */
const LZF_MAX_EXPANSION = 88;

/**
 * Refuse a PCD whose header claims more than its bytes can hold, before
 * PCDLoader sizes anything from it. PCDLoader allocates the decompressed
 * `binary_compressed` chunk straight from a u32 in the file and walks POINTS
 * records of a binary body without bounds, so an 80-byte file could ask for
 * 4 GB. Every check is a physical bound, never a heuristic: an honest file is
 * always inside it.
 */
function assertPcdSizesPlausible(buffer: ArrayBuffer, facts: PcdHeaderFacts | null): void {
  if (!facts) return;
  const fail = (why: string): never => {
    throw new LoadError('malformed-file', `malformed PCD: ${why}`);
  };
  if (facts.ambiguity) fail(facts.ambiguity);
  const points = facts.points;
  if (!Number.isSafeInteger(points) || points < 0) fail(`invalid POINTS ${points}.`);
  const remaining = Math.max(0, buffer.byteLength - facts.bodyOffset);
  // Every SIZE and COUNT the header gives for a declared field must be a
  // positive integer. A zero, negative, fractional or non-numeric entry made
  // the record size 0 (or NaN), which switched the length checks below off
  // while PCDLoader still looped POINTS times: 20 million points from a
  // 200-byte file.
  const declared = facts.fields.length;
  for (let i = 0; i < Math.min(declared, facts.sizes.length); i++) {
    if (!Number.isSafeInteger(facts.sizes[i]) || facts.sizes[i] <= 0) {
      fail(`field ${i + 1} declares SIZE ${facts.sizes[i]}, which is not a positive integer.`);
    }
  }
  for (let i = 0; i < Math.min(declared, facts.counts.length); i++) {
    if (!Number.isSafeInteger(facts.counts[i]) || facts.counts[i] <= 0) {
      fail(`field ${i + 1} declares COUNT ${facts.counts[i]}, which is not a positive integer.`);
    }
  }
  let rowSize = 0;
  for (let i = 0; i < declared; i++) rowSize += (facts.sizes[i] || 0) * (facts.counts[i] ?? 1);
  // A binary record layout needs a SIZE for every declared field; a short SIZE
  // line leaves the loader summing NaN while its POINTS loop still runs.
  if (facts.data !== 'ascii' && points > 0 && (rowSize <= 0 || facts.sizes.length < declared)) {
    fail('the header declares no positive SIZE for each of its fields, so no record size can be derived.');
  }
  if (facts.data === 'binary' || facts.data === 'binary_compressed') {
    // Without a COUNT line every field has one value. A list that is too short gives no record size.
    if (facts.counts.length !== declared || facts.sizes.length !== declared || facts.types.length !== declared) {
      fail('SIZE, TYPE and any COUNT line must each have one entry per field.');
    }
    for (const name of ['x', 'y', 'z']) {
      const i = facts.fields.indexOf(name);
      if (i < 0 || i !== facts.fields.lastIndexOf(name) || facts.counts[i] !== 1) {
        fail(`one scalar ${name} coordinate per point is required.`);
      }
    }
  }
  // An ascii body is deliberately NOT refused on POINTS: PCDLoader walks the
  // text lines, never POINTS, and the f64 re-read sizes its buffers from the
  // rows it counts, so a lying POINTS degrades to the rows present at a cost
  // bounded by the file, recorded as a truncation when POINTS is the larger
  // and as a load warning when it is the smaller.
  // (Only the binary encodings loop POINTS times.)
  if (facts.data === 'binary') {
    if (points * rowSize > remaining) {
      fail(`POINTS ${points} × ${rowSize}-byte records exceed the ${remaining}-byte body.`);
    }
  } else if (facts.data === 'binary_compressed') {
    if (remaining < 8) fail('the compressed chunk header is missing.');
    const view = new DataView(buffer, facts.bodyOffset, 8);
    const compressed = view.getUint32(0, true);
    const decompressed = view.getUint32(4, true);
    if (compressed > remaining - 8) {
      fail(`the compressed chunk declares ${compressed} bytes, but ${remaining - 8} are present.`);
    }
    if (decompressed > compressed * LZF_MAX_EXPANSION) {
      fail(`the chunk claims to inflate ${compressed} bytes to ${decompressed}, beyond what LZF can produce.`);
    }
    // The chunk holds one field after another, and each field starts at a multiple of POINTS:
    // with another count every field after the first would be read from the wrong place.
    if (points * rowSize !== decompressed) {
      fail(`POINTS ${points} × ${rowSize}-byte records do not match the ${decompressed}-byte decompressed chunk.`);
    }
    if (!walkPcdLzf(new Uint8Array(buffer, facts.bodyOffset + 8, compressed), decompressed)) {
      fail('the LZF data does not produce the declared number of point bytes.');
    }
  }
}

/**
 * Whole records a binary body holds after the declared POINTS. Some writers pad
 * the end of a file, so a rest of zeros and white space counts as none.
 */
function recordsBeyondPoints(buffer: ArrayBuffer, facts: PcdHeaderFacts): number {
  const rowSize = facts.sizes.reduce((sum, size, i) => sum + size * (facts.counts[i] ?? 1), 0);
  const rest = new Uint8Array(buffer, facts.bodyOffset + facts.points * rowSize);
  const padding = (b: number): boolean => b === 0 || b === 9 || b === 10 || b === 13 || b === 32;
  return rest.length >= rowSize && !rest.every(padding) ? Math.floor(rest.length / rowSize) : 0;
}

export function loadPcd(buffer: ArrayBuffer, name = 'cloud.pcd'): Promise<PointCloud> {
  return new Promise((resolve) => resolve(loadPcdSync(buffer, name)));
}

function loadPcdSync(input: ArrayBuffer, name: string): PointCloud {
  const buffer = pcdFieldSpacing(input);
  let points;
  // PCDLoader.parse computes a bounding sphere internally; on a file whose x/y/z
  // carry a non-finite value, three's BufferGeometry logs "computeBoundingSphere():
  // Computed radius is NaN" — through console.ERROR (its `error` helper), not warn —
  // BEFORE we sanitise. We exclude those points below and report them through the
  // loader's own warning channel, so silence just that one message on both console
  // methods for the duration of the parse; never globally, restored in `finally`.
  const isBoundingRadiusNaN = (args: unknown[]): boolean =>
    typeof args[0] === 'string' &&
    args[0].includes('computeBoundingSphere') &&
    args[0].includes('NaN');
  const facts = parsePcdHeaderFacts(buffer);
  assertPcdSizesPlausible(buffer, facts);
  const originalWarn = console.warn;
  const originalError = console.error;
  console.warn = (...args: unknown[]): void => {
    if (isBoundingRadiusNaN(args)) return;
    originalWarn.apply(console, args as []);
  };
  console.error = (...args: unknown[]): void => {
    if (isBoundingRadiusNaN(args)) return;
    originalError.apply(console, args as []);
  };
  try {
    points = new PCDLoader().parse(facts ? pcdLoaderInput(buffer, facts.tokenEnd, facts.bodyOffset) : buffer);
  } catch (err) {
    const detail = err instanceof Error ? `: ${err.message}` : '';
    throw new Error(`This PCD file could not be read${detail}`);
  } finally {
    console.warn = originalWarn;
    console.error = originalError;
  }
  const geometry = points.geometry;

  const posAttr = geometry.getAttribute('position');
  if (!posAttr || posAttr.count === 0) {
    throw new Error('PCD file has no readable points');
  }
  const count = posAttr.count;

  // Positions, split on what precision the source actually carries:
  //  - ascii bodies, and binary or compressed bodies with an 8-byte float or a
  //    32-bit integer axis, hold more than a float32 keeps, but PCDLoader
  //    parses them into a Float32Array: a UTM-scale easting snaps to a
  //    centimetre grid, and integers 500000000 and 500000001 become one value,
  //    before the origin could ever be subtracted. For those the x/y/z columns
  //    are re-read in f64 and the origin subtraction happens in double
  //    precision; `recenter` narrows to f32 only on the small local residuals.
  //    When that re-read fails, or reaches a different record count than
  //    PCDLoader, the file is refused rather than loaded rounded.
  //  - binary and binary_compressed bodies with no such axis have no extra
  //    precision to save, so PCDLoader's values are widened verbatim.
  // The label field is re-read in the same pass, at its declared type.
  const axes = facts ? (['x', 'y', 'z'] as const).map((a) => facts.fields.indexOf(a)) : [];
  const needsPrecise =
    facts !== null &&
    axes.every((i) => i >= 0) &&
    (facts.data === 'ascii' || axes.some((i) => pcdFieldWiderThanFloat32(facts, i)));
  const labelAttr = geometry.getAttribute('label');
  const labelIndex = facts && labelAttr ? facts.fields.indexOf('label') : -1;
  // Intensity is read again at its declared type when PCDLoader's float32
  // would change it: an ascii decimal, an 8-byte float, or a 32- or 64-bit
  // integer (PCDLoader reads an 8-byte integer as 32 bits).
  const intensityAttr = geometry.getAttribute('intensity');
  const intensityIndex = facts && intensityAttr ? facts.fields.indexOf('intensity') : -1;
  const rereadIntensity =
    facts !== null && intensityIndex >= 0 && (facts.data === 'ascii' || pcdFieldWiderThanFloat32(facts, intensityIndex));
  // An ascii `rgb` token that is not a packed colour (`nan`, which PCL writes
  // for some opaque colours) gets a colour from PCDLoader all the same.
  const rgbIndex = facts?.data === 'ascii' && geometry.getAttribute('color') ? facts.fields.indexOf('rgb') : -1;
  const wanted = [
    ...(needsPrecise ? axes : []),
    ...(labelIndex >= 0 ? [labelIndex] : []),
    ...(rereadIntensity ? [intensityIndex] : []),
    ...(rgbIndex >= 0 ? [rgbIndex] : []),
  ];
  const unsafe: number[] = [];
  const scanColumns = facts ? pcdScanColumns(facts, count) : [];
  const columns = facts && (wanted.length > 0 || scanColumns.length > 0)
    ? readPcdColumns(buffer, facts, wanted, unsafe, scanColumns)
    : null;
  // A column is used only when it reached the same record count PCDLoader did.
  const usable = columns !== null && columns.every((c) => c.length === count) ? columns : null;
  if (needsPrecise && usable === null) {
    throw new LoadError(
      'malformed-file',
      'This PCD file was not opened: its coordinates hold more precision than a 32-bit float, ' +
        'and they could not be read again at full precision, so they would be rounded.',
      undefined,
      { userFacing: true },
    );
  }
  const columnOf = (fi: number): { values: Float64Array; unsafe: number } | null => {
    const k = fi >= 0 && usable ? wanted.indexOf(fi, needsPrecise ? 3 : 0) : -1;
    return k >= 0 && usable ? { values: usable[k], unsafe: unsafe[k] ?? 0 } : null;
  };
  if (needsPrecise && facts) {
    const beyond = [0, 1, 2].reduce((sum, k) => sum + (unsafe[k] ?? 0), 0);
    if (beyond > 0) {
      throw new LoadError(
        'malformed-file',
        `This PCD file was not opened: ${beyond.toLocaleString('en-US')} of its integer coordinates ` +
          `${beyond === 1 ? 'is' : 'are'} larger than ${Number.MAX_SAFE_INTEGER.toLocaleString('en-US')}, ` +
          'the largest whole number the viewer holds exactly, so they would be moved.',
        undefined,
        { userFacing: true },
      );
    }
  }
  // True only when OLV walked the record stream itself, reached the same
  // record count PCDLoader did, and the encoding is one whose record order is
  // tested record for record. Cell-to-record identity is claimed on this and
  // nothing else.
  const walkedRecords = needsPrecise && facts !== null && identityEncoding(facts);
  const global = new Float64Array(count * 3);
  if (needsPrecise && usable) {
    const [xs, ys, zs] = usable;
    for (let i = 0; i < count; i++) {
      global[i * 3] = xs[i];
      global[i * 3 + 1] = ys[i];
      global[i * 3 + 2] = zs[i];
    }
  } else {
    for (let i = 0; i < count; i++) {
      global[i * 3] = posAttr.getX(i);
      global[i * 3 + 1] = posAttr.getY(i);
      global[i * 3 + 2] = posAttr.getZ(i);
    }
  }
  const labelColumn = columnOf(labelIndex);
  const labels = labelColumn && labelColumn.unsafe === 0 ? labelColumn.values : null;

  // Colour — PCDLoader yields 0–1 floats; the viewer stores 0–255 bytes.
  // PCDLoader stores each colour through `Color.setRGB(r, g, b, SRGBColorSpace)`,
  // so with three.js colour management enabled the attribute holds LINEAR
  // values. The file's bytes are sRGB, so the values are converted back to
  // sRGB before scaling; scaling the linear values darkens every channel
  // (packed (128, 64, 255) would read back as (55, 13, 255)).
  let colors: Uint8Array | undefined;
  const colorAttr = geometry.getAttribute('color');
  if (colorAttr) {
    colors = new Uint8Array(count * 3);
    const c = new Color();
    const srgb = { r: 0, g: 0, b: 0 };
    for (let i = 0; i < count; i++) {
      c.setRGB(colorAttr.getX(i), colorAttr.getY(i), colorAttr.getZ(i));
      c.getRGB(srgb, SRGBColorSpace);
      colors[i * 3] = clampByte(srgb.r * 255);
      colors[i * 3 + 1] = clampByte(srgb.g * 255);
      colors[i * 3 + 2] = clampByte(srgb.b * 255);
    }
  }

  // A packed `rgba` field, which PCDLoader does not read, gives the same r, g,
  // b bytes an `rgb` field does. Its alpha is counted and named, not kept.
  let attributeInvalid: Uint8Array | undefined;
  const colourWarnings: string[] = [];
  const fieldWarnings: string[] = [];
  let translucent = 0;
  const packed = columnOf(rgbIndex);
  if (packed && facts) {
    let n = 0;
    for (let i = 0; i < count; i++) {
      if (isPackedColour(packed.values[i], facts.types[rgbIndex], facts.sizes[rgbIndex])) continue;
      (attributeInvalid ??= new Uint8Array(count))[i] = ATTR_COLOUR_INVALID;
      n++;
    }
    if (n > 0) {
      colourWarnings.push(
        `${n.toLocaleString('en-US')} point${n === 1 ? ' has' : 's have'} an rgb value in the PCD file that is not a packed colour, ` +
          `so ${n === 1 ? 'its' : 'their'} colour is marked unavailable.`,
      );
    }
  }
  const rgba = !colorAttr && facts ? readPcdRgba(buffer, facts, count) : null;
  if (rgba?.warning) colourWarnings.push(rgba.warning);
  if (rgba?.colors) {
    colors = rgba.colors;
    if (rgba.invalid) {
      attributeInvalid = new Uint8Array(count);
      for (let i = 0; i < count; i++) if (rgba.invalid[i]) attributeInvalid[i] = ATTR_COLOUR_INVALID;
    }
    translucent = rgba.translucent;
    if (translucent > 0) colourWarnings.push(pcdAlphaWarning(translucent, count));
  }

  // Normals — carried through unchanged when the file provides them.
  let normals: Float32Array | undefined;
  const normalAttr = geometry.getAttribute('normal');
  if (normalAttr) {
    normals = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      normals[i * 3] = normalAttr.getX(i);
      normals[i * 3 + 1] = normalAttr.getY(i);
      normals[i * 3 + 2] = normalAttr.getZ(i);
    }
  }

  // Intensity: PCD intensity is a number of no fixed range. The viewer stores
  // a Uint16 for display: a 0–1 file is rescaled to the full range so the
  // colour ramp and the inspector stay meaningful; a larger range is taken as
  // a raw value. A missing sample (`nan`, or any non-finite value) is not a
  // measurement: it takes no part in choosing the range, is stored as 0 and is
  // flagged in `attributeInvalid`, so exports write it as missing rather than
  // as 0. The store is exact for whole numbers 0 to 65535 and, by the
  // documented ×65535 rule, for a 0–1 file. Any other value (negative, above
  // 65535, fractional) is also kept as read in `sourceIntensity`, so exports
  // write the measurement and not its display encoding (see pcdIntensity.ts).
  let intensity: Uint16Array | undefined;
  let sourceIntensity: Float64Array | undefined;
  let intensitySpectral: SourceIntensityFacts | undefined;
  if (intensityAttr) {
    const column = rereadIntensity ? columnOf(intensityIndex) : null;
    const measured = column ? column.values : pcdLoaderIntensity(intensityAttr, count);
    // PCDLoader's values are float32, so they are tidied as a 4-byte float.
    const store = column && facts
      ? pcdIntensityStore(measured, facts.types[intensityIndex], facts.sizes[intensityIndex])
      : pcdIntensityStore(measured, 'F', 4);
    intensity = store.intensity;
    if (store.invalid) {
      attributeInvalid ??= new Uint8Array(count);
      for (let i = 0; i < count; i++) if (store.invalid[i]) attributeInvalid[i] |= ATTR_INTENSITY_INVALID;
    }
    sourceIntensity = store.sourceIntensity;
    intensitySpectral = store.facts;
    if (column && column.unsafe > 0) {
      fieldWarnings.push(
        `${column.unsafe.toLocaleString('en-US')} PCD intensity value${column.unsafe === 1 ? ' is' : 's are'} larger than ` +
          `${Number.MAX_SAFE_INTEGER.toLocaleString('en-US')}, the largest whole number the viewer holds exactly, ` +
          `so ${column.unsafe === 1 ? 'it is' : 'they are'} treated as missing.`,
      );
    }
  }

  // Labels: read at their declared type and width. Labels of 0 to 255 are
  // the classification; any other label keeps every label out of
  // classification and in an Extra Bytes field (see pcdLabels.ts).
  let classification: Uint8Array | undefined;
  let labelExtra: ReturnType<typeof pcdLabelChannel> | undefined;
  if (labelAttr) {
    if (labels && facts && labelIndex >= 0) {
      labelExtra = pcdLabelChannel(labels, facts.types[labelIndex] ?? 'F', facts.sizes[labelIndex] ?? 4);
      classification = labelExtra.classification;
      if (labelExtra.warning) fieldWarnings.push(labelExtra.warning);
    } else if (labelColumn && labelColumn.unsafe > 0) {
      fieldWarnings.push(
        `${labelColumn.unsafe.toLocaleString('en-US')} PCD label${labelColumn.unsafe === 1 ? ' is' : 's are'} larger than ` +
          `${Number.MAX_SAFE_INTEGER.toLocaleString('en-US')}, the largest whole number the viewer holds exactly, ` +
          'so the label field is not used.',
      );
    } else {
      fieldWarnings.push(
        'The PCD label field could not be read at its declared type, so it is not used as classification.',
      );
    }
  }

  // Drop unplaceable points — a binary body can carry a NaN bit pattern, an
  // ascii one the literal token — and recentre the survivors. `count` stays the
  // DECODED count: the file really did hold that many records, and the warning
  // is where the exclusion is reported.
  // Header facts and grid VALIDATION apply to every encoding; only the record
  // identity inside the frame depends on which body OLV can walk.
  const organization = facts ? pcdOrganization(facts, count) : { kind: 'none' as const };
  let metadata: CloudMetadata | undefined;
  if (organization.kind === 'refused') {
    metadata = withLoadWarning(metadata, organization.warning);
  }
  for (const w of [...colourWarnings, ...fieldWarnings]) metadata = withLoadWarning(metadata, w);
  const isStoredFloat32 = (i: number | undefined): boolean =>
    facts !== null && i !== undefined && i >= 0 && facts.data !== 'ascii' && facts.types[i] === 'F' && facts.sizes[i] === 4;
  const sourceFloat32 = sourceFloat32Step(global, [isStoredFloat32(axes[0]), isStoredFloat32(axes[1]), isStoredFloat32(axes[2])]);
  if (sourceFloat32) metadata = { ...metadata, sourceFloat32 };
  const frame =
    organization.kind === 'grid'
      ? buildPcdFrame(organization, global, facts?.viewpoint, walkedRecords)
      : undefined;

  const extra = pcdExtraFields(usable ? scanColumns : [], labelExtra, count);
  const extraBytes = extra.bytes;
  const clean = sanitizeAndRecenter(
    global,
    { colors, intensity, sourceIntensity, classification, normals, attributeInvalid },
    // The witness costs an Int32Array only when something was actually
    // dropped. It is the only way a linked grid survives compaction, and how
    // the label and scanner fields follow the surviving points.
    { witness: (frame !== undefined && walkedRecords) || extraBytes !== undefined },
  );
  const keptExtraBytes =
    extraBytes ? compactExtraBytes(extraBytes, extra.width, count, clean.witness) : undefined;

  const held = new Set(['x', 'y', 'z']);
  if (clean.attributes.colors) held.add(colorAttr ? 'rgb' : 'rgba');
  if (clean.attributes.intensity) held.add('intensity');
  if (clean.attributes.classification) held.add('label');
  if (clean.attributes.normals) for (const axis of ['normal_x', 'normal_y', 'normal_z']) held.add(axis);
  if (keptExtraBytes) for (const field of extra.names) held.add(field);
  const inventory = facts ? pcdFieldInventory(facts, held) : undefined;
  if (inventory) {
    metadata = { ...metadata, sourceFields: inventory.fields };
    if (inventory.notKept.length) {
      const names = inventory.notKept.slice(0, 8).map((field) => field.slice(0, 48)).join(', ');
      const more = inventory.notKept.length > 8 ? ' and ' + (inventory.notKept.length - 8) + ' more' : '';
      metadata = withLoadWarning(metadata,
        'Some PCD fields could not be kept in full (' + names + more + '). Keep the original file for these values.',
      );
    }
  }

  // An ascii body with fewer records than its header declares is a partial
  // source. Binary bodies that fall short are refused above. Like PTX, both
  // counts leave out the records read that hold no placeable point.
  const declaredTotal = facts && facts.data === 'ascii' ? facts.points : 0;
  if (Number.isSafeInteger(declaredTotal) && declaredTotal > count) {
    const truncation: Truncation = {
      read: count - clean.excludedCount,
      declared: declaredTotal - clean.excludedCount,
    };
    metadata = { ...withLoadWarning(metadata, truncationText(truncation)), truncation };
  } else if (facts && facts.data === 'ascii' && Number.isSafeInteger(declaredTotal) && declaredTotal < count) {
    // PCDLoader reads every row of an ascii body, so the extra rows are kept.
    metadata = withLoadWarning(
      metadata,
      `The PCD header declares ${declaredTotal.toLocaleString('en-US')} point${declaredTotal === 1 ? '' : 's'}, ` +
        `but the file holds ${count.toLocaleString('en-US')} rows. All rows were read.`,
    );
  } else if (facts && facts.data === 'binary') {
    const beyond = recordsBeyondPoints(buffer, facts);
    if (beyond > 0) {
      const truncation: Truncation = { read: count - clean.excludedCount, declared: count + beyond - clean.excludedCount, lowCount: true };
      metadata = {
        ...withLoadWarning(
          metadata,
          `The PCD header declares ${count.toLocaleString('en-US')} point${count === 1 ? '' : 's'}, but the file holds ` +
            `${(count + beyond).toLocaleString('en-US')} records. The last ${beyond.toLocaleString('en-US')} ` +
            `${beyond === 1 ? 'was' : 'were'} not read. Correct WIDTH, HEIGHT and POINTS in the header to open them.`,
        ),
        truncation,
      };
    }
  }

  // Sanitation compacts survivors, so any drop shifts every record index after
  // the first casualty. The witness turns that shift into an answerable
  // question instead of a reason to disown the grid.
  let organizedRange: OrganizedRangeSet | undefined;
  if (frame) {
    const remapped =
      frame.linkage.kind !== 'exact' ||
      clean.excludedCount === 0 ||
      !clean.witness ||
      clean.witness.sourceCount !== count
        ? null
        : remapPcdFrame(frame, clean.witness);
    const usable =
      frame.linkage.kind !== 'exact' || clean.excludedCount === 0
        ? frame
        : (remapped ?? {
            ...frame,
            cellToRecord: new Int32Array(frame.cellToRecord.length).fill(NO_RECORD),
            linkage: {
              kind: 'unavailable',
              reason: 'source-record-identity-unavailable',
            } as const,
          });
    organizedRange = {
      kind: 'organized-range',
      frames: [usable],
      organization: 'organized-grid',
    };
  }

  // One station for the whole file, only when the header declares a viewpoint
  // (OB-INT-02, SPEC §1.3: "Organized PCD... only if the file declares a
  // viewpoint"). A PCD has no per-scan boundary to track — one file is one
  // station — so unlike E57/PTX its range needs no witness-based remap: the
  // survivor COUNT alone gives `[0, end)`, whatever records sanitation drops.
  // `count - clean.excludedCount` reaches that count without a second direct
  // `.positions` read (`count` is the decoded record count above; sanitation
  // dropped exactly `excludedCount` of them) — `lint:position-access` counts
  // every one textually, so this is the accessor-shaped way to ask "how many
  // survived", not just a style preference.
  // Reads the pose straight off `frame` rather than rebuilding it, so this can
  // never disagree with what `buildPcdFrame` declared for the same file.
  const acquisitionStations: AcquisitionStationSet | undefined = frame?.acquisitionPose
    ? {
        kind: 'acquisition-stations',
        stations: [
          {
            id: 'pcd-viewpoint',
            source: 'pcd-viewpoint',
            pose: frame.acquisitionPose,
            recordRange: { start: 0, end: count - clean.excludedCount },
            originStatus: 'DECLARED',
          },
        ],
      }
    : undefined;

  // What the display channels do not hold, for the exports that name it.
  const spectralFacts: SourceSpectral = {
    ...(keptExtraBytes ? { extraBytes: extra.width, extraBytesFields: extra.names } : {}),
    ...(inventory?.notKept.length ? { fieldsNotKept: inventory.notKept } : {}),
    ...(translucent > 0 ? { alpha: true as const } : {}),
    ...(intensitySpectral && clean.attributes.sourceIntensity ? { intensity: intensitySpectral } : {}),
  };
  const spectral = Object.keys(spectralFacts).length > 0 ? spectralFacts : undefined;

  const cloud = new PointCloud({
    positions: clean.positions,
    colors: clean.attributes.colors,
    intensity: clean.attributes.intensity,
    sourceIntensity: clean.attributes.sourceIntensity,
    classification: clean.attributes.classification,
    normals: clean.attributes.normals,
    attributeInvalid: clean.attributes.attributeInvalid,
    ...(keptExtraBytes && extra.record
      ? { extraBytes: keptExtraBytes, extraBytesRecord: extra.record }
      : {}),
    organizedRange,
    acquisitionStations,
    origin: clean.origin,
    sourceFormat: 'pcd',
    name,
    decodedPointCount: count,
    metadata: withLoadWarning(spectral ? { ...metadata, spectral } : metadata, clean.warning),
  });
  // The viewer holds each position as a 32-bit offset from the origin. One
  // that overflows it would be drawn and exported as infinity, so the file is
  // refused instead. A body read from the wrong byte can give such values, so
  // this is a second guard behind the DATA line handling; it does not catch a
  // misread that stays finite.
  if (!allFinite(sourcePositions(cloud))) {
    throw new LoadError(
      'malformed-file',
      'This PCD file was not opened: some of its coordinates are too far from the others for the viewer to hold, ' +
        'so they would be shown and exported wrong.',
      undefined,
      { userFacing: true },
    );
  }
  return cloud;
}

/** True when every value is finite. */
function allFinite(values: Float32Array): boolean {
  for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i])) return false;
  return true;
}

/** Keep the Extra Bytes of the records sanitation kept, in order. */
function compactExtraBytes(
  extra: Uint8Array,
  width: number,
  count: number,
  witness: CompactionWitness | undefined,
): Uint8Array | undefined {
  if (!witness || witness.sourceCount !== count) return undefined;
  if (witness.kind === 'identity') return extra;
  let kept = 0;
  for (let i = 0; i < count; i++) if (outputRecordFor(witness, i) >= 0) kept++;
  const out = new Uint8Array(kept * width);
  for (let i = 0; i < count; i++) {
    const o = outputRecordFor(witness, i);
    if (o >= 0) out.set(extra.subarray(i * width, (i + 1) * width), o * width);
  }
  return out;
}
