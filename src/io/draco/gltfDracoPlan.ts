/**
 * Which glTF primitives are Draco-compressed, read from the JSON alone.
 *
 * This runs before the file is parsed and before the decoder is loaded, so a
 * file that declares more Draco vertices than the viewer opens is refused
 * without decoding anything, and a file that lists the extension but
 * compresses no primitive never loads the decoder.
 */
import { LoadError } from '../loadErrors';

export const DRACO_EXTENSION = 'KHR_draco_mesh_compression';

/** The attributes the glTF loader reads; a Draco primitive's other data is not decoded. */
const DRACO_DECODED_SEMANTICS = ['POSITION', 'NORMAL', 'COLOR_0'] as const;

export interface DracoPrimitivePlan {
  /** Index of the buffer view holding the Draco stream. */
  bufferView: number;
  /** One entry per attribute to decode: its accessor index and its id inside the stream. */
  decode: { semantic: string; accessor: number; dracoId: number }[];
  /** The POSITION accessor's declared vertex count. */
  declaredVertices: number;
}

export interface DracoPlan {
  primitives: DracoPrimitivePlan[];
  /** Every accessor a Draco primitive references: its attributes and its indices. */
  owned: Set<number>;
}

/** Refuse the file: its Draco data contradicts what the document declares. */
export function badDraco(detail: string): never {
  const message = `This glTF has invalid Draco mesh data. ${detail}`;
  throw new LoadError('malformed-file', message, message);
}

const whole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/**
 * List the Draco primitives of a glTF document, or return null when it has
 * none. Refuses a document whose Draco primitives together declare more than
 * `maxVertices` vertices.
 */
export function planGltfDraco(document: unknown, maxVertices: number): DracoPlan | null {
  const doc = document as { meshes?: unknown; accessors?: unknown; bufferViews?: unknown } | null;
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.meshes)) return null;
  const accessors = Array.isArray(doc.accessors) ? (doc.accessors as ({ count?: unknown } | null)[]) : [];
  const viewCount = Array.isArray(doc.bufferViews) ? doc.bufferViews.length : 0;
  const plan: DracoPlan = { primitives: [], owned: new Set() };
  let declared = 0;
  for (const mesh of doc.meshes as ({ primitives?: unknown } | null)[]) {
    if (!mesh || !Array.isArray(mesh.primitives)) continue;
    for (const raw of mesh.primitives as unknown[]) {
      const primitive = raw as {
        attributes?: Record<string, unknown>;
        indices?: unknown;
        extensions?: Record<string, { bufferView?: unknown; attributes?: Record<string, unknown> } | undefined>;
      } | null;
      const ext = primitive?.extensions?.[DRACO_EXTENSION];
      if (!primitive || !ext || typeof ext !== 'object') continue;
      if (!whole(ext.bufferView) || ext.bufferView >= viewCount) badDraco('A compressed primitive names a buffer view the file does not have.');
      const attributes = primitive.attributes && typeof primitive.attributes === 'object' ? primitive.attributes : {};
      const ids = ext.attributes && typeof ext.attributes === 'object' ? ext.attributes : {};
      for (const index of [...Object.values(attributes), primitive.indices]) {
        if (whole(index)) plan.owned.add(index);
      }
      const entry: DracoPrimitivePlan = { bufferView: ext.bufferView, decode: [], declaredVertices: 0 };
      for (const semantic of DRACO_DECODED_SEMANTICS) {
        const accessor = attributes[semantic];
        if (accessor === undefined) continue;
        const dracoId = ids[semantic];
        if (!whole(accessor) || !accessors[accessor]) badDraco('A compressed primitive names an accessor the file does not have.');
        if (!whole(dracoId)) badDraco(`A compressed primitive does not say where its ${semantic} data is.`);
        entry.decode.push({ semantic, accessor, dracoId });
      }
      // A primitive without POSITION places no points; the loader skips it.
      const position = entry.decode.find((d) => d.semantic === 'POSITION');
      if (!position) continue;
      const count = accessors[position.accessor]?.count;
      if (!whole(count)) badDraco('A compressed primitive declares an invalid vertex count.');
      entry.declaredVertices = count;
      declared += count;
      if (declared > maxVertices) {
        throw new LoadError(
          'memory-constraint',
          `This glTF declares more than ${maxVertices} vertices in its Draco-compressed meshes; it is too large to open.`,
        );
      }
      plan.primitives.push(entry);
    }
  }
  return plan.owned.size > 0 ? plan : null;
}
