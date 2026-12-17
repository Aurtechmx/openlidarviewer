/**
 * Decodes the Draco primitives of a parsed glTF in place.
 *
 * loaders.gl has read the JSON and the buffers but not resolved accessors.
 * Each Draco primitive's POSITION, NORMAL and COLOR_0 are decoded into new
 * buffers and their accessors pointed at them, so the rest of the loader
 * reads them as it reads an uncompressed file. Draco stores quantised values:
 * what comes out is the decoder's reconstruction, not the values the model
 * had before it was compressed.
 */
import { LoadError } from '../loadErrors';
import { getDracoDecoder, type DracoAttribute, type DracoGeometry, type DracoModule } from './dracoDecoderModule';
import { badDraco, type DracoPlan } from './gltfDracoPlan';

/** The parts of a loaders.gl glTF parse result this step reads and rewrites. */
export interface ParsedGltf {
  json: {
    buffers?: { byteLength: number }[];
    bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
    accessors?: {
      count: number; componentType: number; type: string;
      bufferView?: number; byteOffset?: number; sparse?: unknown;
    }[];
  };
  buffers: { arrayBuffer: ArrayBuffer; byteOffset: number; byteLength: number }[];
}

const UNREADABLE_MESSAGE =
  'This glTF has Draco data that cannot be decoded. Re-export the model, or save it without Draco compression.';

function unreadable(): never {
  throw new LoadError('malformed-file', UNREADABLE_MESSAGE, UNREADABLE_MESSAGE);
}

type Component = { dataType: number; Array: new (buffer: ArrayBuffer) => ArrayLike<number>; bytes: number };

function componentOf(draco: DracoModule, componentType: number): Component | undefined {
  switch (componentType) {
    case 5120: return { dataType: draco.DT_INT8, Array: Int8Array, bytes: 1 };
    case 5121: return { dataType: draco.DT_UINT8, Array: Uint8Array, bytes: 1 };
    case 5122: return { dataType: draco.DT_INT16, Array: Int16Array, bytes: 2 };
    case 5123: return { dataType: draco.DT_UINT16, Array: Uint16Array, bytes: 2 };
    case 5125: return { dataType: draco.DT_UINT32, Array: Uint32Array, bytes: 4 };
    case 5126: return { dataType: draco.DT_FLOAT32, Array: Float32Array, bytes: 4 };
    default: return undefined;
  }
}

/** How a quantised attribute's integers map back to values. */
interface Quantization {
  bits: number;
  range: number;
  min: number[];
}

/**
 * The quantisation of an attribute decoded with its transform skipped, or
 * undefined when it is not quantised.
 */
function quantizationOf(draco: DracoModule, attribute: DracoAttribute, components: number): Quantization | undefined {
  const transform = new draco.AttributeQuantizationTransform();
  try {
    if (!transform.InitFromAttribute(attribute)) return undefined;
    const bits = transform.quantization_bits();
    const range = transform.range();
    const min = Array.from({ length: components }, (_, axis) => transform.min_value(axis));
    if (!(bits >= 1 && bits <= 30) || !Number.isFinite(range) || !min.every(Number.isFinite)) unreadable();
    return { bits, range, min };
  } finally {
    draco.destroy(transform);
  }
}

/**
 * Quantised integers back to values, in the decoder's float32 arithmetic:
 * value = q * (range / (2^bits - 1)) + min, each step rounded to float32 as
 * the decoder rounds it, so the result is the decoder's own.
 */
function dequantize(q: Int32Array, quant: Quantization, components: number): Float32Array {
  const delta = Math.fround(quant.range / Math.fround(2 ** quant.bits - 1));
  const out = new Float32Array(q.length);
  for (let i = 0; i < q.length; i++) {
    out[i] = Math.fround(Math.fround(Math.fround(q[i]) * delta) + quant.min[i % components]);
  }
  return out;
}

const TYPE_COMPONENTS: Readonly<Record<string, number>> = { VEC2: 2, VEC3: 3, VEC4: 4 };

/**
 * Decode every planned primitive and rewrite `gltf` so its accessors are
 * backed by the decoded data. `maxVertices` bounds the vertices the decoder
 * reports, checked before any attribute is copied out of its memory.
 *
 * Returns the position quantisation step of each float POSITION accessor
 * whose stream quantised it, by accessor index, in the accessor's units.
 */
export async function decodeGltfDraco(gltf: ParsedGltf, plan: DracoPlan, maxVertices: number): Promise<Map<number, number>> {
  const accessors = gltf.json.accessors ?? [];
  const views = (gltf.json.bufferViews ??= []);
  const declaredBuffers = (gltf.json.buffers ??= []);
  const draco = await getDracoDecoder();
  /** Accessors already decoded, and the Draco stream each came from. */
  const filled = new Map<number, number>();
  const positionSteps = new Map<number, number>();
  let decodedVertices = 0;

  for (const primitive of plan.primitives) {
    const view = views[primitive.bufferView];
    const buffer = view ? gltf.buffers[view.buffer] : undefined;
    const offset = view?.byteOffset ?? 0;
    if (!view || !buffer || offset + view.byteLength > buffer.byteLength) {
      badDraco('A compressed primitive extends beyond its buffer.');
    }
    const stream = new Int8Array(buffer.arrayBuffer, buffer.byteOffset + offset, view.byteLength);
    const decoder = new draco.Decoder();
    let geometry: DracoGeometry | undefined;
    try {
      // Positions keep their quantised integers, so the quantisation they were
      // stored with can be read; they are turned back into values below.
      decoder.SkipAttributeTransform(draco.POSITION);
      const kind = decoder.GetEncodedGeometryType(stream);
      let ok = false;
      // The decoder throws on some corrupt streams and returns a bad status on others.
      try {
        if (kind === draco.TRIANGULAR_MESH) {
          geometry = new draco.Mesh();
          ok = decoder.DecodeArrayToMesh(stream, stream.byteLength, geometry).ok();
        } else if (kind === draco.POINT_CLOUD) {
          geometry = new draco.PointCloud();
          ok = decoder.DecodeArrayToPointCloud(stream, stream.byteLength, geometry).ok();
        }
      } catch {
        ok = false;
      }
      if (!ok || !geometry) unreadable();

      const points = geometry.num_points();
      if (points !== primitive.declaredVertices) {
        badDraco(`A compressed primitive holds ${points} vertices where the file declares ${primitive.declaredVertices}.`);
      }
      decodedVertices += points;
      if (decodedVertices > maxVertices) {
        throw new LoadError(
          'memory-constraint',
          `This glTF holds more than ${maxVertices} vertices in its Draco-compressed meshes; it is too large to open.`,
        );
      }

      for (const { semantic, accessor: index, dracoId } of primitive.decode) {
        const from = filled.get(index);
        if (from === primitive.bufferView) continue;
        if (from !== undefined) badDraco('Two compressed primitives share one accessor.');
        const accessor = accessors[index];
        const component = componentOf(draco, accessor.componentType);
        const components = TYPE_COMPONENTS[accessor.type];
        const attribute = decoder.GetAttributeByUniqueId(geometry, dracoId);
        if (!attribute.ptr) badDraco(`A compressed primitive has no ${semantic} data where the file says it is.`);
        if (!component || !components || attribute.num_components() !== components || accessor.count !== points) {
          badDraco(`The ${semantic} data of a compressed primitive does not match what the file declares.`);
        }
        const quant = semantic === 'POSITION' ? quantizationOf(draco, attribute, components) : undefined;
        // Quantised positions are turned back into float values, so their accessor must be float.
        if (quant && accessor.componentType !== 5126) {
          badDraco(`The ${semantic} data of a compressed primitive does not match what the file declares.`);
        }
        const byteLength = points * components * component.bytes;
        const pointer = draco._malloc(byteLength);
        let copy: ArrayBuffer;
        try {
          const dataType = quant ? draco.DT_INT32 : component.dataType;
          if (!pointer || !decoder.GetAttributeDataArrayForAllPoints(geometry, attribute, dataType, byteLength, pointer)) unreadable();
          // Read the heap after the call: growing the decoder's memory replaces the view.
          copy = draco.HEAPU8.buffer.slice(pointer, pointer + byteLength) as ArrayBuffer;
        } finally {
          if (pointer) draco._free(pointer);
        }
        if (quant) {
          copy = dequantize(new Int32Array(copy), quant, components).buffer as ArrayBuffer;
          positionSteps.set(index, quant.range / (2 ** quant.bits - 1));
        }
        gltf.buffers.push({ arrayBuffer: copy, byteOffset: 0, byteLength });
        declaredBuffers.push({ byteLength });
        views.push({ buffer: declaredBuffers.length - 1, byteOffset: 0, byteLength });
        accessor.bufferView = views.length - 1;
        accessor.byteOffset = 0;
        delete accessor.sparse;
        filled.set(index, primitive.bufferView);
      }
    } finally {
      if (geometry) draco.destroy(geometry);
      draco.destroy(decoder);
    }
  }

  // What is left holds data only inside a Draco stream (indices, texture
  // coordinates and the like) that the viewer does not read. Left as declared,
  // each would be allocated zero-filled at its declared size.
  for (const index of plan.owned) {
    const accessor = accessors[index];
    if (accessor && !filled.has(index) && accessor.bufferView == null && accessor.sparse == null) accessor.count = 0;
  }
  return positionSteps;
}
