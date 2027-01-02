/**
 * pcdColumns.ts: read chosen PCD fields in double precision, each at its
 * declared type and width.
 *
 * three.js's PCDLoader keeps positions as float32 and labels as int32, which
 * rounds a 32-bit integer or 8-byte float axis and changes the sign of an
 * unsigned label above 2147483647. The loader re-reads those fields here.
 *
 * Integer fields of 8 bytes are read as bigints and kept when a double holds
 * them exactly; PCDLoader reads them as 32-bit values, which wraps them.
 *
 * The ascii walk splits records the way PCDLoader does (on LF, skipping only
 * empty lines), so both readers see the same record count.
 *
 * Pure: no DOM, no I/O.
 */

/** The header facts a body read needs. */
export interface PcdBodyLayout {
  /** Body encoding: `ascii`, `binary` or `binary_compressed`. */
  readonly data: string;
  /** Field names in record order, lower-cased. */
  readonly fields: readonly string[];
  readonly sizes: readonly number[];
  readonly types: readonly string[];
  readonly counts: readonly number[];
  readonly points: number;
  /** Offset of the first body byte. */
  readonly bodyOffset: number;
}

/** Reads one little-endian PCD scalar at a byte offset. */
export type PcdScalarReader = (view: DataView, at: number) => number;

/** The reader for a declared PCD TYPE and SIZE, or `null` for a combination PCD does not define. */
export function pcdScalarReader(type: string, size: number): PcdScalarReader | null {
  switch (`${type}${size}`) {
    case 'F4': return (v, at) => v.getFloat32(at, true);
    case 'F8': return (v, at) => v.getFloat64(at, true);
    case 'I1': return (v, at) => v.getInt8(at);
    case 'I2': return (v, at) => v.getInt16(at, true);
    case 'I4': return (v, at) => v.getInt32(at, true);
    case 'U1': return (v, at) => v.getUint8(at);
    case 'U2': return (v, at) => v.getUint16(at, true);
    case 'U4': return (v, at) => v.getUint32(at, true);
    // 8-byte integers are read whole. A value a double cannot hold exactly
    // (beyond Number.MAX_SAFE_INTEGER) reads as NaN, never as a nearby number;
    // readPcdColumns counts those in `unsafe`.
    case 'I8': return (v, at) => safeNumber(v.getBigInt64(at, true));
    case 'U8': return (v, at) => safeNumber(v.getBigUint64(at, true));
    default: return null;
  }
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** The bigint as a number when a double holds it exactly, else NaN. */
function safeNumber(b: bigint): number {
  return b <= MAX_SAFE && b >= -MAX_SAFE ? Number(b) : NaN;
}

/** True for a whole-number field: TYPE I or U. */
function isIntegerField(layout: PcdBodyLayout, fi: number): boolean {
  return layout.types[fi] === 'I' || layout.types[fi] === 'U';
}

/** True for a field whose values a float32 cannot hold exactly: an 8-byte float or a 32- or 64-bit integer. */
export function pcdFieldWiderThanFloat32(layout: PcdBodyLayout, fi: number): boolean {
  const t = layout.types[fi];
  const s = layout.sizes[fi];
  return (t === 'F' && s === 8) || ((t === 'I' || t === 'U') && (s === 4 || s === 8));
}

/** Space, tab, LF, VT, FF, CR. */
function isPcdSpace(c: number): boolean {
  return c === 32 || (c >= 9 && c <= 13);
}

/** Additional scalar columns read in the same pass, without converting 64-bit
 * identifiers through Number or inflating a compressed payload a second time. */
export interface PcdRawColumn {
  readonly index: number;
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly rows: number;
  ascii(row: number, token: string): void;
}

/**
 * The first value of each field in `fieldIndices`, one Float64Array per field
 * with one entry per record, or `null` when the body cannot be read that way.
 *
 * An integer field value a double cannot hold exactly (beyond
 * Number.MAX_SAFE_INTEGER in size) is stored as NaN and counted in
 * `unsafe[k]` for the k-th requested field, when `unsafe` is given.
 */
export function readPcdColumns(
  buffer: ArrayBuffer,
  layout: PcdBodyLayout,
  fieldIndices: readonly number[],
  unsafe?: number[],
  raw: readonly PcdRawColumn[] = [],
): Float64Array[] | null {
  const { fields, counts } = layout;
  if (counts.length !== fields.length) return null;
  if (fieldIndices.some((fi) => !(fi >= 0 && fi < fields.length))) return null;
  let out: Float64Array[] | null = null;
  if (layout.data === 'ascii') out = readAscii(buffer, layout, fieldIndices, raw);
  else if (layout.data === 'binary' || layout.data === 'binary_compressed') out = readBinary(buffer, layout, fieldIndices, raw);
  if (out === null) return null;
  if (unsafe) countUnsafe(layout, fieldIndices, out, unsafe);
  return out;
}

/**
 * Count, per requested integer field, the values beyond the exact double
 * range. The binary readers already stored those as NaN; an ascii token is
 * parsed as a double, so a large one is set to NaN here. A NaN in an integer
 * field of a binary body can only come from that, since the bytes hold no
 * NaN; an ascii `nan` token is not counted.
 */
function countUnsafe(
  layout: PcdBodyLayout,
  fieldIndices: readonly number[],
  out: Float64Array[],
  unsafe: number[],
): void {
  for (let k = 0; k < fieldIndices.length; k++) {
    unsafe[k] = 0;
    if (!isIntegerField(layout, fieldIndices[k])) continue;
    const col = out[k];
    for (let i = 0; i < col.length; i++) {
      const v = col[i];
      if (layout.data === 'ascii') {
        if (Math.abs(v) > Number.MAX_SAFE_INTEGER) {
          col[i] = NaN;
          unsafe[k]++;
        }
      } else if (Number.isNaN(v)) {
        unsafe[k]++;
      }
    }
  }
}

/** A whole token in decimal or exponent notation, with an optional sign. */
const PCD_DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const PCD_INFINITY = /^[+-]?Infinity$/;

/**
 * The number an ascii PCD token spells, or NaN when the whole token is not a
 * number. `6ft` and `6,125` are NaN rather than 6, so the point or value is
 * treated as missing. `Infinity` spellings read as before; `nan` is NaN.
 */
export function pcdAsciiNumber(token: string): number {
  if (PCD_DECIMAL.test(token)) return Number(token);
  if (PCD_INFINITY.test(token)) return parseFloat(token);
  return NaN;
}

function readAscii(buffer: ArrayBuffer, layout: PcdBodyLayout, fieldIndices: readonly number[], raw: readonly PcdRawColumn[]): Float64Array[] | null {
  const { counts } = layout;
  // Token column of a field = the COUNT widths of the fields before it.
  const columns = [...fieldIndices, ...raw.map((c) => c.index)].map((fi) => {
    let col = 0;
    for (let i = 0; i < fi; i++) col += counts[i];
    return col;
  });
  if (columns.some((c) => !Number.isSafeInteger(c))) return null;
  // bodyOffset is a byte offset, so only the bytes from it are decoded.
  const body = new TextDecoder().decode(new Uint8Array(buffer, Math.min(layout.bodyOffset, buffer.byteLength)));
  const n = body.length;
  // PCDLoader splits the body on LF and skips only empty lines; a line that
  // holds just spaces or a CR is still a record to it. Count the same way.
  let rows = 0;
  for (let start = 0; start < n; ) {
    let end = body.indexOf('\n', start);
    if (end < 0) end = n;
    if (end > start) rows++;
    start = end + 1;
  }
  if (raw.some((c) => c.rows !== rows)) return null;
  const out = fieldIndices.map(() => new Float64Array(rows).fill(NaN));
  const maxCol = Math.max(...columns);
  let row = 0;
  for (let start = 0; start < n; ) {
    let end = body.indexOf('\n', start);
    if (end < 0) end = n;
    if (end > start) {
      let pos = start;
      let col = 0;
      while (pos < end && col <= maxCol) {
        while (pos < end && isPcdSpace(body.charCodeAt(pos))) pos++;
        if (pos >= end) break;
        const t0 = pos;
        while (pos < end && !isPcdSpace(body.charCodeAt(pos))) pos++;
        for (let k = 0; k < columns.length; k++) {
          // Full doubles; a token that is not wholly a number is NaN.
          if (columns[k] !== col) continue;
          const token = body.slice(t0, pos);
          if (k < out.length) out[k][row] = pcdAsciiNumber(token);
          else raw[k - out.length].ascii(row, token);
        }
        col++;
      }
      row++;
    }
    start = end + 1;
  }
  return out;
}

function readBinary(buffer: ArrayBuffer, layout: PcdBodyLayout, fieldIndices: readonly number[], raw: readonly PcdRawColumn[]): Float64Array[] | null {
  const { fields, sizes, types, counts } = layout;
  if (sizes.length !== fields.length || types.length !== fields.length) return null;
  const readers = fieldIndices.map((fi) => pcdScalarReader(types[fi], sizes[fi]));
  if (readers.some((r) => r === null)) return null;
  const rs = readers as PcdScalarReader[];
  // Byte offset of each field within a record, from SIZE × COUNT in order.
  let rowSize = 0;
  const byteOffsets: number[] = [];
  for (let i = 0; i < fields.length; i++) {
    byteOffsets.push(rowSize);
    rowSize += sizes[i] * counts[i];
  }
  const points = layout.points;
  if (!(points > 0) || !Number.isSafeInteger(points)) return null;
  if (raw.some((c) => c.rows !== points || sizes[c.index] !== c.width || counts[c.index] !== 1)) return null;
  const out = fieldIndices.map(() => new Float64Array(points));

  if (layout.data === 'binary') {
    if (layout.bodyOffset + points * rowSize > buffer.byteLength) return null;
    const view = new DataView(buffer);
    const src = new Uint8Array(buffer);
    for (const field of raw) {
      const off = layout.bodyOffset + byteOffsets[field.index];
      for (let i = 0; i < points; i++) {
        const at = off + i * rowSize;
        for (let b = 0; b < field.width; b++) field.bytes[i * field.width + b] = src[at + b];
      }
    }
    for (let k = 0; k < fieldIndices.length; k++) {
      const r = rs[k];
      const col = out[k];
      const off = layout.bodyOffset + byteOffsets[fieldIndices[k]];
      for (let i = 0; i < points; i++) col[i] = r(view, off + i * rowSize);
    }
    return out;
  }

  // binary_compressed: one LZF chunk whose payload is field-major. Each field
  // holds POINTS consecutive values of SIZE × COUNT bytes, the fields in
  // header order, so field f of point i sits at POINTS × offset(f) + i × SIZE × COUNT.
  if (layout.bodyOffset + 8 > buffer.byteLength) return null;
  const lengths = new DataView(buffer, layout.bodyOffset, 8);
  const compressedSize = lengths.getUint32(0, true);
  const decompressedSize = lengths.getUint32(4, true);
  if (layout.bodyOffset + 8 + compressedSize > buffer.byteLength || points * rowSize !== decompressedSize) return null;
  const payload = new Uint8Array(decompressedSize);
  if (!walkPcdLzf(new Uint8Array(buffer, layout.bodyOffset + 8, compressedSize), decompressedSize, payload)) return null;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  for (const field of raw) {
    const base = points * byteOffsets[field.index];
    field.bytes.set(payload.subarray(base, base + points * field.width));
  }
  for (let k = 0; k < fieldIndices.length; k++) {
    const fi = fieldIndices[k];
    const r = rs[k];
    const col = out[k];
    const base = points * byteOffsets[fi];
    const stride = sizes[fi] * counts[fi];
    for (let i = 0; i < points; i++) col[i] = r(view, base + i * stride);
  }
  return out;
}

/**
 * Walk one LZF chunk and say whether it is valid and fills exactly `outLength`
 * bytes. With `out` the bytes are written there; without it nothing is
 * allocated. PCDLoader leaves the rest of a chunk that ends early at zero, which
 * would read as points at 0, 0, 0, so the chunk is walked before it is decoded.
 */
export function walkPcdLzf(input: Uint8Array, outLength: number, out?: Uint8Array): boolean {
  const n = input.length;
  let ip = 0;
  let op = 0;
  while (ip < n) {
    let ctrl = input[ip++];
    if (ctrl < 32) {
      ctrl++;
      if (op + ctrl > outLength || ip + ctrl > n) return false;
      if (out) out.set(input.subarray(ip, ip + ctrl), op);
      ip += ctrl;
      op += ctrl;
    } else {
      let len = ctrl >> 5;
      let ref = op - ((ctrl & 0x1f) << 8) - 1;
      if (ip >= n) return false;
      if (len === 7) {
        len += input[ip++];
        if (ip >= n) return false;
      }
      ref -= input[ip++];
      len += 2;
      if (op + len > outLength || ref < 0 || ref >= op) return false;
      if (out) for (let k = 0; k < len; k++) out[op++] = out[ref++];
      else op += len;
    }
  }
  return op === outLength;
}
