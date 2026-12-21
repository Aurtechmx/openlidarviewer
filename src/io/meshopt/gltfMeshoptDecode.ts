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
import { GLTF_COMPONENT_BYTES, GLTF_FLOAT, GLTF_TYPE_COMPONENTS } from '../gltfComponents';
import { instanceAccessors } from '../gltfInstancing';
import {
  NO_EXPONENT, accessorsOf, badMeshopt, placingAccessors, primitivesOf, type Accessor, type MeshoptPlan, type MeshoptStream,
} from './gltfMeshoptPlan';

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
   * For each POSITION accessor, and each TRANSLATION of GPU instances, with values stored by the EXPONENTIAL filter:
   * the exponent of each vertex's or instance's x, y and z, or `NO_EXPONENT`. A value was
   * rounded to a multiple of 2^exponent.
   */
  positionExponents: Map<number, Int8Array>;
}

/** A run of elements in one buffer view, as an accessor or its sparse values name it. */
interface Span { byteOffset: number; stride: number; count: number }

/** Refuse the file: what a stream decoded to is not data a glTF may hold. */
function unreadable(cause?: unknown): never {
  throw new LoadError('malformed-file', UNREADABLE_MESSAGE, UNREADABLE_MESSAGE, cause === undefined ? undefined : { cause });
}

function decodeInto(target: Uint8Array, stream: MeshoptStream, source: Uint8Array, filter: string): void {
  try {
    MeshoptDecoder.decodeGltfBuffer(target, stream.count, stream.byteStride, source, stream.mode, filter);
  } catch (err) {
    // The decoder's memory could not grow to hold the stream and its output.
    if (err instanceof RangeError) {
      throw new LoadError('memory-constraint', `Not enough memory to decode a meshopt stream of ${target.length} bytes.`, undefined, { cause: err });
    }
    unreadable(err);
  }
}

/**
 * The exponent of each x, y and z of a run of float positions in an
 * EXPONENTIAL stream, read from the stored words before the filter runs. Each
 * value is a 24-bit mantissa times 2^exponent, so 2^exponent is the distance
 * between the neighbouring values it was rounded to.
 */
function exponentsOf(words: Uint8Array, span: Span): Int8Array {
  const out = new Int8Array(span.count * 3);
  for (let i = 0; i < span.count; i++) {
    for (let axis = 0; axis < 3; axis++) {
      const at = span.byteOffset + i * span.stride + axis * 4;
      const exponent = (words[at + 3] << 24) >> 24;
      if (Math.abs(exponent) > MAX_EXPONENT) unreadable();
      // A stored zero says nothing about the scale the other values were rounded at.
      const zero = words[at] === 0 && words[at + 1] === 0 && words[at + 2] === 0;
      out[i * 3 + axis] = zero ? NO_EXPONENT : exponent;
    }
  }
  return out;
}

/** glTF allows no infinity or NaN in accessor data. One that would place a point refuses the file. */
function assertFinite(bytes: Uint8Array, span: Span, components: number): void {
  for (let i = 0; i < span.count; i++) {
    const start = span.byteOffset + i * span.stride;
    for (let at = start; at < start + components * 4; at += 4) {
      // All eight exponent bits set.
      if ((bytes[at + 3] & 0x7f) === 0x7f && (bytes[at + 2] & 0x80) !== 0) unreadable();
    }
  }
}

/** Read an index of 1, 2 or 4 little-endian bytes. */
function indexAt(bytes: Uint8Array, at: number, width: number): number {
  let value = bytes[at];
  for (let b = 1; b < width; b++) value += bytes[at + b] * 256 ** b;
  return value;
}

/** The vertices a sparse accessor replaces, each checked to be one of its own. */
function replacedVertices(acc: Accessor, document: Record<string, unknown>, bytesIn: (buffer: number) => Uint8Array): Uint32Array {
  const { indices, count } = acc.sparse!;
  const view = (document.bufferViews as { buffer: number; byteOffset?: number }[])[indices.bufferView];
  const bytes = bytesIn(view.buffer);
  const width = GLTF_COMPONENT_BYTES[indices.componentType];
  const start = (view.byteOffset ?? 0) + (indices.byteOffset ?? 0);
  const out = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = indexAt(bytes, start + i * width, width);
    if (out[i] >= acc.count) unreadable();
  }
  return out;
}

/**
 * A decoded index must name a vertex: a damaged stream can decode to indices
 * that name none. Every index accessor with decoded data is checked, whichever
 * mode compressed it, and a sparse one by the values it ends up with.
 */
function assertIndicesNameVertices(
  plan: MeshoptPlan, byView: ReadonlyMap<number, MeshoptStream>, bytesIn: (buffer: number) => Uint8Array,
): void {
  const accessors = accessorsOf(plan.document);
  const views = plan.document.bufferViews as { buffer: number; byteOffset?: number; byteStride?: number }[];
  const checked = new Set<string>();
  for (const primitive of primitivesOf(plan.document)) {
    const indices = accessors[primitive.indices as number] as Accessor | undefined;
    const vertices = accessors[primitive.attributes?.POSITION as number]?.count;
    if (!indices || vertices === undefined) continue;
    const stream = byView.get(indices.bufferView as number);
    const sparse = indices.sparse;
    if (!stream && !(sparse && (byView.has(sparse.values.bufferView) || byView.has(sparse.indices.bufferView)))) continue;
    const key = `${primitive.indices as number}/${vertices}`;
    if (checked.has(key)) continue;
    checked.add(key);
    const width = GLTF_COMPONENT_BYTES[indices.componentType];
    if (stream && stream.mode !== 'ATTRIBUTES' && width !== stream.byteStride) {
      badMeshopt('An index accessor has a different width from its compressed data.');
    }
    if ((indices.byteOffset ?? 0) % width !== 0) badMeshopt('An index accessor starts between two indices.');
    const check = (view: number, byteOffset: number, count: number, skip?: ReadonlySet<number>): void => {
      const { buffer, byteOffset: start = 0, byteStride } = views[view];
      const bytes = bytesIn(buffer);
      const stride = byteStride || width;
      for (let i = 0; i < count; i++) {
        if (!skip?.has(i) && indexAt(bytes, start + byteOffset + i * stride, width) >= vertices) unreadable();
      }
    };
    const replaced = sparse ? new Set(replacedVertices(indices, plan.document, bytesIn)) : undefined;
    if (indices.bufferView !== undefined) check(indices.bufferView, indices.byteOffset ?? 0, indices.count, replaced);
    if (sparse) check(sparse.values.bufferView, sparse.values.byteOffset ?? 0, sparse.count);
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
  const accessors = accessorsOf(plan.document);
  const positions = new Set(primitivesOf(plan.document).map((p) => p.attributes?.POSITION as number));
  for (const { name, accessor } of instanceAccessors(plan.document)) if (name === 'TRANSLATION') positions.add(accessor);
  const placing = placingAccessors(plan.document);
  const views = plan.document.bufferViews as { buffer: number; byteOffset?: number; byteStride?: number }[];
  const byView = new Map(plan.streams.map((stream) => [stream.view, stream]));

  // The float data each view holds: accessors, and the values sparse accessors replace theirs with.
  const floats = new Map<number, { accessor: number; sparse: boolean; span: Span; components: number }[]>();
  accessors.forEach((acc, accessor) => {
    if (acc.componentType !== GLTF_FLOAT) return;
    const components = GLTF_TYPE_COMPONENTS[acc.type];
    const add = (sparse: boolean, view: number | undefined, byteOffset: number, count: number, stride: number): void => {
      if (view === undefined || !byView.has(view)) return;
      const held = floats.get(view) ?? [];
      held.push({ accessor, sparse, span: { byteOffset, stride, count }, components });
      floats.set(view, held);
    };
    // Data in a view with no stride is read tightly packed.
    const packed = components * 4;
    add(false, acc.bufferView, acc.byteOffset ?? 0, acc.count, views[acc.bufferView as number]?.byteStride || packed);
    if (acc.sparse) add(true, acc.sparse.values.bufferView, acc.sparse.values.byteOffset ?? 0, acc.sparse.count, packed);
  });

  const buffers: MeshoptDecoded['buffers'] = new Map();
  const positionExponents: MeshoptDecoded['positionExponents'] = new Map();
  const replaced = new Map<number, Int8Array>();
  for (const stream of plan.streams) {
    if (signal) {
      await pause();
      signal.throwIfAborted();
    }
    const source = bytesOf(stream.source).subarray(stream.byteOffset, stream.byteOffset + stream.byteLength);
    const target = new Uint8Array(stream.count * stream.byteStride);
    const held = floats.get(stream.view) ?? [];
    const stored = stream.filter === 'EXPONENTIAL' ? held.filter((h) => h.components === 3 && positions.has(h.accessor)) : [];
    if (stored.length > 0) {
      // The filter overwrites the exponents, so they are read from an unfiltered decode first.
      decodeInto(target, stream, source, 'NONE');
      for (const h of stored) (h.sparse ? replaced : positionExponents).set(h.accessor, exponentsOf(target, h.span));
    }
    decodeInto(target, stream, source, stream.filter);
    for (const h of held) if (placing.has(h.accessor)) assertFinite(target, h.span, h.components);
    buffers.set(stream.target, target);
  }
  signal?.throwIfAborted();
  const bytesIn = (buffer: number): Uint8Array => buffers.get(buffer) ?? bytesOf(buffer);
  assertIndicesNameVertices(plan, byView, bytesIn);

  // A replaced position has the exponent of its replacement, or none.
  accessors.forEach((acc, index) => {
    if (!acc.sparse) return;
    const values = replaced.get(index);
    const stepped = values !== undefined || positionExponents.has(index);
    if (!stepped && !byView.has(acc.sparse.indices.bufferView)) return;
    const vertices = replacedVertices(acc, plan.document, bytesIn);
    if (!stepped) return;
    const exponents = positionExponents.get(index) ?? new Int8Array(acc.count * 3).fill(NO_EXPONENT);
    vertices.forEach((vertex, i) => {
      for (let axis = 0; axis < 3; axis++) exponents[vertex * 3 + axis] = values ? values[i * 3 + axis] : NO_EXPONENT;
    });
    positionExponents.set(index, exponents);
  });
  return { buffers, positionExponents };
}
