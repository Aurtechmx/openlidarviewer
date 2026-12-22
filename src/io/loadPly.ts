/**
 * PLY loader.
 *
 * Reads a Polygon File Format point cloud with `@loaders.gl/ply`. PLY clouds
 * can carry global survey coordinates — this app's own exporter writes them —
 * so positions are staged in float64 and recentred through the coordinate
 * bridge before the float32 downcast, like every other text loader.
 *
 * loaders.gl narrows every property to float32 during normalisation
 * (`accessors.POSITION = { value: new Float32Array(...) }` unconditionally,
 * whatever the declared type), which would quantise a UTM northing onto a
 * ~0.25 m grid, or a 32-bit integer above 16,777,216 onto an even grid,
 * before recentring could save it. The vertex x/y/z are therefore re-read
 * from the file in float64 whenever float32 may have rounded them:
 *   - ASCII body: re-scanned from the decoded text.
 *   - `binary_little_endian` / `binary_big_endian` body with at least one of
 *     x, y and z declared `double` or as a 32-bit integer: every axis re-read
 *     with a `DataView` at its declared type and byte order.
 * Either read walks the elements in declared order and steps over each list
 * by its stored length, so another element before `vertex` or a list inside
 * it is read too. When a re-read is needed and the body cannot be walked,
 * the file is refused rather than opened with rounded coordinates. A binary
 * body whose axes are all float32 or narrower never held more precision
 * than the loader kept, so the loader's values are used unchanged.
 */

import { parse } from '@loaders.gl/core';
import { PLYLoader } from '@loaders.gl/ply';
import { LOCAL_ONLY_LOADER_OPTIONS } from './loaderConfig';
import { PointCloud } from '../model/PointCloud';
import type { SourceSpectral } from './sourceSpectral';
import type { CloudMetadata } from '../model/PointCloud';
import { sanitizeAndRecenter, withLoadWarning } from './sanitizeCloud';
import { sourceFloat32Step } from './sourceFloat32';
import { LoadError } from './loadErrors';
import { authoredNormals } from './authoredNormals';
import {
  compactPlyExtraBytes,
  plyFieldChannels,
  plyFieldColumns,
  plyFieldInventory,
  plyFieldSpectral,
  plyNotKeptWarning,
} from './plyFields';

const PLY_SCALAR_BYTES: Record<string, number> = {
  char: 1, uchar: 1, int8: 1, uint8: 1,
  short: 2, ushort: 2, int16: 2, uint16: 2,
  int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4,
  double: 8, float64: 8,
};

/** Longest header this loader reads; a real PLY header is a few hundred bytes. */
const PLY_HEADER_PROBE_BYTES = 65536;

/**
 * Find the header in the raw bytes. Returns the header text (decoded one byte
 * per character, so string offsets are byte offsets) and the byte offset where
 * the body starts, just past the `end_header` line and its LF or CRLF. Only a
 * line that reads exactly `end_header` (leading whitespace and a trailing CR
 * allowed) ends the header; the word inside a comment or any other line does
 * not. `null` when the probe holds no such line; a file longer than the probe
 * is refused then, since its header (if any) is too long to check.
 */
function locatePlyHeader(buffer: ArrayBuffer): { text: string; bodyOffset: number } | null {
  const probe = new TextDecoder('latin1').decode(
    new Uint8Array(buffer, 0, Math.min(buffer.byteLength, PLY_HEADER_PROBE_BYTES)),
  );
  let lineStart = 0;
  for (;;) {
    const nl = probe.indexOf('\n', lineStart);
    if (nl < 0) break;
    const line = probe.slice(lineStart, nl).replace(/\r$/, '').trimStart();
    if (line === 'end_header') return { text: probe.slice(0, nl + 1), bodyOffset: nl + 1 };
    lineStart = nl + 1;
  }
  if (buffer.byteLength > PLY_HEADER_PROBE_BYTES && probe.startsWith('ply')) {
    throw new LoadError(
      'malformed-file',
      `malformed PLY: no end_header within the first ${PLY_HEADER_PROBE_BYTES} bytes; the header is too long to read.`,
    );
  }
  return null;
}

const END_HEADER_BYTES = Array.from('end_header', (c) => c.charCodeAt(0));

/**
 * True when the ASCII bytes `end_header` occur anywhere at or after `from`.
 * The PLY parser takes its header up to the last `end_header` in the whole
 * file, so any later occurrence would make it read a different header from
 * the one checked here. ASCII bytes decode to themselves under UTF-8, so a
 * byte search finds exactly what the parser's text search would.
 */
function containsEndHeader(buffer: ArrayBuffer, from: number): boolean {
  const bytes = new Uint8Array(buffer);
  const last = bytes.length - END_HEADER_BYTES.length;
  let i = from;
  while (i <= last) {
    i = bytes.indexOf(END_HEADER_BYTES[0], i);
    if (i < 0 || i > last) return false;
    let k = 1;
    while (k < END_HEADER_BYTES.length && bytes[i + k] === END_HEADER_BYTES[k]) k++;
    if (k === END_HEADER_BYTES.length) return true;
    i++;
  }
  return false;
}

/**
 * The buffer to hand the PLY parser, and the byte offset of its body.
 *
 * loaders.gl measures the header in decoded characters and stops it at the
 * first whitespace after `end_header`, then uses that as the byte offset of a
 * binary body. A CRLF header (one byte short) or a non-ASCII comment (a
 * multi-byte character counted once) shifts every binary read. For a binary
 * body whose header is not already plain ASCII with LF line ends, the header
 * is rewritten that way (CR dropped, each non-ASCII byte replaced with `?`)
 * ahead of the original body bytes, so the parser's count and the byte
 * offset agree. Any other input is returned unchanged.
 */
export function plyParseInput(buffer: ArrayBuffer): { buffer: ArrayBuffer; bodyOffset: number | null } {
  const header = locatePlyHeader(buffer);
  if (!header) return { buffer, bodyOffset: null };
  if (!/^format\s+binary_/m.test(header.text)) return { buffer, bodyOffset: header.bodyOffset };
  // eslint-disable-next-line no-control-regex
  const clean = header.text.replace(/\r\n/g, '\n').replace(/[^\x00-\x7f]/g, '?');
  if (clean === header.text) return { buffer, bodyOffset: header.bodyOffset };
  const body = new Uint8Array(buffer, header.bodyOffset);
  const out = new Uint8Array(clean.length + body.length);
  for (let i = 0; i < clean.length; i++) out[i] = clean.charCodeAt(i);
  out.set(body, clean.length);
  return { buffer: out.buffer, bodyOffset: clean.length };
}

/**
 * Refuse a PLY whose element counts cannot fit in its body, before the parser
 * sizes arrays from them. Each element needs at least its fixed-width bytes
 * (a list at least its length prefix) in a binary body, and at least one
 * character plus a separator per property in an ascii one. That floor is a
 * physical bound, so an honest file always passes it. An element with a
 * nonzero count and no properties has no such floor, so it is refused.
 */
function assertPlyCountsPlausible(buffer: ArrayBuffer): void {
  const header = locatePlyHeader(buffer);
  const fail = (why: string): never => {
    throw new LoadError('malformed-file', `malformed PLY: ${why}`);
  };
  if (!header) {
    // No terminator line: the parser reports a missing header, unless the
    // word appears elsewhere and it would take that as the terminator.
    if (containsEndHeader(buffer, 0)) fail('end_header is not on a line of its own.');
    return;
  }
  if (containsEndHeader(buffer, header.bodyOffset)) {
    fail('the body repeats the end_header marker, so the header boundary is ambiguous.');
  }
  const lines = header.text.split(/\r?\n/);
  const ascii = lines.some((l) => /^format\s+ascii\b/.test(l.trim()));
  let minBytes = 0;
  let current: { name: string; count: number; bytes: number } | null = null;
  const close = (): void => {
    if (!current) return;
    if (current.count > 0 && current.bytes === 0) {
      fail(`element ${current.name} declares ${current.count} records but no properties.`);
    }
    minBytes += current.count * current.bytes;
  };
  for (const raw of lines) {
    const tok = raw.trim().split(/\s+/);
    if (tok[0] === 'element') {
      close();
      const count = Number(tok[2]);
      if (!Number.isSafeInteger(count) || count < 0) fail(`invalid ${tok[1]} count "${tok[2]}".`);
      current = { name: tok[1], count, bytes: 0 };
    } else if (tok[0] === 'property' && current) {
      if (ascii) current.bytes += 2;
      else if (tok[1] === 'list') current.bytes += PLY_SCALAR_BYTES[tok[2]] ?? 1;
      else current.bytes += PLY_SCALAR_BYTES[tok[1]] ?? 1;
    }
  }
  close();
  const body = buffer.byteLength - header.bodyOffset;
  // The last ascii record may end without a trailing newline.
  if (minBytes - (ascii ? 1 : 0) > body) {
    fail(`the header declares at least ${minBytes} bytes of records, but the body holds ${body}.`);
  }
}

/**
 * Refuse an ASCII PLY whose body lines do not match its header. Each
 * non-blank line is one record, read in declared element order, and must hold
 * exactly one value per scalar property and, per list property, a length then
 * that many items. A line with too many or too few values, a list length that
 * is not a whole number, a missing record or a line past the last declared
 * record is refused, naming the element and record. Binary bodies are not
 * checked here.
 */
function assertAsciiPlyRecords(buffer: ArrayBuffer): void {
  const header = locatePlyHeader(buffer);
  if (!header) return;
  const layout = plyLayout(header.text);
  if (layout.format !== 'ascii') return;
  const fail = (why: string): never => {
    throw new LoadError('malformed-file', `malformed PLY: ${why}`);
  };
  const lines = new TextDecoder().decode(new Uint8Array(buffer, header.bodyOffset)).split('\n');
  let li = 0;
  const nextLine = (): string[] | null => {
    while (li < lines.length) {
      const line = lines[li++].trim();
      if (line !== '') return line.split(/\s+/);
    }
    return null;
  };
  let last: PlyElement | undefined;
  for (const el of layout.elements) {
    if (!(el.count > 0)) continue;
    last = el;
    for (let r = 1; r <= el.count; r++) {
      const tokens = nextLine();
      if (tokens === null) {
        return fail(`the header declares ${el.count} ${el.name} records, but the body ends after record ${r - 1}.`);
      }
      let need = 0;
      for (const p of el.properties) {
        if (p.list) {
          if (need >= tokens.length) {
            need++;
            break;
          }
          const len = listLength(Number(tokens[need]));
          if (len === null) return fail(`${el.name} record ${r} has a list length "${tokens[need]}" that is not a whole number.`);
          need += 1 + len;
        } else {
          need++;
        }
      }
      if (need !== tokens.length) {
        fail(`${el.name} record ${r} has ${tokens.length} values; its properties need ${need}.`);
      }
    }
  }
  if (nextLine() !== null) {
    const what = last ? `${last.count} ${last.name} records` : 'no records';
    fail(`the header declares ${what}, but the body holds more lines.`);
  }
}

/** One declared PLY property: a scalar, or a list with its count and item types. */
interface PlyProperty {
  readonly name: string;
  readonly type: string;
  readonly list?: { readonly countType: string; readonly itemType: string };
}

/** One declared PLY element, in header order. */
interface PlyElement {
  readonly name: string;
  readonly count: number;
  readonly properties: readonly PlyProperty[];
}

/** The body format and the elements a PLY header declares, in order. */
interface PlyLayout {
  readonly format: string;
  readonly elements: readonly PlyElement[];
}

/** Parse the element and property lines of a PLY header, in declaration order. */
function plyLayout(headerText: string): PlyLayout {
  let format = '';
  const elements: Array<{ name: string; count: number; properties: PlyProperty[] }> = [];
  for (const raw of headerText.split(/\r?\n/)) {
    const tok = raw.trim().split(/\s+/);
    if (tok[0] === 'format') format = tok[1] ?? '';
    else if (tok[0] === 'element') elements.push({ name: tok[1] ?? '', count: Number(tok[2]), properties: [] });
    else if (tok[0] === 'property' && elements.length > 0) {
      const props = elements[elements.length - 1].properties;
      if (tok[1] === 'list') props.push({ name: tok[4] ?? '', type: 'list', list: { countType: tok[2] ?? '', itemType: tok[3] ?? '' } });
      else props.push({ name: tok[2] ?? '', type: tok[1] ?? '' });
    }
  }
  return { format, elements };
}

/** Space, tab, LF, VT, FF, CR: the whitespace an ASCII PLY body separates on. */
function isAsciiSpace(c: number): boolean {
  return c === 32 || (c >= 9 && c <= 13);
}

/** A list length as stored: a whole number from zero up, or null. */
function listLength(v: number): number | null {
  return Number.isSafeInteger(v) && v >= 0 ? v : null;
}

/** Byte width of a fixed-size PLY scalar property type; `null` for `list` (data-dependent, so the record stride cannot be precomputed) or an unrecognised name. */
function fixedPropertySize(type: string): number | null {
  switch (type) {
    case 'char':
    case 'int8':
    case 'uchar':
    case 'uint8':
      return 1;
    case 'short':
    case 'int16':
    case 'ushort':
    case 'uint16':
      return 2;
    case 'int':
    case 'int32':
    case 'uint':
    case 'uint32':
    case 'float':
    case 'float32':
      return 4;
    case 'double':
    case 'float64':
      return 8;
    default:
      return null;
  }
}

/** True for a PLY property type name that spells `double`. */
function isDoubleType(type: string): boolean {
  return type === 'double' || type === 'float64';
}

/** A reader for one fixed-size PLY scalar type at a byte offset in `view`. */
function plyScalarReader(view: DataView, type: string, littleEndian: boolean): (at: number) => number {
  switch (type) {
    case 'char':
    case 'int8':
      return (at) => view.getInt8(at);
    case 'uchar':
    case 'uint8':
      return (at) => view.getUint8(at);
    case 'short':
    case 'int16':
      return (at) => view.getInt16(at, littleEndian);
    case 'ushort':
    case 'uint16':
      return (at) => view.getUint16(at, littleEndian);
    case 'int':
    case 'int32':
      return (at) => view.getInt32(at, littleEndian);
    case 'uint':
    case 'uint32':
      return (at) => view.getUint32(at, littleEndian);
    case 'float':
    case 'float32':
      return (at) => view.getFloat32(at, littleEndian);
    default:
      return (at) => view.getFloat64(at, littleEndian);
  }
}

/** True for a PLY scalar type that is one byte wide (copied as stored). */
function isByteType(type: string): boolean {
  return type === 'uchar' || type === 'uint8' || type === 'char' || type === 'int8';
}

/** True for a PLY floating-point scalar type. */
function isFloatType(type: string): boolean {
  return type === 'float' || type === 'float32' || isDoubleType(type);
}

/**
 * Narrow one stored colour value to an 8-bit display byte from its declared
 * PLY type: an integer channel keeps its top 8 bits (a 16-bit 65535 is 255,
 * 32768 is 128), a float or double channel is read as 0..1 and scaled.
 * Negative and out-of-range values clamp to 0..255.
 */
function colourByte(value: number, type: string): number {
  let v: number;
  if (isFloatType(type)) v = Math.round(value * 255);
  else {
    const bits = (fixedPropertySize(type) ?? 1) * 8;
    v = Math.floor(value / 2 ** (bits - 8));
  }
  if (!(v > 0)) return 0;
  return v > 255 ? 255 : v;
}

/**
 * Read chosen scalar properties of every vertex, in float64, from an ASCII or
 * binary PLY body. The elements are walked in their declared order and every
 * list is stepped over by its stored length, so the vertex element may come
 * after other elements and may hold list properties. The result is
 * interleaved: vertex `i`, column `k` at `i * columns.length + k`.
 *
 * Returns `null` when the body cannot be walked exactly: no vertex element of
 * `expectedCount` records, a chosen column that is a list, a property type
 * whose width is unknown, a list length that is not a whole number, or a body
 * that ends before the last vertex.
 */
function readVertexColumns(
  buffer: ArrayBuffer,
  bodyOffset: number | null,
  layout: PlyLayout,
  expectedCount: number,
  columns: readonly number[],
): Float64Array | null {
  if (bodyOffset === null || bodyOffset <= 0) return null;
  const vi = layout.elements.findIndex((e) => e.name === 'vertex');
  const vertex = layout.elements[vi];
  if (!vertex || vertex.count !== expectedCount) return null;
  if (columns.some((c) => vertex.properties[c] === undefined || vertex.properties[c].list)) return null;
  const width = columns.length;
  const out = new Float64Array(expectedCount * width);
  const slot = new Int32Array(vertex.properties.length).fill(-1);
  columns.forEach((c, k) => (slot[c] = k));
  if (layout.format === 'ascii') return readAsciiColumns(buffer, bodyOffset, layout.elements, vi, slot, out, width);
  const littleEndian = layout.format === 'binary_little_endian';
  if (!littleEndian && layout.format !== 'binary_big_endian') return null;
  return readBinaryColumns(buffer, bodyOffset, layout.elements, vi, slot, out, width, littleEndian);
}

/** The ASCII walk of {@link readVertexColumns}: one token per scalar, a length then its items per list. */
function readAsciiColumns(
  buffer: ArrayBuffer,
  bodyOffset: number,
  elements: readonly PlyElement[],
  vi: number,
  slot: Int32Array,
  out: Float64Array,
  width: number,
): Float64Array | null {
  const body = new TextDecoder().decode(new Uint8Array(buffer, bodyOffset));
  const n = body.length;
  let pos = 0;
  let start = 0;
  // Advance to the next token; false when the body has run out.
  const next = (): boolean => {
    while (pos < n && isAsciiSpace(body.charCodeAt(pos))) pos++;
    start = pos;
    while (pos < n && !isAsciiSpace(body.charCodeAt(pos))) pos++;
    return start < pos;
  };
  for (let e = 0; e <= vi; e++) {
    const el = elements[e];
    const isVertex = e === vi;
    for (let r = 0; r < el.count; r++) {
      for (let p = 0; p < el.properties.length; p++) {
        if (!next()) return null;
        if (el.properties[p].list) {
          const len = listLength(Number(body.slice(start, pos)));
          if (len === null) return null;
          for (let k = 0; k < len; k++) if (!next()) return null;
        } else if (isVertex && slot[p] >= 0) {
          out[r * width + slot[p]] = Number(body.slice(start, pos));
        }
      }
    }
  }
  return out;
}

/** The binary walk of {@link readVertexColumns}: each property at its declared width and byte order. */
function readBinaryColumns(
  buffer: ArrayBuffer,
  bodyOffset: number,
  elements: readonly PlyElement[],
  vi: number,
  slot: Int32Array,
  out: Float64Array,
  width: number,
  littleEndian: boolean,
): Float64Array | null {
  const view = new DataView(buffer);
  const end = buffer.byteLength;
  let at = bodyOffset;
  for (let e = 0; e <= vi; e++) {
    const el = elements[e];
    const isVertex = e === vi;
    const props = el.properties;
    // Per property: its width, or for a list the widths of its length and items.
    const sizes: number[] = [];
    const itemSizes: number[] = [];
    let hasList = false;
    for (const p of props) {
      const size = fixedPropertySize(p.list ? p.list.countType : p.type);
      if (size === null) return null;
      sizes.push(size);
      if (p.list) {
        const item = fixedPropertySize(p.list.itemType);
        if (item === null) return null;
        itemSizes.push(item);
        hasList = true;
      } else {
        itemSizes.push(0);
      }
    }
    const readers = props.map((p) => plyScalarReader(view, p.list ? p.list.countType : p.type, littleEndian));
    if (!hasList) {
      const stride = sizes.reduce((a, b) => a + b, 0);
      if (at + el.count * stride > end) return null;
      if (isVertex) {
        const offsets: number[] = [];
        let o = 0;
        for (const size of sizes) {
          offsets.push(o);
          o += size;
        }
        for (let p = 0; p < props.length; p++) {
          const k = slot[p];
          if (k < 0) continue;
          const read = readers[p];
          const off = at + offsets[p];
          for (let r = 0; r < el.count; r++) out[r * width + k] = read(off + r * stride);
        }
      }
      at += el.count * stride;
      continue;
    }
    for (let r = 0; r < el.count; r++) {
      for (let p = 0; p < props.length; p++) {
        if (at + sizes[p] > end) return null;
        if (props[p].list) {
          const len = listLength(readers[p](at));
          if (len === null) return null;
          at += sizes[p] + len * itemSizes[p];
          if (at > end) return null;
        } else {
          if (isVertex && slot[p] >= 0) out[r * width + slot[p]] = readers[p](at);
          at += sizes[p];
        }
      }
    }
  }
  return out;
}

/** True for a 32-bit integer type: float32 cannot hold every value it stores. */
function isWideIntegerType(type: string): boolean {
  return type === 'int' || type === 'int32' || type === 'uint' || type === 'uint32';
}

/**
 * Vertex x/y/z in float64, read from the file when the loader's float32
 * values may have lost precision: always for an ASCII body, and for a binary
 * body with an axis declared `double` or as a 32-bit integer. `null` when the
 * loader's values are already exact (every axis float32 or narrower).
 *
 * Throws a {@link LoadError} when a precise read is needed and the body
 * cannot be walked, so the file is refused rather than opened with rounded
 * coordinates.
 */
function preciseVertices(
  buffer: ArrayBuffer,
  bodyOffset: number | null,
  layout: PlyLayout,
  pointCount: number,
): Float64Array | null {
  const props = layout.elements.find((e) => e.name === 'vertex')?.properties ?? [];
  const axes = ['x', 'y', 'z'].map((nm) => props.findIndex((p) => p.name === nm));
  const ascii = layout.format === 'ascii';
  const needed = ascii || axes.some((i) => i >= 0 && (isDoubleType(props[i].type) || isWideIntegerType(props[i].type)));
  if (!needed) return null;
  const read = axes.every((i) => i >= 0) ? readVertexColumns(buffer, bodyOffset, layout, pointCount, axes) : null;
  if (read === null) {
    throw new LoadError(
      'malformed-file',
      'malformed PLY: the vertex coordinates cannot be read at full precision in this file layout, so the file was not opened.',
    );
  }
  return read;
}

/** Colours re-read from a PLY whose red/green/blue are wider than a byte. */
interface WideColours {
  readonly colors: Uint8Array;
  /** The stored 16-bit integers, when they hold more than the 8-bit colours. */
  readonly rgb16?: Uint16Array;
  /** What the 8-bit colours do not hold, or undefined when they hold it all. */
  readonly spectral?: SourceSpectral;
}

/**
 * True when `value` of `type` is restored exactly from its 8-bit display byte.
 * A float colour is k/255 for a whole k only to its declared precision: a
 * float32 value must round to the same float32 as k/255, and a double must lie
 * within 2^-52 of k/255 (double rounding), so a value a little off k/255 is
 * not taken for the byte.
 */
export function byteExact(value: number, type: string): boolean {
  if (isFloatType(type)) {
    if (!(value >= 0 && value <= 1)) return false;
    const exact = Math.round(value * 255) / 255;
    return isDoubleType(type) ? Math.abs(value - exact) <= Number.EPSILON : Math.fround(value) === Math.fround(exact);
  }
  const bits = (fixedPropertySize(type) ?? 1) * 8;
  return value >= 0 && (value * 255) % (2 ** bits - 1) === 0;
}

/**
 * The 8-bit colours of a PLY whose red/green/blue are not declared as bytes.
 *
 * loaders.gl casts the colour values into a Uint8Array whatever their declared
 * type, so a 16-bit 65535 wraps to 255 and 32768 to 0, and a float 0.5 becomes
 * 0. The raw values are re-read from the body and narrowed by their declared
 * type instead. 16-bit integers are also kept as stored, for LAS output.
 * Returns `undefined` when the colours are bytes (the loader's values are then
 * exact) or the file declares no red/green/blue.
 */
function wideColours(
  buffer: ArrayBuffer,
  bodyOffset: number | null,
  layout: PlyLayout,
  pointCount: number,
): WideColours | undefined {
  const props = layout.elements.find((e) => e.name === 'vertex')?.properties;
  if (!props) return undefined;
  const idx = ['red', 'green', 'blue'].map((nm) => props.findIndex((p) => p.name === nm));
  if (idx.some((i) => i < 0)) return undefined;
  const types = idx.map((i) => props[i].type);
  if (types.every(isByteType)) return undefined;
  const raw = readVertexColumns(buffer, bodyOffset, layout, pointCount, idx);
  if (raw === null) {
    throw new LoadError(
      'unsupported-format',
      `PLY colour declared as ${types.join('/')} cannot be read in this file layout; only uchar colour is supported here.`,
    );
  }
  const out = new Uint8Array(pointCount * 3);
  let exact = true;
  for (let i = 0; i < pointCount; i++) {
    for (let c = 0; c < 3; c++) {
      out[i * 3 + c] = colourByte(raw[i * 3 + c], types[c]);
      if (exact && !byteExact(raw[i * 3 + c], types[c])) exact = false;
    }
  }
  if (exact) return { colors: out };
  const sixteen = types.every((t) => !isFloatType(t) && fixedPropertySize(t) === 2);
  if (!sixteen) {
    const stored = types.some(isFloatType) ? 'floating-point' : `${Math.max(...types.map((t) => (fixedPropertySize(t) ?? 1) * 8))}-bit`;
    return { colors: out, spectral: { rgb: 'full', rgbStored: stored } };
  }
  const rgb16 = new Uint16Array(pointCount * 3);
  for (let i = 0; i < pointCount; i++) {
    for (let c = 0; c < 3; c++) rgb16[i * 3 + c] = Math.min(65535, Math.max(0, raw[i * 3 + c]));
  }
  return { colors: out, rgb16, spectral: { rgb: 'full' } };
}

/**
 * Load a `.ply` point cloud into a `PointCloud`.
 *
 * @param buffer Raw file bytes.
 * @param name   Display name (defaults to `"cloud.ply"`).
 */
export async function loadPly(buffer: ArrayBuffer, name = 'cloud.ply'): Promise<PointCloud> {
  assertPlyCountsPlausible(buffer);
  assertAsciiPlyRecords(buffer);
  const input = plyParseInput(buffer);
  const mesh = await parse(input.buffer, PLYLoader, LOCAL_ONLY_LOADER_OPTIONS).catch((err: unknown) => {
    if (err instanceof LoadError) throw err;
    throw new LoadError('malformed-file', 'malformed PLY: the body does not match the header, so the file could not be read.', undefined, { cause: err });
  });
  const attributes = mesh.attributes;

  const positionAttr = attributes.POSITION;
  if (!positionAttr) {
    throw new Error('PLY file has no POSITION attribute');
  }

  const pointCount = positionAttr.value.length / 3;
  // The parser's input holds the header it read (rewritten for a binary body
  // when needed), so the layout and body offset come from the same bytes.
  const layout = plyLayout(locatePlyHeader(input.buffer)?.text ?? '');
  // Stage in float64: x/y/z re-read from the file wherever the loader's
  // float32 may have rounded them, otherwise the loader's values widened
  // (their float32 precision is all the file kept).
  const global =
    positionAttr.value instanceof Float64Array
      ? positionAttr.value
      : (preciseVertices(input.buffer, input.bodyOffset, layout, pointCount) ?? Float64Array.from(positionAttr.value));

  // COLOR_0 is optional. PLY commonly stores rgb (size 3) or rgba (size 4);
  // keep only the three colour channels regardless. Built before sanitation so
  // the colours are filtered by the same index set as the positions.
  // A colour declared wider than a byte is re-read and narrowed by its type;
  // see `wideColours`.
  const wide = attributes.COLOR_0
    ? wideColours(input.buffer, input.bodyOffset, layout, pointCount)
    : undefined;
  let colors = wide?.colors;
  const colorAttr = attributes.COLOR_0;
  if (colorAttr && colors === undefined) {
    const componentsPerVertex = colorAttr.size ?? 3;
    const src = colorAttr.value;
    colors = new Uint8Array(pointCount * 3);
    for (let i = 0; i < pointCount; i++) {
      colors[i * 3 + 0] = src[i * componentsPerVertex + 0];
      colors[i * 3 + 1] = src[i * componentsPerVertex + 1];
      colors[i * 3 + 2] = src[i * componentsPerVertex + 2];
    }
  }

  // Drop unplaceable vertices (a binary body can hold a NaN bit pattern; an
  // ASCII one can spell it out), then recentre about a floored-min origin.
  // nx/ny/nz, when the vertex element declares them, arrive as NORMAL.
  const normalAttr = attributes.NORMAL;
  const normals = normalAttr ? authoredNormals(normalAttr.value, pointCount, normalAttr.size ?? 3) : undefined;

  // Intensity, classification and alpha, re-read from the body at their
  // declared types; every other declared property is listed as not kept.
  // See plyFields.ts.
  const props = layout.elements.find((e) => e.name === 'vertex')?.properties ?? [];
  const cols = plyFieldColumns(props);
  const wanted = [cols.intensity, cols.classification, cols.alpha].filter((c) => c >= 0);
  const fieldValues = wanted.length > 0 ? readVertexColumns(input.buffer, input.bodyOffset, layout, pointCount, wanted) : null;
  const fields = plyFieldChannels(props, cols, fieldValues, pointCount);

  const clean = sanitizeAndRecenter(
    global,
    {
      colors,
      normals,
      rgb16: wide?.rgb16,
      intensity: fields.intensity,
      sourceIntensity: fields.sourceIntensity,
      classification: fields.classification,
      attributeInvalid: fields.attributeInvalid,
    },
    { witness: fields.extraBytes !== undefined },
  );
  const extraBytes = fields.extraBytes
    ? compactPlyExtraBytes(fields.extraBytes, fields.extraBytesWidth, pointCount, clean.witness)
    : undefined;
  const held = new Set(fields.kept);
  if (fields.extraBytes && !extraBytes) held.delete(cols.classification);
  const inventory = plyFieldInventory(props, cols, {
    colours: clean.attributes.colors !== undefined,
    normals: clean.attributes.normals !== undefined,
    fields: held,
  });
  const fieldSpectral = plyFieldSpectral(
    extraBytes ? fields : { ...fields, extraBytes: undefined },
    inventory.notKept,
    clean.attributes.sourceIntensity !== undefined,
  );
  const spectral = { ...wide?.spectral, ...fieldSpectral };
  let metadata: CloudMetadata | undefined = Object.keys(spectral).length > 0 ? { spectral } : undefined;
  if (props.length > 0) metadata = { ...metadata, sourceFields: inventory.fields };
  const isStoredFloat32 = (axis: string): boolean => {
    const type = props.find((p) => p.name === axis)?.type ?? '';
    return layout.format !== 'ascii' && isFloatType(type) && !isDoubleType(type);
  };
  const sourceFloat32 = sourceFloat32Step(global, [isStoredFloat32('x'), isStoredFloat32('y'), isStoredFloat32('z')]);
  if (sourceFloat32) metadata = { ...metadata, sourceFloat32 };
  for (const w of [...fields.warnings, plyNotKeptWarning(inventory.notKept)]) metadata = withLoadWarning(metadata, w);

  return new PointCloud({
    positions: clean.positions,
    colors: clean.attributes.colors,
    rgb16: clean.attributes.rgb16,
    normals: clean.attributes.normals,
    intensity: clean.attributes.intensity,
    sourceIntensity: clean.attributes.sourceIntensity,
    classification: clean.attributes.classification,
    attributeInvalid: clean.attributes.attributeInvalid,
    ...(extraBytes && fields.extraBytesRecord ? { extraBytes, extraBytesRecord: fields.extraBytesRecord } : {}),
    origin: clean.origin,
    sourceFormat: 'ply',
    name,
    metadata: withLoadWarning(metadata, clean.warning),
  });
}
