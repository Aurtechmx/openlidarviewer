/**
 * Which glTF buffer views are meshopt-compressed, read from the JSON alone.
 *
 * EXT_meshopt_compression and KHR_meshopt_compression compress a whole buffer
 * view. The view's own fields describe the decoded bytes, and the extension
 * object says where the compressed stream is and how to read it. This module
 * checks every declared field against the specifications' limits, holds the
 * total decoded size to a limit, and returns the document as it reads once
 * decoded: each compressed view points at a buffer of its own that the decode
 * step (`gltfMeshoptDecode.ts`) fills. Nothing is allocated or decoded here,
 * so a file that asks for too much is refused before the decoder is loaded.
 */
import { GLTF_COMPONENT_BYTES, GLTF_TYPE_COMPONENTS } from '../gltfComponents';
import { instanceAccessors } from '../gltfInstancing';
import { LoadError } from '../loadErrors';

const KHR_MESHOPT = 'KHR_meshopt_compression';
const MESHOPT_EXTENSIONS = ['EXT_meshopt_compression', KHR_MESHOPT] as const;

export type MeshoptMode = 'ATTRIBUTES' | 'TRIANGLES' | 'INDICES';
export type MeshoptFilter = 'NONE' | 'OCTAHEDRAL' | 'QUATERNION' | 'EXPONENTIAL' | 'COLOR';

/**
 * Bytes per vertex the decoded views may total, times the vertex limit. It is
 * what a Draco glTF may decode to: float POSITION (12), float NORMAL (12) and
 * float RGBA COLOR_0 (16) for each vertex. At the default limit it also holds
 * an 8-million-vertex mesh with 8-byte positions, 4-byte normals and colours
 * and two triangles of 4-byte indices per vertex.
 */
export const DECODED_BYTES_PER_VERTEX = 40;

/** Vertices per block of an attribute stream are at most this many. */
const MAX_BLOCK_VERTICES = 256;
const MAX_BLOCK_BYTES = 8192;

/** Marks a position component whose stored form states no step. Outside the filter's exponent range. */
export const NO_EXPONENT = 127;

/** One compressed stream and how to decode it. */
export interface MeshoptStream {
  /** Index of the buffer view the stream decodes to. */
  view: number;
  /** Where the stream is: a buffer of the original document and a byte range in it. */
  source: number;
  byteOffset: number;
  byteLength: number;
  count: number;
  byteStride: number;
  mode: MeshoptMode;
  filter: MeshoptFilter;
  /** Index, in the rewritten document, of the buffer the decoded bytes go to. */
  target: number;
}

/** A glTF buffer view, buffer and accessor: the fields read or rewritten here. */
interface View {
  buffer?: unknown; byteOffset?: unknown; byteLength?: unknown; byteStride?: unknown;
  extensions?: Record<string, unknown>;
}
interface DeclaredBuffer {
  byteLength?: unknown; uri?: unknown; extensions?: Record<string, { fallback?: unknown } | undefined>;
}

export interface MeshoptPlan {
  /** The document with every compressed view replaced by an ordinary one, and no buffer URIs. */
  document: Record<string, unknown>;
  streams: MeshoptStream[];
  /** Original buffers the decode step or the rewritten document reads. */
  needed: ReadonlySet<number>;
}

/** Refuse the file: its meshopt data contradicts the specification or itself. */
export function badMeshopt(detail: string): never {
  const message = `This glTF has invalid meshopt data. ${detail}`;
  throw new LoadError('malformed-file', message, message);
}

const whole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** True when the buffer is marked as the placeholder for decoded bytes. */
export function isMeshoptFallback(buffer: DeclaredBuffer | null | undefined): boolean {
  return MESHOPT_EXTENSIONS.some((name) => buffer?.extensions?.[name]?.fallback === true);
}

/** The meshopt object of a buffer view and the extension it came under, or null. */
function meshoptObject(view: View | null, index: number): { name: string; ext: Record<string, unknown> } | null {
  const names = MESHOPT_EXTENSIONS.filter((name) => view?.extensions?.[name] !== undefined);
  if (names.length === 0) return null;
  if (names.length > 1) badMeshopt(`Buffer view ${index} is compressed under both extension names.`);
  const ext = view!.extensions![names[0]];
  if (!ext || typeof ext !== 'object') badMeshopt(`Buffer view ${index} has no readable compression settings.`);
  return { name: names[0], ext: ext as Record<string, unknown> };
}

/** Byte strides each filter allows; the vertex rule (a multiple of 4, at most 256) is checked first. */
const FILTER_STRIDES: Readonly<Record<string, readonly number[] | null>> = {
  OCTAHEDRAL: [4, 8], QUATERNION: [8], EXPONENTIAL: null, COLOR: [4, 8],
};

/** The filter, checked against the mode, the stride and the extension that names it. */
function filterOf(raw: unknown, name: string, mode: MeshoptMode, stride: number, at: string): MeshoptFilter {
  if (raw === undefined || raw === 'NONE') return 'NONE';
  const known = typeof raw === 'string' && Object.hasOwn(FILTER_STRIDES, raw) && (raw !== 'COLOR' || name === KHR_MESHOPT);
  if (!known) badMeshopt(`${at} names a filter that ${name} does not define.`);
  if (mode !== 'ATTRIBUTES') badMeshopt(`${at} names a filter, which ${mode} data does not allow.`);
  const strides = FILTER_STRIDES[raw];
  if (strides && !strides.includes(stride)) badMeshopt(`${at} has a byte stride of ${stride}, which the ${raw} filter does not allow.`);
  return raw as MeshoptFilter;
}

/**
 * The fewest bytes a stream of this shape can hold. The decoder needs at least
 * this many whatever the data is, so a shorter stream is damaged or claims a
 * count it cannot back.
 */
function leastStreamBytes(mode: MeshoptMode, count: number, stride: number): number {
  // Header, one code byte per triangle, 16-byte table.
  if (mode === 'TRIANGLES') return 1 + count / 3 + 16;
  // Header, one byte per index, 4-byte tail.
  if (mode === 'INDICES') return 1 + count + 4;
  // Header, one control byte per four bytes of stride in each block (version 1;
  // version 0 needs more), and the shorter of the two versions' tails.
  const block = Math.min(Math.floor(MAX_BLOCK_BYTES / stride) & ~15, MAX_BLOCK_VERTICES);
  const tail = Math.min(Math.max(stride, 32), Math.max(stride + stride / 4, 24));
  return 1 + Math.ceil(count / block) * (stride / 4) + tail;
}

/**
 * More bytes than any stream of this shape needs: the widest encodings are 17
 * bytes per 6-byte triangle and 17 per attribute byte in a block of one vertex.
 * A longer stream is damaged. Each view's stream is copied to the decoder, so
 * the limit also keeps many small views from copying one large buffer each.
 */
const mostStreamBytes = (size: number): number => 20 * size + 1024;

/** The fields of an accessor read here and in the decode step. */
export interface Accessor {
  bufferView?: number; byteOffset?: number; count: number; componentType: number; type: string;
  sparse?: {
    count: number;
    indices: { bufferView: number; byteOffset?: number; componentType: number };
    values: { bufferView: number; byteOffset?: number };
  };
}

export interface Primitive { attributes?: Record<string, unknown>; indices?: unknown; targets?: unknown }

/** Every mesh primitive of the document. */
export function primitivesOf(document: Record<string, unknown>): Primitive[] {
  const meshes = (Array.isArray(document.meshes) ? document.meshes : []) as ({ primitives?: unknown } | null)[];
  return meshes.flatMap((mesh) => (Array.isArray(mesh?.primitives) ? (mesh.primitives as Primitive[]) : [])).filter(Boolean);
}

/**
 * The accessors that place points: positions, their morph targets, skin
 * weights, inverse bind matrices and the transforms of GPU instances.
 */
export function placingAccessors(document: Record<string, unknown>): Set<number> {
  const out = new Set<unknown>();
  for (const primitive of primitivesOf(document)) {
    const targets = (Array.isArray(primitive.targets) ? primitive.targets : []) as (Record<string, unknown> | null)[];
    for (const attributes of [primitive.attributes, ...targets]) {
      for (const [name, index] of Object.entries(attributes ?? {})) {
        if (name === 'POSITION' || name.startsWith('WEIGHTS_')) out.add(index);
      }
    }
  }
  const skins = (Array.isArray(document.skins) ? document.skins : []) as ({ inverseBindMatrices?: unknown } | null)[];
  for (const skin of skins) out.add(skin?.inverseBindMatrices);
  for (const { name, accessor } of instanceAccessors(document)) if (/^(?:TRANSLATION|ROTATION|SCALE)$/.test(name)) out.add(accessor);
  return out as Set<number>;
}

/** The document's accessor table. */
export function accessorsOf(document: Record<string, unknown>): Accessor[] {
  return (Array.isArray(document.accessors) ? document.accessors : []) as Accessor[];
}

/**
 * A view with no stride of its own is read tightly packed. Vertex or instance data whose
 * compressed stride does not divide its element size would then be read from
 * the wrong places, so the file is refused. `strides` holds the compressed
 * stride of each such view.
 */
function assertPackedVertexData(document: Record<string, unknown>, strides: ReadonlyMap<number, number>): void {
  if (strides.size === 0) return;
  const accessors = accessorsOf(document);
  const read = new Set<unknown>(instanceAccessors(document).map(({ accessor }) => accessor));
  for (const primitive of primitivesOf(document)) {
    const targets = (Array.isArray(primitive.targets) ? primitive.targets : []) as (Record<string, unknown> | null)[];
    for (const attributes of [primitive.attributes, ...targets]) for (const index of Object.values(attributes ?? {})) read.add(index);
  }
  for (const index of read) {
    const accessor = accessors[index as number] as Accessor | null | undefined;
    if (!accessor) continue;
    const size = GLTF_COMPONENT_BYTES[accessor.componentType] * GLTF_TYPE_COMPONENTS[accessor.type];
    for (const view of [accessor.bufferView, accessor.sparse?.values?.bufferView]) {
      const stride = strides.get(view as number);
      // An unknown component type gives NaN, which the storage check refuses.
      if (stride !== undefined && size % stride > 0) {
        badMeshopt(`Buffer view ${view} is compressed with a byte stride of ${stride} and has no byte stride of its own, but its vertex data takes ${size} bytes per element.`);
      }
    }
  }
}

/**
 * Plan the decode of a glTF document's meshopt buffer views, or return null
 * when it has none. `binLength` is the length of the GLB's binary chunk.
 */
export function planGltfMeshopt(document: unknown, maxVertices: number, binLength?: number): MeshoptPlan | null {
  const doc = document as { buffers?: unknown; bufferViews?: unknown } | null;
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.bufferViews)) return null;
  const views = doc.bufferViews as (View | null)[];
  const buffers = (Array.isArray(doc.buffers) ? doc.buffers : []) as (DeclaredBuffer | null)[];
  const compressed = views.map((view, i) => meshoptObject(view, i));
  if (compressed.every((c) => c === null)) return null;

  // Whether each buffer has bytes in the file. Only a fallback buffer may have none.
  const backed = buffers.map((buffer, i) => {
    if (!whole(buffer?.byteLength)) badMeshopt('A buffer has an invalid length.');
    if (typeof buffer.uri === 'string') return true;
    if (i === 0 && binLength !== undefined && binLength >= buffer.byteLength) return true;
    if (!isMeshoptFallback(buffer)) badMeshopt('A buffer has no data in the file.');
    return false;
  });

  const limit = maxVertices * DECODED_BYTES_PER_VERTEX;
  const streams: MeshoptStream[] = [];
  const needed = new Set<number>();
  const newBuffers: Record<string, unknown>[] = [];
  let decodedBytes = 0;

  const newViews = views.map((view, index) => {
    const at = `Buffer view ${index}`;
    const parent = whole(view?.buffer) ? buffers[view.buffer] : undefined;
    const start = view?.byteOffset ?? 0;
    if (!view || !parent || !whole(start) || !whole(view.byteLength) || start + view.byteLength > (parent.byteLength as number)) {
      badMeshopt(`${at} extends beyond its buffer.`);
    }
    const found = compressed[index];
    if (!found) {
      if (!backed[view.buffer as number]) badMeshopt(`${at} is not compressed but its buffer has no data in the file.`);
      needed.add(view.buffer as number);
      return view;
    }
    const { name, ext } = found;
    const { buffer: source, byteLength, byteStride, count, mode } = ext;
    const byteOffset = ext.byteOffset ?? 0;
    if (!whole(source) || !buffers[source] || !backed[source]) badMeshopt(`${at} names a compressed buffer that has no data in the file.`);
    if (!whole(byteOffset) || !whole(byteLength) || byteOffset + byteLength > (buffers[source].byteLength as number)) {
      badMeshopt(`${at} has compressed data that extends beyond its buffer.`);
    }
    if (mode !== 'ATTRIBUTES' && mode !== 'TRIANGLES' && mode !== 'INDICES') badMeshopt(`${at} names an unknown compression mode.`);
    if (!whole(count) || count === 0) badMeshopt(`${at} declares an invalid element count.`);
    if (mode === 'TRIANGLES' && count % 3 !== 0) badMeshopt(`${at} declares a triangle index count that is not a multiple of 3.`);
    const strideAllowed = whole(byteStride)
      && (mode === 'ATTRIBUTES' ? byteStride > 0 && byteStride <= 256 && byteStride % 4 === 0 : byteStride === 2 || byteStride === 4);
    if (!strideAllowed) badMeshopt(`${at} declares a byte stride that ${mode} data does not allow.`);
    const stride = byteStride as number;
    if (view.byteStride !== undefined && view.byteStride !== stride) badMeshopt(`${at} declares two different byte strides.`);
    const filter = filterOf(ext.filter, name, mode, stride, at);

    // The size limits come before the view's own length is compared: an
    // oversized count is reported as too large, whatever else is wrong with it.
    const size = count * stride;
    if (mode === 'ATTRIBUTES' && count > maxVertices) {
      throw new LoadError(
        'memory-constraint',
        `This glTF declares more than ${maxVertices} vertices in its meshopt-compressed data; it is too large to open.`,
      );
    }
    decodedBytes += size;
    if (decodedBytes > limit) {
      throw new LoadError('memory-constraint', `This glTF's meshopt-compressed data decodes to more than ${limit} bytes; it is too large to open.`);
    }
    // The view holds the decoded bytes, with at most the padding to a four-byte boundary.
    if (view.byteLength < size || view.byteLength - size > 3) badMeshopt(`${at} has a length that does not match its element count and stride.`);
    if (byteLength < leastStreamBytes(mode, count, stride)) badMeshopt(`${at} has too little compressed data for the elements it declares.`);

    if (byteLength > mostStreamBytes(size)) badMeshopt(`${at} has more compressed data than the elements it declares can need.`);

    needed.add(source);
    const target = buffers.length + newBuffers.length;
    newBuffers.push({ byteLength: size });
    streams.push({ view: index, source, byteOffset, byteLength, count, byteStride: stride, mode, filter, target });
    const { extensions: _extensions, ...rest } = view;
    return { ...rest, buffer: target, byteOffset: 0, byteLength: size };
  });

  assertPackedVertexData(doc as Record<string, unknown>, new Map(
    streams.filter((s) => s.mode === 'ATTRIBUTES' && views[s.view]!.byteStride === undefined).map((s) => [s.view, s.byteStride]),
  ));

  // A buffer no view reads after the rewrite (the compressed bytes, an empty
  // fallback) is kept at length 0, so buffer indices stay as they were.
  const read = new Set(newViews.map((view) => view.buffer));
  const kept = buffers.map((buffer, i) => ({ byteLength: read.has(i) ? buffer!.byteLength : 0 }));
  return {
    document: { ...doc, bufferViews: newViews, buffers: [...kept, ...newBuffers] },
    streams,
    needed,
  };
}
