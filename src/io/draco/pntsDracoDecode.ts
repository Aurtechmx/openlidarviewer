/**
 * Decodes the Draco stream of a 3D Tiles point tile
 * (3DTILES_draco_point_compression) into the arrays the PNTS decoder returns.
 *
 * The extension maps each compressed feature-table semantic to the unique id
 * of a Draco attribute. Each one is looked up by that id, its component count
 * and stored type are checked against the semantic, and it is copied out of
 * the decoder's memory. Draco stores quantised values: the positions that come
 * out are the decoder's reconstruction, and the quantisation step is returned
 * with them so it can be stated.
 *
 * Loaded only for a tile that carries the extension.
 */
import { LoadError } from '../loadErrors';
import { getDracoDecoder, type DracoAttribute, type DracoDecoder, type DracoGeometry, type DracoModule } from './dracoDecoderModule';
import { dequantize, quantizationOf, quantizationStep } from './dracoQuantization';

/** The feature-table semantics the extension may compress. */
export type PntsDracoSemantic = 'POSITION' | 'RGBA' | 'RGB' | 'NORMAL' | 'BATCH_ID';

export interface PntsDracoRequest {
  /** The compressed bytes, as the extension's byteOffset and byteLength place them. */
  readonly stream: Uint8Array;
  /** The Draco attribute unique id of each semantic to decode. */
  readonly ids: Readonly<Partial<Record<PntsDracoSemantic, number>>>;
  /** The tile's POINTS_LENGTH, which the stream must match. */
  readonly pointsLength: number;
  /** Checked before and after the decode; an aborted signal throws its reason. */
  readonly signal?: AbortSignal;
}

/** What the stream held, each null when the request did not ask for it. */
export interface PntsDracoAttributes {
  /** Tile-local xyz, length `pointsLength * 3`. */
  readonly positions: Float32Array | null;
  /** The position quantisation step in tile-local units, or null when positions were not quantised. */
  readonly positionStep: number | null;
  /** Interleaved sRGB rgb bytes; the alpha byte of RGBA is dropped. */
  readonly colors: Uint8Array | null;
  /** Interleaved xyz normals as the decoder reconstructs them. */
  readonly normals: Float32Array | null;
  /** One id per point, not yet checked against BATCH_LENGTH. */
  readonly batchIds: Uint32Array | null;
}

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

/** Copy one attribute out of the decoder's memory as `dataType`. */
function copyAttribute(
  draco: DracoModule,
  decoder: DracoDecoder,
  geometry: DracoGeometry,
  attribute: DracoAttribute,
  dataType: number,
  byteLength: number,
  semantic: PntsDracoSemantic,
): ArrayBuffer {
  const pointer = draco._malloc(byteLength);
  try {
    if (!pointer || !decoder.GetAttributeDataArrayForAllPoints(geometry, attribute, dataType, byteLength, pointer)) {
      bad(`the Draco ${semantic} attribute cannot be read.`);
    }
    // Read the heap after the call: growing the decoder's memory replaces the view.
    return draco.HEAPU8.buffer.slice(pointer, pointer + byteLength) as ArrayBuffer;
  } finally {
    if (pointer) draco._free(pointer);
  }
}

/** Decode the stream and return the attributes the request names. */
export async function decodePntsDraco(request: PntsDracoRequest): Promise<PntsDracoAttributes> {
  const { ids, pointsLength } = request;
  readDracoPointCloudHeader(request.stream, pointsLength);
  const draco = await getDracoDecoder();
  request.signal?.throwIfAborted();
  const data = new Int8Array(request.stream.buffer, request.stream.byteOffset, request.stream.byteLength);
  const decoder = new draco.Decoder();
  let geometry: DracoGeometry | undefined;
  try {
    // Positions keep their quantised integers, so the quantisation they were
    // stored with can be read; they are turned back into values below.
    decoder.SkipAttributeTransform(draco.POSITION);
    let ok = false;
    // The decoder throws on some corrupt streams and returns a bad status on others.
    try {
      if (decoder.GetEncodedGeometryType(data) === draco.POINT_CLOUD) {
        geometry = new draco.PointCloud();
        ok = decoder.DecodeArrayToPointCloud(data, data.byteLength, geometry).ok();
      }
    } catch {
      ok = false;
    }
    if (!ok || !geometry) bad('the Draco stream does not decode as a point cloud.');
    const decoded = geometry;

    const points = decoded.num_points();
    if (points !== pointsLength) {
      bad(`the Draco stream holds ${points} points where POINTS_LENGTH is ${pointsLength}.`);
    }

    const attribute = (semantic: PntsDracoSemantic, components: number, dataTypes: readonly number[]): DracoAttribute => {
      const id = ids[semantic] as number;
      const found = decoder.GetAttributeByUniqueId(decoded, id);
      if (!found.ptr) bad(`the Draco stream has no attribute ${id} for ${semantic}.`);
      if (found.num_components() !== components || !dataTypes.includes(found.data_type())) {
        bad(`the Draco attribute ${id} does not hold ${semantic} data.`);
      }
      return found;
    };

    let positions: Float32Array | null = null;
    let positionStep: number | null = null;
    if (ids.POSITION !== undefined) {
      // With its transform skipped, a quantised POSITION reports the integer
      // type it was stored as (int32 from the sequential method, uint32 from
      // the kd-tree method); an unquantised one stays float32.
      const att = attribute('POSITION', 3, [draco.DT_FLOAT32, draco.DT_INT32, draco.DT_UINT32]);
      // Only a POSITION-typed attribute keeps its quantised integers, so any
      // other type would come out dequantised and its step would go unstated.
      if (att.attribute_type() !== draco.POSITION) bad(`the Draco attribute ${ids.POSITION} is not a POSITION attribute.`);
      const quant = quantizationOf(draco, att, 3, () => bad('the Draco POSITION quantisation is out of range.'));
      if (!quant && att.data_type() !== draco.DT_FLOAT32) bad(`the Draco attribute ${ids.POSITION} does not hold POSITION data.`);
      const byteLength = points * 3 * 4;
      if (quant) {
        const q = copyAttribute(draco, decoder, decoded, att, draco.DT_INT32, byteLength, 'POSITION');
        positions = dequantize(new Int32Array(q), quant, 3);
        positionStep = quantizationStep(quant);
      } else {
        positions = new Float32Array(copyAttribute(draco, decoder, decoded, att, draco.DT_FLOAT32, byteLength, 'POSITION'));
      }
    }

    // RGBA outranks RGB, as it does in an uncompressed feature table. A Draco
    // RGB beside an uncompressed RGBA is refused before the decode.
    let colors: Uint8Array | null = null;
    const colourSemantic = ids.RGBA !== undefined ? 'RGBA' : ids.RGB !== undefined ? 'RGB' : null;
    if (colourSemantic !== null) {
      const width = colourSemantic === 'RGBA' ? 4 : 3;
      const att = attribute(colourSemantic, width, [draco.DT_UINT8]);
      const raw = new Uint8Array(copyAttribute(draco, decoder, decoded, att, draco.DT_UINT8, points * width, colourSemantic));
      if (width === 3) {
        colors = raw;
      } else {
        colors = new Uint8Array(points * 3);
        for (let i = 0; i < points; i++) {
          colors[i * 3] = raw[i * 4];
          colors[i * 3 + 1] = raw[i * 4 + 1];
          colors[i * 3 + 2] = raw[i * 4 + 2];
        }
      }
    }

    let normals: Float32Array | null = null;
    if (ids.NORMAL !== undefined) {
      const att = attribute('NORMAL', 3, [draco.DT_FLOAT32]);
      normals = new Float32Array(copyAttribute(draco, decoder, decoded, att, draco.DT_FLOAT32, points * 3 * 4, 'NORMAL'));
    }

    let batchIds: Uint32Array | null = null;
    if (ids.BATCH_ID !== undefined) {
      const att = attribute('BATCH_ID', 1, [draco.DT_UINT8, draco.DT_UINT16, draco.DT_UINT32]);
      batchIds = new Uint32Array(copyAttribute(draco, decoder, decoded, att, draco.DT_UINT32, points * 4, 'BATCH_ID'));
    }

    request.signal?.throwIfAborted();
    return { positions, positionStep, colors, normals, batchIds };
  } finally {
    if (geometry) draco.destroy(geometry);
    draco.destroy(decoder);
  }
}
