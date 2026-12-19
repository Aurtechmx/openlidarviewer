/**
 * pointMeshGeometry.ts
 *
 * The geometry half of the Viewer's instanced-quad point mesh: the shared unit
 * quad, the per-instance attributes (`aPos`, colour, `aClass`, `aIntensity`
 * and the intensity validity flag) and the TSL opacity node the material uses.
 * `Viewer.buildPointMesh` builds the material around these and registers it
 * with the filter and size-mode state it owns.
 *
 * The attribute copies walk every point, so this module is excluded from the
 * live source transform with `Viewer.ts` (see vite.config.ts).
 *
 * Import note: this file imports from 'three/webgpu' (browser globals required)
 * and must NOT be imported in Node / Vitest tests.
 */

import { Float32BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry } from 'three/webgpu';
import { exp, float, length, min, mix, positionGeometry, smoothstep } from 'three/tsl';
import { INTENSITY_VALID_ATTRIBUTE, intensityValidityData } from './pointFilterAccept';
import { GAUSSIAN_SPLAT_SHARPNESS } from './splatShader';
import { toFloatColors } from './colorEncode';
import type { TslNode } from './viewerRenderBootstrap';

/** The four corners of the unit billboard quad shared by every point. */
const QUAD_CORNERS = [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0];
/** Two triangles covering the quad. */
const QUAD_INDEX = [0, 1, 2, 0, 2, 3];

/**
 * Build the circular point-mask opacity node: `positionGeometry.xy` is the
 * sprite-quad coordinate in [-0.5, 0.5]², so the point renders as a round dot
 * with a soft rim (0.30 to 0.50 falloff, `alphaTest` 0.18). Still gated by
 * `alphaTest` so points depth-sort; not splatting.
 */
function buildPointMaskNode(): TslNode {
  const r: TslNode = length((positionGeometry as TslNode).xy);
  return smoothstep(float(0.30), float(0.50), r).oneMinus();
}

/**
 * P13 — the GPU mirror of `gaussianSplatAlpha` (splatShader.ts). `positionGeometry.xy`
 * is the sprite-quad coordinate in [-0.5, 0.5]², so `r = length(xy)` runs 0 at the
 * centre to 0.5 at the sprite edge; normalise to `d ∈ [0, 1]` (d = min(2r, 1)) and
 * apply the SAME windowed Gaussian the unit test pins:
 *
 *   raw(d)   = exp(-k · d²)
 *   alpha(d) = (raw(d) − exp(-k)) / (1 − exp(-k))     ∈ [0, 1]
 *
 * Pinned to exactly 1 at the centre and 0 at the edge — no hard ring. `k` is the
 * shared `GAUSSIAN_SPLAT_SHARPNESS` constant so a screenshot and the unit test
 * agree at the same `d`.
 */
function buildGaussianAlphaNode(): TslNode {
  const r: TslNode = length((positionGeometry as TslNode).xy);
  const d: TslNode = min(r.mul(2), float(1));
  const k: TslNode = float(GAUSSIAN_SPLAT_SHARPNESS);
  const edge: TslNode = exp(k.negate()); // exp(-k), in (0, 1)
  const raw: TslNode = exp(k.negate().mul(d.mul(d))); // exp(-k · d²)
  return raw.sub(edge).div(float(1).sub(edge)).clamp(float(0), float(1));
}

/**
 * P13 — the point opacity node, switched between the existing antialiased rim
 * mask and the Gaussian kernel by a shared uniform (`gaussianFactor` = 0 for
 * Classic/Soft/Inspection, 1 for Gaussian). Both branches are cheap and evaluate
 * per-fragment; `mix` picks between them so switching modes needs no material
 * rebuild — just a uniform write.
 */
export function buildPointOpacityNode(gaussianFactor: TslNode): TslNode {
  return mix(buildPointMaskNode(), buildGaussianAlphaNode(), gaussianFactor);
}

/** The instanced geometry of one point mesh and the attributes the material reads. */
export interface PointGeometryParts {
  readonly geometry: InstancedBufferGeometry;
  /** Per-instance centres, also bound as `aPos`. */
  readonly positionAttr: InstancedBufferAttribute;
  /** Per-instance linear colour. */
  readonly colorAttr: InstancedBufferAttribute;
  /** `aClass`, or null when the cloud has no classification channel. */
  readonly classAttr: InstancedBufferAttribute | null;
  /** `aIntensity`, or null when the cloud has no intensity channel. */
  readonly intenAttr: InstancedBufferAttribute | null;
  /** The intensity validity flags, or null when none were uploaded. */
  readonly validData: Float32Array | null;
}

/**
 * Build the instanced-quad geometry for local positions and interleaved RGB
 * colours, with the optional classification and intensity channels.
 */
export function buildPointGeometry(
  positions: Float32Array,
  colorsU8: Uint8Array,
  classification: ArrayLike<number> | null,
  intensity: ArrayLike<number> | null,
  attributeInvalid: ArrayLike<number> | null,
): PointGeometryParts {
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute(
    'position',
    new Float32BufferAttribute(QUAD_CORNERS, 3),
  );
  geometry.setIndex(QUAD_INDEX);
  const instanceCount = positions.length / 3;
  geometry.instanceCount = instanceCount;

  const positionAttr = new InstancedBufferAttribute(positions, 3);
  // Expose the per-instance position under a name so the size graph can read
  // the point's elevation for the elevation filter (v0.5.6). Same buffer as
  // `positionNode`, just a named binding — mirrors `aClass`.
  geometry.setAttribute('aPos', positionAttr);
  const colorAttr = new InstancedBufferAttribute(toFloatColors(colorsU8), 3);

  // Per-point ASPRS classification, uploaded as a one-value-per-instance
  // float attribute named `aClass`. Float (not an integer attribute) keeps
  // it portable across the WebGPU and WebGL2 backends — the size graph
  // rounds it back to an int before indexing the class-visibility mask.
  // When the cloud has no classification channel we skip the attribute
  // entirely; the size graph's mask lookup is guarded so such meshes stay
  // fully visible regardless of the active filter.
  let classAttr: InstancedBufferAttribute | null = null;
  if (classification !== null) {
    const classData = new Float32Array(instanceCount);
    const n = Math.min(instanceCount, classification.length);
    for (let i = 0; i < n; i++) classData[i] = classification[i];
    classAttr = new InstancedBufferAttribute(classData, 1);
    geometry.setAttribute('aClass', classAttr);
  }

  // Per-point intensity, uploaded as a one-value-per-instance float attribute
  // named `aIntensity` (v0.5.6 intensity filter). Raw source units — the size
  // graph compares against the window directly. Skipped when the cloud carries
  // no intensity channel, so such meshes keep the prior graph and the filter
  // stays a no-op for them. Mirrors `aClass`.
  let intenAttr: InstancedBufferAttribute | null = null;
  if (intensity !== null) {
    const intenData = new Float32Array(instanceCount);
    const ni = Math.min(instanceCount, intensity.length);
    for (let i = 0; i < ni; i++) intenData[i] = intensity[i];
    intenAttr = new InstancedBufferAttribute(intenData, 1);
    geometry.setAttribute('aIntensity', intenAttr);
  }
  // A missing intensity is stored as 0; `aIntenValid` (only on clouds with one) keeps it out of every window.
  const validData = intenAttr !== null ? intensityValidityData(instanceCount, intensity, attributeInvalid) : null;
  if (validData !== null) geometry.setAttribute(INTENSITY_VALID_ATTRIBUTE, new InstancedBufferAttribute(validData, 1));

  return { geometry, positionAttr, colorAttr, classAttr, intenAttr, validData };
}
