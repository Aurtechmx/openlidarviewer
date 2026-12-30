/**
 * loadPtx.ts
 *
 * PTX loader. A PTX file is one or more blocks ("clouds"), each a terrestrial
 * laser scan: a 10-line header — grid dimensions, the scanner pose, and a 4×4
 * registration transform — followed by `cols × rows` point lines
 * (`x y z intensity [r g b]`) in the scanner's local frame.
 *
 * Each block's points are transformed to world coordinates by its own 4×4
 * matrix, so a multi-block PTX registers into one consistent cloud. In a
 * cloud with colour, RGB 0,0,0 marks a point with no colour measurement and is
 * flagged unavailable rather than kept as black. Empty grid
 * cells (a `0 0 0` line — a non-return) are skipped. A malformed block stops
 * further block parsing but never discards the blocks already read. A block
 * that holds fewer records than its grid declares ends where the next block's
 * header starts, so header lines are never read as points.
 *
 * Pure (no DOM, no three.js) — runs in the parse worker.
 */

import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, PointCloud } from '../model/PointCloud';
import type { CloudMetadata } from '../model/PointCloud';
import { sanitizeAndRecenter, withLoadWarning } from './sanitizeCloud';
import { LoadError } from './loadErrors';
import { pcdIntensityStore } from './pcdIntensity';
import type { Truncation } from './truncation';
import { remapFrames } from './organizedRangeRemap';
import { remapAcquisitionStations } from './acquisitionStationsRemap';
import type { AcquisitionStation, AcquisitionStationSet } from '../model/AcquisitionStations';
import {
  CellState,
  NO_RECORD,
  cellIndexOf,
  ptxCellFromOrdinal,
  tallyCellStates,
  type AcquisitionPose,
  withLinkageUnavailable,
  type OrganizedRangeFrame,
  type OrganizedRangeSet,
} from '../model/OrganizedRange';

/** A parsed 4×4 PTX transform — four rows of four numbers. */
type Mat4 = [number[], number[], number[], number[]];

/** The 4×4 identity — the fallback transform for a block with a bad matrix. */
const IDENTITY: Mat4 = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
  [0, 0, 0, 1],
];

/** The PTX header is two count lines, four pose lines, then four matrix lines. */
const HEADER_LINES = 10;

/** Split a line into tokens on any run of whitespace. */
function tokenize(line: string): string[] {
  return line.trim().split(/\s+/).filter((t) => t.length > 0);
}

/**
 * Parse a matrix line into four floats. Non-finite or missing entries
 * are preserved as `NaN` so the caller can detect a malformed
 * transform — substituting `0` here would defeat `matrixIsFinite` and
 * silently apply a partially-zeroed transform that collapses or
 * mislocates the scan.
 */
function parseRow4(line: string | undefined): number[] {
  const tok = tokenize(line ?? '');
  const row = [Number.NaN, Number.NaN, Number.NaN, Number.NaN];
  for (let i = 0; i < 4; i++) {
    row[i] = Number(tok[i]);
  }
  return row;
}

/**
 * Parse three floats from a header line, NaN-seeded like `parseRow4` so a
 * missing or non-numeric entry is detectable rather than silently zero. A
 * zeroed scanner position is a plausible origin and would be indistinguishable
 * from a real one at the coordinate system's centre.
 */
function parseRow3(line: string | undefined): number[] {
  const tok = tokenize(line ?? '');
  return [Number(tok[0] ?? Number.NaN), Number(tok[1] ?? Number.NaN), Number(tok[2] ?? Number.NaN)];
}

/** Whether every entry of a parsed transform is finite. */
function matrixIsFinite(m: Mat4): boolean {
  return m.every((row) => row.length === 4 && row.every((v) => Number.isFinite(v)));
}

/**
 * Why a finite registration transform cannot place a block, or null. The
 * matrix must be affine (last column 0 0 0 1, translation in row 4) and its
 * 3×3 linear part nonsingular: a zero or rank-deficient part maps distinct
 * returns onto one point or line, so the block would collapse.
 */
function registrationProblem(m: Mat4): string | null {
  const tol = 1e-9;
  const affine = Math.abs(m[0][3]) <= tol && Math.abs(m[1][3]) <= tol && Math.abs(m[2][3]) <= tol && Math.abs(m[3][3] - 1) <= tol;
  if (!affine) return 'it is not an affine transform (its last column is not 0 0 0 1)';
  const [a, b, c] = [m[0], m[1], m[2]];
  const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  const norm = (r: number[]) => Math.hypot(r[0], r[1], r[2]);
  // Relative to the largest axis scale, so a uniformly small scale passes and
  // one axis squashed to almost nothing does not.
  const scale = Math.max(norm(a), norm(b), norm(c)) ** 3;
  if (!(scale > 0) || Math.abs(det) <= tol * scale) return 'its 3×3 rotation part is singular, so it would collapse the scan onto a point, line or plane';
  return null;
}

/** Whether `line` holds exactly `n` tokens, each a finite number. */
function holdsNumbers(line: string, n: number): boolean {
  const tok = tokenize(line);
  return tok.length === n && tok.every((t) => Number.isFinite(Number(t)));
}

/** Whether `line` holds one token, a non-negative integer: a grid dimension. */
function isDimensionLine(line: string): boolean {
  const tok = tokenize(line);
  if (tok.length !== 1) return false;
  const v = Number(tok[0]);
  return Number.isInteger(v) && v >= 0;
}

/**
 * What the lines from `i` are when a grid record was expected there and the
 * line is not a point record. `'header'`: a structurally whole block header
 * (two dimension lines, four lines of three numbers, four lines of four).
 * `'cut'`: the two dimension lines with the file ending inside the rest, left
 * to the block-header reader to report. `'broken'`: the two dimension lines
 * followed by lines that are not a header. `'none'`: no header starts here.
 */
function headerAt(lines: LineIndex, i: number, end: number): 'header' | 'cut' | 'broken' | 'none' {
  if (!isDimensionLine(lines.at(i)) || i + 1 >= end || !isDimensionLine(lines.at(i + 1))) return 'none';
  if (end - i < HEADER_LINES) return 'cut';
  for (let k = 2; k < HEADER_LINES; k++) {
    if (!holdsNumbers(lines.at(i + k), k < 6 ? 3 : 4)) return 'broken';
  }
  return 'header';
}

/**
 * A random-access view over the lines of `text` that never materialises them.
 *
 * PTX is read by index — a block header is ten lines deep, and the walk looks
 * ahead — so the lines cannot simply be streamed. Splitting the file instead
 * held one JS string per line, and a scan with millions of points pays tens of
 * bytes of per-string object overhead on top of the characters themselves,
 * dwarfing the text it came from. An offset table costs four bytes a line and
 * slices only the line actually being read.
 */
class LineIndex {
  private readonly _text: string;
  private readonly _starts: Int32Array;
  readonly length: number;

  constructor(text: string) {
    this._text = text;
    let breaks = 0;
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) breaks++;
    // One more line than there are breaks, plus a sentinel so the last line's
    // end needs no special case. This mirrors `split(/\r?\n/)`, which yields a
    // trailing empty entry for a file that ends in a newline.
    this._starts = new Int32Array(breaks + 2);
    let k = 1;
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) this._starts[k++] = i + 1;
    }
    this._starts[k] = text.length + 1;
    this.length = breaks + 1;
  }

  /**
   * One past the last line holding anything but whitespace. Blank lines after
   * it, including the empty line a final newline leaves, are line separators
   * and never grid records, so a file reads the same with or without them.
   */
  contentEnd(): number {
    let end = this.length;
    while (end > 0 && this.at(end - 1).trim() === '') end--;
    return end;
  }

  at(i: number): string {
    if (i < 0 || i >= this.length) return '';
    const start = this._starts[i];
    let end = this._starts[i + 1] - 1;
    // Drop the CR of a CRLF pair, matching the `\r?\n` split this replaced.
    if (end > start && this._text.charCodeAt(end - 1) === 13) end--;
    return this._text.slice(start, end);
  }
}

/**
 * Load a `.ptx` point cloud into a `PointCloud`.
 *
 * @param buffer Raw file bytes.
 * @param name   Display name (defaults to `"cloud.ptx"`).
 */
export function loadPtx(buffer: ArrayBuffer, name = 'cloud.ptx'): Promise<PointCloud> {
  return new Promise((resolve) => resolve(loadPtxSync(buffer, name)));
}

function loadPtxSync(buffer: ArrayBuffer, name: string): PointCloud {
  const lines = new LineIndex(new TextDecoder().decode(buffer));

  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const intensityVals: number[] = [];
  const rgb: number[] = [];
  // Colour is decided per record: a record without RGB columns, or with one
  // that does not parse, has no colour. It is flagged below, never given black.
  const noColour: number[] = [];
  // Records whose RGB is 0,0,0: the format's "no colour" marker.
  const blackMarked: number[] = [];
  let anyColour = false;
  let scannerOrigin: [number, number, number] | undefined;
  // Per-block load warnings. A dropped registration or a grid that ran out of
  // lines leaves only finite, plausible coordinates behind, so the sanitiser —
  // which reports non-finite points — never sees them. They are surfaced here
  // instead, on the same load-warning channel the Scan Report already reads.
  const blockWarnings: string[] = [];
  let blockIndex = 0;
  // Grid records the read blocks hold points for, and the cells their headers
  // declare, both less the no-return and unreadable records already read (those
  // hold no point). A shortfall, or a header cut short, makes the file partial.
  let pointsRead = 0;
  let pointsDeclared = 0;
  let headerCut = false;

  // One frame per block. A PTX block is a SCANNER SETUP, not a temporal frame,
  // so each keeps its own grid, its own pose and its own cell-to-record map.
  // Flattening them into one grid would merge two instruments' views of
  // different directions into a raster that means nothing.
  const frames: OrganizedRangeFrame[] = [];
  // One station per block, pre-sanitation ranges (OB-INT-02). Independent of
  // `frames`: a station is recorded whether or not that block's grid is
  // backed by the file.
  const preStations: AcquisitionStation[] = [];

  const end = lines.contentEnd();
  let i = 0;
  while (i < end) {
    // Skip blank lines between blocks.
    while (i < end && lines.at(i).trim() === '') i++;
    if (i >= end) break;

    // Block header — columns and rows.
    const cols = Number(tokenize(lines.at(i))[0]);
    const rows = Number(tokenize(lines.at(i + 1))[0]);
    const colsOk = Number.isInteger(cols) && cols >= 0;
    const sizeKnown = colsOk && Number.isInteger(rows) && rows >= 0;
    const headerLines = Math.min(HEADER_LINES, end - i);
    if (colsOk && headerLines < HEADER_LINES) {
      // The file ends inside this block's header: the block was started and
      // not finished. The blocks already read are kept, and the file is partial.
      blockWarnings.push(
        `Block ${blockIndex + 1}: the file ends inside the block header ` +
          `(${headerLines} of ${HEADER_LINES} lines), so ` +
          (sizeKnown ? `its ${cols}×${rows} grid was not read.` : `its grid size is not known.`),
      );
      if (sizeKnown) pointsDeclared += cols * rows;
      else headerCut = true;
      break;
    }
    if (!sizeKnown) {
      // Content where a header should start, and it is not one. Reading stops
      // here, keeping the blocks already read, and the rest is not read.
      blockWarnings.push(
        `Block ${blockIndex + 1}: line ${i + 1} is not a block header (it should ` +
          `hold the grid's column count, then its row count), so reading stopped ` +
          `there and the rest of the file was not read.`,
      );
      headerCut = true;
      break;
    }
    blockIndex++;

    // The 4×4 transform sits in header lines 7–10 (after the two count lines
    // and four pose lines). PTX stores it row-major with translation in row 4.
    const parsed: Mat4 = [
      parseRow4(lines.at(i + 6)),
      parseRow4(lines.at(i + 7)),
      parseRow4(lines.at(i + 8)),
      parseRow4(lines.at(i + 9)),
    ];
    // A finite matrix is used as read — including a legitimate identity, which
    // is exactly how a single-scan PTX registers, and is not an error. A
    // NON-finite matrix is different: a row failed to parse (parseRow4 seeds
    // NaN for a missing or non-numeric token), so the file's registration is
    // corrupt. Substituting identity keeps the loader alive, but silently:
    // that block's points would render in raw scanner-local coordinates —
    // finite, plausible, and overlapping the world-registered blocks with no
    // other trace. So the substitution is announced, naming the block, and only
    // for the corrupt case — never for a matrix that legitimately IS identity.
    const registrationValid = matrixIsFinite(parsed);
    // A finite matrix that cannot place the block refuses the load: loading it
    // in scanner coordinates would let a world-placed export carry it.
    const unusable = registrationValid ? registrationProblem(parsed) : null;
    if (unusable) {
      throw new LoadError(
        'malformed-file',
        `PTX block ${blockIndex}: the 4×4 registration transform cannot be used: ${unusable}. Nothing was loaded. Correct the transform in the scanner software and export the PTX again.`,
        undefined,
        { userFacing: true },
      );
    }
    const m = registrationValid ? parsed : IDENTITY;
    if (!registrationValid) {
      blockWarnings.push(
        `Block ${blockIndex}: its 4×4 registration transform could not be parsed ` +
          `(a row held a non-numeric or missing entry), so the identity transform ` +
          `was substituted: that block is placed in raw scanner-local coordinates ` +
          `and may not register with the rest of the cloud.`,
      );
    }
    // PTX carries two positions in different frames, and the loader keeps both
    // rather than choosing. The header line after the two counts is the scanner
    // position in the SCANNER's own frame, which is `0 0 0` for ordinary
    // scanner-local data. The transform's translation row is where that scanner
    // sits once registered, which is what `metadata.scannerOrigin` has always
    // meant and continues to mean.
    const declared = parseRow3(lines.at(i + 2));
    const declaredOk = declared.every((v) => Number.isFinite(v));
    const blockOrigin: [number, number, number] = [m[3][0], m[3][1], m[3][2]];
    const pose: AcquisitionPose = {
      worldTranslation: blockOrigin,
      localPosition: declaredOk ? [declared[0], declared[1], declared[2]] : undefined,
      transform: m,
      localPositionSource: declaredOk ? 'source-declared' : 'unreadable',
    };
    scannerOrigin ??= blockOrigin;
    i += HEADER_LINES;

    const total = cols * rows;
    // A declared grid is a CLAIM, and the sidecar costs nine bytes per cell.
    // Nothing above validates the claim against the file, so an 87-byte header
    // reading `100000 1000` asked for 900 MB before a single point line was
    // read, and a larger lie threw a bare RangeError out of the typed-array
    // constructor rather than a categorised load error. `lines.length` is a
    // sound upper bound: no block can hold more cells than the file has lines,
    // so a grid larger than that is not backed by any record. A legitimately
    // truncated block stays well inside it and keeps its topology.
    const gridIsBacked = Number.isSafeInteger(total) && total <= lines.length;
    if (!gridIsBacked) {
      blockWarnings.push(
        `Block ${blockIndex}: the header declares a ${cols}×${rows} grid ` +
          `(${total} cells), which the file cannot supply from ${lines.length} ` +
          `lines. The points are read, and no acquisition grid is recorded for ` +
          `this block: a declaration the records contradict is not evidence.`,
      );
    }
    // Seeded with SOURCE_RECORD_MISSING so a block that runs out of lines
    // leaves its unread tail saying exactly that, with no second pass.
    const cells = gridIsBacked ? total : 0;
    const cellState = new Uint8Array(cells).fill(CellState.SOURCE_RECORD_MISSING);
    const cellToRecord = new Int32Array(cells).fill(NO_RECORD);
    const geometricRange = new Float32Array(cells).fill(Number.NaN);
    // Pre-sanitation station boundary. `xs` accumulates every merged block's
    // points end to end, so this block's slice is contiguous by construction
    // — the same fact the acquisition-grid remap already relies on.
    const blockStart = xs.length;
    let p = 0;
    // Records that hold no point: a no-return or an unreadable line.
    let empty = 0;
    // Set when the grid ran short and the next block's header starts at `i`
    // ('header'), or something that starts like one and is not ('broken').
    let shortAt: 'header' | 'broken' | null = null;
    for (; p < total && i < end; p++, i++) {
      // The ordinal advances on every path below, including the skips, so the
      // cell address is sound even for a line that produced no point.
      const cell = ptxCellFromOrdinal(p, rows);
      // `-1` when the grid was refused above, which every write below skips.
      const ci = gridIsBacked ? cellIndexOf(cell.row, cell.column, cols) : -1;

      const tok = tokenize(lines.at(i));
      const xyzOk = tok.length >= 4 && [0, 1, 2].every((k) => Number.isFinite(Number(tok[k])));
      if (!xyzOk) {
        // Not a point record. If the next block's header starts here, this
        // block holds fewer records than its grid declares: it ends here, and
        // its header lines are never read as points.
        const next = headerAt(lines, i, end);
        if (next === 'header' || next === 'broken') {
          shortAt = next;
          break;
        }
        if (next === 'cut') break;
      }
      if (tok.length < 4) {
        // A malformed line is a defect in the file, not a statement about the
        // scene. It is NOT a no-return, and collapsing the two would report a
        // parse failure as an instrument observation.
        if (ci >= 0) cellState[ci] = CellState.SOURCE_INVALID;
        empty++;
        continue;
      }
      const lx = Number(tok[0]);
      const ly = Number(tok[1]);
      const lz = Number(tok[2]);
      if (!Number.isFinite(lx) || !Number.isFinite(ly) || !Number.isFinite(lz)) {
        if (ci >= 0) cellState[ci] = CellState.SOURCE_INVALID;
        empty++;
        continue;
      }
      // A 0 0 0 sample marks an empty grid cell (no laser return) — not a point.
      if (lx === 0 && ly === 0 && lz === 0) {
        if (ci >= 0) cellState[ci] = CellState.NO_RETURN;
        empty++;
        continue;
      }

      // Geometric range in ACQUISITION-LOCAL coordinates, before the world
      // transform below. Computing it after registration would subtract two
      // large world coordinates and lose most of the precision to
      // cancellation, and it would make the value depend on the registration
      // being correct.
      if (ci >= 0) {
        // Computed in double, then stored as float32. A range beyond the
        // float32 maximum saturates to Infinity, which is not a distance: the
        // field's absent value is NaN, and leaving Infinity there would put a
        // number that reads as a measurement next to a VALID_RETURN state.
        // Float32 spacing is about 6e-5 m at 1 km and 5e-4 m at 10 km, below
        // the ranging noise of any instrument writing PTX, so the narrowing
        // itself costs nothing a reader could notice.
        const r = Math.hypot(lx, ly, lz);
        geometricRange[ci] = Math.fround(r) === Number.POSITIVE_INFINITY ? Number.NaN : r;
        cellState[ci] = CellState.VALID_RETURN;
        cellToRecord[ci] = xs.length;
      }

      // world = [x y z 1] · M — points are row vectors in the scanner frame.
      const wx = lx * m[0][0] + ly * m[1][0] + lz * m[2][0] + m[3][0];
      const wy = lx * m[0][1] + ly * m[1][1] + lz * m[2][1] + m[3][1];
      const wz = lx * m[0][2] + ly * m[1][2] + lz * m[2][2] + m[3][2];

      xs.push(wx);
      ys.push(wy);
      zs.push(wz);

      // A missing or non-numeric value stays NaN: the store marks it invalid.
      intensityVals.push(Number(tok[3] ?? Number.NaN));

      const r = Number(tok[4]);
      const g = Number(tok[5]);
      const b = Number(tok[6]);
      if (tok.length >= 7 && r === 0 && g === 0 && b === 0) {
        // RGB 0,0,0 is reserved for "no color" in a cloud with colour (the
        // Leica Cyclone PTX description): a point the camera did not cover,
        // not measured black.
        rgb.push(0, 0, 0);
        blackMarked.push(xs.length - 1);
      } else if (tok.length >= 7 && Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        rgb.push(r, g, b);
        anyColour = true;
      } else {
        // A placeholder the mask below flags unavailable.
        rgb.push(0, 0, 0);
        noColour.push(xs.length - 1);
      }
    }
    pointsRead += p - empty;
    pointsDeclared += total - empty;
    // Each iteration consumes exactly one input line per grid cell — empty
    // 0 0 0 non-returns and short lines are skipped but still advance `p` — so
    // a complete block always reaches `total`. Ending short means the only
    // other way out: the file ran out of records mid-block (the `i < end` guard
    // failed), i.e. the scan is truncated and what was read is a fragment.
    // Blank lines at the end of the file are not records, so a final newline
    // never fills a declared cell.
    if (p < total && shortAt !== null) {
      blockWarnings.push(
        shortAt === 'header'
          ? `Block ${blockIndex}: line ${i + 1} starts the next block header after ${p} of ${total} ` +
              `declared grid cells (${cols}×${rows}), so the block is short and only part of ` +
              `the scan was read.`
          : `Block ${blockIndex}: line ${i + 1} starts what looks like the next block header after ` +
              `${p} of ${total} declared grid cells (${cols}×${rows}), but the header is not ` +
              `complete, so reading stopped there and the rest of the file was not read.`,
      );
      if (shortAt === 'broken') headerCut = true;
    } else if (p < total && i < end) {
      // The grid stopped at a header the file cuts short. The block-header
      // reader names that header next; this block is short either way.
      blockWarnings.push(
        `Block ${blockIndex}: line ${i + 1} starts the next block header after ${p} of ${total} ` +
          `declared grid cells (${cols}×${rows}), so the block is short and only part of ` +
          `the scan was read.`,
      );
    } else if (p < total) {
      blockWarnings.push(
        `Block ${blockIndex}: the file ended after ${p} of ${total} declared ` +
          `grid cells (${cols}×${rows}): the block is truncated, so only part ` +
          `of the scan was read.`,
      );
    }

    // A station is recorded for every block whose header parsed, whether or
    // not its declared grid is backed by the file (OB-INT-02 tracks record
    // membership, not grid topology, so a contradicted grid is no reason to
    // lose the pose or the range). Points are pushed to `xs`/`ys`/`zs` above
    // regardless of `gridIsBacked`, so `blockEnd - blockStart` is exactly this
    // block's contribution to the merged cloud, empty when none survived.
    preStations.push({
      id: `block-${blockIndex}`,
      source: 'ptx-block',
      pose,
      recordRange: { start: blockStart, end: xs.length },
      originStatus: 'DECLARED',
    });

    if (gridIsBacked) frames.push({
      id: `setup-${blockIndex}`,
      sourceKind: 'ptx-grid',
      width: cols,
      height: rows,
      cellState,
      cellToRecord,
      geometricRange,
      acquisitionPose: pose,
      // Exact for now. Sanitation runs after every block is read and may drop
      // records; the check after it downgrades every frame if it does.
      linkage: { kind: 'exact' },
      diagnostics: tallyCellStates(cellState),
    });
    // What followed the short block is not a header, so nothing after it can
    // be placed in a block. The rest of the file is not read.
    if (shortAt === 'broken') break;
  }

  const count = xs.length;
  if (count === 0) throw new Error('PTX file has no readable points');

  // Recentre the world coordinates through the float64 coordinate bridge.
  const global = new Float64Array(count * 3);
  for (let p = 0; p < count; p++) {
    global[p * 3] = xs[p];
    global[p * 3 + 1] = ys[p];
    global[p * 3 + 2] = zs[p];
  }

  // Intensity — PTX intensity is conventionally a 0–1 float; that range is
  // rescaled to the full Uint16 span, otherwise it is taken as a raw value.
  // When the 16-bit store changes a measured value (a negative clamped to 0, a
  // raw value rounded or clamped), the measured values are kept in
  // `sourceIntensity` so exports write the measurement.
  const intensityStore = pcdIntensityStore(Float64Array.from(intensityVals), 'ascii', 0);
  const intensity = intensityStore.intensity;
  const sourceIntensity = intensityStore.sourceIntensity;

  // Colour: PTX RGB, when present, is 0–255 per channel. A file where only
  // some records carry it keeps that colour, and the rest are flagged
  // unavailable: exports write them as missing, never as measured black.
  let colors: Uint8Array | undefined;
  let attributeInvalid: Uint8Array | undefined;
  if (anyColour) {
    colors = new Uint8Array(count * 3);
    let beyondByte = 0;
    for (let k = 0; k < count * 3; k++) {
      const v = Math.round(rgb[k]);
      if (v >= 0 && v <= 255) colors[k] = v;
      else {
        const p = Math.floor(k / 3);
        attributeInvalid ??= new Uint8Array(count);
        if (attributeInvalid[p] === 0) beyondByte++;
        attributeInvalid[p] = ATTR_COLOUR_INVALID;
      }
    }
    if (beyondByte > 0) {
      blockWarnings.push(
        `${beyondByte.toLocaleString('en-US')} point${beyondByte === 1 ? ' has' : 's have'} a colour outside 0 to 255, ` +
          `so ${beyondByte === 1 ? 'its' : 'their'} colour is marked unavailable.`,
      );
    }
    if (noColour.length > 0 || blackMarked.length > 0) {
      attributeInvalid ??= new Uint8Array(count);
      for (const p of noColour) attributeInvalid[p] = ATTR_COLOUR_INVALID;
      for (const p of blackMarked) attributeInvalid[p] = ATTR_COLOUR_INVALID;
    }
    if (noColour.length > 0) {
      const n = noColour.length;
      blockWarnings.push(
        `${n.toLocaleString('en-US')} point${n === 1 ? ' has' : 's have'} no colour columns or a colour that is not a number, ` +
          `so ${n === 1 ? 'its' : 'their'} colour is marked unavailable.`,
      );
    }
    if (blackMarked.length > 0) {
      const n = blackMarked.length;
      blockWarnings.push(
        `${n.toLocaleString('en-US')} point${n === 1 ? ' has' : 's have'} colour 0,0,0, which PTX reserves ` +
          `for no colour, so ${n === 1 ? 'its' : 'their'} colour is marked unavailable.`,
      );
    }
  } else if (blackMarked.length > 0) {
    blockWarnings.push(
      'Every point with colour columns has colour 0,0,0, which PTX reserves for no colour, ' +
        'so the file is read without colour.',
    );
  }
  if (intensityStore.invalid) {
    attributeInvalid ??= new Uint8Array(count);
    let n = 0;
    for (let p = 0; p < count; p++) if (intensityStore.invalid[p]) { attributeInvalid[p] |= ATTR_INTENSITY_INVALID; n++; }
    blockWarnings.push(
      `${n.toLocaleString('en-US')} point${n === 1 ? ' has' : 's have'} a missing or non-numeric intensity, ` +
        `so ${n === 1 ? 'its' : 'their'} intensity is marked unavailable, not read as 0.`,
    );
  }
  noColour.length = 0;
  blackMarked.length = 0;

  // Release the JS number[] accumulators now that the typed positions /
  // intensity / colour outputs are built — the same memory-spike trim loadXyz
  // does, so a large PTX scan doesn't hold the boxed-number arrays alongside
  // the typed buffers (a transient 2–3× heap peak otherwise).
  xs.length = 0; ys.length = 0; zs.length = 0;
  intensityVals.length = 0; rgb.length = 0;

  let metadata: CloudMetadata | undefined = scannerOrigin ? { scannerOrigin } : undefined;
  // The same partial-source record a truncated LAS carries, so every surface
  // and export that reports coverage names this file as truncated.
  if (pointsRead < pointsDeclared || headerCut) {
    const truncation: Truncation = { read: pointsRead, declared: pointsDeclared, ...(headerCut ? { headerCut } : {}) };
    metadata = { ...metadata, truncation };
  }
  // Fold in any per-block registration / truncation warnings first, then let
  // the sanitiser append its own below — all on the one load-warning channel.
  for (const w of blockWarnings) metadata = withLoadWarning(metadata, w);

  // The point reader already refuses a non-numeric x/y/z, but the registration
  // transform is applied after that check, so this is where a world coordinate
  // that overflowed the block's matrix is caught — and where the survivors get
  // their floored-min origin.
  const clean = sanitizeAndRecenter(global, { colors, intensity, sourceIntensity, attributeInvalid }, { witness: true });
  if (intensityStore.facts && clean.attributes.sourceIntensity) {
    metadata = { ...metadata, spectral: { ...metadata?.spectral, intensity: intensityStore.facts } };
  }

  // Sanitation compacts survivors, so any drop shifts every record index after
  // the first casualty. The witness is what turns that shift into an answerable
  // question: it says where each source record landed, or that it landed
  // nowhere, so the grid can be rewritten instead of disowned.
  //
  // The degrade below stays. It is still the correct behaviour whenever the
  // witness cannot cover what the frames claim, and it is what a future caller
  // that does not ask for a witness would get.
  const remapped =
    clean.excludedCount === 0 || !clean.witness || clean.witness.sourceCount !== count
      ? null
      : remapFrames(frames, clean.witness);

  const built: OrganizedRangeSet | undefined =
    frames.length === 0
      ? undefined
      : {
          kind: 'organized-range',
          frames: remapped ?? frames,
          organization: frames.length > 1 ? 'multi-grid' : 'organized-grid',
        };
  const organizedRange =
    built === undefined || clean.excludedCount === 0 || remapped !== null
      ? built
      : withLinkageUnavailable(built, 'source-record-identity-unavailable');

  // Stations map through the same compaction the grid does. Unlike the grid,
  // there is no partial/unavailable degrade to fall back on: a station's
  // whole content is its record range, so a witness that cannot answer for it
  // drops the sidecar rather than reporting a mix of trusted and guessed
  // ranges (the caller cannot tell them apart afterwards).
  const acquisitionStations: AcquisitionStationSet | undefined =
    preStations.length === 0 || !clean.witness || clean.witness.sourceCount !== count
      ? undefined
      : (remapAcquisitionStations(
          { kind: 'acquisition-stations', stations: preStations },
          clean.witness,
        ) ?? undefined);

  return new PointCloud({
    positions: clean.positions,
    colors: clean.attributes.colors,
    intensity: clean.attributes.intensity,
    sourceIntensity: clean.attributes.sourceIntensity,
    attributeInvalid: clean.attributes.attributeInvalid,
    organizedRange,
    acquisitionStations,
    origin: clean.origin,
    sourceFormat: 'ptx',
    name,
    decodedPointCount: count,
    metadata: withLoadWarning(metadata, clean.warning),
  });
}
