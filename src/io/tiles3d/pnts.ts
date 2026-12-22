/**
 * pnts.ts — a decoder for the 3D Tiles PNTS (point cloud) tile.
 *
 * A PNTS tile is a 28-byte header, a feature-table JSON + binary, and a
 * batch-table JSON + binary. This reads the header, the feature table's
 * POINTS_LENGTH and optional RTC_CENTER, the positions (uncompressed float32
 * POSITION, or uint16 POSITION_QUANTIZED against its quantised volume), the
 * colours (RGBA, RGB, RGB565, CONSTANT_RGBA), the normals (float32 NORMAL or
 * oct-encoded NORMAL_OCT16P), and the per-point BATCH_ID at each of its three
 * legal component widths, range-checked against BATCH_LENGTH. Positions are
 * tile-local; a caller adds RTC_CENTER (and the tile transform) to place them.
 * Pure: takes an ArrayBuffer, returns typed arrays.
 *
 * Draco point compression (3DTILES_draco_point_compression on the feature
 * table) is decoded by {@link decodePnts}: the extension's byte range of the
 * feature-table binary is decoded as a Draco point cloud, in a lazily loaded
 * chunk or in the worker a caller passes as `dracoDecode`, and POSITION, RGBA
 * or RGB, NORMAL and BATCH_ID are taken from it by
 * the attribute ids the extension names. The synchronous {@link parsePnts}
 * refuses such a tile rather than read the compressed stream as uncompressed
 * arrays, which would return coordinates rather than an error.
 *
 * What it does not do, stated so the guard and the claim stay the same size.
 * Draco compression of batch-table properties puts them in the same stream.
 * Their values are not decoded here: when the batch table is kept, the names
 * are listed in {@link PntsBatchTable.dracoProperties}, so a caller does not
 * look for them in the binary section.
 * Batch-table properties are carried through verbatim, as the JSON object and
 * a copy of the binary section, and are not interpreted: their typed accessors
 * and the hierarchy extension belong to a caller that knows which properties
 * it wants.
 * Nothing here manufactures LAS channels. No PNTS semantic supplies intensity,
 * classification or return number, so the result carries none of them; a caller
 * that wants such a channel maps it from a batch-table property it names.
 *
 * Colour leaves here as sRGB-encoded bytes, three channels per point, which is
 * what `PointCloud.colors` holds and what every other loader in this viewer
 * produces; the one sRGB-to-linear conversion lives at the render upload seam
 * (src/render/colorEncode.ts) and is not this decoder's to apply. PNTS colour
 * channels are already 8-bit, so none of the 16-bit narrowing the LAS path does
 * applies here.
 *
 * The tile's own declared byteLength is the parse boundary, never the buffer's.
 * A tile arrives inside whatever the transport handed over, so a section that
 * is allowed to run to the end of the buffer reads bytes that belong to another
 * tile, or to no tile at all.
 */
import { LoadError } from '../loadErrors';
import { loadPntsDracoDecode } from '../draco/lazyChunks';
import {
  DRACO_ATTRIBUTE_POSITION,
  DRACO_DT_FLOAT32,
  DRACO_DT_INT32,
  DRACO_DT_UINT16,
  DRACO_DT_UINT32,
  DRACO_DT_UINT8,
  readDracoPointCloudHeader,
} from '../draco/dracoPointCloudHeader';
import type { PntsDracoAttributes, PntsDracoSemantic } from '../draco/pntsDracoDecode';
import type { PntsDracoDecodeFn } from '../draco/pntsDracoProtocol';

const HEADER_BYTES = 28;
const MAGIC = 0x73746e70; // 'pnts' little-endian
/** The only PNTS version this decoder claims to read. */
const SUPPORTED_VERSION = 1;
const UINT32_MAX = 0xffffffff;
/** The divisor the point-cloud format specifies for a quantised component. */
const QUANTIZED_FULL_SCALE = 65535;
/** The widest value one colour channel can carry once decoded. */
const UINT8_MAX = 255;
/** Widest value of the 5-bit red and blue fields of an RGB565 word. */
const RGB565_5BIT_MAX = 31;
/** Widest value of the 6-bit green field of an RGB565 word. */
const RGB565_6BIT_MAX = 63;
/** The widest value one oct16p component can carry before it is decoded. */
const OCT16P_MAX = 255;
/**
 * The component widths a BATCH_ID array may use, and the bytes each one costs.
 * A Map rather than an object literal, so a componentType of `toString` or
 * `constructor` is an unknown width rather than an inherited property.
 */
const BATCH_ID_COMPONENT_BYTES = new Map<string, number>([
  ['UNSIGNED_BYTE', 1],
  ['UNSIGNED_SHORT', 2],
  ['UNSIGNED_INT', 4],
]);
/** The width a BATCH_ID accessor carries when it names no componentType. */
const DEFAULT_BATCH_ID_COMPONENT_TYPE = 'UNSIGNED_SHORT';
/** The tile extension that replaces the feature-table binary with a codec stream. */
export const DRACO_EXTENSION = '3DTILES_draco_point_compression';
/** The feature-table semantics the extension may compress. */
const DRACO_SEMANTICS: readonly PntsDracoSemantic[] = ['POSITION', 'RGBA', 'RGB', 'NORMAL', 'BATCH_ID'];

export interface PntsTile {
  readonly version: number;
  readonly pointsLength: number;
  /** Center to add to the tile-local positions, or null. */
  readonly rtcCenter: readonly [number, number, number] | null;
  /**
   * QUANTIZED_VOLUME_OFFSET of a POSITION_QUANTIZED tile, or null for a tile
   * that stores float POSITION. Kept out of `positions` so a volume far from
   * the origin is not rounded to Float32 spacing: a caller adds it in float64,
   * together with `rtcCenter`, before placing the tile.
   */
  readonly quantizedVolumeOffset: readonly [number, number, number] | null;
  /**
   * Tile-local xyz, length `pointsLength * 3`. For a POSITION_QUANTIZED tile
   * these are relative to `quantizedVolumeOffset`.
   */
  readonly positions: Float32Array;
  /**
   * Interleaved sRGB rgb bytes, length `pointsLength * 3`, or null when the
   * tile carries no colour at all.
   */
  readonly colors: Uint8Array | null;
  /**
   * Interleaved unit xyz normals, length `pointsLength * 3`, or null when the
   * tile carries no normals.
   */
  readonly normals: Float32Array | null;
  /**
   * One batch id per point, length `pointsLength`, or null when the tile
   * carries no BATCH_ID. Widened to uint32 whichever of the three component
   * widths the tile stored, which is lossless in all three and spares a caller
   * from branching on a width the file has already been checked against.
   */
  readonly batchIds: Uint32Array | null;
  /** The tile's batch table, or null when it carries no batch-table JSON. */
  readonly batchTable: PntsBatchTable | null;
  /**
   * Set only on a Draco tile whose positions were quantised: the distance
   * between adjacent quantised positions, in tile-local units. A decoding
   * fact, stated with the cloud; no accuracy figure reads it.
   */
  readonly dracoPositionStep?: number;
}

/**
 * A batch table as the tile wrote it. Retained rather than decoded: the ids in
 * `PntsTile.batchIds` index its properties, so discarding it would leave those
 * ids pointing at nothing and make this decoder's support for batch ids a
 * support for the numbers alone.
 */
export interface PntsBatchTable {
  /** The batch-table JSON object, uninterpreted. */
  readonly json: Readonly<Record<string, unknown>>;
  /**
   * A copy of the batch-table binary section, empty when the tile has none.
   * Copied rather than viewed: a view would hold the whole tile buffer alive
   * for as long as any caller kept the properties.
   */
  readonly binary: Uint8Array;
  /**
   * Names of the properties whose values are in the tile's Draco stream. The
   * values are not decoded, and `binary` does not hold them.
   */
  readonly dracoProperties: readonly string[];
}

type JsonObject = Record<string, unknown>;

/** Decode one JSON section: UTF-8 text holding a single object. */
function decodeJsonSection(
  buffer: ArrayBuffer,
  start: number,
  length: number,
  label: string,
): JsonObject {
  let text: string;
  try {
    // `fatal` so an ill-formed byte sequence is refused rather than replaced
    // with U+FFFD, which would turn a corrupt tile into a JSON syntax error
    // that names the wrong problem.
    text = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(buffer, start, length));
  } catch {
    throw new LoadError('malformed-file', `PNTS: ${label} JSON is not valid UTF-8.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new LoadError('malformed-file', `PNTS: ${label} JSON does not parse.`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new LoadError('malformed-file', `PNTS: ${label} JSON is not an object.`);
  }
  return parsed as JsonObject;
}

/**
 * Read a feature-table accessor's byteOffset. A byteOffset is an index into the
 * feature-table binary, so it is a non-negative whole number. Fractional or
 * negative values reach DataView construction and fail there, far from the tile
 * that carried them.
 */
function accessorByteOffset(descriptor: unknown, name: string): number {
  if (typeof descriptor !== 'object' || descriptor === null || Array.isArray(descriptor)) {
    throw new LoadError('malformed-file', `PNTS: ${name} is not a feature-table accessor object.`);
  }
  const byteOffset = (descriptor as { byteOffset?: unknown }).byteOffset;
  if (typeof byteOffset !== 'number' || !Number.isSafeInteger(byteOffset) || byteOffset < 0) {
    throw new LoadError('malformed-file', `PNTS: ${name}.byteOffset is not a non-negative whole number.`);
  }
  return byteOffset;
}

/** Read a 3-component vector of real numbers from the feature-table JSON. */
function vec3(value: unknown, name: string): [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new LoadError('malformed-file', `PNTS: ${name} must have 3 components.`);
  }
  // JSON writes NaN and Infinity as null, so a component is checked for being a
  // number as well as for being finite.
  if (!value.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new LoadError('malformed-file', `PNTS: ${name} has a component that is not a finite number.`);
  }
  return [value[0] as number, value[1] as number, value[2] as number];
}

/**
 * Resolve an array's absolute start in the buffer, having checked it lies
 * wholly inside the feature-table binary section.
 */
function arrayStart(
  name: string,
  byteOffset: number,
  components: number,
  bytesPerComponent: number,
  binStart: number,
  binLength: number,
): number {
  const need = components * bytesPerComponent;
  const start = binStart + byteOffset;
  const end = start + need;
  // Guard the arithmetic before it is compared. POINTS_LENGTH is a uint32 and
  // byteOffset only a safe integer, so `end` is the term that can leave the
  // exactly-representable range, and a range check on an approximation decides
  // nothing.
  if (!Number.isSafeInteger(need) || !Number.isSafeInteger(end)) {
    throw new LoadError('malformed-file', `PNTS: ${name} spans a byte range too large to address exactly.`);
  }
  if (end > binStart + binLength) {
    throw new LoadError('malformed-file', `PNTS: ${name} extends past the feature-table binary section.`);
  }
  return start;
}

/**
 * Rescale one packed colour field to the full 0-255 range. A field of `max`
 * carries a fraction of full brightness, so the widest value it can hold has to
 * arrive as 255. Shifting the field up to the top of the byte instead leaves
 * the low bits clear and caps the channel at 248 (5-bit) or 252 (6-bit), so a
 * tile that wrote white gets back an off-white it never stored, and the error
 * grows with brightness rather than staying at the quantisation step.
 */
function expandColorField(value: number, max: number): number {
  return Math.round((value * UINT8_MAX) / max);
}

/** Write one rgb triple into an interleaved colour buffer. */
function setRgb(colors: Uint8Array, point: number, r: number, g: number, b: number): void {
  const at = point * 3;
  colors[at] = r;
  colors[at + 1] = g;
  colors[at + 2] = b;
}

/**
 * Read CONSTANT_RGBA, which lives in the feature-table JSON rather than the
 * binary: four bytes that colour every point of the tile the same.
 */
function constantRgba(value: unknown): [number, number, number, number] {
  if (!Array.isArray(value) || value.length !== 4) {
    throw new LoadError('malformed-file', 'PNTS: CONSTANT_RGBA must have 4 components.');
  }
  // JSON writes NaN and Infinity as null, so a component is checked for being a
  // number as well as for being a byte.
  const isByte = (n: unknown) =>
    typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= UINT8_MAX;
  if (!value.every(isByte)) {
    throw new LoadError('malformed-file', 'PNTS: CONSTANT_RGBA has a component that is not a whole number in 0-255.');
  }
  return [value[0] as number, value[1] as number, value[2] as number, value[3] as number];
}

/**
 * Decode whichever colour encoding the tile carries, as sRGB rgb bytes.
 *
 * The format ranks the encodings — RGBA, then RGB, then RGB565, then
 * CONSTANT_RGBA — and a tile may legally carry more than one. The ranking is
 * resolved before anything is read, so a tile with both RGBA and RGB565 is
 * coloured from RGBA whatever the RGB565 array holds. A defect in the chosen
 * encoding is refused: falling through to the next-ranked one would answer a
 * corrupt tile with colours that are not the ones it asked for.
 *
 * The alpha byte of RGBA and CONSTANT_RGBA is validated and then dropped. The
 * viewer's colour buffer is three channels wide, so there is nowhere to carry
 * it; a caller that needs opacity needs a wider buffer first.
 */
function decodeColors(
  ft: JsonObject,
  view: DataView,
  pointsLength: number,
  binStart: number,
  binLength: number,
): Uint8Array | null {
  if (ft.RGBA !== undefined) {
    const byteOffset = accessorByteOffset(ft.RGBA, 'RGBA');
    const start = arrayStart('RGBA', byteOffset, pointsLength * 4, 1, binStart, binLength);
    const colors = new Uint8Array(pointsLength * 3);
    for (let i = 0; i < pointsLength; i++) {
      const at = start + i * 4;
      setRgb(colors, i, view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2));
    }
    return colors;
  }

  if (ft.RGB !== undefined) {
    const byteOffset = accessorByteOffset(ft.RGB, 'RGB');
    const start = arrayStart('RGB', byteOffset, pointsLength * 3, 1, binStart, binLength);
    const colors = new Uint8Array(pointsLength * 3);
    for (let i = 0; i < pointsLength; i++) {
      const at = start + i * 3;
      setRgb(colors, i, view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2));
    }
    return colors;
  }

  if (ft.RGB565 !== undefined) {
    const byteOffset = accessorByteOffset(ft.RGB565, 'RGB565');
    const start = arrayStart('RGB565', byteOffset, pointsLength, 2, binStart, binLength);
    const colors = new Uint8Array(pointsLength * 3);
    for (let i = 0; i < pointsLength; i++) {
      // Read through the DataView rather than a Uint16Array view: byteOffset
      // need not be 2-aligned within the buffer, and the word is little-endian
      // whatever the host is. Red occupies the top 5 bits, green the middle 6,
      // blue the bottom 5.
      const packed = view.getUint16(start + i * 2, true);
      setRgb(
        colors,
        i,
        expandColorField((packed >> 11) & 0x1f, RGB565_5BIT_MAX),
        expandColorField((packed >> 5) & 0x3f, RGB565_6BIT_MAX),
        expandColorField(packed & 0x1f, RGB565_5BIT_MAX),
      );
    }
    return colors;
  }

  if (ft.CONSTANT_RGBA !== undefined) {
    const [r, g, b] = constantRgba(ft.CONSTANT_RGBA);
    const colors = new Uint8Array(pointsLength * 3);
    for (let i = 0; i < pointsLength; i++) setRgb(colors, i, r, g, b);
    return colors;
  }

  return null;
}

/** The sign of a component, counting zero as positive, as oct encoding does. */
function signNotZero(value: number): number {
  return value < 0 ? -1 : 1;
}

/**
 * Decode one oct16p pair into a unit normal.
 *
 * Oct encoding projects the unit sphere onto the octahedron |x| + |y| + |z| = 1
 * and stores the two coordinates of that projection, folding the lower
 * hemisphere outwards into the corners of the square. Decoding undoes the fold
 * and then normalises: the point recovered on the octahedron is a direction but
 * not a unit vector, and the two bytes rarely name a point that was on the
 * sphere to begin with, so an unnormalised result is a normal whose length
 * varies with direction by up to a factor of the square root of 3.
 */
function octDecodeInto(u: number, v: number, out: Float32Array, at: number): void {
  const px = (u / OCT16P_MAX) * 2 - 1;
  const py = (v / OCT16P_MAX) * 2 - 1;
  const z = 1 - Math.abs(px) - Math.abs(py);
  // The fold reads both original magnitudes, so neither is overwritten first.
  const x = z < 0 ? (1 - Math.abs(py)) * signNotZero(px) : px;
  const y = z < 0 ? (1 - Math.abs(px)) * signNotZero(py) : py;
  // On the octahedron |x| + |y| + |z| = 1, so no decoded triple is the zero
  // vector and the division below always has a positive divisor.
  const length = Math.sqrt(x * x + y * y + z * z);
  out[at] = x / length;
  out[at + 1] = y / length;
  out[at + 2] = z / length;
}

/**
 * Decode whichever normal encoding the tile carries.
 *
 * NORMAL outranks NORMAL_OCT16P: the float32 array is the tile's own directions
 * at full precision, and the oct-encoded one is a lossy alternative to it, so a
 * tile carrying both is decoded from the exact array. A float32 NORMAL is
 * copied as written rather than re-normalised — the file's own lengths are the
 * data, and this decoder does not silently rewrite them.
 */
function decodeNormals(
  ft: JsonObject,
  view: DataView,
  pointsLength: number,
  binStart: number,
  binLength: number,
): Float32Array | null {
  if (ft.NORMAL !== undefined) {
    const byteOffset = accessorByteOffset(ft.NORMAL, 'NORMAL');
    const components = pointsLength * 3;
    const start = arrayStart('NORMAL', byteOffset, components, 4, binStart, binLength);
    // Copied rather than viewed, for the alignment reason POSITION is copied.
    const normals = new Float32Array(components);
    for (let i = 0; i < components; i++) normals[i] = view.getFloat32(start + i * 4, true);
    return normals;
  }

  if (ft.NORMAL_OCT16P !== undefined) {
    const byteOffset = accessorByteOffset(ft.NORMAL_OCT16P, 'NORMAL_OCT16P');
    const start = arrayStart('NORMAL_OCT16P', byteOffset, pointsLength * 2, 1, binStart, binLength);
    const normals = new Float32Array(pointsLength * 3);
    for (let i = 0; i < pointsLength; i++) {
      const at = start + i * 2;
      octDecodeInto(view.getUint8(at), view.getUint8(at + 1), normals, i * 3);
    }
    return normals;
  }

  return null;
}

/** The extension object a JSON section declares, or undefined when it declares none. */
function dracoExtensionOf(section: JsonObject): unknown {
  const extensions = section.extensions;
  if (typeof extensions !== 'object' || extensions === null || Array.isArray(extensions)) return undefined;
  return (extensions as JsonObject)[DRACO_EXTENSION];
}

/** Where a tile's Draco stream sits and which attribute id holds each semantic. */
interface DracoPlan {
  /** Absolute start of the stream in the tile buffer. */
  readonly start: number;
  readonly byteLength: number;
  readonly ids: Partial<Record<PntsDracoSemantic, number>>;
}

/** Check that a Draco attribute id the JSON gives is a uint32. */
function dracoIdOf(id: unknown, name: string): number {
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || id > UINT32_MAX) {
    throw new LoadError('malformed-file', `PNTS: ${DRACO_EXTENSION} id for ${name} is not a uint32.`);
  }
  return id;
}

/** The extension's name-to-id map, checked to be an object. */
function dracoPropertiesOf(ext: unknown): JsonObject {
  if (typeof ext !== 'object' || ext === null || Array.isArray(ext)) {
    throw new LoadError('malformed-file', `PNTS: ${DRACO_EXTENSION} is not an object.`);
  }
  const { properties } = ext as { properties?: unknown };
  if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) {
    throw new LoadError('malformed-file', `PNTS: ${DRACO_EXTENSION}.properties is not an object.`);
  }
  return properties as JsonObject;
}

/**
 * Read the feature table's Draco extension, or null when it has none.
 *
 * The extension moves the semantics it names into a compressed stream, so the
 * feature-table accessors for those semantics do not describe the binary.
 * Its properties, byte range and ids are checked here, from the JSON alone,
 * before any binary byte is read.
 */
function readDracoPlan(ft: JsonObject, binStart: number, binLength: number): DracoPlan | null {
  const ext = dracoExtensionOf(ft);
  if (ext === undefined) return null;
  const properties = dracoPropertiesOf(ext);
  const { byteOffset, byteLength } = ext as { byteOffset?: unknown; byteLength?: unknown };
  const ids: Partial<Record<PntsDracoSemantic, number>> = {};
  const seen = new Set<number>();
  for (const [name, declared] of Object.entries(properties)) {
    const semantic = DRACO_SEMANTICS.find((s) => s === name);
    if (semantic === undefined) {
      throw new LoadError('malformed-file', `PNTS: ${DRACO_EXTENSION} names ${name}, which it cannot compress.`);
    }
    const id = dracoIdOf(declared, name);
    // Two semantics read from one attribute would hand one array two meanings.
    if (seen.has(id)) {
      throw new LoadError('malformed-file', `PNTS: ${DRACO_EXTENSION} names attribute ${id} twice.`);
    }
    seen.add(id);
    ids[semantic] = id;
  }
  if (seen.size === 0) {
    throw new LoadError('malformed-file', `PNTS: ${DRACO_EXTENSION} names no attributes.`);
  }
  if (typeof byteOffset !== 'number' || !Number.isSafeInteger(byteOffset) || byteOffset < 0) {
    throw new LoadError('malformed-file', `PNTS: ${DRACO_EXTENSION}.byteOffset is not a non-negative whole number.`);
  }
  if (typeof byteLength !== 'number' || !Number.isSafeInteger(byteLength) || byteLength <= 0) {
    throw new LoadError('malformed-file', `PNTS: ${DRACO_EXTENSION}.byteLength is not a positive whole number.`);
  }
  // An uncompressed RGBA outranks RGB, so a Draco RGB beside it has no rank
  // that holds across both sources. The tile is refused rather than one
  // colour picked.
  if (ids.RGB !== undefined && ids.RGBA === undefined && ft.RGBA !== undefined) {
    throw new LoadError('malformed-file', `PNTS: colour is declared as RGB in the ${DRACO_EXTENSION} stream and as uncompressed RGBA.`);
  }
  const start = arrayStart(DRACO_EXTENSION, byteOffset, byteLength, 1, binStart, binLength);
  return { start, byteLength, ids };
}

/**
 * The attribute id of each batch-table property the Draco stream holds, empty
 * when the batch table does not declare the extension. The stream is the
 * feature table's, so a batch table that puts properties in one a tile does
 * not have is refused, as is an id another property or semantic already has.
 */
function readBatchTableDraco(batchTable: JsonObject, draco: DracoPlan | null): Map<string, number> {
  const out = new Map<string, number>();
  const ext = dracoExtensionOf(batchTable);
  if (ext === undefined) return out;
  const properties = dracoPropertiesOf(ext);
  const declaredProperties = Object.entries(properties);
  if (declaredProperties.length === 0) return out;
  if (draco === null) {
    throw new LoadError('malformed-file', `PNTS: the batch table's ${DRACO_EXTENSION} names properties, but the tile has no Draco stream.`);
  }
  const seen = new Set<number>(Object.values(draco.ids));
  for (const [name, declared] of declaredProperties) {
    const id = dracoIdOf(declared, name);
    if (seen.has(id)) throw new LoadError('malformed-file', `PNTS: ${DRACO_EXTENSION} names attribute ${id} twice.`);
    seen.add(id);
    out.set(name, id);
  }
  return out;
}

/** Whether the Draco stream supplies the channel a feature-table semantic belongs to. */
function dracoCovers(plan: DracoPlan, semantic: string): boolean {
  const { ids } = plan;
  switch (semantic) {
    case 'POSITION':
    case 'POSITION_QUANTIZED':
      return ids.POSITION !== undefined;
    case 'RGBA':
    case 'RGB':
    case 'RGB565':
      return ids.RGBA !== undefined || ids.RGB !== undefined;
    case 'NORMAL':
    case 'NORMAL_OCT16P':
      return ids.NORMAL !== undefined;
    default:
      return ids.BATCH_ID !== undefined;
  }
}

/**
 * The uncompressed binary semantics of each channel, highest ranked first, and
 * the bytes one point costs in each. Only the first one present is read.
 */
const UNCOMPRESSED_CHANNELS: ReadonlyArray<ReadonlyArray<readonly [string, number]>> = [
  [['POSITION', 12], ['POSITION_QUANTIZED', 6]],
  [['RGBA', 4], ['RGB', 3], ['RGB565', 2]],
  [['NORMAL', 12], ['NORMAL_OCT16P', 2]],
];

/**
 * Refuse an uncompressed accessor, on a Draco tile, whose bytes fall inside
 * the compressed stream. Such an array would read codec state as positions,
 * colours or normals, and every range check would still pass. Only the
 * accessors the decode goes on to read are checked.
 */
function refuseReadsInsideDraco(
  ft: JsonObject, plan: DracoPlan, pointsLength: number, binStart: number, keepBatchMetadata: boolean,
): void {
  const read: [string, number][] = [];
  for (const channel of UNCOMPRESSED_CHANNELS) {
    const first = channel.find(([semantic]) => ft[semantic] !== undefined);
    if (first !== undefined) read.push([first[0], first[1]]);
  }
  if (keepBatchMetadata && ft.BATCH_ID !== undefined) {
    const declared = (ft.BATCH_ID as { componentType?: unknown } | null)?.componentType ?? DEFAULT_BATCH_ID_COMPONENT_TYPE;
    const bytes = typeof declared === 'string' ? BATCH_ID_COMPONENT_BYTES.get(declared) : undefined;
    // An unknown width is refused by the BATCH_ID decode itself.
    if (bytes !== undefined) read.push(['BATCH_ID', bytes]);
  }
  const dracoEnd = plan.start + plan.byteLength;
  for (const [semantic, bytes] of read) {
    if (dracoCovers(plan, semantic)) continue;
    const start = binStart + accessorByteOffset(ft[semantic], semantic);
    const end = start + pointsLength * bytes;
    if (start < dracoEnd && end > plan.start) {
      throw new LoadError('malformed-file', `PNTS: ${semantic} overlaps the ${DRACO_EXTENSION} stream.`);
    }
  }
}

/** Read BATCH_LENGTH, which every BATCH_ID is checked against. */
function batchLengthOf(ft: JsonObject): number {
  const batchLength = ft.BATCH_LENGTH;
  if (
    typeof batchLength !== 'number' ||
    !Number.isInteger(batchLength) ||
    batchLength <= 0 ||
    batchLength > UINT32_MAX
  ) {
    throw new LoadError('malformed-file', 'PNTS: BATCH_ID requires a BATCH_LENGTH that is a positive uint32.');
  }
  return batchLength;
}

/** Refuse a batch id that names a batch the table does not have. */
function checkBatchId(id: number, point: number, batchLength: number): void {
  if (id >= batchLength) {
    throw new LoadError('malformed-file',
      `PNTS: BATCH_ID ${id} at point ${point} is not below BATCH_LENGTH ${batchLength}.`,
    );
  }
}

/**
 * Decode BATCH_ID, one id per point, against the batch count BATCH_LENGTH.
 *
 * The three legal component widths are read at their own widths, and the
 * default when the accessor names none is UNSIGNED_SHORT — reading a
 * short-width array as bytes would halve the stride and give every point an id
 * belonging to another point, silently and within range.
 *
 * An id at or above BATCH_LENGTH names a batch the table does not have. That is
 * refused rather than clamped: clamping folds two batches into one and reports
 * properties of the wrong feature, which is a worse answer than no answer.
 */
function decodeBatchIds(
  ft: JsonObject,
  view: DataView,
  pointsLength: number,
  binStart: number,
  binLength: number,
): Uint32Array | null {
  if (ft.BATCH_ID === undefined) return null;
  const byteOffset = accessorByteOffset(ft.BATCH_ID, 'BATCH_ID');
  const declared = (ft.BATCH_ID as { componentType?: unknown }).componentType;
  const componentType = declared === undefined ? DEFAULT_BATCH_ID_COMPONENT_TYPE : declared;
  const bytesPerComponent =
    typeof componentType === 'string' ? BATCH_ID_COMPONENT_BYTES.get(componentType) : undefined;
  if (bytesPerComponent === undefined) {
    throw new LoadError('malformed-file', 
      'PNTS: BATCH_ID.componentType must be UNSIGNED_BYTE, UNSIGNED_SHORT, or UNSIGNED_INT.',
    );
  }

  // Checked before the array is read: an id can only be range-checked against a
  // batch count, and a tile with ids and no count has no count to check them
  // against.
  const batchLength = batchLengthOf(ft);

  const start = arrayStart('BATCH_ID', byteOffset, pointsLength, bytesPerComponent, binStart, binLength);
  const batchIds = new Uint32Array(pointsLength);
  for (let i = 0; i < pointsLength; i++) {
    const at = start + i * bytesPerComponent;
    let id: number;
    if (bytesPerComponent === 1) id = view.getUint8(at);
    else if (bytesPerComponent === 2) id = view.getUint16(at, true);
    else id = view.getUint32(at, true);
    checkBatchId(id, i, batchLength);
    batchIds[i] = id;
  }
  return batchIds;
}

/**
 * The most points this viewer will decode from one PNTS tile.
 *
 * The 3D Tiles sibling of COPC's `MAX_NODE_POINTS`: every other streaming path
 * refuses a node above a magnitude it will not hold, and this one did not. It
 * also restores the ceiling the superseded merged read applied to a whole
 * tileset (`MAX_TILESET_POINTS`), which the streaming replacement dropped.
 *
 * Distinct from `validateDeclaredPointCount`, which asks whether the bytes
 * present could back the declared count. For PNTS `arrayStart` already settles
 * that, and a count backed by real bytes can still be one the device cannot
 * hold. Eight million points is roughly 300 MB across the position copies and
 * the channels {@link PntsTile} expands into.
 */
export const MAX_PNTS_TILE_POINTS = 8_000_000;

/**
 * The most decoded bytes this viewer will allocate for one PNTS tile.
 *
 * The count ceiling alone cannot bound memory, because a tile's cost depends on
 * the channels it carries as well as how many points it holds. This viewer
 * expands a point into a Float32 position (12 bytes) and, when present, an sRGB
 * colour (3), a Float32 normal (12) and a uint32 batch id (4): up to 31 bytes a
 * point, so a legal 8,000,000-point tile at full width is about 248 MB. This
 * budget sits below that, so a channel-heavy tile the device cannot hold is
 * refused on its true decoded size even when its point count is legal.
 *
 * The scheduler admits a tileset node on a throughput estimate before the body
 * is fetched, not on this figure. This is the memory bound, checked here where
 * the real `POINTS_LENGTH` and channel set are known and before the first array
 * is allocated. 192 MiB is a conservative per-tile decode budget.
 */
export const MAX_PNTS_DECODED_BYTES = 192 * 1024 * 1024;

/**
 * The mobile decoded-byte ceiling for one PNTS tile.
 *
 * {@link MAX_PNTS_DECODED_BYTES} is the desktop budget. On a phone the same
 * 192 MiB is a single tile the device has no headroom for: the concurrency cap
 * stops two concurrent decodes but does not make ONE legal tile safe, and the
 * scheduler admits a node on `ASSUMED_TILE_POINTS` (500k) long before the real
 * `POINTS_LENGTH` is known, so an 8M-point tile sails through admission and is
 * only sized here, at decode. A far lower mobile ceiling refuses that tile on
 * its true decoded size instead of allocating it. 96 MiB is half the desktop
 * budget and above a positions-only 8M-point tile's 91.5 MiB, so an ordinary
 * large tile still opens while a colour/normal-heavy one is refused.
 */
export const MAX_PNTS_DECODED_BYTES_MOBILE = 96 * 1024 * 1024;

/** Decoded bytes each channel costs one point, matching what the decoders below allocate. */
const POSITION_DECODED_BYTES = 12;
const COLOR_DECODED_BYTES = 3;
const NORMAL_DECODED_BYTES = 12;
const BATCH_ID_DECODED_BYTES = 4;
/**
 * Live copies of a Draco tile's decoded bytes at the decode's peak, beside the
 * decoder's own copy of every attribute, which is charged at least the
 * decoded size of each semantic the decode reads; see readPntsLayout.
 */
const DRACO_DECODE_COPIES = 3;

/**
 * The point and decoded-byte ceilings one PNTS tile is allowed on this device.
 *
 * The byte ceiling is the operative memory bound (a channel-heavy tile costs far
 * more than a positions-only one at the same count); the point ceiling is
 * derived from it so the two never disagree — floor(ceiling / cheapest per-point
 * cost), clamped to the desktop count ceiling so mobile never admits a larger
 * count than desktop. Threaded from the same phone signal the streaming budget
 * uses for concurrency, so mobile decodes are gated by a mobile-sized ceiling
 * rather than the desktop default. Pure.
 */
export function pntsDeviceDecodeLimits(isMobile: boolean): {
  maxPoints: number;
  maxDecodedBytes: number;
} {
  const maxDecodedBytes = isMobile ? MAX_PNTS_DECODED_BYTES_MOBILE : MAX_PNTS_DECODED_BYTES;
  const maxPoints = Math.min(
    MAX_PNTS_TILE_POINTS,
    Math.floor(maxDecodedBytes / POSITION_DECODED_BYTES),
  );
  return { maxPoints, maxDecodedBytes };
}

/**
 * Independent size ceilings on the tile's three variable-length metadata
 * sections, in bytes, enforced BEFORE the section is decoded or copied.
 *
 * The outer tile-body cap (128 MiB at the transport) and the sectioned-length
 * check bound the sections jointly, but jointly is not enough: a tile could
 * spend its whole body budget on a batch-table JSON string and force a
 * `JSON.parse` of a hundred megabytes, or on a batch-table binary this reader
 * then copies whole. These caps are small and independent of that outer budget,
 * so an oversized section is named and refused before the expensive step
 * touches it rather than after. Feature-table JSON holds accessor descriptors
 * and RTC/quantisation vectors and is tiny in practice; batch-table JSON and
 * binary hold per-feature properties and are the larger two.
 */
export const MAX_PNTS_FEATURE_TABLE_JSON_BYTES = 1 * 1024 * 1024;
export const MAX_PNTS_BATCH_TABLE_JSON_BYTES = 16 * 1024 * 1024;
export const MAX_PNTS_BATCH_TABLE_BINARY_BYTES = 64 * 1024 * 1024;

/** Options for {@link parsePnts}. */
export interface ParsePntsOptions {
  /**
   * Ceiling on `POINTS_LENGTH`. Defaults to {@link MAX_PNTS_TILE_POINTS}. A
   * caller on a constrained device can lower it; raising it past what the
   * device can hold moves the failure from a named refusal to an allocation
   * crash.
   */
  readonly maxPoints?: number;
  /**
   * Ceiling on the decoded size of the tile's channels in bytes. Defaults to
   * {@link MAX_PNTS_DECODED_BYTES}. Like `maxPoints`, a constrained device can
   * lower it; it bounds what the decode HOLDS rather than how many points it
   * declares, so a channel-heavy tile is refused before allocation.
   */
  readonly maxDecodedBytes?: number;
  /**
   * Whether to decode the batch-table JSON, copy the batch-table binary, and
   * materialise BATCH_ID. Defaults to `true`, the full generic-parser contract.
   *
   * The streaming decoder discards all three, so it passes `false`: the
   * batch-table binary is not copied, its JSON is not parsed, and BATCH_ID is
   * not read into a Uint32Array. `batchTable` and `batchIds` come back null, and
   * no per-tile batch-table copy is made on the path that would only throw it
   * away. A Draco batch table is not parsed either, so it is not checked, and
   * BATCH_ID is not decoded from a Draco stream; a caller that needs batch
   * metadata leaves this at the default.
   */
  readonly keepBatchMetadata?: boolean;
  /** Ceiling on the feature-table JSON section in bytes. Defaults to {@link MAX_PNTS_FEATURE_TABLE_JSON_BYTES}. */
  readonly maxFeatureTableJsonBytes?: number;
  /** Ceiling on the batch-table JSON section in bytes. Defaults to {@link MAX_PNTS_BATCH_TABLE_JSON_BYTES}. */
  readonly maxBatchTableJsonBytes?: number;
  /** Ceiling on the batch-table binary section in bytes. Defaults to {@link MAX_PNTS_BATCH_TABLE_BINARY_BYTES}. */
  readonly maxBatchTableBinaryBytes?: number;
}

/**
 * The component count and stored data types the Draco decode accepts for each
 * semantic. POSITION may be stored as integers; a quantised one is stored as
 * float32.
 */
const DRACO_SEMANTIC_LAYOUT: Readonly<Record<PntsDracoSemantic, { components: number; dataTypes: readonly number[] }>> = {
  POSITION: { components: 3, dataTypes: [DRACO_DT_FLOAT32, DRACO_DT_INT32, DRACO_DT_UINT32] },
  RGBA: { components: 4, dataTypes: [DRACO_DT_UINT8] },
  RGB: { components: 3, dataTypes: [DRACO_DT_UINT8] },
  NORMAL: { components: 3, dataTypes: [DRACO_DT_FLOAT32] },
  BATCH_ID: { components: 1, dataTypes: [DRACO_DT_UINT8, DRACO_DT_UINT16, DRACO_DT_UINT32] },
};

/**
 * Bytes the decoder holds for each component of an attribute on top of its
 * stored-type values: the int32 value it decodes an integer or quantised
 * attribute to. Every attribute is charged it, including a float32 one stored
 * without quantisation, which the decoder does not convert.
 */
const DRACO_PORTABLE_BYTES_PER_COMPONENT = 4;

/**
 * Read the Draco stream's header and attribute descriptors, before the
 * decoder is loaded, and return the bytes the decoder holds for one point of
 * every attribute in the stream: each component at its stored type plus
 * {@link DRACO_PORTABLE_BYTES_PER_COMPONENT}.
 *
 * The decoder decodes every attribute in the stream, so all of them are
 * counted. Draco batch-table properties sit in the same stream and are named
 * only by the batch table; they are counted and not read. `batchProperties`
 * holds their ids, each of which must be in the stream, and an attribute that
 * neither table names is refused. It is null for a caller that drops batch
 * metadata: the batch table is not parsed then, so an attribute the feature
 * table's extension does not name is counted and not refused. Each
 * semantic the extension names must
 * be in the stream with the component count and data type the decode accepts
 * for it, the same checks the decode applies to a decoded attribute. This
 * holds for a semantic the decode does not read (RGB beside RGBA, or BATCH_ID
 * when batch metadata is dropped), because the decoder decodes it all the
 * same.
 */
function readDracoStreamAttributes(buffer: ArrayBuffer, plan: DracoPlan, pointsLength: number, batchProperties: ReadonlyMap<string, number> | null): number {
  const header = readDracoPointCloudHeader(new Uint8Array(buffer, plan.start, plan.byteLength), pointsLength);
  const { ids } = plan;
  for (const semantic of Object.keys(DRACO_SEMANTIC_LAYOUT) as PntsDracoSemantic[]) {
    const id = ids[semantic];
    if (id === undefined) continue;
    const found = header.attributes.find((a) => a.uniqueId === id);
    if (found === undefined) {
      throw new LoadError('malformed-file', `PNTS: the Draco stream has no attribute ${id} for ${semantic}.`);
    }
    const layout = DRACO_SEMANTIC_LAYOUT[semantic];
    if (found.components !== layout.components || !layout.dataTypes.includes(found.dataType)) {
      throw new LoadError('malformed-file', `PNTS: the Draco attribute ${id} does not hold ${semantic} data.`);
    }
    if (semantic === 'POSITION' && found.attributeType !== DRACO_ATTRIBUTE_POSITION) {
      throw new LoadError('malformed-file', `PNTS: the Draco attribute ${id} is not a POSITION attribute.`);
    }
  }
  const named = new Set<number>(Object.values(ids));
  for (const [name, id] of batchProperties ?? []) {
    if (!header.attributes.some((a) => a.uniqueId === id)) {
      throw new LoadError('malformed-file', `PNTS: the Draco stream has no attribute ${id} for ${name}.`);
    }
    named.add(id);
  }
  let bytesPerPoint = 0;
  for (const attribute of header.attributes) {
    if (batchProperties !== null && !named.has(attribute.uniqueId)) {
      throw new LoadError(
        'malformed-file',
        `PNTS: the Draco stream holds attribute ${attribute.uniqueId}, which ${DRACO_EXTENSION} does not name.`,
      );
    }
    bytesPerPoint += attribute.bytesPerPoint + attribute.components * DRACO_PORTABLE_BYTES_PER_COMPONENT;
  }
  return bytesPerPoint;
}

/**
 * The decoded bytes one point costs given the channels the feature table and
 * its Draco stream carry. Mirrors {@link decodeColors}, {@link decodeNormals}
 * and {@link decodeBatchIds}: a position is always allocated, and colour,
 * normals and batch ids are each allocated only when their channel is present.
 */
function decodedBytesPerPoint(ft: JsonObject, draco: DracoPlan | null): number {
  const ids = draco?.ids ?? {};
  let bytes = POSITION_DECODED_BYTES;
  if (
    ft.RGBA !== undefined ||
    ft.RGB !== undefined ||
    ft.RGB565 !== undefined ||
    ft.CONSTANT_RGBA !== undefined ||
    ids.RGBA !== undefined ||
    ids.RGB !== undefined
  ) {
    bytes += COLOR_DECODED_BYTES;
  }
  if (ft.NORMAL !== undefined || ft.NORMAL_OCT16P !== undefined || ids.NORMAL !== undefined) {
    bytes += NORMAL_DECODED_BYTES;
  }
  if (ft.BATCH_ID !== undefined || ids.BATCH_ID !== undefined) {
    bytes += BATCH_ID_DECODED_BYTES;
  }
  return bytes;
}

/** Everything about a tile that is read before any channel is decoded. */
interface PntsLayout {
  readonly version: number;
  readonly byteLength: number;
  readonly buffer: ArrayBuffer;
  readonly view: DataView;
  readonly ft: JsonObject;
  readonly batchTable: PntsBatchTable | null;
  readonly keepBatchMetadata: boolean;
  readonly pointsLength: number;
  readonly rtcCenter: readonly [number, number, number] | null;
  readonly ftBinStart: number;
  readonly ftBinLength: number;
  /** The feature table's Draco stream, or null for an uncompressed tile. */
  readonly draco: DracoPlan | null;
}

/**
 * Read and check a tile's header, JSON sections, point count and ceilings. A
 * Draco tile is refused when `decodesDraco` is false, before its stream is
 * read.
 */
function readPntsLayout(buffer: ArrayBuffer, options: ParsePntsOptions, decodesDraco: boolean): PntsLayout {
  if (buffer.byteLength < HEADER_BYTES) {
    throw new LoadError('malformed-file', 'PNTS: buffer shorter than the 28-byte header.');
  }
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== MAGIC) {
    throw new LoadError('malformed-file', 'PNTS: bad magic. Not a pnts tile.');
  }
  const version = view.getUint32(4, true);
  if (version !== SUPPORTED_VERSION) {
    throw new LoadError('malformed-file', `PNTS: version ${version} is not supported, only ${SUPPORTED_VERSION}.`);
  }
  const byteLength = view.getUint32(8, true);
  if (byteLength < HEADER_BYTES) {
    throw new LoadError('malformed-file', 'PNTS: declared byteLength is shorter than the header.');
  }
  if (byteLength > buffer.byteLength) {
    throw new LoadError('malformed-file', 'PNTS: declared byteLength exceeds the buffer.');
  }

  const ftJsonLength = view.getUint32(12, true);
  const ftBinLength = view.getUint32(16, true);
  const btJsonLength = view.getUint32(20, true);
  const btBinLength = view.getUint32(24, true);
  // Four uint32 lengths plus the header sum to at most about 1.7e10, exact in a
  // double, so this total cannot be rounded into agreement.
  const sectioned = HEADER_BYTES + ftJsonLength + ftBinLength + btJsonLength + btBinLength;
  if (sectioned > byteLength) {
    throw new LoadError('malformed-file', 'PNTS: section lengths overrun the declared byteLength.');
  }
  if (sectioned < byteLength) {
    throw new LoadError('malformed-file', 'PNTS: declared byteLength leaves bytes past the last section.');
  }
  // The sections now sum exactly to a declared length that fits the buffer, so
  // every section start and end is in range by construction, and any byte past
  // the declared length belongs to whatever followed this tile.
  const ftJsonStart = HEADER_BYTES;
  const ftBinStart = ftJsonStart + ftJsonLength;
  const btJsonStart = ftBinStart + ftBinLength;

  const btBinStart = btJsonStart + btJsonLength;

  const keepBatchMetadata = options.keepBatchMetadata ?? true;

  // Section-size ceilings, enforced before the JSON is parsed or the binary is
  // copied, so an oversized section is refused before the expensive step rather
  // than after it has already run.
  const maxFtJsonBytes = options.maxFeatureTableJsonBytes ?? MAX_PNTS_FEATURE_TABLE_JSON_BYTES;
  if (ftJsonLength > maxFtJsonBytes) {
    throw new LoadError('malformed-file', 
      `PNTS: feature-table JSON is ${ftJsonLength} bytes, past the ${maxFtJsonBytes} byte ceiling.`,
    );
  }

  const ft = decodeJsonSection(buffer, ftJsonStart, ftJsonLength, 'feature table');

  // Kept, not just checked: BATCH_ID indexes these properties, so the ids and
  // the table they index have to leave this function together. The streaming
  // decoder discards both, so it disables this whole block: no JSON.parse of the
  // batch-table section, no copy of its binary.
  let batchTable: Omit<PntsBatchTable, 'dracoProperties'> | null = null;
  if (keepBatchMetadata && btJsonLength > 0) {
    const maxBtJsonBytes = options.maxBatchTableJsonBytes ?? MAX_PNTS_BATCH_TABLE_JSON_BYTES;
    if (btJsonLength > maxBtJsonBytes) {
      throw new LoadError('malformed-file', 
        `PNTS: batch-table JSON is ${btJsonLength} bytes, past the ${maxBtJsonBytes} byte ceiling.`,
      );
    }
    const maxBtBinBytes = options.maxBatchTableBinaryBytes ?? MAX_PNTS_BATCH_TABLE_BINARY_BYTES;
    if (btBinLength > maxBtBinBytes) {
      throw new LoadError('malformed-file', 
        `PNTS: batch-table binary is ${btBinLength} bytes, past the ${maxBtBinBytes} byte ceiling.`,
      );
    }
    batchTable = {
      json: decodeJsonSection(buffer, btJsonStart, btJsonLength, 'batch table'),
      binary: new Uint8Array(buffer, btBinStart, btBinLength).slice(),
    };
  }

  // Before POINTS_LENGTH, before any accessor, before any binary read: on a
  // Draco tile the accessors of the compressed semantics do not describe the
  // bytes they appear to.
  const draco = readDracoPlan(ft, ftBinStart, ftBinLength);
  // Without a batch table to name them, no attribute is a batch-table property.
  const batchProperties = batchTable === null ? new Map<string, number>() : readBatchTableDraco(batchTable.json, draco);
  if (draco !== null && !decodesDraco) {
    throw new LoadError('unsupported-format', 'PNTS: a Draco-compressed tile decodes through decodePnts, not parsePnts.');
  }

  const pointsLength = ft.POINTS_LENGTH;
  if (
    typeof pointsLength !== 'number' ||
    !Number.isInteger(pointsLength) ||
    pointsLength <= 0 ||
    pointsLength > UINT32_MAX
  ) {
    throw new LoadError('malformed-file', 'PNTS: POINTS_LENGTH is not a positive uint32.');
  }

  // The magnitude ceiling, before the first allocation. The checks above bound
  // where an accessor may READ; this one bounds what the decode will HOLD, and
  // they are not the same limit. A tile body is capped at 128 MiB, but
  // POSITION_QUANTIZED costs six bytes a point, so that cap admits roughly 22.4
  // million of them, and each becomes a Float32 position plus the intensity,
  // classification, return and GPS channels the generic chunk contract carries.
  // The scheduler admits a tileset node on a throughput ESTIMATE before the
  // fetch, not on this figure, so this refusal is a real gate and not a
  // formality: it is where a genuinely huge node is stopped regardless of what
  // the scheduler guessed. Refusing names the tile; truncating would render a
  // silently partial one.
  const maxPoints = options.maxPoints ?? MAX_PNTS_TILE_POINTS;
  if (pointsLength > maxPoints) {
    throw new LoadError('malformed-file', 
      `PNTS: POINTS_LENGTH ${pointsLength} exceeds the ${maxPoints} point ceiling this ` +
        `viewer decodes in one tile.`,
    );
  }

  // The decoded-size ceiling, also before the first allocation. The count
  // ceiling above cannot bound memory on its own: a colour, a normal and a
  // batch id triple what a position-only point costs, so a legal-count tile at
  // full channel width can still exceed what the device holds. `POINTS_LENGTH`
  // is a uint32 and the per-point cost is a small constant, so the product is
  // exact in a double and cannot round into agreement.
  //
  // Charged as a TOTAL peak, not decoded bytes alone: the raw tile body stays
  // resident (the DataView reads positions and channels straight out of it)
  // while the decoded arrays fill alongside it, so both coexist. A position-only
  // tile costs the SAME again decoded as it does on the wire, so an 8M-point
  // one is ~91.5 MiB body + ~91.5 MiB decoded = ~183 MiB peak while its decoded
  // half alone (91.5 MiB) sits under the mobile ceiling and would slip through a
  // decoded-only check. Bound body + decoded against the budget.
  //
  // A Draco tile is charged its stream again, every attribute in the stream at
  // its stored size plus an int32 value a component, and its decoded bytes
  // DRACO_DECODE_COPIES times. The stream is copied into the decoder's heap.
  // The decoder decodes every attribute the stream declares, not only the ones
  // the decode reads, so the attributes are read from the stream's descriptors
  // here, before the decoder is loaded. For every semantic the decode reads,
  // the decoder's charge is at least its decoded size. Other working memory
  // of the decoder, such as its entropy-decoding tables and the rounding of
  // its heap growth, is not charged. While one attribute is copied out, the
  // decoder still holds every attribute, the copy-out buffer in its heap and
  // the JavaScript copy of that buffer are both live, and the attributes
  // already copied out sit alongside. The decoder's heap keeps its largest
  // size while the thread that runs it lives (a tileset's Draco worker closes
  // with the tileset), so this charge covers one tile's decode, not what is
  // held after it.
  const maxDecodedBytes = options.maxDecodedBytes ?? MAX_PNTS_DECODED_BYTES;
  const dracoAttributeBytes =
    draco === null ? 0 : pointsLength * readDracoStreamAttributes(buffer, draco, pointsLength, keepBatchMetadata ? batchProperties : null);
  const decodedBytes = pointsLength * decodedBytesPerPoint(ft, draco) * (draco === null ? 1 : DRACO_DECODE_COPIES);
  const peakBytes = byteLength + (draco === null ? 0 : draco.byteLength + dracoAttributeBytes) + decodedBytes;
  if (peakBytes > maxDecodedBytes) {
    const dracoParts = draco === null
      ? ''
      : ` + ${draco.byteLength}-byte Draco stream copy + ${dracoAttributeBytes} bytes of Draco attributes`;
    throw new LoadError('malformed-file', 
      `PNTS: POINTS_LENGTH ${pointsLength} peaks at ${peakBytes} bytes ` +
        `(${byteLength}-byte tile body${dracoParts} + ${decodedBytes} decoded bytes), past the ` +
        `${maxDecodedBytes} decoded byte ceiling this viewer holds in one tile.`,
    );
  }

  if (draco !== null) refuseReadsInsideDraco(ft, draco, pointsLength, ftBinStart, keepBatchMetadata);

  // RTC_CENTER is optional, but a present one cannot be dropped when it is
  // malformed. POSITION holds tile-local coordinates, so a tile that keeps its
  // positions and loses its center renders at the local origin, which for a
  // georeferenced tile is a silent relocation rather than a missing offset.
  const rtcCenter = ft.RTC_CENTER === undefined ? null : vec3(ft.RTC_CENTER, 'RTC_CENTER');

  return {
    version,
    byteLength,
    buffer,
    view,
    ft,
    batchTable: batchTable && { ...batchTable, dracoProperties: [...batchProperties.keys()] },
    keepBatchMetadata,
    pointsLength,
    rtcCenter,
    ftBinStart,
    ftBinLength,
    draco,
  };
}

/**
 * Decode the channels of a checked tile. On a Draco tile `fromDraco` holds what
 * the stream supplied, and each semantic the extension names is taken from it
 * rather than from the feature-table binary.
 */
function finishPnts(layout: PntsLayout, fromDraco: PntsDracoAttributes | null): PntsTile {
  const { version, pointsLength, rtcCenter, batchTable, keepBatchMetadata, ft, view } = layout;
  const ftBinStart = layout.ftBinStart;
  const ftBinLength = layout.ftBinLength;
  const plan = layout.draco;
  const covers = (semantic: string) => plan !== null && fromDraco !== null && dracoCovers(plan, semantic);

  const components = pointsLength * 3;

  // Colour, normals and batch ids are resolved before the positions branch, so
  // a tile whose colour or batch-id array overruns its section is refused
  // whichever position encoding it happens to carry.
  const colors = covers('RGB')
    ? fromDraco!.colors
    : decodeColors(ft, view, pointsLength, ftBinStart, ftBinLength);
  const normals = covers('NORMAL')
    ? fromDraco!.normals
    : decodeNormals(ft, view, pointsLength, ftBinStart, ftBinLength);
  // BATCH_ID indexes the batch table. When the caller keeps no batch metadata it
  // has nothing to index, so the ids are not read into a Uint32Array.
  let batchIds: Uint32Array | null = null;
  if (keepBatchMetadata && covers('BATCH_ID')) {
    batchIds = fromDraco!.batchIds;
    if (batchIds !== null) {
      const batchLength = batchLengthOf(ft);
      for (let i = 0; i < batchIds.length; i++) checkBatchId(batchIds[i], i, batchLength);
    }
  } else if (keepBatchMetadata) {
    batchIds = decodeBatchIds(ft, view, pointsLength, ftBinStart, ftBinLength);
  }

  const { positions: dracoPositions = null, positionStep: step = null } = fromDraco ?? {};
  if (covers('POSITION') && dracoPositions !== null) {
    return {
      version,
      pointsLength,
      rtcCenter,
      quantizedVolumeOffset: null,
      positions: dracoPositions,
      colors,
      normals,
      batchIds,
      batchTable,
      ...(step !== null ? { dracoPositionStep: step } : {}),
    };
  }

  // A tile carrying both encodings is decoded from POSITION: the format gives
  // the uncompressed array precedence over the quantised one.
  if (ft.POSITION !== undefined) {
    const byteOffset = accessorByteOffset(ft.POSITION, 'POSITION');
    const start = arrayStart('POSITION', byteOffset, components, 4, ftBinStart, ftBinLength);
    // Copy rather than view: POSITION.byteOffset need not be 4-aligned within
    // the buffer, and a Float32Array view requires alignment. Allocating after
    // the range check keeps a tile that declares four billion points from
    // reserving the memory before it is refused.
    const positions = new Float32Array(components);
    for (let i = 0; i < components; i++) positions[i] = view.getFloat32(start + i * 4, true);
    return {
      version,
      pointsLength,
      rtcCenter,
      quantizedVolumeOffset: null,
      positions,
      colors,
      normals,
      batchIds,
      batchTable,
    };
  }

  if (ft.POSITION_QUANTIZED !== undefined) {
    const byteOffset = accessorByteOffset(ft.POSITION_QUANTIZED, 'POSITION_QUANTIZED');
    // The volume is what makes the uint16 codes mean anything. Without it the
    // codes are not coordinates at all, so neither member is defaultable.
    if (ft.QUANTIZED_VOLUME_OFFSET === undefined) {
      throw new LoadError('malformed-file', 'PNTS: POSITION_QUANTIZED requires QUANTIZED_VOLUME_OFFSET.');
    }
    if (ft.QUANTIZED_VOLUME_SCALE === undefined) {
      throw new LoadError('malformed-file', 'PNTS: POSITION_QUANTIZED requires QUANTIZED_VOLUME_SCALE.');
    }
    const volumeOffset = vec3(ft.QUANTIZED_VOLUME_OFFSET, 'QUANTIZED_VOLUME_OFFSET');
    const volumeScale = vec3(ft.QUANTIZED_VOLUME_SCALE, 'QUANTIZED_VOLUME_SCALE');
    const start = arrayStart(
      'POSITION_QUANTIZED',
      byteOffset,
      components,
      2,
      ftBinStart,
      ftBinLength,
    );
    const positions = new Float32Array(components);
    for (let i = 0; i < components; i++) {
      const axis = i % 3;
      const code = view.getUint16(start + i * 2, true);
      // Only the in-volume part is stored. QUANTIZED_VOLUME_OFFSET is returned
      // separately and added in float64 by the caller: a volume can sit far
      // from the origin (4.7e6 m has a 0.5 m Float32 spacing), and adding it
      // here would round every point to that spacing instead of the
      // quantisation step the format carries.
      positions[i] = (code * volumeScale[axis]) / QUANTIZED_FULL_SCALE;
    }
    return {
      version,
      pointsLength,
      rtcCenter,
      quantizedVolumeOffset: volumeOffset,
      positions,
      colors,
      normals,
      batchIds,
      batchTable,
    };
  }

  throw new LoadError('malformed-file', 'PNTS: feature table has neither POSITION nor POSITION_QUANTIZED.');
}

/**
 * Decode an uncompressed PNTS tile's header, feature table, positions, and
 * per-point attributes. A Draco tile is refused: its stream decodes through
 * {@link decodePnts}.
 */
export function parsePnts(buffer: ArrayBuffer, options: ParsePntsOptions = {}): PntsTile {
  return finishPnts(readPntsLayout(buffer, options, false), null);
}

/** {@link decodePnts} options: the parse options, a cancel signal and the Draco decode to use. */
export interface DecodePntsOptions extends ParsePntsOptions {
  /**
   * Checked before the Draco decoder is loaded and before and after the
   * Draco decode; an aborted signal throws its reason. An uncompressed tile
   * does not read it.
   */
  readonly signal?: AbortSignal;
  /**
   * Runs the Draco decode of a compressed tile. It takes the tile buffer and
   * hands it back in its result, so it may transfer the buffer to a worker.
   * Omitted, the stream decodes in the calling thread
   * ({@link decodePntsDracoInThread}).
   */
  readonly dracoDecode?: PntsDracoDecodeFn;
}

/** The Draco decode in the calling thread, through the lazily loaded Draco chunk. */
export const decodePntsDracoInThread: PntsDracoDecodeFn = async (job) => {
  const { decodePntsDraco } = await loadPntsDracoDecode();
  const attributes = await decodePntsDraco({
    stream: new Uint8Array(job.buffer, job.byteOffset, job.byteLength),
    ids: job.ids,
    pointsLength: job.pointsLength,
    ...(job.signal ? { signal: job.signal } : {}),
  });
  return { attributes, buffer: job.buffer };
};

/**
 * Decode a PNTS tile, uncompressed or Draco-compressed. The Draco decoder is
 * loaded only for a tile that carries the extension, and only after the
 * header, JSON, point count, the Draco stream's own header and attribute
 * descriptors, and the decoded-size ceilings have been checked in the calling
 * thread.
 */
export async function decodePnts(buffer: ArrayBuffer, options: DecodePntsOptions = {}): Promise<PntsTile> {
  const layout = readPntsLayout(buffer, options, true);
  const plan = layout.draco;
  if (plan === null) return finishPnts(layout, null);
  const ids: Partial<Record<PntsDracoSemantic, number>> = { ...plan.ids };
  // Batch ids nothing will index are not decoded.
  if (!layout.keepBatchMetadata) delete ids.BATCH_ID;
  const { signal } = options;
  signal?.throwIfAborted();
  const decode = options.dracoDecode ?? decodePntsDracoInThread;
  const result = await decode({
    buffer: layout.buffer,
    byteOffset: plan.start,
    byteLength: plan.byteLength,
    ids,
    pointsLength: layout.pointsLength,
    ...(signal ? { signal } : {}),
  });
  // A worker hands back the buffer it was given, transferred: the channels
  // read beside the stream are read from that one.
  const back = result.buffer === layout.buffer ? layout : { ...layout, buffer: result.buffer, view: new DataView(result.buffer) };
  return finishPnts(back, result.attributes);
}
