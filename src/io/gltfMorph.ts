/**
 * glTF morph targets, applied to the static shape.
 *
 * glTF 2.0 places a morphed primitive's vertices at
 * `base + sum(weight_i * delta_i)`, where the weights are the node's
 * `weights` when it has them, else the mesh's, else 0. The loader shows that
 * static shape; animations may change the weights, and they are not played.
 *
 * Only the attributes the loader keeps are morphed: POSITION and NORMAL. A
 * case that cannot be applied exactly is refused at import, with what was
 * found, rather than opened in a shape the file does not give.
 *
 * Pure: runs inside the parse worker.
 */

import { LoadError } from './loadErrors';

/** A postprocessed accessor: loaders.gl has already copied it and applied any sparse values. */
export interface GltfAccessor {
  value: ArrayLike<number>;
  count?: number;
  components?: number;
  normalized?: boolean;
}

/** Value `i` of an accessor as a number. */
export type ReadValue = (i: number) => number;

/** Weighted deltas for one primitive under one node; only targets with a nonzero weight. */
export interface PrimitiveMorph {
  weights: number[];
  /** POSITION deltas per active target, xyz per vertex, or null when that target moves no positions. */
  positionDeltas: (ReadValue | null)[];
  /** NORMAL deltas per active target, or null. */
  normalDeltas: (ReadValue | null)[];
}

const RE_EXPORT = ' Export it again with the shape applied, or as a PLY or OBJ file.';

function refuse(message: string): never {
  throw new LoadError('unsupported-format', message + RE_EXPORT, message + RE_EXPORT, { userFacing: true });
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Weights are read as numbers or not at all; anything else in the array is refused. */
function weightList(raw: unknown): number[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.some((w) => typeof w !== 'number' || !Number.isFinite(w))) {
    refuse('This glTF has a morph weight that is not a finite number, so its shape cannot be worked out.');
  }
  return raw as number[];
}

/**
 * Reads the accessor's values as numbers. A normalized integer accessor
 * (allowed for positions, normals and morph targets by KHR_mesh_quantization)
 * is decoded with the glTF formulas, max(c / 127, -1) for a signed byte and
 * max(c / 32767, -1) for a signed short; any other accessor is read as stored.
 *
 * Each value is decoded as it is read and none is kept. Any number of
 * primitives may name a few vertices each of one accessor, so a decoded copy
 * per primitive would take memory that neither the file's size nor the vertex
 * limit bounds.
 */
export function accessorReader(acc: GltfAccessor): ReadValue {
  const v = acc.value;
  if (!acc.normalized || v instanceof Float32Array) return (i) => v[i];
  if (v instanceof Int8Array) return (i) => Math.max(v[i] / 127, -1);
  if (v instanceof Uint8Array) return (i) => v[i] / 255;
  if (v instanceof Int16Array) return (i) => Math.max(v[i] / 32767, -1);
  if (v instanceof Uint16Array) return (i) => v[i] / 65535;
  return refuse('This glTF stores vertex data in a number type the format does not allow.');
}

/** One target attribute's deltas, checked to hold one xyz per base vertex. */
function targetDeltas(index: unknown, accessors: readonly GltfAccessor[] | undefined, sourceCount: number): ReadValue {
  const acc = typeof index === 'number' ? accessors?.[index] : undefined;
  if (!acc?.value) refuse('This glTF has a morph target that names no readable data, so its shape cannot be worked out.');
  const count = acc.count ?? Math.floor(acc.value.length / 3);
  if (count !== sourceCount || (acc.components ?? 3) !== 3 || acc.value.length < sourceCount * 3) {
    refuse(
      `This glTF has a morph target whose vertex count (${count}) differs from its mesh (${sourceCount}), ` +
        'so its shape cannot be worked out.',
    );
  }
  return accessorReader(acc);
}

/**
 * The morph to apply to one primitive under one node, or null when the
 * primitive has no targets or every weight is 0 (the base shape stands).
 * Throws a user-facing LoadError for any case it cannot apply exactly.
 */
export function primitiveMorph(
  primitive: { targets?: unknown; extensions?: Record<string, unknown> },
  meshWeights: unknown,
  nodeWeights: unknown,
  accessors: readonly GltfAccessor[] | undefined,
  sourceCount: number,
  dracoExtension: string,
): PrimitiveMorph | null {
  const targets = primitive.targets;
  if (targets === undefined) return null;
  if (!Array.isArray(targets)) refuse('This glTF has a malformed morph target list.');
  if (targets.length === 0) return null;
  const weights = weightList(nodeWeights) ?? weightList(meshWeights);
  if (weights && weights.length !== targets.length) {
    refuse(
      `This glTF gives a mesh ${plural(weights.length, 'morph weight')} for ${plural(targets.length, 'morph target')}, ` +
        'so its shape cannot be worked out.',
    );
  }
  const morph: PrimitiveMorph = { weights: [], positionDeltas: [], normalDeltas: [] };
  targets.forEach((target: unknown, i) => {
    const w = weights?.[i] ?? 0;
    if (w === 0) return;
    if (!target || typeof target !== 'object') refuse('This glTF has a malformed morph target.');
    if (primitive.extensions?.[dracoExtension]) {
      refuse('This glTF has a Draco-compressed mesh with a nonzero morph weight, which this viewer does not apply.');
    }
    const t = target as Record<string, unknown>;
    if (t.COLOR_0 !== undefined) {
      refuse('This glTF changes vertex colours (COLOR_0) with a nonzero morph weight, which this viewer does not apply.');
    }
    morph.weights.push(w);
    morph.positionDeltas.push(t.POSITION === undefined ? null : targetDeltas(t.POSITION, accessors, sourceCount));
    morph.normalDeltas.push(t.NORMAL === undefined ? null : targetDeltas(t.NORMAL, accessors, sourceCount));
  });
  return morph.weights.length > 0 ? morph : null;
}

/** Add the weighted POSITION deltas of source vertex `s` to `p` (xyz, in place). */
export function addPositionDeltas(morph: PrimitiveMorph, s: number, p: [number, number, number]): void {
  for (let k = 0; k < morph.weights.length; k++) {
    const d = morph.positionDeltas[k];
    if (!d) continue;
    const w = morph.weights[k];
    p[0] += w * d(s * 3);
    p[1] += w * d(s * 3 + 1);
    p[2] += w * d(s * 3 + 2);
  }
}

/**
 * The base normals with the weighted NORMAL deltas added, `stride` values per
 * vertex in `base`, packed xyz out and normalised, as glTF asks; the base
 * itself when no active target moves normals. `read` gives the `values` as numbers.
 */
export function morphedNormals(
  morph: PrimitiveMorph | null, base: GltfAccessor, sourceCount: number, stride: number,
): { values: ArrayLike<number>; read: ReadValue; stride: number } {
  const read = accessorReader(base);
  if (!morph || morph.normalDeltas.every((d) => d === null) || base.value.length < sourceCount * stride) return { values: base.value, read, stride };
  const out = new Float64Array(sourceCount * 3);
  for (let s = 0; s < sourceCount; s++) {
    let x = read(s * stride), y = read(s * stride + 1), z = read(s * stride + 2);
    for (let k = 0; k < morph.weights.length; k++) {
      const d = morph.normalDeltas[k];
      if (!d) continue;
      const w = morph.weights[k];
      x += w * d(s * 3);
      y += w * d(s * 3 + 1);
      z += w * d(s * 3 + 2);
    }
    const len = Math.hypot(x, y, z);
    out[s * 3] = x / len;
    out[s * 3 + 1] = y / len;
    out[s * 3 + 2] = z / len;
  }
  return { values: out, read: (i) => out[i], stride: 3 };
}
