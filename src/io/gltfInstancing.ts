/**
 * glTF GPU instancing (EXT_mesh_gpu_instancing), expanded to points.
 *
 * The extension sits on a node that holds a mesh and names accessors with one
 * TRANSLATION, ROTATION and SCALE per instance. Each instance is drawn at
 * `node world matrix * T * R * S`; one that is not given is the identity. The
 * instances belong to the node's mesh alone: its child nodes take the node's
 * transform and are placed once.
 *
 * The plan is read from the JSON, before anything is parsed or decoded: the
 * extension objects are checked and the vertices the instances emit are held
 * to the vertex limit. The transforms themselves are read, once the file is
 * parsed, from the accessors as they are, and each instance's matrix is worked
 * out in double precision when it is used, so a million instances take no
 * memory beyond the file's own values.
 *
 * A case that cannot be placed exactly is refused, with what was found.
 *
 * Pure: runs inside the parse worker.
 */

import { GLTF_FLOAT } from './gltfComponents';
import { DRACO_EXTENSION } from './draco/gltfDracoPlan';
import type { GltfAccessor } from './gltfMorph';
import { LoadError, type LoadErrorCategory } from './loadErrors';
import { listNotKeptNames } from './notKeptNames';

const INSTANCING_EXTENSION = 'EXT_mesh_gpu_instancing';

const GLTF_BYTE = 5120;
const GLTF_SHORT = 5122;

/** The attributes that place an instance, and the element type each has. */
const TRANSFORM_TYPES = { TRANSLATION: 'VEC3', ROTATION: 'VEC4', SCALE: 'VEC3' } as const;
type TransformName = keyof typeof TRANSFORM_TYPES;

/**
 * Attributes that carry data about an instance and do not place it: the
 * application's own, which glTF starts with an underscore, and per-instance
 * colours and texture coordinates.
 */
const NOT_PLACING = /^(?:_|(?:COLOR|TEXCOORD)_\d+$)/;

/**
 * How far from 1 a rotation quaternion's length may be. A quaternion rounded
 * to signed bytes, half a step on each of four components, can be 0.0079 off;
 * one cut to bytes can be twice that. Within the tolerance the quaternion is
 * scaled to unit length. Past it the value does not state a rotation.
 */
const UNIT_TOLERANCE = 0.02;

const RE_EXPORT = ' Export it again with the instances expanded to separate mesh nodes.';

function refuse(category: LoadErrorCategory, detail: string): never {
  const message = `${detail}${RE_EXPORT}`;
  throw new LoadError(category, message, message, { userFacing: true });
}

const whole = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** One node's instances, as the JSON declares them. */
export interface InstancingPlan {
  /** Instances of the node's mesh. */
  readonly count: number;
  /** Accessor index of each transform attribute the node gives. */
  readonly accessors: Readonly<Partial<Record<TransformName, number>>>;
}

export interface GltfInstancing {
  /** The instanced nodes of the scene that opens, by node index. */
  readonly nodes: ReadonlyMap<number, InstancingPlan>;
  /** Names of the per-instance attributes the cloud does not keep. */
  readonly notKept: readonly string[];
}

/** The node's instancing object, or undefined when it has none. */
function extensionOf(node: unknown): unknown {
  const extensions = isObject(node) ? node.extensions : undefined;
  return isObject(extensions) ? extensions[INSTANCING_EXTENSION] : undefined;
}

/** Check one instanced node and read how many instances it has and where their transforms are. */
function planNode(node: Json, accessors: readonly unknown[], notKept: Set<string>): InstancingPlan {
  const extension = extensionOf(node);
  const attributes = isObject(extension) ? extension.attributes : undefined;
  if (!isObject(attributes)) {
    refuse('malformed-file', `This glTF has a node whose GPU instancing (${INSTANCING_EXTENSION}) names no attributes, so its instances cannot be placed.`);
  }
  if (node.mesh === undefined) {
    refuse('malformed-file', `This glTF has GPU instancing (${INSTANCING_EXTENSION}) on a node with no mesh, so its instances are of nothing.`);
  }
  // glTF places a skinned mesh by its joints and does not apply the transform
  // of the node that holds it, while an instance is placed relative to that
  // node, so the two together have no one place.
  if (node.skin !== undefined) {
    refuse('unsupported-format', `This glTF places a skinned mesh with GPU instancing (${INSTANCING_EXTENSION}). A skin places a mesh by its joints, not by the node its instances are relative to, so where the instances are is not known.`);
  }
  const found: Partial<Record<TransformName, number>> = {};
  let first: { name: string; count: number } | undefined;
  for (const [name, index] of Object.entries(attributes)) {
    const transform = Object.hasOwn(TRANSFORM_TYPES, name) ? (name as TransformName) : undefined;
    if (!transform && !NOT_PLACING.test(name)) {
      refuse('unsupported-format', `This glTF gives its GPU instances (${INSTANCING_EXTENSION}) the attribute ${listNotKeptNames([name])}, which the format does not define, so where they are is not known.`);
    }
    const accessor = whole(index) ? accessors[index] : undefined;
    if (!whole(index) || !isObject(accessor) || !whole(accessor.count) || accessor.count === 0) {
      refuse('malformed-file', `This glTF has GPU instances (${INSTANCING_EXTENSION}) whose ${listNotKeptNames([name])} names no readable data.`);
    }
    const { count } = accessor;
    first ??= { name, count };
    if (count !== first.count) {
      refuse(
        'malformed-file',
        `This glTF gives one mesh's GPU instances (${INSTANCING_EXTENSION}) ${first.count} ${listNotKeptNames([first.name])} values and ` +
          `${count} ${listNotKeptNames([name])} values, so how many instances there are is not known.`,
      );
    }
    if (!transform) {
      notKept.add(name);
      continue;
    }
    const { componentType, type, normalized } = accessor;
    const integerRotation = transform === 'ROTATION' && normalized === true && (componentType === GLTF_BYTE || componentType === GLTF_SHORT);
    if (type !== TRANSFORM_TYPES[transform] || !(componentType === GLTF_FLOAT || integerRotation)) {
      refuse('malformed-file', `This glTF has GPU instances (${INSTANCING_EXTENSION}) whose ${transform} is in a number type the format does not allow for it.`);
    }
    found[transform] = index;
  }
  if (!first || Object.keys(found).length === 0) {
    refuse('malformed-file', `This glTF has GPU instances (${INSTANCING_EXTENSION}) with no TRANSLATION, ROTATION or SCALE, so where they are is not known.`);
  }
  return { count: first.count, accessors: found };
}

/**
 * The vertices one placing of a primitive is counted as, from the JSON. It is
 * exact for a primitive with no indices and for a Draco one, whose decoded
 * vertices all open. An indexed primitive emits the vertices its indices name,
 * which only the index data tells: it counts as one here, and the scene walk
 * counts it exactly before any point is stored. Indices that all lie past the
 * vertex data, which the format does not allow, name none and still count as one.
 */
function countedVertices(primitive: unknown, accessors: readonly unknown[]): number {
  if (!isObject(primitive) || !isObject(primitive.attributes)) return 0;
  const countOf = (index: unknown): number => {
    const accessor = whole(index) ? accessors[index] : undefined;
    return isObject(accessor) && whole(accessor.count) ? accessor.count : 0;
  };
  const count = countOf(primitive.attributes.POSITION);
  if (isObject(primitive.extensions) && primitive.extensions[DRACO_EXTENSION] !== undefined) return count;
  if (primitive.indices !== undefined) return Math.min(1, count, countOf(primitive.indices));
  // A line loop or triangle fan with too few vertices for one line or triangle draws nothing.
  const { mode } = primitive;
  return (mode === 2 || mode === 6) && count < 3 ? 0 : count;
}

/** The nodes the open places: those under the selected scene, or every node of a file with no scene. */
function openedNodes(doc: Json): number[] {
  const nodes = listOf(doc.nodes);
  const scenes = listOf(doc.scenes);
  const scene = (whole(doc.scene) ? scenes[doc.scene] : undefined) ?? scenes[0];
  if (!scene) return nodes.map((_, i) => i);
  const waiting = isObject(scene) ? [...listOf(scene.nodes)] : [];
  const seen = new Set<number>();
  while (waiting.length > 0) {
    const index = waiting.pop();
    if (!whole(index) || index >= nodes.length || seen.has(index)) continue;
    seen.add(index);
    const node = nodes[index];
    if (isObject(node)) for (const child of listOf(node.children)) waiting.push(child);
  }
  return [...seen];
}

/** The refusal of a file that emits more vertices than the limit. */
export function tooManyVertices(maxVertices: number): LoadError {
  return new LoadError(
    'memory-constraint',
    `glTF asset emits more than ${maxVertices} vertices across its nodes; it is too large to open.`,
  );
}

/**
 * Plan the instances of the scene that opens, or return null when it has none.
 * Refuses a malformed extension object, and a scene whose nodes and instances
 * emit more than `maxVertices` vertices by the counts the JSON declares.
 */
export function planGltfInstancing(document: unknown, maxVertices: number): GltfInstancing | null {
  if (!isObject(document) || !listOf(document.nodes).some((node) => extensionOf(node) !== undefined)) return null;
  const nodes = listOf(document.nodes);
  const accessors = listOf(document.accessors);
  const meshes = listOf(document.meshes);
  const planned = new Map<number, InstancingPlan>();
  const notKept = new Set<string>();
  const perMesh = new Map<unknown, number>();
  let vertices = 0;
  for (const index of openedNodes(document)) {
    const node = nodes[index];
    if (!isObject(node)) continue;
    const plan = extensionOf(node) === undefined ? undefined : planNode(node, accessors, notKept);
    if (plan) planned.set(index, plan);
    let each = perMesh.get(node.mesh);
    if (each === undefined) {
      const mesh = whole(node.mesh) ? meshes[node.mesh] : undefined;
      each = 0;
      for (const primitive of listOf(isObject(mesh) ? mesh.primitives : undefined)) each += countedVertices(primitive, accessors);
      perMesh.set(node.mesh, each);
    }
    vertices += each * (plan?.count ?? 1);
    if (vertices > maxVertices) throw tooManyVertices(maxVertices);
  }
  return planned.size > 0 ? { nodes: planned, notKept: [...notKept] } : null;
}

/** The load warning naming the per-instance values the cloud does not keep. */
export function instancingWarning(plan: GltfInstancing | null): string | undefined {
  if (!plan || plan.notKept.length === 0) return undefined;
  const one = plan.notKept.length === 1;
  return `The glTF's per-instance attribute${one ? '' : 's'} ${listNotKeptNames(plan.notKept)} ${one ? 'is' : 'are'} not kept. Every instance is in its place.`;
}

/** Accessor indices of every node's per-instance attributes, for the modules that check accessor data. */
export function instanceAccessors(document: unknown): { name: string; accessor: number }[] {
  const out: { name: string; accessor: number }[] = [];
  for (const node of listOf(isObject(document) ? document.nodes : undefined)) {
    const extension = extensionOf(node);
    if (!isObject(extension) || !isObject(extension.attributes)) continue;
    for (const [name, accessor] of Object.entries(extension.attributes)) if (whole(accessor)) out.push({ name, accessor });
  }
  return out;
}

/** The transforms of one node's instances, as stored. */
export interface NodeInstances {
  readonly count: number;
  readonly translation: GltfAccessor | null;
  readonly rotation: GltfAccessor | null;
  /** 1 for a float rotation, 1/127 or 1/32767 for a normalised integer one. */
  readonly rotationUnit: number;
  readonly scale: GltfAccessor | null;
}

/** The parsed transforms a plan names, each checked to be finite and each rotation to be of unit length. */
export function nodeInstances(plan: InstancingPlan, accessors: readonly GltfAccessor[] | undefined): NodeInstances {
  const read = (name: TransformName): GltfAccessor | null => {
    const index = plan.accessors[name];
    if (index === undefined) return null;
    const accessor = accessors?.[index];
    const values = plan.count * (TRANSFORM_TYPES[name] === 'VEC4' ? 4 : 3);
    if (!accessor?.value || accessor.value.length < values) {
      refuse('malformed-file', `This glTF has GPU instances (${INSTANCING_EXTENSION}) whose ${name} names no readable data.`);
    }
    for (let i = 0; i < values; i++) {
      if (!Number.isFinite(accessor.value[i])) {
        refuse('malformed-file', `This glTF has a GPU instance (${INSTANCING_EXTENSION}) whose ${name} is not a finite number.`);
      }
    }
    return accessor;
  };
  const rotation = read('ROTATION');
  const stored = rotation?.value;
  const rotationUnit = stored instanceof Int8Array ? 1 / 127 : stored instanceof Int16Array ? 1 / 32767 : 1;
  const out: NodeInstances = { count: plan.count, translation: read('TRANSLATION'), rotation, rotationUnit, scale: read('SCALE') };
  if (rotation) {
    const q: Quaternion = [0, 0, 0, 0];
    for (let i = 0; i < plan.count; i++) {
      const length = storedRotation(out, i, q);
      if (Math.abs(length - 1) > UNIT_TOLERANCE) {
        refuse('malformed-file', `This glTF has a GPU instance (${INSTANCING_EXTENSION}) whose ROTATION has a length of ${length.toPrecision(3)}. A rotation has a length of 1.`);
      }
    }
  }
  return out;
}

type Quaternion = [number, number, number, number];

/** Read instance `i`'s quaternion into `q` as xyzw and return its length. */
function storedRotation(instances: NodeInstances, i: number, q: Quaternion): number {
  const values = instances.rotation!.value;
  // max(c / 127, -1) and max(c / 32767, -1), the format's rule for signed normalised integers.
  for (let k = 0; k < 4; k++) q[k] = instances.rotationUnit === 1 ? values[i * 4 + k] : Math.max(values[i * 4 + k] * instances.rotationUnit, -1);
  return Math.hypot(q[0], q[1], q[2], q[3]);
}

const scratch: Quaternion = [0, 0, 0, 1];

/**
 * The matrix that places instance `i`: `world * T * R * S`, 16 column-major
 * values in double precision, written into `out` and returned.
 */
export function instanceMatrix(instances: NodeInstances, i: number, world: readonly number[], out: number[]): number[] {
  const t = instances.translation?.value;
  const s = instances.scale?.value;
  let x = 0, y = 0, z = 0, w = 1;
  if (instances.rotation) {
    const length = storedRotation(instances, i, scratch);
    x = scratch[0] / length;
    y = scratch[1] / length;
    z = scratch[2] / length;
    w = scratch[3] / length;
  }
  const o = i * 3;
  const sx = s ? s[o] : 1, sy = s ? s[o + 1] : 1, sz = s ? s[o + 2] : 1;
  const tx = t ? t[o] : 0, ty = t ? t[o + 1] : 0, tz = t ? t[o + 2] : 0;
  // The columns of R * S.
  const ax = (1 - 2 * (y * y + z * z)) * sx, ay = 2 * (x * y + z * w) * sx, az = 2 * (x * z - y * w) * sx;
  const bx = 2 * (x * y - z * w) * sy, by = (1 - 2 * (x * x + z * z)) * sy, bz = 2 * (y * z + x * w) * sy;
  const cx = 2 * (x * z + y * w) * sz, cy = 2 * (y * z - x * w) * sz, cz = (1 - 2 * (x * x + y * y)) * sz;
  for (let row = 0; row < 3; row++) {
    const m0 = world[row], m1 = world[row + 4], m2 = world[row + 8];
    out[row] = m0 * ax + m1 * ay + m2 * az;
    out[row + 4] = m0 * bx + m1 * by + m2 * bz;
    out[row + 8] = m0 * cx + m1 * cy + m2 * cz;
    out[row + 12] = m0 * tx + m1 * ty + m2 * tz + world[row + 12];
  }
  out[3] = out[7] = out[11] = 0;
  out[15] = 1;
  return out;
}
