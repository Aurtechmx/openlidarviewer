/**
 * eptBinaryDecode.ts
 *
 * Decode an EPT `dataType: binary` tile into the `DecodedChunk` shape the
 * StreamingRenderer + scheduler already consume for COPC nodes.
 *
 * EPT binary tiles are tightly packed: one point per stride, with each
 * attribute laid out in the order declared by `ept.json`'s `schema` array.
 * The schema tells us the byte size + signed/unsigned/float interpretation
 * + optional scale + offset of each attribute. We materialise:
 *   • positions — Float32Array (recentred against the render origin), from
 *     the X/Y/Z the schema is required to declare
 *   • intensity, classification, returnNumber, returnCount, gpsTime, rgb —
 *     each ONLY when the schema declares it. An EPT writer is permitted to
 *     omit an attribute the source format lacked, and an omitted attribute
 *     leaves its channel absent on the chunk rather than zero-filled: a zero
 *     return number or GPS time is a reading, and the dataset took none.
 *
 * For real-world EPT datasets the dominant `dataType` is `laszip`, not
 * binary; that path goes through the existing copcChunkDecode worker.
 * This module covers the binary path used by:
 *   1. the synthetic test fixture (no LAZ dependency in tests)
 *   2. any production EPT writer that selected binary for compatibility
 *
 * Pure parser — no DOM, no three.js, no I/O. Operates on an ArrayBuffer
 * the streaming source has already fetched.
 */

import type { EptSchemaField } from './eptTypes';
import type { DecodedChunk } from '../copc/copcChunkDecode';
import { LoadError, withFailureAction } from '../loadErrors';
import { MAX_DECODE_PEAK_BYTES } from '../heavy/heavyByteBudget';
import { assertFiniteNodeTransform, assertFinitePositions } from '../streamingFiniteGuard';
import { normalizeClassificationFlagsByte, scanAngleToDegrees } from '../lasDecodeShared';

/**
 * The first and largest channel. Running out of memory here says nothing about
 * the bytes, so another try may decode them again.
 */
function allocatePositions(pointCount: number): Float32Array {
  try {
    return new Float32Array(pointCount * 3);
  } catch (err) {
    throw withFailureAction(err as Error, 'retry-cached');
  }
}

/** A refusal the same schema and bytes always give, so no retry can help. */
function permanent(category: 'malformed-file' | 'memory-constraint', message: string): LoadError {
  return withFailureAction(new LoadError(category, message), 'terminal');
}

/**
 * Thrown when an EPT binary tile arrives shorter than the schema
 * requires. The scheduler matches on this class to decide a node is
 * eligible for re-fetch — a truncation is almost always a transport
 * problem (partial body from the CDN, network cut mid-flight), not a
 * permanent parse failure.
 */
export class EptTruncatedTileError extends Error {
  readonly expectedBytes: number;
  readonly actualBytes: number;
  constructor(message: string, expectedBytes: number, actualBytes: number) {
    super(message);
    this.name = 'EptTruncatedTileError';
    this.expectedBytes = expectedBytes;
    this.actualBytes = actualBytes;
  }
}

/**
 * Pre-computed per-attribute layout: byte offset within a point record,
 * the size, the signedness, and the scale/offset for coordinate reconstr.
 */
interface AttrLayout {
  readonly name: string;
  readonly offset: number;
  readonly size: number;
  readonly type: EptSchemaField['type'];
  readonly scale: number;
  readonly offsetVal: number;
}

/** Walk the schema once to produce per-attribute byte offsets + total stride. */
export function computeSchemaLayout(schema: readonly EptSchemaField[]): {
  readonly attrs: readonly AttrLayout[];
  readonly stride: number;
} {
  const attrs: AttrLayout[] = [];
  let offset = 0;
  for (const f of schema) {
    attrs.push({
      name: f.name,
      offset,
      size: f.size,
      type: f.type,
      scale: f.scale ?? 1,
      offsetVal: f.offset ?? 0,
    });
    offset += f.size;
  }
  return { attrs, stride: offset };
}

/**
 * Read one signed/unsigned/float attribute value at the given byte offset.
 * Inlined into the decode loop for performance — kept as a small helper
 * for the test-only case where a single attribute is read.
 */
function readAttr(view: DataView, off: number, attr: AttrLayout): number {
  switch (attr.size) {
    case 1: return attr.type === 'signed'   ? view.getInt8(off)              : view.getUint8(off);
    case 2: return attr.type === 'signed'   ? view.getInt16(off,  true)      : view.getUint16(off,  true);
    case 4: {
      if (attr.type === 'float') return view.getFloat32(off, true);
      if (attr.type === 'signed') return view.getInt32(off, true);
      return view.getUint32(off, true);
    }
    case 8: {
      // Size 8 must branch on the declared type. The earlier code read every
      // 8-byte attribute as Float64, which reinterprets an int64/uint64's
      // two's-complement bits as IEEE-754 — an X/Y/Z stored as int64 (a
      // layout Entwine permits) decoded to garbage positions. Integers are
      // read as BigInt and converted to Number ONLY when the value is
      // exactly representable; beyond ±(2^53 − 1) the conversion would
      // silently round, so we throw the same typed malformed-file error the
      // count validator uses ("malformed" keyword included on purpose —
      // classifyLoadError recovers the category from worker-crossed
      // messages by that word).
      if (attr.type === 'float') return view.getFloat64(off, true);
      const big = attr.type === 'signed'
        ? view.getBigInt64(off, true)
        : view.getBigUint64(off, true);
      const num = Number(big);
      if (!Number.isSafeInteger(num)) {
        throw new LoadError(
          'malformed-file',
          `malformed EPT binary tile: 64-bit ${attr.type} attribute "${attr.name}" ` +
            `holds ${big}, outside the exactly-representable Number range ` +
            `(|value| must be ≤ 2^53 − 1).`,
        );
      }
      return num;
    }
    default: throw new Error(`EPT binary decode: unsupported attribute size ${attr.size}`);
  }
}

/** Read one attribute and apply its scale and offset in Float64. */
function scaledRead(view: DataView, base: number, attr: AttrLayout): number {
  const raw = readAttr(view, base + attr.offset, attr);
  return attr.scale === 1 && attr.offsetVal === 0 ? raw : raw * attr.scale + attr.offsetVal;
}

/** Find an attribute by name in the layout, or undefined. */
function findAttr(attrs: readonly AttrLayout[], name: string): AttrLayout | undefined {
  return attrs.find((a) => a.name === name);
}

/**
 * Per-channel constraint on the EPT schema width this decoder can read WITHOUT
 * losing bits. Each entry lists the (type, size) pairs whose full value range
 * fits the OLV target array below:
 *   • Intensity     → Uint16  — unsigned 1 or 2 bytes
 *   • Classification, ReturnNumber, NumberOfReturns → Uint8 — unsigned 1 byte
 *   • Red / Green / Blue → 8- or 16-bit only (the RGB narrow recognises no other
 *     width; a 32-bit channel would be masked to its low byte).
 * A wider or differently-typed declaration is refused, never truncated: an EPT
 * Intensity `unsigned` size 4 holding 70000 would wrap to 4464 in a Uint16, and
 * a Classification size 2 holding 300 would wrap to 44 in a Uint8 — silent
 * scientific corruption of the same class as the earlier E57 narrowing bug.
 */
const CHANNEL_WIDTHS: Readonly<
  Record<string, ReadonlyArray<{ readonly type: EptSchemaField['type']; readonly size: number }>>
> = {
  Intensity: [{ type: 'unsigned', size: 1 }, { type: 'unsigned', size: 2 }],
  Classification: [{ type: 'unsigned', size: 1 }],
  // PDAL/Entwine's EPT writer names the extended Classification Flags field
  // "ClassFlags" — one byte, the same low-nibble layout Table 16 defines. A
  // writer for a legacy-only source is free to omit the attribute entirely,
  // which `findAttr` reads as "no flags channel" (see below).
  ClassFlags: [{ type: 'unsigned', size: 1 }],
  // PDAL can also write each flag as its own dimension, holding 0 or 1.
  Synthetic: [{ type: 'unsigned', size: 1 }],
  KeyPoint: [{ type: 'unsigned', size: 1 }],
  Withheld: [{ type: 'unsigned', size: 1 }],
  Overlap: [{ type: 'unsigned', size: 1 }],
  ReturnNumber: [{ type: 'unsigned', size: 1 }],
  NumberOfReturns: [{ type: 'unsigned', size: 1 }],
  // PDAL's canonical dimension is "ScanAngleRank", written as an already-
  // normalised degree value (matches the legacy field name and unit; PDAL
  // converts an extended int16 source to this same representation on read),
  // stored either as the legacy raw signed byte or as a float. "ScanAngle" is
  // the bare LAS field name for the extended record's raw int16 in 0.006°
  // units — supported separately so a writer that dumps the raw extended
  // field verbatim is still read correctly, converted at decode time.
  ScanAngleRank: [{ type: 'signed', size: 1 }, { type: 'float', size: 4 }],
  ScanAngle: [{ type: 'signed', size: 2 }],
  UserData: [{ type: 'unsigned', size: 1 }],
  // PDAL's ScanChannel dimension holds the already-unpacked 0-3 value, not
  // the raw flags byte, so no bit extraction is needed on this path.
  ScanChannel: [{ type: 'unsigned', size: 1 }],
  ScanDirectionFlag: [{ type: 'unsigned', size: 1 }],
  EdgeOfFlightLine: [{ type: 'unsigned', size: 1 }],
  Red: [{ type: 'unsigned', size: 1 }, { type: 'unsigned', size: 2 }],
  Green: [{ type: 'unsigned', size: 1 }, { type: 'unsigned', size: 2 }],
  Blue: [{ type: 'unsigned', size: 1 }, { type: 'unsigned', size: 2 }],
};

/**
 * Fail closed when a declared channel is wider (or a different type) than the
 * OLV array it lands in can hold losslessly. Throws a permanent typed error —
 * the tile is not re-fetchable into a fitting shape, the schema itself is
 * unsupported, so retrying gains nothing.
 */
function assertChannelWidthsFit(attrs: readonly AttrLayout[]): void {
  for (const attr of attrs) {
    const allowed = CHANNEL_WIDTHS[attr.name];
    if (!allowed) continue;
    if (!allowed.some((w) => w.type === attr.type && w.size === attr.size)) {
      const widths = allowed.map((w) => `${w.type} ${w.size}-byte`).join(' or ');
      throw permanent(
        'malformed-file',
        `unsupported EPT schema: attribute "${attr.name}" is declared ${attr.type} ` +
          `${attr.size}-byte, which cannot be read without losing bits ` +
          `(supported: ${widths}). Refusing to truncate.`,
      );
    }
  }
}

/** PDAL's separate flag dimensions and the bit each sets in the flags byte. */
export const SEPARATE_FLAG_BITS: ReadonlyArray<readonly [string, number]> = [
  ['Synthetic', 0x01],
  ['KeyPoint', 0x02],
  ['Withheld', 0x04],
  ['Overlap', 0x08],
];
const WITHHELD_BIT = 0x04;

/** Names that look like a flag field but are not one this decoder reads. */
const UNREAD_FLAG_NAME = /^(?:class(?:ification)?[_ ]?flags?|flags|withheldflag|synthetic_?flag|keypoint_?flag|overlap_?flag)$/i;

/**
 * Notes on how a schema states classification flags, for the user to see
 * before any return is used: a flag-like field the decoder cannot read, or
 * separate flag fields without Withheld, so withheld status is not known.
 */
export function eptFlagLayoutNotes(schema: readonly EptSchemaField[]): string[] {
  const names = new Set(schema.map((f) => f.name));
  const notes: string[] = [];
  const unread = schema.filter((f) => f.name !== 'ClassFlags' && UNREAD_FLAG_NAME.test(f.name)).map((f) => f.name);
  if (unread.length > 0) {
    notes.push(`This EPT dataset declares ${unread.map((n) => `"${n}"`).join(', ')}, a flag layout OpenLiDARViewer cannot read. Withheld points cannot be identified, so terrain does not claim to exclude them.`);
  }
  const separate = SEPARATE_FLAG_BITS.filter(([n]) => names.has(n)).map(([n]) => n);
  if (!names.has('ClassFlags') && separate.length > 0 && !names.has('Withheld')) {
    notes.push(`This EPT dataset declares ${separate.join(', ')} but no Withheld field. Withheld status is unknown, so terrain does not claim to exclude withheld points.`);
  }
  return notes;
}

/** Integer range of each narrowed channel, for the fit check on transformed values. */
const UINT8_RANGE = [0, 255] as const;
const UINT16_RANGE = [0, 65535] as const;

/** True when `attr` declares a scale or offset other than the identity. */
function transformed(attr: AttrLayout | undefined): boolean {
  return attr !== undefined && (attr.scale !== 1 || attr.offsetVal !== 0);
}

/**
 * Apply `attr`'s scale and offset to every point once, in Float64. Returns null
 * (and adds a note) when a value does not fit `range` as an integer, so the
 * channel is dropped instead of clamped or wrapped.
 */
function scaledIntegerChannel(
  view: DataView, stride: number, pointCount: number, attr: AttrLayout,
  range: readonly [number, number], notes: string[],
): Float64Array | null {
  const out = new Float64Array(pointCount);
  for (let i = 0; i < pointCount; i++) {
    const v = readAttr(view, i * stride + attr.offset, attr) * attr.scale + attr.offsetVal;
    if (!Number.isInteger(v) || v < range[0] || v > range[1]) {
      notes.push(`EPT attribute "${attr.name}" with scale ${attr.scale} and offset ${attr.offsetVal} gives ${v}, which does not fit the ${range[0]} to ${range[1]} integer channel. The attribute is left out rather than clamped.`);
      return null;
    }
    out[i] = v;
  }
  return out;
}

/** Decoded-array bytes each EPT channel costs one point, matching the allocations below. */
const EPT_POSITION_DECODED_BYTES = 12; // Float32 · 3
const EPT_INTENSITY_DECODED_BYTES = 2; // Uint16
const EPT_UINT8_CHANNEL_DECODED_BYTES = 1; // classification / returnNumber / returnCount
const EPT_SCAN_ANGLE_DECODED_BYTES = 4; // Float32
const EPT_GPS_DECODED_BYTES = 8; // Float64
const EPT_RGB_DECODED_BYTES = 3; // Uint8 · 3
const EPT_RGB16_STAGING_BYTES = 6; // Uint16 · 3, temporary for uniform 16-bit colour

/** Which channels a resolved schema materialises, for the peak-bytes estimate. */
export interface EptDecodedChannels {
  readonly intensity: boolean;
  readonly classification: boolean;
  readonly classificationFlags: boolean;
  readonly returnNumber: boolean;
  readonly returnCount: boolean;
  readonly scanAngle: boolean;
  readonly userData: boolean;
  readonly scannerChannel: boolean;
  readonly scanDirection: boolean;
  readonly edgeOfFlightLine: boolean;
  readonly gpsTime: boolean;
  readonly rgb: boolean;
  /** Uniform 16-bit RGB stages a temporary Uint16 buffer resident with the rest. */
  readonly rgb16Staging: boolean;
}

/**
 * Peak resident bytes of decoding one EPT binary tile: the raw tile body (still
 * held through the DataView for the whole decode) plus every decoded channel
 * array, plus the temporary Uint16 rgb16 staging when the colour channels are a
 * uniform 16-bit width. The tile-body cap alone bounds `bodyBytes`; it does not
 * bound the decoded arrays that coexist with the body, so a wide-schema tile can
 * pass the body cap yet peak far past the decode budget while the arrays fill.
 */
export function eptBinaryPeakBytes(
  bodyBytes: number,
  pointCount: number,
  channels: EptDecodedChannels,
): number {
  if (!Number.isFinite(pointCount) || pointCount < 0) return Number.POSITIVE_INFINITY;
  if (!Number.isFinite(bodyBytes) || bodyBytes < 0) return Number.POSITIVE_INFINITY;
  let perPoint = EPT_POSITION_DECODED_BYTES;
  if (channels.intensity) perPoint += EPT_INTENSITY_DECODED_BYTES;
  if (channels.classification) perPoint += EPT_UINT8_CHANNEL_DECODED_BYTES;
  if (channels.classificationFlags) perPoint += EPT_UINT8_CHANNEL_DECODED_BYTES;
  if (channels.returnNumber) perPoint += EPT_UINT8_CHANNEL_DECODED_BYTES;
  if (channels.returnCount) perPoint += EPT_UINT8_CHANNEL_DECODED_BYTES;
  if (channels.scanAngle) perPoint += EPT_SCAN_ANGLE_DECODED_BYTES;
  if (channels.userData) perPoint += EPT_UINT8_CHANNEL_DECODED_BYTES;
  if (channels.scannerChannel) perPoint += EPT_UINT8_CHANNEL_DECODED_BYTES;
  if (channels.scanDirection) perPoint += EPT_UINT8_CHANNEL_DECODED_BYTES;
  if (channels.edgeOfFlightLine) perPoint += EPT_UINT8_CHANNEL_DECODED_BYTES;
  if (channels.gpsTime) perPoint += EPT_GPS_DECODED_BYTES;
  if (channels.rgb) perPoint += EPT_RGB_DECODED_BYTES;
  if (channels.rgb16Staging) perPoint += EPT_RGB16_STAGING_BYTES;
  return bodyBytes + pointCount * perPoint;
}

/** The joint peak of one tile's decode: its body, every channel, and the scratch arrays. */
function peakBytesOf(
  attrs: readonly AttrLayout[],
  bodyBytes: number,
  pointCount: number,
  pointSemantics: boolean,
): number {
  const has = (name: string): boolean => findAttr(attrs, name) !== undefined;
  const semantic = (name: string): AttrLayout | undefined => (pointSemantics ? findAttr(attrs, name) : undefined);
  const colour = ['Red', 'Green', 'Blue'].map((name) => findAttr(attrs, name));
  const rgb = colour.every((attr) => attr !== undefined);
  const peak = eptBinaryPeakBytes(bodyBytes, pointCount, {
    intensity: has('Intensity'),
    classification: has('Classification'),
    classificationFlags: has('ClassFlags') || has('Withheld'),
    returnNumber: has('ReturnNumber'),
    returnCount: has('NumberOfReturns'),
    scanAngle: semantic('ScanAngleRank') !== undefined || semantic('ScanAngle') !== undefined,
    userData: semantic('UserData') !== undefined,
    scannerChannel: semantic('ScanChannel') !== undefined,
    scanDirection: semantic('ScanDirectionFlag') !== undefined,
    edgeOfFlightLine: semantic('EdgeOfFlightLine') !== undefined,
    gpsTime: has('GpsTime'),
    rgb,
    rgb16Staging: rgb && colour.every((attr) => attr!.size === 2),
  });
  // A scaled integer attribute is staged in Float64 for the fit check.
  const staged = [
    ...['Intensity', 'Classification', 'ReturnNumber', 'NumberOfReturns'].map((name) => findAttr(attrs, name)),
    ...['UserData', 'ScanChannel', 'ScanDirectionFlag', 'EdgeOfFlightLine'].map(semantic),
    ...(rgb ? colour : []),
  ].filter(transformed).length;
  return peak + staged * 8 * pointCount;
}

/**
 * Peak bytes one tile of `pointCount` points holds while it decodes, by the
 * schema alone: the tile's own copy, the output channels and the scratch.
 */
export function eptBinaryTilePeakBytes(
  schema: readonly EptSchemaField[],
  pointCount: number,
  pointSemantics = false,
): number {
  const { attrs, stride } = computeSchemaLayout(schema);
  return peakBytesOf(attrs, pointCount * stride, pointCount, pointSemantics);
}

/**
 * Refuse a tile whose length is not the schema's for `pointCount` points:
 * {@link EptTruncatedTileError} when it is short, a permanent refusal when it
 * has bytes to spare.
 */
function assertTileLength(byteLength: number, pointCount: number, stride: number): void {
  const expectedBytes = pointCount * stride;
  if (byteLength < expectedBytes) {
    // A short tile is almost always a transport problem: a partial body
    // from the server or a cut connection. Throw a tagged
    // error so the scheduler can distinguish "retry me" from a
    // permanent schema/parse failure and re-queue the node.
    throw new EptTruncatedTileError(
      `EPT binary tile is short: expected ${expectedBytes} bytes for ${pointCount} ` +
        `points × ${stride} stride, got ${byteLength}.`,
      expectedBytes,
      byteLength,
    );
  }
  // A tile LONGER than the schema-exact size is not a transport hiccup: trailing
  // bytes mean the hierarchy count, the schema stride, or the writer disagree
  // about the record layout, and decoding the first N records would silently
  // read a tile whose real shape we don't know. Require exact equality and fail
  // closed (permanent) on any surplus.
  if (byteLength > expectedBytes) {
    throw permanent(
      'malformed-file',
      `malformed EPT binary tile: expected exactly ${expectedBytes} bytes for ` +
        `${pointCount} points × ${stride} stride, got ${byteLength} ` +
        `(${byteLength - expectedBytes} trailing).`,
    );
  }
}

/**
 * The checks {@link decodeEptBinaryTile} makes of the schema's widths and the
 * tile's length, for a tile that is decoded elsewhere.
 */
export function checkEptBinaryTile(byteLength: number, pointCount: number, schema: readonly EptSchemaField[]): void {
  const { attrs, stride } = computeSchemaLayout(schema);
  assertChannelWidthsFit(attrs);
  assertTileLength(byteLength, pointCount, stride);
}

/**
 * Decode one EPT binary tile into a {@link DecodedChunk}.
 *
 * @param buffer        The raw tile bytes as fetched from the EPT data URL.
 * @param pointCount    Expected point count from the hierarchy entry.
 * @param schema        The schema from `ept.json`.
 * @param renderOrigin  The cloud's render origin — subtracted from positions
 *                      in Float64 BEFORE narrowing to Float32 (the same
 *                      precision contract the COPC decoder follows).
 * @param rgbEightBit   The DATASET-level RGB bit-depth decision, when one has
 *                      already been made (pinned from the first decoded RGB
 *                      tile via {@link ChunkDecodeMetadata.rgbEightBit}, the
 *                      same seam the COPC pipeline uses). Undefined on the
 *                      first tile — this decode then decides from its own max
 *                      channel value and reports the decision back on the
 *                      returned chunk so the source can pin it.
 * @param pointSemantics Decode scan angle, user data, scanner channel, scan
 *                      direction and edge-of-flight-line WHEN the schema also
 *                      declares them. Default off; see AllocRawPointsOptions —
 *                      a schema that declares these attributes decodes none
 *                      of them unless the caller opts in.
 */
export function decodeEptBinaryTile(
  buffer: ArrayBuffer,
  pointCount: number,
  schema: readonly EptSchemaField[],
  renderOrigin: readonly [number, number, number],
  rgbEightBit?: boolean,
  maxPeakBytes: number = MAX_DECODE_PEAK_BYTES,
  pointSemantics = false,
): DecodedChunk {
  const { attrs, stride } = computeSchemaLayout(schema);
  // Every OLV channel this decoder materialises is narrower than some width the
  // EPT schema is allowed to declare. Validate the declared widths fit LOSSLESSLY
  // before allocating anything — a truncating narrow is silent scientific
  // corruption, not a display quirk (see the note on the helper).
  assertChannelWidthsFit(attrs);

  assertTileLength(buffer.byteLength, pointCount, stride);

  const view = new DataView(buffer);

  const xAttr = findAttr(attrs, 'X');
  const yAttr = findAttr(attrs, 'Y');
  const zAttr = findAttr(attrs, 'Z');
  if (!xAttr || !yAttr || !zAttr) {
    throw withFailureAction(new Error('EPT binary decode: schema is missing X/Y/Z.'), 'terminal');
  }
  // A coordinate scale of 0 or below collapses or mirrors the axis.
  for (const attr of [xAttr, yAttr, zAttr]) {
    if (!(attr.scale > 0)) {
      throw permanent(
        'malformed-file',
        `malformed EPT schema: "${attr.name}" has scale ${attr.scale}; a coordinate scale must be above 0.`,
      );
    }
  }
  // Fail before decoding a whole tile when its transform is non-finite (a bad
  // scale/offset in the schema, or a non-finite render origin from the CRS).
  try {
    assertFiniteNodeTransform(
      [xAttr.scale, yAttr.scale, zAttr.scale],
      [xAttr.offsetVal, yAttr.offsetVal, zAttr.offsetVal],
      renderOrigin,
    );
  } catch (err) {
    throw withFailureAction(err as Error, 'terminal');
  }
  const intensityAttr = findAttr(attrs, 'Intensity');
  const classAttr = findAttr(attrs, 'Classification');
  const classFlagsAttr = findAttr(attrs, 'ClassFlags');
  const separateFlags = SEPARATE_FLAG_BITS
    .map(([n, bit]) => ({ attr: findAttr(attrs, n), bit }))
    .filter((f): f is { attr: AttrLayout; bit: number } => f.attr !== undefined);
  // A flags channel is emitted only when Withheld is known: from the packed
  // field or a Withheld dimension. Otherwise absent, never zero-filled.
  const withheldKnown = classFlagsAttr !== undefined || separateFlags.some((f) => f.bit === WITHHELD_BIT);
  const hasFlags = withheldKnown;
  const retNumAttr = findAttr(attrs, 'ReturnNumber');
  const retCntAttr = findAttr(attrs, 'NumberOfReturns');
  // Looked up only when the caller opted in: a schema is free to declare
  // these attributes and still have them left undecoded until a caller asks.
  const scanAngleRankAttr = pointSemantics ? findAttr(attrs, 'ScanAngleRank') : undefined;
  const scanAngleAttr = pointSemantics ? findAttr(attrs, 'ScanAngle') : undefined;
  const userDataAttr = pointSemantics ? findAttr(attrs, 'UserData') : undefined;
  const scanChannelAttr = pointSemantics ? findAttr(attrs, 'ScanChannel') : undefined;
  const scanDirectionAttr = pointSemantics ? findAttr(attrs, 'ScanDirectionFlag') : undefined;
  const edgeOfFlightLineAttr = pointSemantics ? findAttr(attrs, 'EdgeOfFlightLine') : undefined;
  const gpsAttr = findAttr(attrs, 'GpsTime');
  const rAttr = findAttr(attrs, 'Red');
  const gAttr = findAttr(attrs, 'Green');
  const bAttr = findAttr(attrs, 'Blue');

  // Peak-memory cap, BEFORE the first typed array is allocated. The tile-body
  // cap at the transport bounds `buffer.byteLength`, but the raw body stays
  // resident through the DataView for the whole decode while the channel arrays
  // fill alongside it, so a wide-schema tile can pass the body cap yet peak far
  // past the decode budget. Charge the body plus every channel this schema
  // materialises (plus the temporary Uint16 rgb16 staging when colour is uniform
  // 16-bit) and refuse before allocation when the joint peak exceeds the budget.
  const hasRgb = rAttr !== undefined && gAttr !== undefined && bAttr !== undefined;
  const peak = peakBytesOf(attrs, buffer.byteLength, pointCount, pointSemantics);
  if (peak > maxPeakBytes) {
    throw permanent(
      'memory-constraint',
      `EPT binary tile of ${pointCount.toLocaleString('en-US')} points would peak at ` +
        `${peak.toLocaleString('en-US')} bytes (raw tile body + decoded channel arrays), ` +
        `over the ${maxPeakBytes.toLocaleString('en-US')}-byte decode budget.`,
    );
  }

  const positions = allocatePositions(pointCount);
  // Only X/Y/Z are required of an EPT schema; every measured attribute below is
  // one an EPT writer is free to omit because the source format lacked it, and
  // `findAttr` returning undefined is how this decoder learns that. Each array
  // is allocated ONLY when the schema declares its attribute, so an omitted
  // attribute leaves the channel absent on the chunk. Filling `pointCount`
  // zeroes instead would state a measurement: return number 0 and GPS time 0 at
  // every point, classification 0 meaning "never classified". `DecodedChunk`
  // makes each channel optional precisely so absence can be said out loud, and
  // the consumers read it that way — an absent scalar draws flat grey rather
  // than a ramp, the intensity range seeds nothing, and the resident snapshot
  // omits a channel no chunk carries.
  // Non-coordinate attributes with a declared scale or offset: the transform is
  // applied once here, and an integer channel whose values do not fit is left
  // out with a note. Identity attributes take the direct path in the loop.
  const notes: string[] = [];
  const pre = (attr: AttrLayout | undefined, range: readonly [number, number]): Float64Array | null | undefined =>
    transformed(attr) ? scaledIntegerChannel(view, stride, pointCount, attr!, range, notes) : undefined;
  const intensityPre = pre(intensityAttr, UINT16_RANGE);
  const classPre = pre(classAttr, UINT8_RANGE);
  const retNumPre = pre(retNumAttr, UINT8_RANGE);
  const retCntPre = pre(retCntAttr, UINT8_RANGE);
  const intensity = intensityAttr && intensityPre !== null ? new Uint16Array(pointCount) : undefined;
  const classification = classAttr && classPre !== null ? new Uint8Array(pointCount) : undefined;
  const classificationFlags = hasFlags ? new Uint8Array(pointCount) : undefined;
  let flagConflicts = 0;
  const returnNumber = retNumAttr && retNumPre !== null ? new Uint8Array(pointCount) : undefined;
  const returnCount = retCntAttr && retCntPre !== null ? new Uint8Array(pointCount) : undefined;
  const scanAngle =
    scanAngleRankAttr || scanAngleAttr ? new Float32Array(pointCount) : undefined;
  const userDataPre = pre(userDataAttr, UINT8_RANGE);
  const scanChannelPre = pre(scanChannelAttr, UINT8_RANGE);
  const scanDirectionPre = pre(scanDirectionAttr, UINT8_RANGE);
  const edgePre = pre(edgeOfFlightLineAttr, UINT8_RANGE);
  const userData = userDataAttr && userDataPre !== null ? new Uint8Array(pointCount) : undefined;
  const scannerChannel = scanChannelAttr && scanChannelPre !== null ? new Uint8Array(pointCount) : undefined;
  const scanDirection = scanDirectionAttr && scanDirectionPre !== null ? new Uint8Array(pointCount) : undefined;
  const edgeOfFlightLine = edgeOfFlightLineAttr && edgePre !== null ? new Uint8Array(pointCount) : undefined;
  const gpsTime = gpsAttr ? new Float64Array(pointCount) : undefined;
  const rgbRange = (a: AttrLayout | undefined): readonly [number, number] => (a?.size === 2 ? UINT16_RANGE : UINT8_RANGE);
  const rPre = hasRgb ? pre(rAttr, rgbRange(rAttr)) : undefined;
  const gPre = hasRgb && rPre !== null ? pre(gAttr, rgbRange(gAttr)) : undefined;
  const bPre = hasRgb && rPre !== null && gPre !== null ? pre(bAttr, rgbRange(bAttr)) : undefined;
  const rgbFits = rPre !== null && gPre !== null && bPre !== null;
  let rgb: Uint8Array | undefined;
  if (rAttr && gAttr && bAttr && rgbFits) rgb = new Uint8Array(pointCount * 3);
  // 16-bit RGB is ambiguous: LAS-heritage writers store full-range 0–65535
  // (narrow with >> 8), but some stuff 8-bit values into the low byte —
  // shifting those yields an all-black cloud. Stage the raw 16-bit channels
  // and make ONE decision per DATASET (not per tile): the pinned decision
  // from the first decoded RGB tile when provided, else this tile's own max
  // (≤ 255 ⇒ 8-bit-in-low-byte, copied verbatim). Mirrors
  // `lasDecodeShared.finalizeRawColors` (per file) and the COPC
  // `rgbEightBit` metadata seam (per dataset).
  const rgb16 =
    rgb && rAttr!.size === 2 && gAttr!.size === 2 && bAttr!.size === 2
      ? new Uint16Array(pointCount * 3)
      : undefined;
  let maxRgb = 0;

  const [rx, ry, rz] = renderOrigin;

  // The decode loop. Position math follows the same Float64-subtract +
  // Float32-narrow contract documented in docs/coordinate-precision.md.
  for (let i = 0; i < pointCount; i++) {
    const base = i * stride;

    // X / Y / Z — read raw, apply scale + offset in Float64, subtract the
    // render origin in Float64, narrow to Float32 on assignment.
    const xRaw = readAttr(view, base + xAttr.offset, xAttr);
    const yRaw = readAttr(view, base + yAttr.offset, yAttr);
    const zRaw = readAttr(view, base + zAttr.offset, zAttr);
    positions[i * 3]     = xRaw * xAttr.scale + xAttr.offsetVal - rx;
    positions[i * 3 + 1] = yRaw * yAttr.scale + yAttr.offsetVal - ry;
    positions[i * 3 + 2] = zRaw * zAttr.scale + zAttr.offsetVal - rz;

    // Each pair is allocated together with its schema attribute above, so the
    // array exists exactly when the attribute does; the values a declared
    // attribute produces are unchanged.
    if (intensity && intensityAttr) {
      intensity[i] = intensityPre ? intensityPre[i] : readAttr(view, base + intensityAttr.offset, intensityAttr);
    }
    if (classification && classAttr) {
      classification[i] = classPre ? classPre[i] : readAttr(view, base + classAttr.offset, classAttr);
    }
    if (classificationFlags) {
      // ClassFlags is already the Table 16 nibble, so the extended branch applies.
      const packed = classFlagsAttr
        ? normalizeClassificationFlagsByte(scaledRead(view, base, classFlagsAttr), true)
        : undefined;
      let split = 0;
      let splitMask = 0;
      for (const f of separateFlags) {
        splitMask |= f.bit;
        if (scaledRead(view, base, f.attr) !== 0) split |= f.bit;
      }
      if (packed === undefined) {
        classificationFlags[i] = split;
      } else {
        const differ = (packed ^ split) & splitMask;
        if (differ !== 0) {
          // Both layouts are declared and disagree: the flag is unknown. Set
          // Withheld so terrain leaves the point out, and count it.
          flagConflicts++;
          classificationFlags[i] = (packed & ~differ) | WITHHELD_BIT;
        } else {
          classificationFlags[i] = packed;
        }
      }
    }
    if (returnNumber && retNumAttr) {
      returnNumber[i] = retNumPre ? retNumPre[i] : readAttr(view, base + retNumAttr.offset, retNumAttr);
    }
    if (returnCount && retCntAttr) {
      returnCount[i] = retCntPre ? retCntPre[i] : readAttr(view, base + retCntAttr.offset, retCntAttr);
    }
    if (scanAngle) {
      if (scanAngleRankAttr) {
        // Already a normalised degree value — no unit conversion.
        scanAngle[i] = scaledRead(view, base, scanAngleRankAttr);
      } else if (scanAngleAttr) {
        // The raw extended int16 field, in 0.006° units.
        scanAngle[i] = scanAngleToDegrees(
          scaledRead(view, base, scanAngleAttr),
          true,
        );
      }
    }
    if (userData && userDataAttr) {
      userData[i] = userDataPre ? userDataPre[i] : readAttr(view, base + userDataAttr.offset, userDataAttr);
    }
    if (scannerChannel && scanChannelAttr) {
      scannerChannel[i] = scanChannelPre ? scanChannelPre[i] : readAttr(view, base + scanChannelAttr.offset, scanChannelAttr);
    }
    if (scanDirection && scanDirectionAttr) {
      scanDirection[i] = scanDirectionPre ? scanDirectionPre[i] : readAttr(view, base + scanDirectionAttr.offset, scanDirectionAttr);
    }
    if (edgeOfFlightLine && edgeOfFlightLineAttr) {
      edgeOfFlightLine[i] = edgePre
        ? edgePre[i]
        : readAttr(view, base + edgeOfFlightLineAttr.offset, edgeOfFlightLineAttr);
    }
    if (gpsTime && gpsAttr) {
      // Float64 holds the transformed value without narrowing.
      gpsTime[i] = scaledRead(view, base, gpsAttr);
    }
    if (rgb && rAttr && gAttr && bAttr) {
      const r = rPre ? rPre[i] : readAttr(view, base + rAttr.offset, rAttr);
      const g = gPre ? gPre[i] : readAttr(view, base + gAttr.offset, gAttr);
      const b = bPre ? bPre[i] : readAttr(view, base + bAttr.offset, bAttr);
      if (rgb16) {
        // Uniform 16-bit channels: stage raw values; the bit-depth decision
        // happens ONCE after the loop (see above), never per record.
        rgb16[i * 3]     = r;
        rgb16[i * 3 + 1] = g;
        rgb16[i * 3 + 2] = b;
        if (r > maxRgb) maxRgb = r;
        if (g > maxRgb) maxRgb = g;
        if (b > maxRgb) maxRgb = b;
      } else {
        // 8-bit (or mixed-width, a pathological schema) channels carry no
        // bit-depth ambiguity — copy bytes through, no dataset decision.
        rgb[i * 3]     = rAttr.size === 2 ? r >> 8 : r & 0xff;
        rgb[i * 3 + 1] = gAttr.size === 2 ? g >> 8 : g & 0xff;
        rgb[i * 3 + 2] = bAttr.size === 2 ? b >> 8 : b & 0xff;
      }
    }
  }

  // Narrow staged 16-bit colour with the single dataset-level decision.
  let usedEightBit: boolean | undefined;
  if (rgb && rgb16) {
    usedEightBit = rgbEightBit ?? (maxRgb <= 255);
    for (let i = 0; i < rgb16.length; i++) {
      rgb[i] = usedEightBit ? rgb16[i] & 0xff : rgb16[i] >> 8;
    }
  }

  // Unlike the integer COPC path, an EPT X/Y/Z attribute can be a float that
  // stores a literal NaN the transform can't remove, so the finished positions
  // are scanned once (early-exit) before they leave for the GPU.
  assertFinitePositions(positions);

  return {
    pointCount,
    positions,
    intensity,
    classification,
    classificationFlags,
    returnNumber,
    returnCount,
    scanAngle,
    userData,
    scannerChannel,
    scanDirection,
    edgeOfFlightLine,
    gpsTime,
    rgb,
    rgbEightBit: usedEightBit,
    ...(flagConflicts > 0 ? { classificationFlagConflicts: flagConflicts } : {}),
    ...(notes.length > 0 ? { attributeNotes: notes } : {}),
  };
}
