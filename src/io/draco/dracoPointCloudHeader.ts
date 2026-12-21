/**
 * Reads the header of a Draco point-cloud stream without loading the decoder.
 *
 * The PNTS decoder calls this on the calling thread, before the Draco decode
 * is started in a worker or in the page, so a stream whose header is refused
 * never reaches the decoder.
 */
import { LoadError } from '../loadErrors';

function bad(message: string): never {
  throw new LoadError('malformed-file', `PNTS: ${message}`);
}

/** The Draco header fields read before the decoder runs. */
export interface DracoPointCloudHeader {
  readonly versionMajor: number;
  readonly versionMinor: number;
  /** 0 sequential, 1 kd-tree. */
  readonly method: number;
  /** The point count the stream declares. */
  readonly points: number;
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
  return { versionMajor, versionMinor, method, points };
}
