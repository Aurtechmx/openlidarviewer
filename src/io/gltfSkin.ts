/**
 * glTF skins, applied to the rest pose.
 *
 * glTF 2.0 places a skinned vertex at `sum(w_i * jointMatrix_i) * v`, where
 * `jointMatrix_i` is the joint node's global transform times the skin's
 * inverse bind matrix for that joint, and the transform of the node that holds
 * the mesh is not applied. Morph targets, when active, move `v` first. The
 * loader shows the pose the nodes give in the file; animations are not played.
 *
 * Everything is worked out in double precision from the file's values. Four
 * influences per vertex (JOINTS_0 and WEIGHTS_0) are read. A case that cannot
 * be worked out exactly is refused at import, with what was found, rather
 * than opened in a shape the file does not give.
 *
 * Pure: runs inside the parse worker.
 */

import { Matrix4 } from 'three';
import { LoadError } from './loadErrors';

/** A postprocessed accessor as the skin reads it. */
export interface SkinAccessor {
  value: ArrayLike<number>;
  count?: number;
  components?: number;
  normalized?: boolean;
}

/** The node graph a skin's joints are found in. */
export interface SkinGraph<N extends object> {
  /** Every node, in file order, so a joint index names one. */
  nodes: readonly N[];
  /** Each node's parent; a node named as a child of two nodes is in `shared`. */
  parents: Map<N, N>;
  shared: Set<N>;
  /** A node's local transform. */
  local: (node: N) => Matrix4;
  accessors?: readonly SkinAccessor[];
  /** Joint matrices per skin, worked out once. */
  cache: Map<object, Float64Array>;
}

/** The skin as it applies to one primitive. */
export interface PrimitiveSkin {
  /** 16 column-major values per skin joint: global transform times inverse bind matrix. */
  jointMatrices: Float64Array;
  /** Joint indices, four per vertex. */
  joints: ArrayLike<number>;
  /** Weights as stored, four per vertex. */
  weights: ArrayLike<number>;
  /** 1 for float weights, 1/255 or 1/65535 for normalized integer weights. */
  weightScale: number;
}

/**
 * A float32 weight is within 2^-24 of the value it stands for, so four weights
 * that sum to 1 read back within about 2.4e-7 of 1. The tolerance allows a few
 * steps of float32 arithmetic on top. A larger difference leaves the pose
 * open to more than one reading: the format's sum, or the sum rescaled to 1 as
 * some readers do.
 */
const WEIGHT_SUM_TOLERANCE = 1e-6;

/** Depth cap on a joint's ancestor chain, as for the scene walk. */
const MAX_JOINT_DEPTH = 256;

const RE_EXPORT = ' Export it again with the pose applied, or as a PLY or OBJ file.';

function refuse(message: string): never {
  throw new LoadError('unsupported-format', message + RE_EXPORT, message + RE_EXPORT, { userFacing: true });
}

const whole = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** Index every node's parent, for joint global transforms. */
export function skinGraph<N extends { children?: N[] }>(
  nodes: readonly N[],
  local: (node: N) => Matrix4,
  accessors?: readonly SkinAccessor[],
): SkinGraph<N> {
  const parents = new Map<N, N>();
  const shared = new Set<N>();
  for (const node of nodes) {
    for (const child of node.children ?? []) {
      if (parents.has(child) && parents.get(child) !== node) shared.add(child);
      else parents.set(child, node);
    }
  }
  return { nodes, parents, shared, local, accessors, cache: new Map() };
}

/** The global transform of a joint node: its ancestors' local transforms and its own. */
function globalMatrix<N extends object>(node: N, graph: SkinGraph<N>): Matrix4 {
  const chain: N[] = [];
  for (let n: N | undefined = node; n; n = graph.parents.get(n)) {
    if (graph.shared.has(n) || chain.length > MAX_JOINT_DEPTH || chain.includes(n)) {
      refuse("This glTF has a skin joint whose node hierarchy is not a tree, so the joint's place cannot be worked out.");
    }
    chain.push(n);
  }
  const m = new Matrix4();
  for (let i = chain.length - 1; i >= 0; i--) m.multiply(graph.local(chain[i]));
  return m;
}

/** The inverse bind matrices, or null for identity matrices. */
function inverseBindValues(raw: unknown, jointCount: number, accessors: readonly SkinAccessor[] | undefined): ArrayLike<number> | null {
  if (raw === undefined) return null;
  const acc = whole(raw) ? accessors?.[raw] : (raw as SkinAccessor | null);
  if (!acc || typeof acc !== 'object' || !acc.value) refuse('This glTF has a skin whose inverse bind matrices name no readable data.');
  const v = acc.value;
  if (!(v instanceof Float32Array) || (acc.components ?? 16) !== 16 || (acc.count ?? 0) < jointCount || v.length < jointCount * 16) {
    refuse(`This glTF has a skin with ${jointCount} joints whose inverse bind matrices are not ${jointCount} float 4x4 matrices.`);
  }
  for (let j = 0; j < jointCount; j++) {
    const o = j * 16;
    for (let e = 0; e < 16; e++) {
      if (!Number.isFinite(v[o + e])) refuse('This glTF has a skin with an inverse bind matrix that is not a finite number.');
    }
    // The bottom row must be 0 0 0 1: a projective matrix has no fixed place for a point.
    if (v[o + 3] !== 0 || v[o + 7] !== 0 || v[o + 11] !== 0 || v[o + 15] !== 1) {
      refuse('This glTF has a skin with an inverse bind matrix whose bottom row is not 0 0 0 1.');
    }
  }
  return v;
}

/** Each joint's matrix: global transform times inverse bind matrix, 16 values per joint. */
function jointMatrices<N extends object>(skin: object, graph: SkinGraph<N>): Float64Array {
  const cached = graph.cache.get(skin);
  if (cached) return cached;
  const { joints, inverseBindMatrices } = skin as { joints?: unknown; inverseBindMatrices?: unknown };
  if (!Array.isArray(joints) || joints.length === 0) refuse('This glTF has a skin with no joints.');
  const ibm = inverseBindValues(inverseBindMatrices, joints.length, graph.accessors);
  const out = new Float64Array(joints.length * 16);
  const bind = new Matrix4();
  joints.forEach((index: unknown, j) => {
    const node = whole(index) ? graph.nodes[index] : undefined;
    if (!node) refuse(`This glTF has a skin whose joint ${j} names no node.`);
    const m = globalMatrix(node, graph);
    if (ibm) m.multiply(bind.fromArray(ibm as number[], j * 16));
    out.set(m.elements, j * 16);
  });
  graph.cache.set(skin, out);
  return out;
}

/** JOINTS_0 or WEIGHTS_0, checked to hold four values per vertex. */
function vertexQuads(name: string, acc: SkinAccessor | undefined, sourceCount: number): ArrayLike<number> {
  if (!acc?.value) refuse(`This glTF has a skinned mesh with no readable ${name}.`);
  const count = acc.count ?? Math.floor(acc.value.length / 4);
  if ((acc.components ?? 4) !== 4 || count !== sourceCount || acc.value.length < sourceCount * 4) {
    refuse(`This glTF has a skinned mesh whose ${name} holds ${count} entries for ${sourceCount} vertices, or not four values each.`);
  }
  return acc.value;
}

/**
 * The skin to apply to one primitive of a node that names `skin`. Checks the
 * joints, weights and inverse bind matrices of the emitted vertices (`used`,
 * or every vertex when null) and throws a user-facing LoadError for any case
 * it cannot apply exactly.
 */
export function primitiveSkin<N extends object>(
  skin: unknown,
  primitive: { attributes: Record<string, SkinAccessor | undefined>; extensions?: Record<string, unknown> },
  graph: SkinGraph<N>,
  sourceCount: number,
  used: Uint32Array | null,
  dracoExtension: string,
): PrimitiveSkin {
  const resolved = whole(skin) ? undefined : skin;
  if (!resolved || typeof resolved !== 'object') refuse('This glTF has a mesh node whose skin cannot be read.');
  if (primitive.extensions?.[dracoExtension]) {
    refuse('This glTF has a Draco-compressed skinned mesh. The viewer does not decode joints and weights from Draco data.');
  }
  for (const name of Object.keys(primitive.attributes)) {
    const set = /^(?:JOINTS|WEIGHTS)_(\d+)$/.exec(name);
    if (set && set[1] !== '0') {
      refuse('This glTF has a skinned mesh with more than four joints per vertex (a second JOINTS or WEIGHTS set), which this viewer does not apply.');
    }
  }
  const jointAcc = primitive.attributes.JOINTS_0;
  const weightAcc = primitive.attributes.WEIGHTS_0;
  const joints = vertexQuads('JOINTS_0', jointAcc, sourceCount);
  const weights = vertexQuads('WEIGHTS_0', weightAcc, sourceCount);
  if (!(joints instanceof Uint8Array || joints instanceof Uint16Array) || jointAcc?.normalized) {
    refuse('This glTF has a skinned mesh whose JOINTS_0 are not unsigned byte or short indices.');
  }
  let weightScale: number;
  if (weights instanceof Float32Array) weightScale = 1;
  else if (weights instanceof Uint8Array && weightAcc?.normalized) weightScale = 1 / 255;
  else if (weights instanceof Uint16Array && weightAcc?.normalized) weightScale = 1 / 65535;
  else refuse('This glTF has a skinned mesh whose WEIGHTS_0 are neither float nor normalized unsigned byte or short.');
  const integerSum = weights instanceof Uint8Array ? 255 : weights instanceof Uint16Array ? 65535 : 0;

  const matrices = jointMatrices(resolved, graph);
  const jointCount = matrices.length / 16;
  const vertices = used ? used.length : sourceCount;
  for (let i = 0; i < vertices; i++) {
    const s = used ? used[i] : i;
    let sum = 0;
    for (let k = 0; k < 4; k++) {
      const w = weights[s * 4 + k];
      if (!(w >= 0)) refuse(`This glTF has a skinned vertex with a negative or unreadable weight (vertex ${s}).`);
      if (w === 0) continue;
      const j = joints[s * 4 + k];
      if (j >= jointCount) refuse(`This glTF weights vertex ${s} to joint ${j}, but its skin has ${jointCount === 1 ? '1 joint' : `${jointCount} joints`}.`);
      for (let q = 0; q < k; q++) {
        if (weights[s * 4 + q] !== 0 && joints[s * 4 + q] === j) refuse(`This glTF names joint ${j} twice for vertex ${s}.`);
      }
      sum += w;
    }
    const off = integerSum ? sum !== integerSum : Math.abs(sum - 1) > WEIGHT_SUM_TOLERANCE;
    if (off) {
      refuse(`This glTF has skin weights that do not sum to 1 (vertex ${s}: ${sum * weightScale}), so its pose cannot be worked out.`);
    }
  }
  return { jointMatrices: matrices, joints, weights, weightScale };
}

/** The blended matrix of source vertex `s`, written into `out` (16 values, column-major), and returned. */
export function skinMatrix(skin: PrimitiveSkin, s: number, out: number[]): number[] {
  out.fill(0);
  const m = skin.jointMatrices;
  for (let k = 0; k < 4; k++) {
    const raw = skin.weights[s * 4 + k];
    if (raw === 0) continue;
    const w = raw * skin.weightScale;
    const o = skin.joints[s * 4 + k] * 16;
    for (let e = 0; e < 16; e++) out[e] += w * m[o + e];
  }
  return out;
}
