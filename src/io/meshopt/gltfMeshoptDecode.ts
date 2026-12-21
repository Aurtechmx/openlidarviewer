/**
 * Decodes the meshopt streams of a glTF that `gltfMeshoptPlan.ts` has checked.
 *
 * The decoder is the copy of meshoptimizer's that three ships. Its WebAssembly
 * is embedded in the module as text, so nothing is fetched. It is called
 * directly: its worker option builds a worker from a blob URL, which the
 * page's policy refuses, and is never turned on. The load already runs in the
 * parse worker.
 *
 * Kept in its own chunk, which only a file with a meshopt stream loads.
 */
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { LoadError } from '../loadErrors';
import { badMeshopt, type MeshoptPlan, type MeshoptStream } from './gltfMeshoptPlan';

const UNREADABLE_MESSAGE =
  'This glTF has meshopt data that cannot be decoded. The file may be damaged. Export or download it again.';

const NO_DECODER_MESSAGE =
  'This glTF is meshopt-compressed and this browser could not start the decoder. ' +
  'Try another browser, or export the model without meshopt compression.';

/** The filter's exponent range: the specifications allow -100 to 100. */
const MAX_EXPONENT = 100;

export interface MeshoptDecoded {
  /** Decoded bytes by buffer index in the rewritten document. */
  buffers: Map<number, Uint8Array<ArrayBuffer>>;
  /**
   * For each POSITION accessor stored with the EXPONENTIAL filter: the largest
   * rounding step among its values, and whether the step varies between them.
   */
  positionSteps: Map<number, { step: number; varies: boolean }>;
}

interface Accessor {
  bufferView?: number; byteOffset?: number; count: number; componentType: number; sparse?: unknown;
}

interface Primitive { attributes?: Record<string, unknown>; indices?: unknown }

function primitivesOf(document: Record<string, unknown>): Primitive[] {
  const meshes = (Array.isArray(document.meshes) ? document.meshes : []) as ({ primitives?: unknown } | null)[];
  return meshes.flatMap((mesh) => (Array.isArray(mesh?.primitives) ? (mesh.primitives as Primitive[]) : [])).filter(Boolean);
}

function decodeInto(target: Uint8Array, stream: MeshoptStream, source: Uint8Array, filter: string): void {
  try {
    MeshoptDecoder.decodeGltfBuffer(target, stream.count, stream.byteStride, source, stream.mode, filter);
  } catch (err) {
    // The decoder's memory could not grow to hold the stream and its output.
    if (err instanceof RangeError) {
      throw new LoadError('memory-constraint', `Not enough memory to decode a meshopt stream of ${target.length} bytes.`, undefined, { cause: err });
    }
    throw new LoadError('malformed-file', UNREADABLE_MESSAGE, UNREADABLE_MESSAGE, { cause: err });
  }
}

/**
 * The rounding steps of a POSITION accessor in an EXPONENTIAL stream, read
 * from the stored words before the filter runs. Each value is a 24-bit
 * mantissa times 2^exponent, so 2^exponent is the distance between the
 * neighbouring values it was rounded to.
 */
function exponentialStep(words: Uint8Array, stride: number, accessor: Accessor): { step: number; varies: boolean } {
  const first = (accessor.byteOffset ?? 0) + 3;
  let largest = -Infinity;
  let smallest = Infinity;
  for (let i = 0; i < accessor.count; i++) {
    for (let axis = 0; axis < 3; axis++) {
      const at = i * stride + first + axis * 4;
      const exponent = (words[at] << 24) >> 24;
      if (Math.abs(exponent) > MAX_EXPONENT) throw new LoadError('malformed-file', UNREADABLE_MESSAGE, UNREADABLE_MESSAGE);
      // A stored zero says nothing about the scale the other values were rounded at.
      if (words[at - 1] === 0 && words[at - 2] === 0 && words[at - 3] === 0) continue;
      if (exponent > largest) largest = exponent;
      if (exponent < smallest) smallest = exponent;
    }
  }
  return { step: largest === -Infinity ? 0 : 2 ** largest, varies: largest !== smallest };
}

/** A decoded index must name a vertex: a damaged stream can decode to indices that name none. */
function assertIndicesNameVertices(plan: MeshoptPlan, byView: ReadonlyMap<number, MeshoptStream>, buffers: MeshoptDecoded['buffers']): void {
  const accessors = (Array.isArray(plan.document.accessors) ? plan.document.accessors : []) as Accessor[];
  const checked = new Set<string>();
  for (const primitive of primitivesOf(plan.document)) {
    const indices = accessors[primitive.indices as number];
    const vertices = accessors[primitive.attributes?.POSITION as number]?.count;
    const stream = indices?.sparse == null ? byView.get(indices?.bufferView as number) : undefined;
    if (!stream || stream.mode === 'ATTRIBUTES' || vertices === undefined) continue;
    const key = `${primitive.indices as number}/${vertices}`;
    if (checked.has(key)) continue;
    checked.add(key);
    const bytes = buffers.get(stream.target)!;
    const width = indices.componentType === 5125 ? 4 : indices.componentType === 5123 ? 2 : 0;
    if (width !== stream.byteStride) badMeshopt('An index accessor has a different width from its compressed data.');
    if ((indices.byteOffset ?? 0) % width !== 0) badMeshopt('An index accessor starts between two indices.');
    const values = width === 4 ? new Uint32Array(bytes.buffer) : new Uint16Array(bytes.buffer);
    const from = (indices.byteOffset ?? 0) / width;
    for (let i = from; i < from + indices.count; i++) {
      if (values[i] >= vertices) throw new LoadError('malformed-file', UNREADABLE_MESSAGE, UNREADABLE_MESSAGE);
    }
  }
}

/** Let a waiting abort reach the signal before the next stream is decoded. */
const pause = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

/**
 * Decode every planned stream. `bytesOf` gives the bytes of an original
 * buffer. The accessors of `plan.document` must have passed the loader's
 * storage check, so each lies inside its view. A stream that cannot be decoded
 * fails the whole file. `signal` is read before each stream.
 */
export async function decodeGltfMeshopt(
  plan: MeshoptPlan, bytesOf: (buffer: number) => Uint8Array, signal?: AbortSignal,
): Promise<MeshoptDecoded> {
  signal?.throwIfAborted();
  try {
    if (!MeshoptDecoder.supported) throw new Error('WebAssembly is not available');
    await MeshoptDecoder.ready;
  } catch (cause) {
    throw new LoadError('decode-failure', NO_DECODER_MESSAGE, NO_DECODER_MESSAGE, { cause });
  }
  const accessors = (Array.isArray(plan.document.accessors) ? plan.document.accessors : []) as Accessor[];
  const positionAccessors = new Set(primitivesOf(plan.document).map((p) => p.attributes?.POSITION as number));
  const views = plan.document.bufferViews as { byteStride?: number }[];
  // An accessor in a view with no stride is read tightly packed, 12 bytes per position.
  const strideOf = (view: number): number => views[view].byteStride || 12;
  const byView = new Map(plan.streams.map((stream) => [stream.view, stream]));
  const decoded: MeshoptDecoded = { buffers: new Map(), positionSteps: new Map() };

  for (const stream of plan.streams) {
    if (signal) {
      await pause();
      signal.throwIfAborted();
    }
    const source = bytesOf(stream.source).subarray(stream.byteOffset, stream.byteOffset + stream.byteLength);
    const target = new Uint8Array(stream.count * stream.byteStride);
    if (stream.filter === 'EXPONENTIAL') {
      const stored = [...positionAccessors].filter((i) => accessors[i]?.bufferView === stream.view && accessors[i].componentType === 5126);
      if (stored.length > 0) {
        // The filter overwrites the exponents, so they are read from an unfiltered decode first.
        decodeInto(target, stream, source, 'NONE');
        for (const i of stored) decoded.positionSteps.set(i, exponentialStep(target, strideOf(stream.view), accessors[i]));
      }
    }
    decodeInto(target, stream, source, stream.filter);
    decoded.buffers.set(stream.target, target);
  }
  signal?.throwIfAborted();
  assertIndicesNameVertices(plan, byView, decoded.buffers);
  return decoded;
}
