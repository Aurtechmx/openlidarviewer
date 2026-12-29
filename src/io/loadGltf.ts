/**
 * glTF / GLB loader.
 *
 * Reads a (binary) glTF asset with `@loaders.gl/gltf`, walks every node in the
 * scene graph applying world transforms, and concatenates the mesh-primitive
 * vertices into a single point set: every `POSITION` vertex of an unindexed
 * primitive, and each vertex an indexed primitive references, once. A node
 * with GPU instances (`gltfInstancing.ts`) places its mesh once per instance.
 *
 * Morph targets with nonzero weights are applied first (`gltfMorph.ts`), then
 * a skin's rest pose (`gltfSkin.ts`): the cloud is the static shape the file
 * gives.
 *
 * Node transforms are applied in double precision and the result recentred
 * about its floored-min origin before the float32 downcast, like every other
 * loader: a node can translate a mesh to survey coordinates (500000,
 * 5000000), where float32 steps are 0.5 m.
 */

import { parse } from '@loaders.gl/core';
import { loadGltfDracoDecode } from './draco/lazyChunks';
import { loadGltfMeshoptDecode } from './meshopt/lazyChunks';
import { NO_EXPONENT, isMeshoptFallback, planGltfMeshopt, type MeshoptPlan } from './meshopt/gltfMeshoptPlan';
import { GLTF_COMPONENT_BYTES, GLTF_TYPE_COMPONENTS } from './gltfComponents';
import { GLTFLoader, postProcessGLTF } from '@loaders.gl/gltf';
import { LOCAL_ONLY_LOADER_OPTIONS } from './loaderConfig';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { ATTR_COLOUR_INVALID, PointCloud, type CloudMetadata, type DracoPositionStep, type SourceFloat32Step, type StoredPositionStep } from '../model/PointCloud';
import { formatSpecificationCrs } from '../geo/CoordinateTypes';
import { sanitizeAndRecenter, withLoadWarning } from './sanitizeCloud';
import { coarserFloat32Step, largestFloat32Steps, placedFloat32Step } from './sourceFloat32';
import { authoredNormals } from './authoredNormals';
import type { SourceFormat } from './sniffFormat';
import { LoadError } from './loadErrors';
import type { SourceAlphaFacts } from './sourceSpectral';
import { DRACO_EXTENSION, planGltfDraco } from './draco/gltfDracoPlan';
import { accessorReader, addPositionDeltas, morphedNormals, primitiveMorph, type GltfAccessor, type PrimitiveMorph, type ReadValue } from './gltfMorph';
import {
  instanceMatrix, instancingWarning, nodeInstances, planGltfInstancing, tooManyVertices, type InstancingPlan, type NodeInstances,
} from './gltfInstancing';
import { primitiveSkin, skinGraph, skinMatrix, type PrimitiveSkin, type SkinGraph } from './gltfSkin';

/** A postprocessed glTF node — only the fields this loader touches. */
interface GltfNode {
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  children?: GltfNode[];
  mesh?: GltfMesh;
  weights?: unknown;
  /** The skin, as the parser leaves it: the skin object, or its index. */
  skin?: unknown;
}

/** A postprocessed glTF mesh. */
interface GltfMesh {
  primitives: GltfPrimitive[];
  weights?: unknown;
}

/** A postprocessed glTF mesh primitive with typed-array attribute values. */
interface GltfPrimitive {
  attributes: Record<
    string,
    { value: ArrayLike<number>; size?: number; components?: number } | undefined
  >;
  /** The index accessor, when the primitive is indexed. */
  indices?: { value: ArrayLike<number> };
  extensions?: Record<string, unknown>;
  /** Morph targets, still as accessor indices. */
  targets?: unknown;
  /**
   * The resolved material; only what decides a vertex's opacity is read: the
   * alpha mode and cutoff, the base colour factor's alpha, and whether a base
   * colour texture is bound (its texels are not decoded).
   */
  material?: {
    alphaMode?: unknown;
    alphaCutoff?: unknown;
    pbrMetallicRoughness?: { baseColorFactor?: unknown; baseColorTexture?: unknown };
  };
}

/**
 * sRGB OETF (IEC 61966-2-1) for one linear value, clamped to [0, 1]: the
 * inverse of the EOTF `render/colorEncode.ts` applies on upload, kept here so
 * the loader does not import from the render layer.
 * `tests/loadGltfColourNormals.test.ts` checks the round trip through that EOTF.
 */
function linearToSrgb(v: number): number {
  const x = v < 0 ? 0 : v > 1 ? 1 : v;
  return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

/** Build the local transform of a node from either `matrix` or its TRS parts. */
function localMatrix(node: GltfNode): Matrix4 {
  const m = new Matrix4();
  if (node.matrix?.length === 16) {
    // glTF matrices are column-major; three's `fromArray` reads column-major.
    m.fromArray(node.matrix);
    return m;
  }
  // Compose from translation/rotation/scale. `Matrix4.compose` reads three's
  // private fields, so real Vector3 / Quaternion instances are required —
  // plain object literals produce a NaN matrix.
  const t = node.translation ?? [0, 0, 0];
  const r = node.rotation ?? [0, 0, 0, 1];
  const s = node.scale ?? [1, 1, 1];
  m.compose(
    new Vector3(t[0], t[1], t[2]),
    new Quaternion(r[0], r[1], r[2], r[3]),
    new Vector3(s[0], s[1], s[2]),
  );
  return m;
}

/**
 * Depth cap for the node walk. The glTF spec requires the node hierarchy to be
 * a tree ("nodes must not form loops"), so no conforming asset comes near this
 * — a 64-deep rig is already extraordinary. The cap exists only so a malformed
 * or hostile file fails with a sentence that names the problem instead of a
 * bare `RangeError: Maximum call stack size exceeded` from a cyclic `children`
 * graph, which reads as a viewer crash rather than a bad asset. Deliberately
 * not a full graph validation: the failure mode we owe the user a name for is
 * the runaway recursion, not an inventory of which nodes formed the cycle.
 */
const MAX_NODE_DEPTH = 256;

/**
 * Most vertices one glTF open emits. Mesh reuse is legal, so a small file can
 * place one mesh under many nodes; the total is bounded here rather than by
 * the file size. It matches the per-tile PNTS ceiling (`MAX_PNTS_TILE_POINTS`):
 * twice the display point budget, and at most 312 MB across the float64
 * positions, sRGB colours and float32 normals staged for it (the float32
 * positions the cloud keeps are a further 96 MB). The total is
 * summed from the primitives' vertex counts before any of them is staged.
 */
export const MAX_GLTF_VERTICES = 8_000_000;

/** State shared across one scene walk. */
interface NodeWalk {
  /** Nodes already walked; glTF forbids a node having two parents. */
  visited: Set<GltfNode>;
  maxVertices: number;
  /** Every primitive the walk emits, in order, with its node's world matrix. */
  placed: PlacedPrimitive[];
  /** Sum of the placed primitives' vertex counts, each times its instances. */
  vertexCount: number;
  /** The planned instances of each instanced node. */
  instancing: ReadonlyMap<GltfNode, InstancingPlan>;
  /** The postprocessed accessors, which morph targets name by index. */
  accessors?: GltfAccessor[];
  /** The node graph skin joints are found in. */
  skins: SkinGraph<GltfNode>;
}

/** One mesh primitive under one node, as the walk found it. */
interface PlacedPrimitive {
  primitive: GltfPrimitive;
  /** Value `i` of the primitive's POSITION. */
  position: ReadValue;
  world: Matrix4;
  /** Vertices emitted for each instance: the referenced ones. */
  vertexCount: number;
  /** Vertices in the POSITION accessor. */
  sourceCount: number;
  /** Source index of each emitted vertex, ascending; `null` when every vertex is emitted. */
  used: Uint32Array | null;
  /** Nonzero-weight morph targets under this node, or null. */
  morph: PrimitiveMorph | null;
  /** The node's skin, or null. When set it places the vertices and `world` is not used. */
  skin: PrimitiveSkin | null;
  /** The node's instances, each placed relative to `world`, or null for the one placing at `world`. */
  instances: NodeInstances | null;
}

/** How many times a primitive is placed under its node. */
const copiesOf = (p: PlacedPrimitive): number => p.instances?.count ?? 1;

/** The matrix of one placing of an unskinned primitive; an instance's is written into `out`. */
function placing(p: PlacedPrimitive, copy: number, out: number[]): number[] {
  return p.instances ? instanceMatrix(p.instances, copy, p.world.elements, out) : p.world.elements;
}

/**
 * The vertices an indexed primitive references, each once, in accessor order;
 * `null` when the primitive is not indexed or references every vertex. A
 * vertex no index names is not part of the mesh, so it is not a point: one
 * stray vertex would otherwise set the bounds. An index past the accessor
 * names no vertex and is ignored.
 *
 * A Draco primitive's indices live only in its compressed stream, which the
 * decode step does not unpack (it empties that accessor), so all of its
 * decoded vertices are kept, as before.
 */
function referencedVertices(primitive: GltfPrimitive, sourceCount: number): Uint32Array | null {
  const indices = primitive.indices?.value;
  if (!indices || primitive.extensions?.[DRACO_EXTENSION]) return null;
  const seen = new Uint8Array(sourceCount);
  let used = 0;
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i];
    if (v >= 0 && v < sourceCount && seen[v] === 0) {
      seen[v] = 1;
      used++;
    }
  }
  if (used === sourceCount) return null;
  const out = new Uint32Array(used);
  for (let v = 0, k = 0; v < sourceCount; v++) if (seen[v] === 1) out[k++] = v;
  return out;
}

/** Output arrays sized from the walk's vertex total, and the cursor into them. */
interface Staging {
  /** Transformed vertex positions in double precision, xyz per vertex. */
  xyz: Float64Array;
  /** sRGB colour bytes, rgb per vertex. */
  rgb: Uint8Array | null;
  /** ATTR_COLOUR_INVALID for each vertex whose COLOR_0 is not a number; null while there is none. */
  invalid: Uint8Array | null;
  /** Unit normals, xyz per vertex. */
  nrm: Float32Array | null;
  /** The normal channel was dropped because a transform leaves a normal no direction. */
  normalsFlattened: boolean;
  /** Vertices written so far. */
  at: number;
  /** Vertices drawn see-through: effective alpha below 1 under a BLEND material. */
  translucent: number;
  /** Vertices a MASK material hides: effective alpha below its alpha cutoff. */
  masked: number;
  /** Vertices under a BLEND or MASK material with a base colour texture, whose alpha is not read. */
  textured: number;
  /** A counted vertex had a COLOR_0 alpha below 1. */
  vertexAlpha: boolean;
  /** A counted vertex had a material base colour factor alpha below 1. */
  materialOpacity: boolean;
}

const NORMALS_FLATTENED =
  "The glTF's normals are not kept: a node, instance or joint transform, such as a scale of 0, leaves some of them no direction.";

/** The load warning for vertices whose transparency the cloud does not keep. */
function gltfAlphaWarning(out: Staging, total: number): string {
  const from = out.vertexAlpha && out.materialOpacity
    ? 'COLOR_0 alpha and material opacity'
    : out.materialOpacity ? 'material opacity' : 'COLOR_0 alpha';
  const parts: string[] = [];
  if (out.translucent > 0) {
    parts.push(`${out.translucent} of ${total} glTF vertices are see-through under a BLEND material (from ${from}).`);
  }
  if (out.masked > 0) {
    parts.push(`${out.masked} of ${total} glTF vertices fall below a MASK material's alpha cutoff, so the asset hides them (from ${from}).`);
  }
  if (out.textured > 0) {
    parts.push(`${out.textured} of ${total} glTF vertices use a BLEND or MASK material with a base colour texture whose alpha is not read, so they may be see-through or hidden.`);
  }
  parts.push('Their geometry and RGB are kept; their transparency is not, and exports do not write it.');
  return parts.join(' ');
}

/** The material's alpha mode, cutoff and base colour factor alpha, per glTF 2.0 defaults. */
function materialAlpha(material: GltfPrimitive['material']): { mode: 'OPAQUE' | 'BLEND' | 'MASK'; cutoff: number; factor: number; textured: boolean } {
  const mode = material?.alphaMode === 'BLEND' || material?.alphaMode === 'MASK' ? material.alphaMode : 'OPAQUE';
  // alphaCutoff defaults to 0.5; baseColorFactor defaults to [1, 1, 1, 1].
  const cutoff = typeof material?.alphaCutoff === 'number' && Number.isFinite(material.alphaCutoff) ? material.alphaCutoff : 0.5;
  const f = material?.pbrMetallicRoughness?.baseColorFactor;
  const a = Array.isArray(f) && typeof f[3] === 'number' && Number.isFinite(f[3]) ? f[3] : 1;
  const factor = a < 0 ? 0 : a > 1 ? 1 : a;
  const textured = material?.pbrMetallicRoughness?.baseColorTexture != null;
  return { mode, cutoff, factor, textured };
}

/** Refuse a node reached a second time in one walk. */
function notATree(): Error {
  return new Error(
    'glTF node hierarchy is not a tree: a node is reached more than once, so the ' +
      "asset's node graph is cyclic or malformed (the glTF spec requires each node to have at most one parent).",
  );
}

/**
 * The Draco position quantisation step in the scan's units: each placed
 * primitive's step times the length its node transform, or each instance's,
 * gives a unit step along each local axis. One value when every axis of every
 * primitive agrees, else the largest, flagged as such. Undefined when no
 * placed primitive's positions were quantised.
 */
function placedDracoStep(
  placed: readonly PlacedPrimitive[], steps: ReadonlyMap<number, number>, accessors: readonly GltfAccessor[] | undefined,
): DracoPositionStep | undefined {
  const byAccessor = new Map<GltfAccessor, number>();
  for (const [index, step] of steps) {
    const accessor = accessors?.[index];
    if (accessor) byAccessor.set(accessor, step);
  }
  let largest = 0;
  let smallest = Infinity;
  const scratch = new Array<number>(16);
  for (const p of placed) {
    const step = byAccessor.get(p.primitive.attributes.POSITION as GltfAccessor);
    if (step === undefined || p.vertexCount === 0) continue;
    for (let copy = 0; copy < copiesOf(p); copy++) {
      const e = placing(p, copy, scratch);
      for (let axis = 0; axis < 3; axis++) {
        const s = step * Math.hypot(e[axis * 4], e[axis * 4 + 1], e[axis * 4 + 2]);
        if (!Number.isFinite(s)) return undefined;
        largest = Math.max(largest, s);
        smallest = Math.min(smallest, s);
      }
    }
  }
  if (!(largest > 0)) return undefined;
  return { step: largest, largestAxis: largest - smallest > largest * 1e-9 };
}

/** The step an integer POSITION accessor stores its values at, in the accessor's units; undefined for float. */
function integerStep(accessor: GltfAccessor): number | undefined {
  const v = accessor.value;
  if (v instanceof Float32Array) return undefined;
  if (!accessor.normalized) return 1;
  if (v instanceof Int8Array) return 1 / 127;
  if (v instanceof Uint8Array) return 1 / 255;
  if (v instanceof Int16Array) return 1 / 32767;
  return 1 / 65535;
}

/**
 * Steps this close to each other, relative to the larger, count as one step.
 * Skin weights sum to 1 only within a few float32 roundings (up to 1e-6, see
 * `gltfSkin.ts`), and the step is stated to three digits.
 */
const SAME_STEP = 1e-5;

/**
 * The largest step the emitted points' positions are stored at, in the scan's
 * units: one integer unit for KHR_mesh_quantization positions, 2^exponent for
 * float ones the meshopt EXPONENTIAL filter rounded (`exponents`, by accessor
 * index), each times the length the vertex's transform gives a unit step along
 * a local axis. For a skinned vertex the transform is the blend of its joints'
 * matrices. An instance's TRANSLATION that filter rounded moves every point of
 * the instance, so its step counts too, times the length the node's transform
 * gives it. A vertex no index names and a joint with no weight place no point,
 * so neither counts. Undefined when no point's position is stored at a step
 * the file states.
 */
function placedStoredStep(
  placed: readonly PlacedPrimitive[],
  exponents: ReadonlyMap<number, Int8Array> | undefined,
  accessors: readonly GltfAccessor[] | undefined,
): StoredPositionStep | undefined {
  const byAccessor = new Map<GltfAccessor, Int8Array>();
  for (const [index, values] of exponents ?? []) {
    const accessor = accessors?.[index];
    if (accessor) byAccessor.set(accessor, values);
  }
  let largest = 0;
  let smallest = Infinity;
  let finite = true;
  /** Count a stored step along one local axis of the transform `e`; NO_EXPONENT states none. */
  const count = (unit: number | undefined, exponent: number, e: readonly number[], axis: number): void => {
    if (unit === undefined && exponent === NO_EXPONENT) return;
    const o = axis * 4;
    const s = (unit ?? 2 ** exponent) * Math.sqrt(e[o] * e[o] + e[o + 1] * e[o + 1] + e[o + 2] * e[o + 2]);
    if (!Number.isFinite(s)) finite = false;
    if (s > largest) largest = s;
    if (s < smallest) smallest = s;
  };
  const scratch = new Array<number>(16);
  const instance = new Array<number>(16);
  for (const p of placed) {
    if (p.vertexCount === 0) continue;
    const accessor = p.primitive.attributes.POSITION as GltfAccessor;
    const draco = p.primitive.extensions?.[DRACO_EXTENSION] !== undefined;
    const unit = draco ? undefined : integerStep(accessor);
    const stored = unit === undefined ? byAccessor.get(accessor) : undefined;
    const moved = p.instances?.translation ? byAccessor.get(p.instances.translation) : undefined;
    if (unit === undefined && !stored && !moved) continue;
    // Integer positions under one matrix have the same step at every vertex.
    const vertices = unit !== undefined && !p.skin ? 1 : unit !== undefined || stored ? p.vertexCount : 0;
    for (let copy = 0; copy < copiesOf(p); copy++) {
      for (let axis = 0; moved && axis < 3; axis++) count(undefined, moved[copy * 3 + axis], p.world.elements, axis);
      const place = p.skin ? null : placing(p, copy, instance);
      for (let i = 0; i < vertices; i++) {
        const vertex = p.used ? p.used[i] : i;
        const e = place ?? skinMatrix(p.skin!, vertex, scratch);
        for (let axis = 0; axis < 3; axis++) count(unit, stored ? stored[vertex * 3 + axis] : 0, e, axis);
      }
    }
    if (!finite) return undefined;
  }
  if (!(largest > 0)) return undefined;
  return { step: largest, largest: largest - smallest > largest * SAME_STEP };
}

/**
 * The step of the emitted points' positions where the accessor, or the
 * TRANSLATION of the node's instances, holds 32-bit floats: the Float32 step
 * at the largest value the points use, through the transform that places them.
 * A morph delta is not counted.
 */
function placedFloatStep(placed: readonly PlacedPrimitive[]): SourceFloat32Step | undefined {
  let out: SourceFloat32Step | undefined;
  const scratch = new Array<number>(16);
  for (const p of placed) {
    if (p.vertexCount === 0) continue;
    const float = p.primitive.attributes.POSITION?.value instanceof Float32Array;
    const steps = largestFloat32Steps(float ? p.vertexCount : 0, (i, a) => p.position((p.used ? p.used[i] : i) * 3 + a), [float, float, float]);
    if (p.skin) {
      for (let i = 0; float && i < p.vertexCount; i++) {
        out = coarserFloat32Step(out, placedFloat32Step(steps, skinMatrix(p.skin, p.used ? p.used[i] : i, scratch)));
      }
      continue;
    }
    if (!p.instances) {
      out = coarserFloat32Step(out, placedFloat32Step(steps, p.world.elements));
      continue;
    }
    // An instance's points carry the step of its translation as well as their
    // own. Instances that only translate all give the points the same step.
    const moved = p.instances.translation?.value;
    const shift = moved instanceof Float32Array
      ? placedFloat32Step(largestFloat32Steps(copiesOf(p), (i, a) => moved[i * 3 + a]), p.world.elements)
      : undefined;
    const turned = p.instances.rotation !== null || p.instances.scale !== null;
    for (let copy = 0; copy < (turned ? copiesOf(p) : 1); copy++) {
      const at = placedFloat32Step(steps, turned ? placing(p, copy, scratch) : p.world.elements);
      const sum = (a: number): number => (shift?.step[a] ?? 0) + (at?.step[a] ?? 0);
      if (shift || at) out = coarserFloat32Step(out, { step: [sum(0), sum(1), sum(2)] });
    }
  }
  return out;
}

/**
 * Recursively list the mesh primitives a node and its descendants place, with
 * each node's world matrix, and refuse the walk once their summed vertex count
 * passes the cap. Nothing is staged here, so the refusal comes before any
 * output array is allocated.
 */
function collectNode(node: GltfNode, parentWorld: Matrix4, walk: NodeWalk, depth = 0): void {
  if (walk.visited.has(node)) throw notATree();
  walk.visited.add(node);
  if (depth > MAX_NODE_DEPTH) {
    throw new Error(
      `glTF node hierarchy is deeper than ${MAX_NODE_DEPTH} levels: the asset's ` +
        `node graph is cyclic or malformed (the glTF spec requires a tree).`,
    );
  }
  const world = new Matrix4().multiplyMatrices(parentWorld, localMatrix(node));

  if (node.mesh) {
    const plan = walk.instancing.get(node);
    let instances: NodeInstances | null = null;
    for (const primitive of node.mesh.primitives) {
      const posAttr = primitive.attributes.POSITION;
      if (!posAttr) continue;
      const sourceCount = Math.floor(posAttr.value.length / 3);
      const used = referencedVertices(primitive, sourceCount);
      const vertexCount = used ? used.length : sourceCount;
      const emitted = vertexCount * (plan?.count ?? 1);
      if (walk.vertexCount + emitted > walk.maxVertices) throw tooManyVertices(walk.maxVertices);
      walk.vertexCount += emitted;
      // Read only for a mesh that emits points, so what is read stays within the vertex limit.
      if (plan && vertexCount > 0) instances ??= nodeInstances(plan, walk.accessors);
      const morph = primitiveMorph(primitive, node.mesh.weights, node.weights, walk.accessors, sourceCount, DRACO_EXTENSION);
      // A skinned mesh is placed by its joints; the node's own transform is
      // not applied to it, as the format says.
      // The parser leaves `skin` undefined for an index that names no skin; that is refused, not opened unskinned.
      const skinned = Object.prototype.hasOwnProperty.call(node, 'skin');
      const skin = skinned ? primitiveSkin(node.skin, primitive, walk.skins, sourceCount, used, DRACO_EXTENSION) : null;
      // A quantized mesh (KHR_mesh_quantization) may store normalized integer
      // positions; they are decoded before the node transform, as the format says.
      walk.placed.push({ primitive, position: accessorReader(posAttr), world, vertexCount, sourceCount, used, morph, skin, instances });
    }
  }

  // A child takes the node's transform. The node's instances are of its own mesh alone.
  if (node.children) {
    for (const child of node.children) collectNode(child, world, walk, depth + 1);
  }
}

/**
 * The cofactors of a column-major 4x4 matrix's upper 3x3, row by row, then
 * the sign of its determinant: what turns a normal under that matrix. The last
 * three are the longest each row of cofactors can be, the product of the
 * lengths of the two matrix columns it is worked out from.
 */
function normalMatrix(m: readonly number[]): number[] {
  const [a, b, c, , d, e, f, , g, h, k] = m;
  const c00 = e * k - f * h, c01 = f * g - d * k, c02 = d * h - e * g;
  const c10 = c * h - b * k, c11 = a * k - c * g, c12 = b * g - a * h;
  const c20 = b * f - c * e, c21 = c * d - a * f, c22 = a * e - b * d;
  const det = a * c00 + b * c01 + c * c02;
  const la = Math.hypot(a, b, c), ld = Math.hypot(d, e, f), lg = Math.hypot(g, h, k);
  return [c00, c01, c02, c10, c11, c12, c20, c21, c22, det < 0 ? -1 : 1, ld * lg, lg * la, la * ld];
}

/**
 * Write one placed primitive's transformed positions, colours and normals into
 * the staging arrays at the cursor, one instance after another. Drops the
 * normal channel (sets it to null) when the primitive has no usable normals,
 * since a partial channel would misalign with the positions.
 */
function stagePrimitive(placed: PlacedPrimitive, out: Staging): void {
  const { primitive, position, vertexCount, sourceCount, used, morph, skin } = placed;
  // A primitive that emits no vertices is outside the vertex limit, so its
  // instances are not walked. Its normals still decide whether the channel stays.
  const copies = vertexCount > 0 ? copiesOf(placed) : 0;
  // The matrix that places source vertex `s`: the node's, the instance's, or the skin's blend for that vertex.
  const scratch: number[] = new Array<number>(16);
  const instance: number[] = new Array<number>(16);
  let place: number[] = [];
  const matrixOf = (s: number): number[] => (skin ? skinMatrix(skin, s, scratch) : place);
  const colAttr = primitive.attributes.COLOR_0;
  // postProcessGLTF reports the per-element width as `components`
  // (VEC3 = 3, VEC4 = 4); reading a VEC4 colour at a stride of 3 walks
  // the alpha channel into the next vertex's red.
  const colSize = colAttr?.components ?? colAttr?.size ?? 3;
  // glTF 2.0 defines COLOR_0 as LINEAR RGB for every component type:
  // FLOAT in [0, 1], and UNSIGNED_BYTE / UNSIGNED_SHORT, which the spec
  // requires to be `normalized`, as fractions of their type maximum. A
  // non-conforming integer accessor without the flag is read the same
  // way, since no other reading of an integer colour is meaningful.
  // Cloud colour bytes are sRGB-encoded (colorEncode.ts decodes them
  // with the EOTF on upload), so each component is normalised to [0, 1]
  // here and then encoded with the sRGB OETF. Storing the linear value
  // directly as a byte made midtones render too dark (linear 0.5 showed
  // as sRGB 128 instead of 188). Alpha is not carried. A vertex's alpha is its
  // COLOR_0 alpha (1 without one) times the material's base colour factor
  // alpha. Under OPAQUE the format ignores alpha. Under BLEND a vertex below 1
  // is see-through; under MASK one below alphaCutoff is hidden (equal to the
  // cutoff renders opaque). Both are counted, so the cloud records that its
  // appearance is lost; the points keep their geometry and RGB.
  let colScale = 1;
  if (colAttr) {
    const cv = colAttr.value;
    if (cv instanceof Uint8Array || cv instanceof Uint8ClampedArray) colScale = 1 / 255;
    else if (cv instanceof Uint16Array) colScale = 1 / 65535;
  }
  const alpha = materialAlpha(primitive.material);
  const readsVertexAlpha = colSize === 4 && alpha.mode !== 'OPAQUE';
  if (alpha.mode !== 'OPAQUE' && alpha.textured) out.textured += vertexCount * copies;
  const normAttr = primitive.attributes.NORMAL;
  // A quantized mesh (KHR_mesh_quantization) may store normals as normalized
  // signed bytes or shorts; they are decoded before morphing and the unit check.
  const norm = normAttr && morphedNormals(morph, normAttr, sourceCount, normAttr.components ?? normAttr.size ?? 3);
  const primNormals = norm ? authoredNormals(norm.values, sourceCount, norm.stride, norm.read) : undefined;
  if (primNormals) {
    // Normals transform by the inverse-transpose of the node's upper 3x3,
    // not the matrix itself: under a non-uniform scale the plain matrix
    // tilts a normal off its surface. The cofactor matrix equals
    // det * inverse-transpose, so it stays defined for a singular node; the
    // sign of det keeps a mirrored node's normals facing out. A skinned
    // vertex's normal turns with that vertex's blended matrix.
    for (let copy = 0; out.nrm && copy < copies; copy++) {
      place = placing(placed, copy, instance);
      const rigid = normalMatrix(place);
      const normals: Float32Array = out.nrm;
      const base = out.at + copy * vertexCount;
      for (let i = 0; i < vertexCount; i++) {
        const s = used ? used[i] : i;
        const [c00, c01, c02, c10, c11, c12, c20, c21, c22, sign, l0, l1, l2] = skin ? normalMatrix(matrixOf(s)) : rigid;
        const x = primNormals[s * 3];
        const y = primNormals[s * 3 + 1];
        const z = primNormals[s * 3 + 2];
        const nx = c00 * x + c10 * y + c20 * z;
        const ny = c01 * x + c11 * y + c21 * z;
        const nz = c02 * x + c12 * y + c22 * z;
        const len = Math.hypot(nx, ny, nz);
        // A singular matrix can flatten a normal to zero; it has no direction
        // left, so the channel is dropped rather than carried as non-unit. The
        // length is held against the terms it is summed from, so a small scale
        // keeps its normals and a remainder of rounding is not a direction.
        if (!(len > 1e-12 * (Math.abs(x) * l0 + Math.abs(y) * l1 + Math.abs(z) * l2))) {
          out.nrm = null;
          out.normalsFlattened = true;
          break;
        }
        const o = (base + i) * 3;
        normals[o] = (sign * nx) / len;
        normals[o + 1] = (sign * ny) / len;
        normals[o + 2] = (sign * nz) / len;
      }
    }
  } else {
    out.nrm = null;
  }

  const { xyz, rgb } = out;
  const p: [number, number, number] = [0, 0, 0];
  for (let copy = 0; copy < copies; copy++) {
    place = placing(placed, copy, instance);
    const base = out.at;
    for (let i = 0; i < vertexCount; i++) {
      // Morph deltas first, in the mesh's own frame; then the node's world
      // transform, the instance's or the skin's blend, so multi-node scans line up.
      const s = used ? used[i] : i;
      p[0] = position(s * 3);
      p[1] = position(s * 3 + 1);
      p[2] = position(s * 3 + 2);
      if (morph) addPositionDeltas(morph, s, p);
      const [x, y, z] = p;
      const e = matrixOf(s);
      const o = (base + i) * 3;
      xyz[o] = e[0] * x + e[4] * y + e[8] * z + e[12];
      xyz[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
      xyz[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];

      if (rgb) {
        if (colAttr) {
          // linearToSrgb clamps to [0, 1], so a gamut excursion or a
          // out-of-range value cannot overflow the Uint8 stride.
          rgb[o] = Math.round(255 * linearToSrgb(colAttr.value[s * colSize + 0] * colScale));
          rgb[o + 1] = Math.round(255 * linearToSrgb(colAttr.value[s * colSize + 1] * colScale));
          rgb[o + 2] = Math.round(255 * linearToSrgb(colAttr.value[s * colSize + 2] * colScale));
          if (!Number.isFinite(colAttr.value[s * colSize] + colAttr.value[s * colSize + 1] + colAttr.value[s * colSize + 2])) {
            (out.invalid ??= new Uint8Array(rgb.length / 3))[base + i] = ATTR_COLOUR_INVALID;
          }
        } else {
          // Pad with opaque white so the colour buffer stays aligned even
          // when only some primitives carry COLOR_0.
          rgb[o] = rgb[o + 1] = rgb[o + 2] = 255;
        }
      }

      if (alpha.mode !== 'OPAQUE') {
        const va = readsVertexAlpha && colAttr ? colAttr.value[s * colSize + 3] * colScale : 1;
        const effective = va * alpha.factor;
        const lost = alpha.mode === 'BLEND' ? effective < 1 : effective < alpha.cutoff;
        if (lost) {
          if (alpha.mode === 'BLEND') out.translucent++;
          else out.masked++;
          if (va < 1) out.vertexAlpha = true;
          if (alpha.factor < 1) out.materialOpacity = true;
        }
      }
    }
    out.at += vertexCount;
  }
}

const GLB_CHUNK_JSON = 0x4e4f534a;
const GLB_CHUNK_BIN = 0x004e4942;
// Chunk types loaders.gl still reads as JSON and BIN for very old files.
const GLB_CHUNK_JSON_LEGACY = 0;
const GLB_CHUNK_BIN_LEGACY = 1;

/** A malformed file, with `message` as both the reason shown and the report line. */
function malformed(message: string): never {
  throw new LoadError('malformed-file', message, message);
}


const NO_JSON_CHUNK_MESSAGE = 'This GLB has no readable JSON chunk.';

interface GlbChunks {
  /** The one JSON chunk's bytes. */
  readonly json: Uint8Array;
  /** The binary chunk's bytes, when the file has one. */
  readonly bin?: Uint8Array;
}

/**
 * The chunks of a GLB, walked exactly as loaders.gl walks them: up to the
 * header's byte length (not the file's), each chunk's length padded to four
 * bytes, unknown chunk types skipped. The admission check below reads what
 * this returns, so it judges the same document and the same binary data the
 * parser will use. A file with two JSON chunks is refused outright: the
 * parser keeps the last, and checking one document while parsing another is
 * how a declaration the file cannot back got through.
 */
function glbChunks(file: ArrayBuffer): GlbChunks {
  if (file.byteLength < 20) malformed(NO_JSON_CHUNK_MESSAGE);
  const view = new DataView(file);
  // A glTF 1.0 GLB lays its content out differently; the viewer reads only 2.0.
  if (view.getUint32(4, true) !== 2) {
    throw new LoadError('unsupported-format', UNSUPPORTED_GLTF_VERSION_MESSAGE, UNSUPPORTED_GLTF_VERSION_MESSAGE);
  }
  const total = view.getUint32(8, true);
  // The parser asserts room for one chunk header after the file header.
  if (total <= 20) malformed(NO_JSON_CHUNK_MESSAGE);
  if (total > file.byteLength) malformed('This GLB declares more bytes than the file holds.');
  let offset = 12;
  let json: Uint8Array | undefined;
  let jsonChunks = 0;
  let bin: Uint8Array | undefined;
  let binChunks = 0;
  while (offset + 8 <= total) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    offset += 8;
    const known = type === GLB_CHUNK_JSON || type === GLB_CHUNK_JSON_LEGACY || type === GLB_CHUNK_BIN || type === GLB_CHUNK_BIN_LEGACY;
    // An unknown chunk is skipped without being read, however long it claims to be.
    if (known && offset + length > file.byteLength) malformed('A GLB chunk extends beyond the file.');
    if (type === GLB_CHUNK_JSON || type === GLB_CHUNK_JSON_LEGACY) {
      jsonChunks++;
      json = new Uint8Array(file, offset, length);
    } else if (known) {
      binChunks++;
      bin = new Uint8Array(file, offset, length);
    }
    offset += 4 * Math.ceil(length / 4);
  }
  if (!json || jsonChunks !== 1) malformed(json ? 'This GLB has more than one JSON chunk.' : NO_JSON_CHUNK_MESSAGE);
  if (binChunks > 1) malformed('This GLB has more than one binary chunk.');
  return { json, bin };
}

/** True when the first non-blank byte (after an optional BOM) opens a JSON object. */
function looksLikeJsonObject(bytes: Uint8Array): boolean {
  let i = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  for (const end = Math.min(bytes.length, i + 64); i < end; i++) {
    const b = bytes[i];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
    return b === 0x7b;
  }
  return false;
}

/** The parsed glTF JSON, or null when the bytes are not JSON. */
function parseGltfJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

/**
 * URIs in `buffers` and `images` that point outside the file. A local open
 * resolves nothing outside the file: loaders.gl would otherwise fetch an
 * absolute http(s) URI, which sends a request to a host the file names
 * without the user asking. Takes the parsed glTF document (see `gltfJson`).
 * `unread` tells a listed buffer that the load never reads, which is left out.
 */
export function externalGltfUris(document: unknown, unread: (buffer: unknown, index: number) => boolean = () => false): string[] {
  const doc = document as { buffers?: unknown; images?: unknown } | null;
  if (!doc || typeof doc !== 'object') return [];
  const out: string[] = [];
  for (const list of [doc.buffers, doc.images]) {
    // glTF 1.0 keys these by id instead of listing them; read both shapes.
    const entries = Array.isArray(list) ? list : list && typeof list === 'object' ? Object.values(list) : [];
    entries.forEach((entry: unknown, index) => {
      if (list === doc.buffers && unread(entry, index)) return;
      const uri = (entry as { uri?: unknown } | null)?.uri;
      if (typeof uri === 'string' && !/^data:/i.test(uri.trim())) out.push(uri);
    });
  }
  return out;
}

const MALFORMED_DATA_URI_MESSAGE = 'This glTF embeds a buffer whose data: URI cannot be read. Re-export the model, or save it as GLB.';

function hexDigit(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

/**
 * The bytes of a `data:` URI, decoded here rather than by `fetch`: the
 * deployment's connection policy allows only same-origin and HTTPS requests,
 * so a fetched `data:` URI failed there and a self-contained glTF opened no
 * points. The URI is already in the file, so its size is bounded by the file's.
 */
export function decodeDataUri(uri: string): Uint8Array<ArrayBuffer> {
  // A fragment identifies part of the resource and is not part of its bytes.
  const trimmed = uri.trim();
  const hash = trimmed.indexOf('#');
  const v = hash === -1 ? trimmed : trimmed.slice(0, hash);
  const comma = v.indexOf(',');
  if (!/^data:/i.test(v) || comma < 0) throw new Error(MALFORMED_DATA_URI_MESSAGE);
  const meta = v.slice(5, comma);
  const body = v.slice(comma + 1);
  try {
    if (/;base64$/i.test(meta)) {
      // Percent escapes may also encode ordinary base64 characters, e.g. %2F.
      const encoded = body.includes('%') ? decodeURIComponent(body) : body;
      const bin = atob(encoded.replace(/\s+/g, ''));
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    // A percent escape represents one octet, which may be invalid UTF-8.
    // Encode literal text once, then compact escaped bytes in the same array.
    const bytes = new TextEncoder().encode(body);
    let written = 0;
    for (let i = 0; i < bytes.length; i++) {
      let value = bytes[i];
      if (value === 0x25) {
        if (i + 2 >= bytes.length) throw new Error(MALFORMED_DATA_URI_MESSAGE);
        const high = hexDigit(bytes[++i]);
        const low = hexDigit(bytes[++i]);
        if (high < 0 || low < 0) throw new Error(MALFORMED_DATA_URI_MESSAGE);
        value = high * 16 + low;
      }
      bytes[written++] = value;
    }
    return bytes.subarray(0, written);
  } catch {
    throw new Error(MALFORMED_DATA_URI_MESSAGE);
  }
}

/**
 * The only requests the glTF parser may make: a `data:` URI held in the file,
 * decoded in memory. Anything else is refused, so a reference the checks above
 * did not catch still cannot reach the network.
 */
function dataUriOnlyFetch(url: string): Promise<Response> {
  if (!/^data:/i.test(url.trim())) return Promise.reject(new Error(EXTERNAL_GLTF_MESSAGE));
  try {
    return Promise.resolve(new Response(decodeDataUri(url)));
  } catch (err) {
    return Promise.reject(err);
  }
}

/** The parts of a loaders.gl parse result this loader reads. */
interface RawGltf {
  json: { buffers?: { byteLength: number }[]; asset?: { generator?: string }; images?: unknown[]; materials?: unknown[] };
  buffers: { arrayBuffer: ArrayBuffer; byteOffset: number; byteLength: number }[];
}

/**
 * Decode a meshopt file's compressed buffer views and assemble what the parser
 * returns for a file without them: the rewritten document and the bytes of
 * each of its buffers. The parser is not run on such a file. It would
 * allocate the fallback buffer at its declared size, and the rest of what it
 * does is images and extensions this loader does not read.
 */
async function readMeshoptGltf(
  document: unknown, plan: MeshoptPlan, bin: Uint8Array | undefined, signal: AbortSignal | undefined,
): Promise<{ raw: RawGltf; exponents: ReadonlyMap<number, Int8Array> }> {
  const declared = (document as { buffers: { byteLength: number; uri?: string | null }[] }).buffers;
  const held = new Map<number, Uint8Array>();
  for (const i of plan.needed) {
    const uri = declared[i].uri;
    let bytes: Uint8Array;
    try {
      bytes = uri == null ? bin! : decodeDataUri(uri);
    } catch {
      malformed(MALFORMED_DATA_URI_MESSAGE);
    }
    if (bytes.byteLength < declared[i].byteLength) badStorage('An embedded buffer is shorter than its declared length.');
    held.set(i, bytes);
  }
  // Loaded only for a file that has meshopt streams.
  const { decodeGltfMeshopt } = await loadGltfMeshoptDecode();
  const decoded = await decodeGltfMeshopt(plan, (i) => held.get(i)!, signal);
  const json = plan.document as RawGltf['json'];
  const buffers = json.buffers!.map((_, i) => {
    const bytes = decoded.buffers.get(i) ?? held.get(i) ?? new Uint8Array(0);
    return { arrayBuffer: bytes.buffer as ArrayBuffer, byteOffset: bytes.byteOffset, byteLength: bytes.byteLength };
  });
  return { raw: { json, buffers }, exponents: decoded.positionExponents };
}

/** True when the bytes start with the GLB magic `glTF`. */
function hasGlbMagic(buffer: ArrayBuffer): boolean {
  const b = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  return b.length === 4 && b[0] === 0x67 && b[1] === 0x6c && b[2] === 0x54 && b[3] === 0x46;
}

const UNSUPPORTED_GLTF_VERSION_MESSAGE =
  'This glTF is not version 2.0. Re-export it as glTF 2.0 or GLB 2.0.';

/** glTF extensions that place positions on the Earth rather than in a local frame. */
const GEOSPATIAL_EXTENSIONS: ReadonlySet<string> = new Set(['CESIUM_RTC']);

/** Whether the glTF names a geospatial extension in `extensionsUsed` or its root `extensions`. */
function usesGeospatialExtension(document: unknown): boolean {
  const doc = document as { extensionsUsed?: unknown; extensions?: unknown } | null;
  if (!doc || typeof doc !== 'object') return false;
  const used = Array.isArray(doc.extensionsUsed) ? doc.extensionsUsed : [];
  const root = doc.extensions && typeof doc.extensions === 'object' ? Object.keys(doc.extensions) : [];
  return [...used, ...root].some((x) => typeof x === 'string' && GEOSPATIAL_EXTENSIONS.has(x));
}

interface StorageView {
  buffer: number;
  byteLength: number;
  byteOffset?: number;
  byteStride?: number;
}

function badStorage(detail: string): never {
  return malformed(`This glTF has invalid buffer data. ${detail}`);
}

function whole(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** A final interleaved element needs its own bytes, not the next element's padding. */
function assertStorageSpan(
  views: StorageView[], index: unknown, offset: unknown, count: number,
  elementStride: number, elementWidth: number, sparse = false,
): void {
  const view = whole(index) ? views[index] : undefined;
  if (!view || !whole(offset)) badStorage('An accessor has an invalid buffer view or byte offset.');
  // The parser treats a stride of 0 as none, and reads any other stride wide
  // enough for the element from where it says, aligned or not.
  const stride = view.byteStride || elementStride;
  if ((sparse && view.byteStride) || stride < elementStride) {
    badStorage('An accessor has an invalid byte stride.');
  }
  const available = view.byteLength - offset;
  if (available < 0 || (count > 0 && count - 1 > Math.floor((available - elementWidth) / stride))) {
    badStorage('An accessor extends beyond its buffer view.');
  }
}

/**
 * Refuse a glTF whose JSON asks for work the file cannot back, BEFORE
 * loaders.gl parses it.
 *
 * The parser allocates a declared buffer that has no data, and a zero-filled
 * typed array for an accessor with no `bufferView` and for a sparse accessor's
 * base, sized from the declared `count`. A ~400-byte GLB declaring 300 million
 * VEC3 floats therefore reserved 3.6 GB before the vertex cap was consulted.
 * It also copies every accessor once, used or not, so many accessors over one
 * view multiply the bytes in the file. A declared span the buffer does not
 * hold reads as zeros or as the next view's bytes, which are points the file
 * never gave, so it is refused rather than read.
 *
 * The bytes the buffers do not back are held to `maxVertices * 12` (the size of
 * the POSITION array the vertex cap itself permits).
 *
 * `backed`, when given, says every buffer's bytes are held outside the
 * document: a meshopt file is checked as it reads once decoded, and its
 * decoded buffers have neither a URI nor a binary chunk.
 *
 * `dracoOwned` lists the accessors Draco primitives reference. One with no
 * buffer view holds its data only in a Draco stream: `gltfDracoDecode` backs
 * it with decoded data or empties it before anything is allocated for it, so
 * it is not charged here. The Draco vertex limits are applied by
 * `planGltfDraco` and by the decode step.
 */
function assertGltfJsonAdmissible(
  document: unknown, maxVertices: number, binLength?: number, dracoOwned?: ReadonlySet<number>, backed = false,
): void {
  const doc = document as {
    extensionsRequired?: unknown;
    buffers?: { byteLength: number; uri?: string }[];
    bufferViews?: StorageView[];
    accessors?: unknown;
  } | null;
  if (!doc || typeof doc !== 'object') return;

  const buffers = doc.buffers ?? [];
  const views = doc.bufferViews ?? [];
  if (!Array.isArray(buffers) || !Array.isArray(views)) badStorage('Invalid buffer table.');
  for (const [i, buffer] of buffers.entries()) {
    if (!whole(buffer?.byteLength)) badStorage('Invalid buffer length.');
    if (backed) continue;
    if (buffer.uri == null) {
      // Otherwise loaders.gl allocates this declared size even for a tiny JSON file.
      if (buffer.byteLength > 0 && (i !== 0 || binLength === undefined || binLength < buffer.byteLength)) {
        badStorage('A buffer has no matching binary chunk.');
      }
    } else if (typeof buffer.uri !== 'string' || !/^data:/i.test(buffer.uri.trim())) {
      badStorage('A buffer has no embedded data.');
    }
  }
  for (const view of views) {
    const parent = whole(view?.buffer) ? buffers[view.buffer] : undefined;
    const offset = view?.byteOffset ?? 0;
    if (!parent || !whole(offset) || !whole(view.byteLength) || view.byteLength > parent.byteLength - offset) {
      badStorage('A buffer view extends beyond its buffer.');
    }
    if (view.byteStride != null && !whole(view.byteStride)) badStorage('Invalid buffer view byte stride.');
  }
  if (!Array.isArray(doc.accessors)) return;
  const budget = maxVertices * 12;
  // postProcessGLTF copies each accessor once, even if unused. Reusing one
  // accessor in several primitives or nodes does not create another parser copy.
  const backingLeft = buffers.map(buffer => buffer.byteLength);
  let extraBytes = 0;
  for (const [index, raw] of doc.accessors.entries()) {
    const acc = raw as {
      count: number; bufferView?: number; byteOffset?: number; componentType: number; type: string;
      sparse?: { count: number; indices: { bufferView: number; byteOffset?: number; componentType: number }; values: { bufferView: number; byteOffset?: number } };
    };
    if (!whole(acc?.count)) badStorage('An accessor declares an invalid count.');
    if (dracoOwned?.has(index) && acc.bufferView == null && acc.sparse == null) continue;
    const componentBytes = GLTF_COMPONENT_BYTES[acc.componentType];
    const components = GLTF_TYPE_COMPONENTS[acc.type];
    if (!whole(acc.componentType) || typeof acc.type !== 'string' || !whole(componentBytes) || !whole(components)) {
      badStorage('An accessor declares an invalid component type.');
    }
    // Matrix columns align to four bytes. Trailing padding may be omitted after the final column.
    const columns = acc.type.startsWith('MAT') ? Math.sqrt(components) : 1;
    const columnBytes = componentBytes * (components / columns);
    const columnStride = columns > 1 ? 4 * Math.ceil(columnBytes / 4) : columnBytes;
    const stride = columns * columnStride;
    const width = stride - columnStride + columnBytes;
    let charged = acc.count * componentBytes * components;
    if (acc.bufferView != null) {
      assertStorageSpan(views, acc.bufferView, acc.byteOffset ?? 0, acc.count, stride, width);
      if (acc.sparse == null) {
        const bufferIndex = views[acc.bufferView].buffer;
        const covered = Math.min(charged, backingLeft[bufferIndex]);
        backingLeft[bufferIndex] -= covered;
        charged -= covered;
      }
    }
    // Preserve the synthetic/sparse limit. Duplicate backed materializations
    // above the physical buffer's size draw from that same allocation allowance.
    extraBytes += charged;
    if (extraBytes > budget) {
      throw new LoadError('memory-constraint', `glTF accessor copies and zero-filled data exceed the ${budget}-byte extra allocation limit; this model is too large to open.`);
    }
    if (acc.sparse != null) {
      const sparse = acc.sparse;
      if (!whole(sparse?.count) || sparse.count > acc.count || !sparse.indices || !sparse.values) {
        badStorage('Invalid sparse accessor.');
      }
      if (![5121, 5123, 5125].includes(sparse.indices.componentType)) badStorage('Invalid sparse index type.');
      const indexBytes = GLTF_COMPONENT_BYTES[sparse.indices.componentType];
      const { indices, values } = sparse;
      assertStorageSpan(views, indices.bufferView, indices.byteOffset ?? 0, sparse.count, indexBytes, indexBytes, true);
      assertStorageSpan(views, values.bufferView, values.byteOffset ?? 0, sparse.count, stride, width, true);
    }
  }
}

const EMPTY_SCENE_MESSAGE =
  'The selected glTF scene is empty, so there are no points to open. ' +
  'Select the scene that holds the model in your 3D software and export again.';

const EXTERNAL_GLTF_MESSAGE =
  'This glTF references external files (e.g. buffer.bin or a web address) that a single-file open does not load. Export as GLB, or a self-contained .gltf with embedded/data-URI buffers.';

/**
 * Load a `.glb` / `.gltf` asset into a `PointCloud` of its mesh vertices.
 *
 * @param buffer       Raw file bytes.
 * @param sourceFormat Either `'glb'` or `'gltf'`.
 * @param name         Display name (defaults to `"cloud.<format>"`).
 * @param options      `maxVertices` replaces the vertex limit. `signal` is read
 *                     between meshopt streams; an aborted load rejects with its reason.
 */
export async function loadGltf(
  buffer: ArrayBuffer,
  sourceFormat: 'glb' | 'gltf',
  name = `cloud.${sourceFormat}`,
  options: { maxVertices?: number; signal?: AbortSignal } = {},
): Promise<PointCloud> {
  // Nothing here touches images: the loader keeps vertex geometry only, and
  // the image paths need the DOM `Image` constructor, which the parse worker
  // does not have, so they failed every GLB opened in a browser with "Image is
  // not defined". `loadImages: false` skips texture decoding. The texture
  // format extensions are excluded because their preprocess step probes
  // browser image support by building an `Image` even when the asset has no
  // textures (loaders.gl excludes an extension whose key maps to `false`).
  // Refuse before parsing: nothing outside the file is requested.
  // The JSON is decoded and parsed once; both checks read the same document.
  // A file is a GLB by its magic, not its name: the parser reads a JSON glTF
  // saved under .glb as text, and so does this.
  const glb = hasGlbMagic(buffer) ? glbChunks(buffer) : null;
  // A .glb that is neither a GLB nor JSON text is refused before the whole
  // file is decoded as text.
  if (!glb && sourceFormat === 'glb' && !looksLikeJsonObject(new Uint8Array(buffer))) malformed(NO_JSON_CHUNK_MESSAGE);
  const document = parseGltfJson(glb ? glb.json : new Uint8Array(buffer));
  if (document === null && (glb || sourceFormat === 'glb')) malformed(NO_JSON_CHUNK_MESSAGE);
  const version = (document as { asset?: { version?: unknown } } | null)?.asset?.version;
  if (document !== null && !(typeof version === 'string' && /^2\./.test(version))) {
    throw new LoadError('unsupported-format', UNSUPPORTED_GLTF_VERSION_MESSAGE, UNSUPPORTED_GLTF_VERSION_MESSAGE);
  }
  const refuseExternal = (uris: string[]): void => {
    if (uris.length > 0) throw new LoadError('unsupported-format', EXTERNAL_GLTF_MESSAGE, EXTERNAL_GLTF_MESSAGE);
  };
  // A meshopt fallback buffer holds what the compressed data decodes to. One
  // kept in another file is refused below, only when the load would read it.
  refuseExternal(externalGltfUris(document, (buffer) => isMeshoptFallback(buffer as object | null)));
  const maxVertices = options.maxVertices ?? MAX_GLTF_VERTICES;
  // Instances multiply a mesh's vertices, so they are held to the limit by the
  // counts the JSON declares, before anything is parsed or decoded.
  const instancing = planGltfInstancing(document, maxVertices);
  // A meshopt file is checked as it reads once decoded, before any of it is.
  const meshoptPlan = planGltfMeshopt(document, maxVertices, glb?.bin?.byteLength);
  refuseExternal(externalGltfUris(document, (_, index) => meshoptPlan !== null && !meshoptPlan.needed.has(index)));
  const readable = meshoptPlan?.document ?? document;
  // Draco primitives are found in the JSON and their declared vertex total is
  // held to the limit here, before the file is parsed or the decoder loaded.
  const dracoPlan = planGltfDraco(readable, maxVertices);
  assertGltfJsonAdmissible(readable, maxVertices, glb?.bin?.byteLength, dracoPlan?.owned, meshoptPlan !== null);
  const meshopt = meshoptPlan ? await readMeshoptGltf(document, meshoptPlan, glb?.bin, options.signal) : null;
  const raw: RawGltf = meshopt?.raw ?? await parse(buffer, GLTFLoader, {
    ...LOCAL_ONLY_LOADER_OPTIONS,
    fetch: dataUriOnlyFetch,
    gltf: {
      loadImages: false,
      // loaders.gl must never decode Draco itself: its loader fetches a decoder
      // from a CDN. These two settings keep it from trying; Draco primitives are
      // decoded below by the decoder bundled with the app.
      decompressMeshes: false,
      excludeExtensions: {
        EXT_texture_avif: false,
        EXT_texture_webp: false,
        KHR_texture_basisu: false,
        [DRACO_EXTENSION]: false,
      },
    },
  }).catch((err: unknown) => {
    // A standard multi-file .gltf that references an external buffer (e.g.
    // buffer.bin) can't be resolved from a single in-page file — the browser
    // hands us one file, not the sibling. Surface a precise, actionable message
    // instead of loaders.gl's internal "'baseUrl' must be provided…" error.
    const msg = err instanceof Error ? err.message : String(err);
    if (/baseUrl/i.test(msg) || msg.includes(EXTERNAL_GLTF_MESSAGE)) {
      throw new LoadError('unsupported-format', EXTERNAL_GLTF_MESSAGE, EXTERNAL_GLTF_MESSAGE);
    }
    if (msg.includes(MALFORMED_DATA_URI_MESSAGE)) {
      throw new LoadError('malformed-file', MALFORMED_DATA_URI_MESSAGE, MALFORMED_DATA_URI_MESSAGE);
    }
    throw err;
  });
  // The declarations have passed inspection. Check the decoded octets before
  // postProcessGLTF copies strided accessors and can silently fill missing bytes.
  for (const [i, declared] of (raw.json.buffers ?? []).entries()) {
    if (!raw.buffers[i] || raw.buffers[i].byteLength < declared.byteLength) {
      badStorage('An embedded buffer is shorter than its declared length.');
    }
  }
  let dracoSteps: Map<number, number> | undefined;
  if (dracoPlan) {
    // Loaded only for a file that has Draco primitives.
    const { decodeGltfDraco } = await loadGltfDracoDecode();
    dracoSteps = await decodeGltfDraco(raw as unknown as Parameters<typeof decodeGltfDraco>[0], dracoPlan, maxVertices);
  }
  const gltf = postProcessGLTF(raw as Parameters<typeof postProcessGLTF>[0]) as unknown as {
    /**
     * The DEFAULT scene, already dereferenced. glTF's top-level `scene` is an
     * index into `scenes`; loaders.gl resolves it to the scene object when the
     * source JSON carries one (`post-process-gltf.js`), so this is an object
     * here, not a number.
     */
    scene?: { nodes?: GltfNode[] };
    scenes?: { nodes?: GltfNode[] }[];
    nodes?: GltfNode[];
    asset?: { generator?: string };
    images?: unknown[];
    materials?: unknown[];
    accessors?: GltfAccessor[];
  };
  // Read the source glTF JSON too (loaders.gl keeps it on the parse result); it
  // is the most reliable place for asset.generator, images, and materials
  // regardless of what postProcessGLTF preserves.
  const rawJson = raw.json;
  // The glTF `asset.generator` string (a capture app's name)
  // is the capture app's stamp, and it belongs in the
  // same declared-software field a LAS "Generating Software" record uses. The
  // display profile reads it (via metadata.sourceSoftware) for high-confidence
  // handheld-capture identification. Many exports omit it, in which case the
  // profile falls back to the geometry signal.
  const generator = (rawJson.asset?.generator ?? gltf.asset?.generator)?.trim();
  // Whether the asset carried a texture/material. The loader keeps only vertex
  // geometry (dropping textures), so this flag is the only surviving signal that
  // a bare-looking point set was a textured capture — the display profile uses
  // it to tell a handheld/object capture from a plain CAD mesh. Soft signal:
  // a default `materials: [{}]` (untextured) reads as true here, so it
  // over-triggers toward "capture" rather than under — the profile treats it as
  // supporting evidence, never a sole determinant.
  const hasTexture =
    (rawJson.images?.length ?? gltf.images?.length ?? 0) > 0
    || (rawJson.materials?.length ?? gltf.materials?.length ?? 0) > 0;

  const identity = new Matrix4();
  const walk: NodeWalk = {
    visited: new Set(),
    maxVertices,
    placed: [],
    vertexCount: 0,
    accessors: gltf.accessors,
    instancing: new Map([...(instancing?.nodes ?? [])].map(([index, plan]) => [gltf.nodes![index], plan])),
    skins: skinGraph(gltf.nodes ?? [], localMatrix, gltf.accessors),
  };

  // Walk ONE scene — the default one.
  //
  // Merging the roots of every scene (the previous shape) treated a multi-scene
  // asset as if all its scenes were meant to be seen at once. They are not: the
  // top-level `scene` property names the one to display, and the others are
  // alternates — an LOD variant, a rejected pose, a packaging scene. Merging
  // them silently double-counted the geometry and, when the alternates sit at
  // different transforms, scattered copies of the model through the cloud with
  // nothing in the UI to say why. Exporters that write a single scene (the
  // common case) are unaffected either way.
  //
  // `scenes[0]` is the fallback for an asset with scenes but no `scene`, which
  // the spec permits and leaves to the viewer. The flat `nodes` walk below
  // is only for an asset that has no scene at all. A scene that exists but has
  // no roots is refused: walking every node then opened the geometry of the
  // other scenes in its place.
  const defaultScene = gltf.scene ?? gltf.scenes?.[0];
  const roots = defaultScene ? (defaultScene.nodes ?? []) : [];
  if (defaultScene && roots.length === 0) {
    throw new LoadError('unsupported-format', EMPTY_SCENE_MESSAGE, EMPTY_SCENE_MESSAGE, { userFacing: true });
  }
  if (roots.length > 0) {
    for (const root of roots) {
      collectNode(root, identity, walk);
    }
  } else if (gltf.nodes) {
    // No scene: the roots are the nodes that are no node's child, whatever
    // order the nodes are listed in. A node no root leads to is in a cycle.
    const children = new Set(gltf.nodes.flatMap((node) => node.children ?? []));
    for (const node of gltf.nodes) {
      if (!children.has(node)) collectNode(node, identity, walk);
    }
    if (walk.visited.size < gltf.nodes.length) throw notATree();
  }

  if (walk.vertexCount === 0) {
    throw new Error('glTF asset contains no mesh POSITION data');
  }
  const storedPositionStep = placedStoredStep(walk.placed, meshopt?.exponents, gltf.accessors);
  const sourceFloat32 = placedFloatStep(walk.placed);
  const dracoPositionStep = dracoSteps?.size ? placedDracoStep(walk.placed, dracoSteps, gltf.accessors) : undefined;

  // Stage into arrays sized from the walk's total. Colours are kept when any
  // primitive carries COLOR_0; normals only when every primitive supplies a
  // usable set, since a partial channel would misalign with the positions.
  const total = walk.vertexCount;
  const out: Staging = {
    xyz: new Float64Array(total * 3),
    rgb: walk.placed.some((p) => p.vertexCount > 0 && p.primitive.attributes.COLOR_0) ? new Uint8Array(total * 3) : null,
    invalid: null,
    nrm: walk.placed.every((p) => p.primitive.attributes.NORMAL) ? new Float32Array(total * 3) : null,
    normalsFlattened: false,
    at: 0,
    translucent: 0,
    masked: 0,
    textured: 0,
    vertexAlpha: false,
    materialOpacity: false,
  };
  for (const placed of walk.placed) stagePrimitive(placed, out);

  // The transformed positions are in double precision. A node can place the
  // mesh at survey coordinates, so they are recentred about the floored-min
  // origin before the float32 downcast, the rule every other loader follows.
  // A node transform can also produce an unplaceable vertex from placeable
  // inputs (a degenerate or non-finite matrix multiplies through), which the
  // same sanitation excludes.
  const clean = sanitizeAndRecenter(out.xyz, {
    colors: out.rgb ?? undefined,
    normals: out.nrm ?? undefined,
    attributeInvalid: out.invalid ?? undefined,
  });

  // A standalone glTF declares no CRS, and glTF 2.0 states "The units for all
  // linear distances are meters": local coordinates in metres. A geospatial
  // extension (CESIUM_RTC: positions relative to an Earth-centred point) says
  // the positions are not a local frame, so no frame is given and the CRS
  // stays unknown.
  const alphaLost = out.translucent > 0 || out.masked > 0 || out.textured > 0;
  const alphaFacts: SourceAlphaFacts = {
    ...(out.translucent > 0 ? { translucent: out.translucent } : {}),
    ...(out.masked > 0 ? { masked: out.masked } : {}),
    ...(out.textured > 0 ? { textureNotRead: out.textured } : {}),
    ...(out.vertexAlpha ? { vertexAlpha: true as const } : {}),
    ...(out.materialOpacity ? { materialOpacity: true as const } : {}),
  };
  const declared = {
    ...(usesGeospatialExtension(document) ? {} : { crs: formatSpecificationCrs('glTF') }),
    ...(generator ? { sourceSoftware: generator } : {}),
    ...(hasTexture ? { hasTexture: true } : {}),
    ...(dracoPositionStep ? { dracoPositionStep } : {}),
    ...(storedPositionStep ? { storedPositionStep } : {}),
    ...(sourceFloat32 ? { sourceFloat32 } : {}),
    // Transparency no export writes: an export then needs the reduced-copy choice and names the loss.
    ...(alphaLost ? { spectral: { alpha: true as const, alphaFacts } } : {}),
  };
  // One line each, in this order.
  const warnings = [
    alphaLost ? gltfAlphaWarning(out, total) : undefined,
    out.normalsFlattened ? NORMALS_FLATTENED : undefined,
    instancingWarning(instancing),
    clean.warning,
  ];

  return new PointCloud({
    positions: clean.positions,
    colors: clean.attributes.colors,
    normals: clean.attributes.normals,
    ...(clean.attributes.attributeInvalid ? { attributeInvalid: clean.attributes.attributeInvalid } : {}),
    origin: clean.origin,
    sourceFormat: sourceFormat as SourceFormat,
    name,
    metadata: warnings.reduce<CloudMetadata | undefined>((metadata, warning) => withLoadWarning(metadata, warning), declared),
  });
}
