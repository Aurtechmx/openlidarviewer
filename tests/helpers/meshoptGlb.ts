/**
 * Builds meshopt-compressed glTF and GLB files in memory for tests, with the
 * encoder in the installed meshoptimizer package. Nothing here ships in the
 * app: the app holds only a decoder, from three's copy of the library.
 *
 * The files are laid out as gltfpack writes them: the compressed streams in
 * the first buffer, and every compressed view pointing at a fallback buffer
 * that holds the decoded layout and, by default, no data.
 */
import { MeshoptEncoder } from 'meshoptimizer/encoder';
import { assembleGlb } from './dracoGlb';

export const EXT = 'EXT_meshopt_compression';
export const KHR = 'KHR_meshopt_compression';
export type MeshoptName = typeof EXT | typeof KHR;

const pad4 = (n: number): number => Math.ceil(n / 4) * 4;
const bytesOf = (a: ArrayBufferView): Uint8Array => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

export interface StreamSpec {
  /** The bytes to compress, already passed through the filter's encoder when `filter` is set. */
  stored: ArrayBufferView;
  /** The bytes the view decodes to; the same as `stored` without a filter. Written only to a fallback with data. */
  decoded?: ArrayBufferView;
  count: number;
  stride: number;
  mode?: 'ATTRIBUTES' | 'TRIANGLES' | 'INDICES';
  filter?: string;
}

export interface FileOptions {
  container?: 'glb' | 'gltf';
  /** Whether the fallback buffer carries the decoded bytes. */
  fallbackData?: boolean;
  required?: boolean;
}

type Json = Record<string, unknown>;

/** The compression settings of a view, for tests that change one. */
export interface MeshoptSettings {
  buffer: unknown; byteOffset?: unknown; byteLength: unknown; byteStride: unknown; count: unknown; mode: unknown; filter?: unknown;
}

export class MeshoptFile {
  readonly views: Json[] = [];
  readonly accessors: Json[] = [];
  /** Fields merged into the document last. */
  readonly extra: Json = {};
  private readonly streams: { at: number; bytes: Uint8Array }[] = [];
  private length = 0;
  private readonly decoded: { at: number; bytes: Uint8Array }[] = [];
  private decodedLength = 0;

  readonly name: MeshoptName;

  private constructor(name: MeshoptName) {
    this.name = name;
  }

  static async create(name: MeshoptName = EXT): Promise<MeshoptFile> {
    await MeshoptEncoder.ready;
    return new MeshoptFile(name);
  }

  private append(bytes: Uint8Array): number {
    const at = this.length;
    this.streams.push({ at, bytes });
    this.length = pad4(at + bytes.length);
    return at;
  }

  /** Add a compressed view; returns its index. KHR attribute streams use version 1 of the codec, EXT ones version 0. */
  view(spec: StreamSpec): number {
    const mode = spec.mode ?? 'ATTRIBUTES';
    const stored = bytesOf(spec.stored);
    const bytes = MeshoptEncoder.encodeGltfBuffer(stored, spec.count, spec.stride, mode, this.name === KHR ? 1 : 0);
    const byteOffset = this.append(bytes);
    const byteLength = spec.count * spec.stride;
    const settings: MeshoptSettings = {
      buffer: 0, byteOffset, byteLength: bytes.length, byteStride: spec.stride, count: spec.count, mode,
      ...(spec.filter ? { filter: spec.filter } : {}),
    };
    this.views.push({
      buffer: 1, byteOffset: this.decodedLength, byteLength,
      ...(mode === 'ATTRIBUTES' ? { byteStride: spec.stride } : {}),
      extensions: { [this.name]: settings },
    });
    this.decoded.push({ at: this.decodedLength, bytes: bytesOf(spec.decoded ?? spec.stored) });
    this.decodedLength += pad4(byteLength);
    return this.views.length - 1;
  }

  /** Add an uncompressed view in the first buffer; returns its index. */
  plainView(data: ArrayBufferView): number {
    this.views.push({ buffer: 0, byteOffset: this.append(bytesOf(data)), byteLength: data.byteLength });
    return this.views.length - 1;
  }

  accessor(bufferView: number, componentType: number, type: string, count: number, more: Json = {}): number {
    this.accessors.push({ bufferView, componentType, type, count, ...more });
    return this.accessors.length - 1;
  }

  settings(view: number): MeshoptSettings {
    return (this.views[view].extensions as Record<string, MeshoptSettings>)[this.name];
  }

  /** The compressed bytes of a view, to damage in place. */
  stream(view: number): Uint8Array {
    return this.streams.find((s) => s.at === this.settings(view).byteOffset)!.bytes;
  }

  /** The file, with `rest` (meshes, nodes and the like) in its document. */
  build(rest: Json, { container = 'glb', fallbackData = false, required = true }: FileOptions = {}): ArrayBuffer {
    const packed = new Uint8Array(this.length);
    for (const s of this.streams) packed.set(s.bytes, s.at);
    const plain = new Uint8Array(this.decodedLength);
    for (const d of this.decoded) plain.set(d.bytes, d.at);
    const uri = (bytes: Uint8Array): string => `data:application/octet-stream;base64,${Buffer.from(bytes).toString('base64')}`;
    const doc = {
      asset: { version: '2.0' },
      extensionsUsed: [this.name],
      ...(required ? { extensionsRequired: [this.name] } : {}),
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      buffers: [
        { byteLength: packed.length, ...(container === 'gltf' ? { uri: uri(packed) } : {}) },
        { byteLength: plain.length, extensions: { [this.name]: { fallback: true } }, ...(fallbackData ? { uri: uri(plain) } : {}) },
      ],
      bufferViews: this.views,
      accessors: this.accessors,
      ...rest,
      ...this.extra,
    };
    if (container === 'glb') return assembleGlb(doc, packed);
    return new TextEncoder().encode(JSON.stringify(doc)).buffer as ArrayBuffer;
  }
}

/** A file with one float32 POSITION stream and no filter, drawn as points. */
export async function floatPoints(positions: Float32Array, name: MeshoptName = EXT): Promise<{ file: MeshoptFile; view: number; rest: Json }> {
  const file = await MeshoptFile.create(name);
  const count = positions.length / 3;
  const view = file.view({ stored: positions, count, stride: 12 });
  const position = file.accessor(view, 5126, 'VEC3', count);
  return { file, view, rest: { meshes: [{ primitives: [{ attributes: { POSITION: position }, mode: 0 }] }] } };
}
