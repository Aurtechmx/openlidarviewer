/**
 * Reads the header and the attribute descriptors of a Draco point-cloud
 * stream without loading the decoder.
 *
 * The PNTS decoder calls this on the calling thread, before the Draco decode
 * is started in a worker or in the page, so a stream whose header is refused
 * never reaches the decoder, and the memory every attribute in the stream
 * takes can be charged before the decoder allocates it.
 */
import { LoadError } from '../loadErrors';

function bad(message: string): never {
  throw new LoadError('malformed-file', `PNTS: ${message}`);
}

/** Draco attribute types, as the descriptor's first byte stores them. */
export const DRACO_ATTRIBUTE_POSITION = 0;
export const DRACO_ATTRIBUTE_NORMAL = 1;
export const DRACO_ATTRIBUTE_COLOR = 2;
export const DRACO_ATTRIBUTE_GENERIC = 4;

/** Draco data types, as the descriptor's second byte stores them. */
export const DRACO_DT_UINT8 = 2;
export const DRACO_DT_UINT16 = 4;
export const DRACO_DT_INT32 = 5;
export const DRACO_DT_UINT32 = 6;
export const DRACO_DT_FLOAT32 = 9;

/**
 * Bytes one component of each Draco data type takes, indexed by the data
 * type: int8, uint8, int16, uint16, int32, uint32, int64, uint64, float32,
 * float64 and bool. Index 0 is the invalid type.
 */
const DRACO_DATA_TYPE_BYTES: readonly number[] = [0, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8, 1];

/** One attribute the stream declares, as its descriptor states it. */
export interface DracoAttributeDescriptor {
  /** The Draco attribute type: 0 position, 1 normal, 2 colour, 3 texture coordinate, 4 generic. */
  readonly attributeType: number;
  /** The Draco data type the values are stored as. */
  readonly dataType: number;
  readonly components: number;
  /** The id the 3DTILES_draco_point_compression extension refers to. */
  readonly uniqueId: number;
  /** Bytes one point of this attribute takes at its stored type. */
  readonly bytesPerPoint: number;
}

/** The Draco header fields and attribute descriptors read before the decoder runs. */
export interface DracoPointCloudHeader {
  readonly versionMajor: number;
  readonly versionMinor: number;
  /** 0 sequential, 1 kd-tree. */
  readonly method: number;
  /** The point count the stream declares. */
  readonly points: number;
  /** Every attribute the stream declares, in stream order. The decoder decodes all of them. */
  readonly attributes: readonly DracoAttributeDescriptor[];
}

/** Bytes of the header plus the int32 point count that follows it. */
const DRACO_HEADER_BYTES = 15;
/** The flags bit that says metadata follows the header. */
const DRACO_METADATA_FLAG = 0x8000;
/** The newest point-cloud bitstream minor version for major version 2. */
const DRACO_POINT_CLOUD_MINOR_MAX = 3;
const DRACO_POINT_CLOUD = 0;
const DRACO_SEQUENTIAL = 0;
const DRACO_KD_TREE = 1;
/** The fewest bytes one attribute descriptor takes: four bytes and a one-byte id. */
const DRACO_DESCRIPTOR_MIN_BYTES = 5;
/**
 * The most attribute descriptors read from one stream. A PNTS tile names at
 * most five; the limit keeps a stream that declares millions of attributes
 * from being walked.
 */
export const DRACO_MAX_ATTRIBUTES = 256;

const ENDS_INSIDE = 'the Draco stream ends inside its attribute descriptors.';

/**
 * Read an unsigned Draco varint at `at`: seven bits a byte, least significant
 * group first, the top bit set on every byte but the last. The decoder wraps a
 * value past 32 bits; it is refused here. The encoder never writes one.
 */
function readVarint(stream: Uint8Array, at: number): { value: number; next: number } {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (at + i >= stream.byteLength) bad(ENDS_INSIDE);
    const byte = stream[at + i];
    if (i === 4 && byte > 0x0f) bad('a Draco attribute descriptor holds a varint past 32 bits.');
    value += (byte & 0x7f) * 2 ** (7 * i);
    if ((byte & 0x80) === 0) return { value, next: at + i + 1 };
  }
  // Unreachable: the fifth byte above is at most 0x0f, so it ends the varint.
  return bad('a Draco attribute descriptor holds a varint past 32 bits.');
}

/**
 * Read a Draco point-cloud header: the magic 'DRACO', the major and minor
 * bitstream version, the encoder type, the method, the uint16 flags and, for
 * a version 2 point cloud with no metadata, the int32 point count at byte 11.
 *
 * The decoder sizes its memory from that point count, so the count is
 * compared with POINTS_LENGTH here, before the decoder is loaded or called.
 * A stream that is not a version 2.0 to 2.3 point cloud, uses another
 * method, or carries metadata (which sits between the flags and the point
 * count) is refused, because its point count cannot be read here.
 *
 * The attribute descriptors follow the point count, laid out the same way by
 * the sequential and the kd-tree methods in versions 2.0 to 2.3: a uint8
 * count of attribute decoders, then for that decoder a varint attribute
 * count and, per attribute, uint8 attribute type, uint8 data type, uint8
 * component count, uint8 normalized flag and a varint unique id. Both
 * methods write one attribute decoder for a point cloud; a stream with any
 * other number is refused, as is a descriptor with an unknown data type, no
 * components, or a unique id another descriptor holds.
 */
export function readDracoPointCloudHeader(stream: Uint8Array, pointsLength: number): DracoPointCloudHeader {
  if (stream.byteLength < DRACO_HEADER_BYTES) bad('the Draco stream is shorter than its header.');
  const view = new DataView(stream.buffer, stream.byteOffset, DRACO_HEADER_BYTES);
  const magic = String.fromCharCode(stream[0], stream[1], stream[2], stream[3], stream[4]);
  if (magic !== 'DRACO') bad('the Draco stream does not start with the DRACO header.');
  const versionMajor = view.getUint8(5);
  const versionMinor = view.getUint8(6);
  if (versionMajor !== 2 || versionMinor > DRACO_POINT_CLOUD_MINOR_MAX) {
    bad(`the Draco stream is bitstream version ${versionMajor}.${versionMinor}; versions 2.0 to 2.3 are read.`);
  }
  if (view.getUint8(7) !== DRACO_POINT_CLOUD) bad('the Draco stream is not a point cloud.');
  const method = view.getUint8(8);
  if (method !== DRACO_SEQUENTIAL && method !== DRACO_KD_TREE) {
    bad(`the Draco stream uses encoding method ${method}; sequential and kd-tree are read.`);
  }
  if (view.getUint16(9, true) & DRACO_METADATA_FLAG) bad('the Draco stream carries metadata, which is not read.');
  const points = view.getInt32(11, true);
  if (points !== pointsLength) {
    bad(`the Draco stream holds ${points} points where POINTS_LENGTH is ${pointsLength}.`);
  }
  return { versionMajor, versionMinor, method, points, attributes: readAttributeDescriptors(stream) };
}

/** Read the attribute descriptors that start right after the header. */
function readAttributeDescriptors(stream: Uint8Array): DracoAttributeDescriptor[] {
  let at = DRACO_HEADER_BYTES;
  if (at >= stream.byteLength) bad(ENDS_INSIDE);
  const decoders = stream[at++];
  if (decoders !== 1) bad(`the Draco stream has ${decoders} attribute decoders; a point cloud with one is read.`);
  const count = readVarint(stream, at);
  at = count.next;
  if (count.value === 0) bad('the Draco stream declares no attributes.');
  if (count.value > DRACO_MAX_ATTRIBUTES) {
    bad(`the Draco stream declares ${count.value} attributes; at most ${DRACO_MAX_ATTRIBUTES} are read.`);
  }
  if (count.value * DRACO_DESCRIPTOR_MIN_BYTES > stream.byteLength - at) bad(ENDS_INSIDE);
  const attributes: DracoAttributeDescriptor[] = [];
  const ids = new Set<number>();
  for (let i = 0; i < count.value; i++) {
    if (at + 4 > stream.byteLength) bad(ENDS_INSIDE);
    const attributeType = stream[at];
    const dataType = stream[at + 1];
    const components = stream[at + 2];
    // stream[at + 3] is the normalized flag, which does not change the size.
    const typeBytes = DRACO_DATA_TYPE_BYTES[dataType] ?? 0;
    if (typeBytes === 0) bad(`a Draco attribute descriptor names data type ${dataType}, which Draco does not define.`);
    if (components === 0) bad('a Draco attribute descriptor declares no components.');
    const id = readVarint(stream, at + 4);
    at = id.next;
    // The decoder looks an id up by its first match; an id held twice is
    // refused here. The encoder never writes one.
    if (ids.has(id.value)) bad(`the Draco stream holds attribute ${id.value} twice.`);
    ids.add(id.value);
    attributes.push({ attributeType, dataType, components, uniqueId: id.value, bytesPerPoint: components * typeBytes });
  }
  return attributes;
}
