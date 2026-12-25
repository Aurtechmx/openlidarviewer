/**
 * asciiGridRead.ts: read an Esri ASCII Grid as numbers.
 *
 * The file is read in pieces and never held whole. The header and every row are
 * checked: a repeated or unknown field, a corner on one axis with a centre on
 * the other, a value that is not a number, a row of another length and rows past
 * the last one are refused with the line they are on. Rows run from the north in
 * the file and from the south in the result.
 *
 * Pure: no DOM. `referenceAsciiWorker.ts` runs `readAsciiGrid` off the main thread.
 */

import { shortensFloat32Max } from './float32Limit';

/** Bytes read from the file at a time. */
export const ASCII_PIECE_BYTES = 4 * 1024 * 1024;
/** Bytes read to find the header. */
export const ASCII_HEADER_BYTES = 64 * 1024;
/** Most characters one value takes in a row, separators included. */
const MAX_VALUE_CHARS = 64;

export class AsciiGridError extends Error {
  override readonly name = 'AsciiGridError';
}

export interface AsciiGridHeader {
  readonly cols: number;
  readonly rows: number;
  readonly cellSize: number;
  /** Lower-left outer corner; a file that gives the centre of the lower-left cell is moved half a cell. */
  readonly xllCorner: number;
  readonly yllCorner: number;
  readonly origin: 'corner' | 'center';
  /** The declared NODATA_value, NaN included, or null when the file declares none. */
  readonly noData: number | null;
}

/** A rectangle of cells, counted from the file's top-left as its rows are stored. */
export interface AsciiGridWindow {
  readonly col: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface AsciiGridRequest {
  readonly blob: Blob;
  /** The whole grid by default. */
  readonly window?: AsciiGridWindow;
  /** The value of cells with no height when the file declares none. */
  readonly missingValue?: number;
}

export interface AsciiGridValues {
  readonly header: AsciiGridHeader;
  /** South row first; NaN in a cell with no height. */
  readonly heights: Float64Array<ArrayBuffer>;
  /** 1 where the cell has a height. */
  readonly valid: Uint8Array<ArrayBuffer>;
}

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const NAN = /^[+-]?nan$/i;
const FIELDS = ['ncols', 'nrows', 'xllcorner', 'xllcenter', 'yllcorner', 'yllcenter', 'cellsize', 'nodata_value'] as const;
type Field = (typeof FIELDS)[number];

const quoted = (text: string): string => (text.length > 24 ? `"${text.slice(0, 24)}..."` : `"${text}"`);

function numberOf(text: string, what: string, line: number): number {
  const x = NUMBER.test(text) ? Number(text) : NaN;
  if (!Number.isFinite(x)) throw new AsciiGridError(`Line ${line}: ${what} is ${quoted(text)}, which is not a number.`);
  return x;
}

/** Collects header lines until the first row of values. */
class HeaderLines {
  private readonly seen = new Map<Field, number>();

  /** Take one line; false when it is the first row of values. */
  take(line: string, at: number): boolean {
    const words = line.trim().split(/\s+/);
    const first = words[0]!;
    if (first === '') {
      if (this.seen.size === 0) throw new AsciiGridError(`Line ${at} is empty, before any header field.`);
      return false;
    }
    if (NUMBER.test(first) || NAN.test(first)) return false;
    const field = FIELDS.find((f) => f === first.toLowerCase());
    if (!field) throw new AsciiGridError(`Line ${at}: ${quoted(first)} is not a field of an Esri ASCII Grid that is read here.`);
    if (words.length !== 2) throw new AsciiGridError(`Line ${at}: ${field} needs one value and has ${words.length - 1}.`);
    if (this.seen.has(field)) throw new AsciiGridError(`Line ${at}: ${field} is given twice.`);
    const value = field === 'nodata_value' && NAN.test(words[1]!) ? NaN : numberOf(words[1]!, field, at);
    if ((field === 'ncols' || field === 'nrows') && !(/^\+?\d+$/.test(words[1]!) && Number.isSafeInteger(value) && value > 0)) {
      throw new AsciiGridError(`Line ${at}: ${field} is ${quoted(words[1]!)} and must be a whole number above zero.`);
    }
    if (field === 'cellsize' && value <= 0) throw new AsciiGridError(`Line ${at}: cellsize must be above zero.`);
    this.seen.set(field, value);
    return true;
  }

  finish(): AsciiGridHeader {
    const has = (f: Field): boolean => this.seen.has(f);
    for (const f of ['ncols', 'nrows', 'cellsize'] as const) if (!has(f)) throw new AsciiGridError(`The header has no ${f}.`);
    const corner = has('xllcorner') && has('yllcorner');
    const center = has('xllcenter') && has('yllcenter');
    if ((has('xllcorner') || has('yllcorner')) && (has('xllcenter') || has('yllcenter'))) {
      throw new AsciiGridError('The header mixes a lower-left corner with a lower-left centre.');
    }
    if (!corner && !center) throw new AsciiGridError('The header has no complete lower-left position: it needs xllcorner and yllcorner, or xllcenter and yllcenter.');
    const cellSize = this.seen.get('cellsize')!;
    const half = center ? cellSize / 2 : 0;
    const xllCorner = this.seen.get(center ? 'xllcenter' : 'xllcorner')! - half;
    const yllCorner = this.seen.get(center ? 'yllcenter' : 'yllcorner')! - half;
    return {
      cols: this.seen.get('ncols')!, rows: this.seen.get('nrows')!, cellSize, xllCorner, yllCorner,
      origin: center ? 'center' : 'corner', noData: this.seen.get('nodata_value') ?? null,
    };
  }
}

/** The header of the grid, read from the start of the file. */
export async function readAsciiGridHeader(blob: Blob, signal?: AbortSignal): Promise<AsciiGridHeader> {
  signal?.throwIfAborted();
  const text = new TextDecoder().decode(await blob.slice(0, ASCII_HEADER_BYTES).arrayBuffer());
  signal?.throwIfAborted();
  const lines = text.split(/\r\n|\n|\r/);
  const head = new HeaderLines();
  for (let i = 0; i < lines.length; i++) {
    // The last line can be cut by the read; only a file that ends there is short of its rows.
    if (i === lines.length - 1 && blob.size > ASCII_HEADER_BYTES) {
      if (/^\s*(?:[+\-.\d]|nan\b)/i.test(lines[i]!)) return head.finish();
      break;
    }
    if (i === lines.length - 1 && lines[i] === '') break;
    if (!head.take(lines[i]!, i + 1)) return head.finish();
  }
  const header = head.finish();
  if (blob.size > ASCII_HEADER_BYTES) throw new AsciiGridError('The header is longer than an Esri ASCII Grid header.');
  throw new AsciiGridError(`The file ends after its header, with none of its ${header.rows} rows.`);
}

/** The lines of a file, decoded a piece at a time. `limit` is the most characters a line may have. */
async function* linesOf(blob: Blob, limit: () => number, signal?: AbortSignal): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = '';
  for (let at = 0; at < blob.size; at += ASCII_PIECE_BYTES) {
    signal?.throwIfAborted();
    const bytes = await blob.slice(at, at + ASCII_PIECE_BYTES).arrayBuffer();
    signal?.throwIfAborted();
    rest += decoder.decode(bytes, { stream: true });
    // A carriage return at the end of the piece can be the first half of a line break.
    const held = rest.endsWith('\r') ? '\r' : '';
    const lines = (held ? rest.slice(0, -1) : rest).split(/\r\n|\n|\r/);
    rest = lines.pop()! + held;
    yield* lines;
    if (rest.length > limit()) throw new AsciiGridError('A row is longer than its ncols values can be.');
  }
  rest += decoder.decode();
  if (rest !== '') yield rest.replace(/\r$/, '');
}

/**
 * The test for a cell with no height. Writers print the marker and the cells
 * with different numbers of digits, so a cell is also missing when it is the
 * Float32 nearest to the marker, or when both are the lowest or highest Float32
 * cut to some digits. No other value is taken, however close it is.
 */
function missingTest(missing: number | null): (z: number) => boolean {
  if (missing === null) return () => false;
  const nearest = Math.fround(missing);
  const sign = Math.sign(missing);
  const limit = shortensFloat32Max(Math.abs(missing));
  return (z) => z === missing || z === nearest || (limit && Math.sign(z) === sign && shortensFloat32Max(Math.abs(z)));
}

/** Read the grid, or a rectangle of it. Every row of the file is checked, those outside the rectangle too. */
export async function readAsciiGrid(request: AsciiGridRequest, signal?: AbortSignal): Promise<AsciiGridValues> {
  // The size is known before the first row, so the caller's own check and the arrays agree.
  const header = await readAsciiGridHeader(request.blob, signal);
  const { cols, rows } = header;
  const w = request.window ?? { col: 0, row: 0, width: cols, height: rows };
  const whole = [w.col, w.row, w.width, w.height].every(Number.isSafeInteger);
  if (!whole || w.col < 0 || w.row < 0 || w.width < 1 || w.height < 1 || w.col + w.width > cols || w.row + w.height > rows) {
    throw new AsciiGridError('The rectangle asked for lies outside the grid.');
  }
  const missing = header.noData ?? request.missingValue ?? null;
  const isMissing = missingTest(missing);
  const heights = new Float64Array(w.width * w.height).fill(NaN);
  const valid = new Uint8Array(w.width * w.height);
  const head = new HeaderLines();
  let inHeader = true;
  let line = 0;
  let row = 0;
  for await (const text of linesOf(request.blob, () => Math.max(ASCII_HEADER_BYTES, cols * MAX_VALUE_CHARS), signal)) {
    line++;
    if (inHeader && head.take(text, line)) continue;
    inHeader = false;
    const body = text.trim();
    if (body === '') {
      // Empty lines may end the file and may not stand between rows.
      if (row === rows) continue;
      throw new AsciiGridError(`Line ${line} is empty; ${rows - row} of the ${rows} rows are missing there.`);
    }
    if (row === rows) throw new AsciiGridError(`Line ${line} holds data after the last of the ${rows} rows.`);
    const words = body.split(/\s+/);
    if (words.length !== cols) throw new AsciiGridError(`Line ${line}: the row has ${words.length} values and ncols is ${cols}.`);
    const inside = row >= w.row && row < w.row + w.height;
    const base = (w.height - 1 - (row - w.row)) * w.width;
    for (let c = 0; c < cols; c++) {
      const word = words[c]!;
      if (missing !== null && Number.isNaN(missing) && NAN.test(word)) continue;
      const z = numberOf(word, `value ${c + 1}`, line);
      if (!inside || c < w.col || c >= w.col + w.width || isMissing(z)) continue;
      heights[base + c - w.col] = z;
      valid[base + c - w.col] = 1;
    }
    row++;
  }
  if (row !== rows) throw new AsciiGridError(`The file ends after ${row} of its ${rows} rows.`);
  return { header, heights, valid };
}
