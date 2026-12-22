/**
 * The Draco decoder, instantiated once from files that ship inside the app.
 *
 * The JavaScript glue is draco3d's own decoder build and the WebAssembly
 * binary is embedded as base64 (`dracoDecoderWasm.ts`), the way the LAZ
 * decoder is. Handing the glue the bytes means it never resolves a decoder
 * URL: no fetch, no script load, no worker. The page's policy already allows
 * compiling WebAssembly ('wasm-unsafe-eval'), and the glue uses neither `eval`
 * nor `new Function`.
 */
import createDecoderModule from 'draco3d/draco_decoder_nodejs.js';
import { DRACO_DECODER_WASM_BASE64 } from './dracoDecoderWasm';

/** A Draco geometry held in the decoder's memory. */
export interface DracoGeometry {
  num_points(): number;
}

export interface DracoAttribute {
  /** 0 when the stream has no attribute with the id asked for. */
  ptr: number;
  num_components(): number;
  /** The stored component type, one of the module's DT_* values. */
  data_type(): number;
  /** The attribute type, such as the module's POSITION value. */
  attribute_type(): number;
}

/** Reads the quantisation a decoded attribute was stored with. */
export interface DracoQuantization {
  /** False when the attribute is not quantised. */
  InitFromAttribute(attribute: DracoAttribute): boolean;
  quantization_bits(): number;
  /** The extent the quantised values span, in the attribute's units. */
  range(): number;
  /** The value quantised to 0 on component `axis`. */
  min_value(axis: number): number;
}

export interface DracoStatus {
  ok(): boolean;
}

export interface DracoDecoder {
  GetEncodedGeometryType(data: Int8Array): number;
  /** Keep the attribute type's quantised integers, and the transform that reads them, in the decoded geometry. */
  SkipAttributeTransform(attributeType: number): void;
  DecodeArrayToMesh(data: Int8Array, byteLength: number, out: DracoGeometry): DracoStatus;
  DecodeArrayToPointCloud(data: Int8Array, byteLength: number, out: DracoGeometry): DracoStatus;
  GetAttributeByUniqueId(geometry: DracoGeometry, id: number): DracoAttribute;
  GetAttributeDataArrayForAllPoints(
    geometry: DracoGeometry, attribute: DracoAttribute, dataType: number, byteLength: number, pointer: number,
  ): boolean;
}

/** The part of the Emscripten module this app calls. */
export interface DracoModule {
  TRIANGULAR_MESH: number;
  POINT_CLOUD: number;
  DT_INT8: number;
  DT_UINT8: number;
  DT_INT16: number;
  DT_UINT16: number;
  DT_INT32: number;
  DT_UINT32: number;
  /** The POSITION attribute type. */
  POSITION: number;
  DT_FLOAT32: number;
  HEAPU8: Uint8Array;
  Decoder: new () => DracoDecoder;
  Mesh: new () => DracoGeometry;
  PointCloud: new () => DracoGeometry;
  AttributeQuantizationTransform: new () => DracoQuantization;
  destroy(object: object): void;
  _malloc(byteLength: number): number;
  _free(pointer: number): void;
}

function wasmBinary(): Uint8Array<ArrayBuffer> {
  const binary = atob(DRACO_DECODER_WASM_BASE64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** What bounds the growth of one module's memory. */
interface MemoryGuard {
  /** The most bytes the memory may grow to, or null for no limit. */
  limit: number | null;
  /** True once a growth past the limit was refused. The module aborts then. */
  refused: boolean;
}

const WASM_PAGE_BYTES = 65536;
const guards = new WeakMap<DracoModule, MemoryGuard>();
let dracoModule: Promise<DracoModule> | undefined;

/** Make `memory` refuse to grow past the guard's limit, as an engine out of memory does. */
function guardMemory(memory: WebAssembly.Memory, guard: MemoryGuard): void {
  const grow = memory.grow.bind(memory);
  memory.grow = (pages: number): number => {
    if (guard.limit !== null && memory.buffer.byteLength + pages * WASM_PAGE_BYTES > guard.limit) {
      guard.refused = true;
      throw new RangeError('The Draco decoder reached its memory limit.');
    }
    return grow(pages);
  };
}

async function startDecoder(): Promise<DracoModule> {
  const guard: MemoryGuard = { limit: null, refused: false };
  // The glue asks for the instance through this hook, which is where the
  // decoder's memory can be reached: the glue does not expose it.
  const instantiated = new Promise<DracoModule>((resolve, reject) => {
    const instantiateWasm = (imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance) => void): object => {
      WebAssembly.instantiate(wasmBinary(), imports).then(({ instance }) => {
        for (const value of Object.values(instance.exports)) {
          if (value instanceof WebAssembly.Memory) guardMemory(value, guard);
        }
        receive(instance);
      }).catch(reject);
      return {};
    };
    (createDecoderModule({ instantiateWasm }) as Promise<DracoModule>).then(resolve, reject);
  });
  const draco = await instantiated;
  guards.set(draco, guard);
  return draco;
}

/** The decoder module, instantiated on first use and reused after. A failed start is retried. */
export function getDracoDecoder(): Promise<DracoModule> {
  dracoModule ??= startDecoder().catch((err: unknown) => {
    dracoModule = undefined;
    throw err;
  });
  return dracoModule;
}

/** True once the module was refused memory. It has aborted, and nothing it holds can be freed. */
export function dracoMemoryRefused(draco: DracoModule): boolean {
  return guards.get(draco)?.refused === true;
}

/**
 * Run `decode`, which must not yield, with the module's memory held to
 * `limitBytes`. Memory the module already has stays usable. Returns
 * `overLimit: true` when the decoder asked for more: the module has aborted,
 * nothing it holds may be used or freed, and the next {@link getDracoDecoder}
 * starts a fresh one, so the memory is released.
 */
export function withDracoMemoryLimit<T>(
  draco: DracoModule, limitBytes: number, decode: () => T,
): { overLimit: true } | { overLimit: false; value: T } {
  const guard = guards.get(draco);
  if (!guard) return { overLimit: false, value: decode() };
  guard.limit = limitBytes;
  try {
    const value = decode();
    if (!guard.refused) return { overLimit: false, value };
  } catch (err) {
    if (!guard.refused) throw err;
  } finally {
    guard.limit = null;
  }
  dracoModule = undefined;
  return { overLimit: true };
}
