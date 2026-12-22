/**
 * deriveClassification.ts
 *
 * Unsupervised, geometry-only point classification for clouds that carry NO
 * classification channel (raw XYZ, photogrammetry, unclassified LAS). It
 * derives a coarse, ASPRS-aligned class per point so an unclassified scan can
 * still be coloured, filtered and reasoned about by ground / vegetation /
 * building.
 *
 * It is a HEURISTIC, not authoritative classification. The result is always
 * tagged `derived: true` and must be presented as such — it is not a
 * substitute for a producer's survey-grade classification, and the honest
 * expectation is ~85–95% overall agreement on moderate terrain, with known
 * failure modes (steep/discontinuous terrain, dense canopy with few ground
 * hits, low buildings/embankments, bridges, vegetation-vs-wall confusion).
 *
 * Method (pure, deterministic, single spatial grid — no kd-tree, no iteration
 * beyond the few morphological scales), grounded in the cited literature:
 *
 *   1. Grid-minimum surface over the XY footprint.
 *   2. Progressive morphological opening (SMRF / PMF, Zhang 2003; Chen 2017
 *      review §3.2) with a slope-scaled elevation threshold → bare-earth grid.
 *      Morphology is the best accuracy/efficiency trade-off for a browser
 *      (low memory, high throughput, robust on steep terrain — Chen 2017
 *      Table 1) versus CSF (iterative solve) or TIN densification (costly
 *      reconstruction).
 *   3. Bilinear interpolation of the bare-earth grid → DTM (Bartels 2006
 *      nDSM = DSM − DTM; bilinear is the cheap deterministic choice).
 *   4. Height-above-ground (HAG) per point = Z − DTM(x, y).
 *   5. Per-cell roughness (SD of above-ground HAG) separates smooth planar
 *      roofs/structures from volumetric vegetation (Amolins 2008: SD of
 *      elevation < ~1.5 m → smooth roof/ground; > ~6 m → high vegetation).
 *   6. Rule classification → ASPRS codes (2 ground; 3/4/5 veg bands; 6
 *      building; 1 unclassified).
 *
 * Pure data: no DOM, no three.js, no I/O. Deterministic — same input, same
 * output, so it runs identically in a Web Worker, in Node tests, and on the
 * main thread.
 *
 * VERSIONING. The rules above and the parameter defaults below are frozen
 * together as a numbered preset (see {@link CLASSIFIER_PRESETS}). Every result
 * carries the method tag, the preset id and the preset digest, so an export can
 * state exactly which classifier and which parameters produced it.
 * `tests/classifierFreeze.test.ts` fails when a default moves without
 * {@link CLASSIFIER_VERSION} moving with it.
 */

import { canonicalize, sha256 } from '../measure/auditLog';
import { isWithheld } from '../../science/withheldPolicy';
import type { ProcessingOpInput } from '../../science/processingManifest';
import { SpatialHash3d } from '../../classification/spatialHash3d';
import { structureForNeighborhood, DEFAULT_VERTICALITY_CUE } from '../../classification/verticalityCue';

/** ASPRS codes this heuristic can emit. */
export const DERIVED_GROUND = 2;
export const DERIVED_LOW_VEG = 3;
export const DERIVED_MED_VEG = 4;
export const DERIVED_HIGH_VEG = 5;
export const DERIVED_BUILDING = 6;
export const DERIVED_UNCLASSIFIED = 1;

// The Classify gate's coverage read lives in its own light module so the eager
// shell can import it without pulling this classifier core (and its descriptor
// deps) into the index bundle. Re-exported here for existing importers.
export { classificationCoverage } from './classificationCoverage';
import { V2_PARAMS, CURRENT_PARAMS } from './classifierFrame';
import { morphOpen } from './gridMorphology';
import { CLASSIFY_PHASES } from './classifyCopy';
import { yUpToCanonicalZUp } from '../../terrain/canonicalFrame';
export { classifierParamsForFrame } from './classifierFrame';
export type { ClassifierFrame } from './classifierFrame';

/** Tunable parameters; every field has a literature-anchored default. */
export interface DeriveClassificationOptions {
  /**
   * Which component of each triple points UP in `positions`.
   *
   * Everything below reads index 2 as height and 0/1 as the horizontal pair,
   * which is survey LiDAR's frame. Mesh and phone-scan sources (PLY, OBJ,
   * GLB/glTF) are Y-up, and this module's stated target — "a raw
   * photogrammetry export" — is exactly those. Run Z-up over a Y-up cloud and
   * the grid minimum is taken over the X/height plane, so "ground" becomes the
   * points with the smallest NORTHING: a vertical slab, not a surface.
   *
   * Rather than thread an axis through every read, a Y-up cloud is rotated
   * into this module's own frame on entry, the way `gatherTerrainPositions`
   * already does for the terrain pipeline. The rotation preserves point order,
   * so the returned codes stay index-aligned with the caller's buffer, and the
   * caller's buffer is never mutated.
   *
   * Defaults to `'z'`, which is every existing caller and every survey source.
   */
  readonly upAxis?: 'z' | 'y';
  /**
   * Ground grid cell size, in the cloud's linear units. When omitted it is
   * derived from the point spacing (~2.5× spacing, clamped) so the grid stays
   * bounded. Papers grid at ~1 m (Casella 2001, Maguya 2014, Aljumaily 2023).
   */
  readonly cellSizeM?: number;
  /**
   * Largest building / object the ground filter should carve out, in linear
   * units. Sets the maximum morphological window. Casella 2001 found ~20 m
   * optimal for urban; raise for large structures.
   */
  readonly maxObjectSizeM?: number;
  /** Initial elevation threshold, dh0 (units). PMF default ~0.3 m. */
  readonly elevThresholdM?: number;
  /** Terrain slope tolerance (rise/run) scaling the window threshold. ~0.15. */
  readonly slope?: number;
  /** HAG below this is ground (units). ~0.5 m. */
  readonly groundBandM?: number;
  /** HAG below this (and above ground band) is low vegetation. ~2 m. */
  readonly lowVegBandM?: number;
  /** HAG below this is medium vegetation; above is high vegetation. ~5 m. */
  readonly medVegBandM?: number;
  /**
   * Per-cell roughness (SD of above-ground HAG) at/below which a tall cell is
   * treated as a smooth planar structure (building) rather than vegetation.
   * Amolins 2008: SD < ~1.5 m reads as a roof. Default 1.5.
   */
  readonly buildingRoughnessMaxM?: number;
  /**
   * Minimum HAG for a smooth cell to be called a building (units). ~2.5 m, so
   * smooth low mounds aren't promoted to structures.
   */
  readonly buildingMinHagM?: number;
  /**
   * v3 wall rescue: neighbourhood radius (source units) for the eigen-descriptor
   * re-examination of a tall vegetation-classified point. See ClassifierParams.
   */
  readonly structuralNeighborRadiusM?: number;
  /** Hard cap on either grid dimension; cellSize grows to respect it. */
  readonly maxGridDim?: number;
  /**
   * True when the frame supplied no positive linear unit and the caller
   * substituted 1, so every metre-calibrated threshold ran in source units.
   * The run then carries a warning and the `linear-unit-assumed` cue; no
   * threshold changes, the record says what was assumed.
   */
  readonly linearUnitAssumed?: boolean;
  /**
   * The Mercator grid the points are on, when its units are not ground metres.
   * The cell size is then stated in source units and the run carries a warning
   * and the `grid-units-not-ground-metres` cue; no threshold and no class changes.
   */
  readonly groundGrid?: string;
  /**
   * Optional per-point RGB(A) colours (uint8 or uint16; only ratios are used,
   * so the scale is immaterial), in the SAME point order as `positions`. When
   * present, a vegetation-greenness index (normalised Excess-Green) supplements
   * the geometry: a tall, locally-smooth patch that is strongly green is read as
   * canopy, not a building — the cue that matters on photogrammetry, where the
   * surface is noisy and roughness alone is unreliable. Stride (3 = RGB,
   * 4 = RGBA) is auto-detected from `colors.length / count`. Absent ⇒
   * geometry-only and byte-identical to before.
   */
  readonly colors?: Uint8Array | Uint16Array;
  /**
   * Normalised Excess-Green `(2G − R − B) / (R + G + B)` at/above which a tall
   * smooth patch is treated as vegetation rather than a building. Only consulted
   * when `colors` is supplied. Default 0.06 (a mild green bias; bare soil,
   * concrete and rooftops sit well below it).
   */
  readonly vegGreennessMin?: number;
  /**
   * Minimum ground support (fraction of a point's four DTM corner cells that
   * were actually measured, not hole-filled) for a TALL point to be classified.
   * Below it, the height was sampled mostly against fabricated void-fill, so the
   * point is left Unclassified rather than guessed. Default 0.5 (≥ 2 of 4 corners
   * measured). Set to 0 to disable the void downgrade.
   */
  readonly minGroundSupport?: number;
  /**
   * Minimum ground support for a tall smooth patch to be called a BUILDING —
   * stricter than {@link minGroundSupport}. A false roof conjured from an
   * extrapolated scan-edge DTM is worse than a false shrub, so a building
   * demands firmer ground evidence; a tall smooth not-green candidate below this
   * is left Unclassified (its height can't be trusted). Default 0.66. Set ≤
   * minGroundSupport to disable the gate.
   */
  readonly buildingMinSupport?: number;
  /**
   * Optional per-point LAS return number and total returns-per-pulse (same point
   * order as `positions`). When BOTH are present, a TALL point from a
   * MULTI-return pulse (`returnCount > 1`) is read as vegetation rather than a
   * building: a solid roof reflects the whole pulse in a single return, so
   * multiple returns mean the pulse penetrated a canopy. This is the strongest
   * aerial veg-vs-structure cue and supplements the geometry + greenness the same
   * way — it only rescues a tall SMOOTH patch from being mis-filed as a roof,
   * never inventing vegetation where the geometry says ground. Either array
   * absent or mis-sized ⇒ the cue is off and the result is byte-identical to the
   * geometry(+colour)-only path.
   */
  readonly returnNumber?: Uint8Array;
  readonly returnCount?: Uint8Array;
  /**
   * When true (and `colors` are supplied), a return in the ground band whose
   * normalised Excess-Green exceeds {@link vegGreennessMin} is labelled Low
   * vegetation (ASPRS class 3) rather than Ground (class 2). A photosynthetic
   * surface is vegetation regardless of height: the Excess-Green index
   * (2G − R − B)/(R + G + B) (Woebbecke 1995; Meyer & Neto 2008) separates live
   * foliage from bare soil, gravel and concrete, which all sit below the
   * threshold. Default false — the reclassified returns are then dropped by the
   * bare-earth ground filter, so enabling it trades DTM point density over
   * vegetated ground for ASPRS-faithful low-vegetation labels. Geometry-only
   * clouds (no colours) are unaffected.
   */
  readonly lowVegByGreenness?: boolean;
  /**
   * Low-outlier rejection, as a multiple of the one-cell drop the classifier's
   * own terrain model allows (`elevThresholdM + slope × cellSize`). A cell whose
   * lowest return sits further below the MEDIAN of its measured neighbours than
   * that is treated as a gross below-ground blunder — multipath, a water return,
   * sensor noise — and the cell falls back to its second-lowest return, or
   * becomes a hole when it has none.
   *
   * WHY THE COMPARISON IS AGAINST THE NEIGHBOURS AND NOT WITHIN THE CELL. A cell
   * on a building edge legitimately holds one ground return under several roof
   * returns, so a within-cell gap rule would throw the ground away and lift the
   * surface onto the roof. A blunder is low relative to the terrain AROUND it;
   * a ground return under a roof is not.
   *
   * WHY IT MATTERS. Grayscale opening removes peaks, not pits, so a below-ground
   * return is never carved out by the morphology that follows: it seeds the
   * minimum grid, the erosion propagates it across the whole structuring
   * element, and above a critical blunder density the opened surface collapses
   * to blunder level everywhere. Measured on the frozen corpus in
   * `docs/validation/classifier-corpus-eval.md`.
   *
   * `0` disables it and restores the strict per-cell minimum.
   */
  readonly despikeNeighbourFactor?: number;
  /**
   * Optional producer classification to PRESERVE (same point order). Any point
   * whose existing code is a real producer class — anything other than
   * 0 (Created, never classified) or 1 (Unclassified) — keeps that code
   * verbatim; only the unclassified remainder is derived. This is the
   * "classify the gaps" mode: a scan that already carries Ground keeps it and
   * gets vegetation / building filled in around it. Absent ⇒ derive every point.
   */
  readonly existingClassification?: Uint8Array;
  /**
   * Optional per-point classification flags byte (same point order), as the
   * decoder normalises it. A point the producer marked Withheld keeps its code
   * but does not define the ground surface. Absent: no point is withheld.
   */
  readonly classificationFlags?: Uint8Array;
  /**
   * Metres per source horizontal unit. The auto cell-size path uses it, and the
   * stated cell size, its coarse-grid warning and the confidence read it: the
   * fallback grid clamp (0.5..5 m) is physical, so on a foot cloud it becomes
   * 0.5..5 m worth of feet rather than 0.5..5 ft, keeping the derived grid the
   * same physical size a metre cloud gets. An explicit `cellSizeM` bypasses this.
   * Default 1 (metres, unchanged).
   */
  readonly linearUnitToMetres?: number;
}

/** Per-class counts plus the run's honest provenance. */
export interface DeriveClassificationResult {
  /** Derived ASPRS code per point (length === count). */
  readonly codes: Uint8Array;
  /** Count of points assigned to each emitted code. */
  readonly counts: Readonly<Record<number, number>>;
  /** Cell size actually used (after the maxGridDim clamp). */
  readonly cellSizeM: number;
  /** Grid dimensions used. */
  readonly gridWidth: number;
  readonly gridHeight: number;
  /** Always true — a flag callers must surface so it reads as derived. */
  readonly derived: true;
  /** One-line honest provenance string for the legend / report. */
  readonly provenance: string;
  /**
   * Overall trust in the derived classification, 0..1. Blends how well the
   * ground was actually MEASURED (vs hole-filled) under the points, the point
   * density, and how coarse the grid had to become. Low when the scan is sparse,
   * full of voids, or forced onto a coarse grid — exactly when a heuristic
   * classification is least reliable. NaN only for a not-computed result.
   */
  readonly confidence: number;
  /** Per-emitted-code mean support (0..1) — which classes rest on real ground. */
  readonly classConfidence: Readonly<Record<number, number>>;
  /**
   * Honest, human-readable caveats raised during the run (large voids, sparse
   * ground, coarse grid, …). Empty when the scan classified cleanly.
   */
  readonly warnings: readonly string[];
  /**
   * The cues that shaped the run, in plain words ("RGB vegetation index",
   * "producer classes preserved (gaps only)"). Empty when only geometry ran.
   */
  readonly notes: readonly string[];
  /** Which classifier, at which version, on which parameters. */
  readonly classifier: ClassifierProvenance;
}

/**
 * The stable id of this classifier in the scientific method catalogue
 * (`src/science/methodRegistry.ts`). It never changes once published.
 */
export const CLASSIFIER_METHOD_ID = 'olv.class.derived-heuristic';

/**
 * The revision of the classifier's RULES and DEFAULTS, as an integer.
 *
 * BUMP DISCIPLINE. Increment it whenever a rule changes or a default moves —
 * anything that could move the codes this module emits for an unchanged cloud.
 * A pure refactor that leaves every code identical does NOT bump it. The
 * registry entry for {@link CLASSIFIER_METHOD_ID} carries the same integer, and
 * `tests/classifierFreeze.test.ts` fails when the two disagree or when a
 * default moves without a bump.
 */
export const CLASSIFIER_VERSION = 3;

/** The numeric parameters a run is fully determined by, defaults included. */
export interface ClassifierParams {
  readonly vegGreennessMin: number;
  readonly minGroundSupport: number;
  readonly buildingMinSupport: number;
  readonly maxObjectSizeM: number;
  readonly elevThresholdM: number;
  readonly slope: number;
  readonly groundBandM: number;
  readonly lowVegBandM: number;
  readonly medVegBandM: number;
  readonly buildingRoughnessMaxM: number;
  readonly buildingMinHagM: number;
  readonly maxGridDim: number;
  readonly despikeNeighbourFactor: number;
  /**
   * v3 structural rescue: the neighbourhood radius (linear units) the eigen
   * descriptors are computed over when a tall point the roughness rule sent to
   * vegetation is re-examined. A planar-VERTICAL neighbourhood is a wall face,
   * not foliage — the frozen corpus's walls-roofs weakness. `0` disables the
   * rescue and restores v2 behaviour. The verticality thresholds themselves are
   * `DEFAULT_VERTICALITY_CUE` (frozen in verticalityCue.ts).
   */
  readonly structuralNeighborRadiusM: number;
  /**
   * v3 structural rescue: minimum verticality (0..1, where 1 is a vertical
   * surface normal) for a planar neighbourhood to be reclassified as a wall.
   * Stricter than `DEFAULT_VERTICALITY_CUE.verticalityHigh` so a steep NATURAL
   * slope (tilted-planar, moderately vertical) is not mistaken for a building
   * face. Default 0.85.
   */
  readonly structuralVerticalityMin: number;
}

/**
 * One published, immutable parameter preset.
 *
 * `params` is a loose numeric record rather than {@link ClassifierParams}
 * because a HISTORICAL preset is a record of what shipped: v1 carries no
 * `despikeNeighbourFactor` because v1 had no despike, and back-filling one to
 * satisfy a type would rewrite history and change its digest. The CURRENT
 * preset is the strongly typed one — see `CURRENT_PARAMS`.
 */
export interface ClassifierPreset {
  /** Human-stable name, e.g. `derived-heuristic-v1`. */
  readonly id: string;
  /** The {@link CLASSIFIER_VERSION} this preset belongs to. */
  readonly version: number;
  /** The frozen defaults, as published. */
  readonly params: Readonly<Record<string, number>>;
  /** `sha256:` digest over `{id, version, params}` — see {@link classifierPresetDigest}. */
  readonly digest: string;
}

/**
 * The parameters the CURRENT version runs on, typed so a missing key is a
 * compile error rather than an undefined at runtime. This object is the one the
 * preset table holds for {@link CLASSIFIER_VERSION}, so the published record and
 * the running defaults are the same object and cannot drift.
 */
/**
 * Every published preset, by version. Entries are APPEND-ONLY: an existing one
 * is a record of what shipped, and editing it in place is the move the freeze
 * test exists to make visible.
 *
 * Each default is anchored in the literature cited on
 * {@link DeriveClassificationOptions}, not chosen to make a fixture pass.
 */
export const CLASSIFIER_PRESETS: Readonly<Record<number, ClassifierPreset>> = Object.freeze({
  1: Object.freeze({
    id: 'derived-heuristic-v1',
    version: 1,
    params: Object.freeze({
      vegGreennessMin: 0.06,
      minGroundSupport: 0.5,
      buildingMinSupport: 0.66,
      maxObjectSizeM: 20,
      elevThresholdM: 0.3,
      slope: 0.15,
      groundBandM: 0.5,
      lowVegBandM: 2,
      medVegBandM: 5,
      buildingRoughnessMaxM: 1.5,
      buildingMinHagM: 2.5,
      maxGridDim: 768,
    }),
    digest: 'sha256:58e3e9083d776a6306e1b032d177f5a531536ee746097906805b9a99567dd43a',
  }),
  // v2 turns on low-outlier rejection. v1 took the strict per-cell minimum, so a
  // below-ground blunder seeded the ground surface, and the morphology that
  // follows removes peaks and not pits: on the frozen corpus's low-outlier scene
  // thirty gross returns took ground recall to zero. No other rule and no other
  // default moved; see docs/validation/classifier-corpus-eval.md for the
  // measured before and after on every scene.
  2: Object.freeze({
    id: 'derived-heuristic-v2',
    version: 2,
    params: V2_PARAMS,
    digest: 'sha256:a4270700486436d01a1c5a2d0a8987faca2a92d6f3a0059e542bd3f256c6e35f',
  }),
  // v3 adds the structural-verticality rescue: a tall point the per-cell
  // roughness rule sends to vegetation is re-examined with eigen descriptors over
  // a `structuralNeighborRadiusM` neighbourhood, and a planar-VERTICAL one is
  // reclassified as a building (a wall face). Targets the frozen corpus's
  // walls-roofs weakness (macro-F1 ≈ 0.33); no other rule or default moved. See
  // docs/validation/classifier-corpus-eval.md for the measured before/after.
  3: Object.freeze({
    id: 'derived-heuristic-v3',
    version: 3,
    params: CURRENT_PARAMS,
    digest: 'sha256:5e83f48e13fafe8fd30771fa75cc370102ee75d78ad33de446bfbfd83fcb21b3',
  }),
});

/** The preset the running code uses. */
export const CLASSIFIER_PRESET: ClassifierPreset = CLASSIFIER_PRESETS[CLASSIFIER_VERSION];

/**
 * The digest of a preset: `sha256:` over a canonical (key-sorted) serialisation
 * of its id, version and parameters. Recomputed by the freeze test against the
 * stored value, so a parameter edited without a new preset fails rather than
 * passing quietly.
 */
export function classifierPresetDigest(preset: {
  readonly id: string;
  readonly version: number;
  readonly params: Readonly<Record<string, number>>;
}): string {
  return `sha256:${sha256(
    canonicalize({ id: preset.id, version: preset.version, params: preset.params }),
  )}`;
}

/**
 * The defaults the classifier runs on ARE the frozen preset. The single
 * assignment is what keeps the published record and the running code from
 * drifting apart; nothing else in this module states a default.
 */
const DEFAULTS: ClassifierParams = CURRENT_PARAMS;

/** Which optional cues a run actually had data for, in a stable order. */
const CUE_RGB = 'rgb-greenness';
const CUE_UNIT_ASSUMED = 'linear-unit-assumed';
const CUE_GROUND_GRID = 'grid-units-not-ground-metres';
const CUE_RETURNS = 'multi-return';
const CUE_PRESERVED = 'producer-classes-preserved';
const CUE_NOISE_EXCLUDED = 'producer-noise-excluded';
/** Points between progress reports inside a long pass: 2^19, about half a million. */
const PROGRESS_MASK = (1 << 19) - 1;
/** ASPRS Low point (noise) and High noise: producer codes that are not terrain. */
const NOISE_CLASSES: ReadonlySet<number> = new Set([7, 18]);
const CUE_STRUCTURAL = 'structural-verticality';
/** Minimum neighbourhood size for the v3 structural wall rescue (see isWall). */
const STRUCT_MIN_NEIGHBORS = 12;

/**
 * The identity of the classifier that produced a result: which method at which
 * version, which frozen preset, the parameters the run actually used (the
 * resolved grid included, not just the requested one), and which optional cues
 * had data. This is what an export states so a reader can reproduce the run.
 */
export interface ClassifierProvenance {
  /** `olv.class.derived-heuristic@N`. */
  readonly method: string;
  readonly presetId: string;
  readonly presetDigest: string;
  /** Effective numeric parameters, including the resolved `cellSizeM`. */
  readonly parameters: Readonly<Record<string, number>>;
  /** Optional cues that were active, in a stable order. */
  readonly cues: readonly string[];
}

/** `olv.class.derived-heuristic@N` — the tag every result and export states. */
export const CLASSIFIER_METHOD_TAG = `${CLASSIFIER_METHOD_ID}@${CLASSIFIER_VERSION}`;

/**
 * The numeric parameters of a run, keyed by name: every frozen preset key read
 * from the merged options, plus the RESOLVED cell size. Enumerating the preset
 * keys (rather than spreading the merged object) is what keeps the caller's
 * typed arrays out of a record that gets serialised into an export.
 */
function numericParameters(
  merged: ClassifierParams,
  resolvedCellSizeM: number,
): Readonly<Record<string, number>> {
  const out: Record<string, number> = { cellSizeM: resolvedCellSizeM };
  for (const key of Object.keys(CLASSIFIER_PRESET.params) as (keyof ClassifierParams)[]) {
    out[key] = merged[key];
  }
  return out;
}

/**
 * The processing-manifest op for a classification run — the shape
 * `src/science/processingManifest.ts` chains, so an export's provenance can
 * carry the classifier beside the ground filter and the DTM fill.
 */
export function classifierProcessingOp(result: DeriveClassificationResult): ProcessingOpInput {
  const c = result.classifier;
  return {
    method: c.method,
    params: {
      presetId: c.presetId,
      presetDigest: c.presetDigest,
      parameters: { ...c.parameters },
      cues: [...c.cues],
    },
  };
}


/** Clamp to [0, 1]. */
const clamp01 = (v: number): number => {
  if (v < 0) return 0;
  if (v > 1) return 1;
  return Number.isFinite(v) ? v : 0;
};

/** A finite-only min/max scan over the XY footprint and Z. */
interface Bounds {
  minX: number; minY: number; maxX: number; maxY: number;
  minZ: number; maxZ: number; finite: number;
}

function computeBounds(positions: Float32Array, count: number): Bounds {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity, finite = 0;
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    finite++;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minY, maxX, maxY, minZ, maxZ, finite };
}

/** Pick a cell size from point spacing, then clamp so the grid fits maxGridDim. */
function chooseCellSize(b: Bounds, count: number, opt: DeriveClassificationOptions): number {
  const w = Math.max(0, b.maxX - b.minX);
  const h = Math.max(0, b.maxY - b.minY);
  const area = w * h;
  const maxDim = opt.maxGridDim ?? DEFAULTS.maxGridDim;
  let cell = opt.cellSizeM;
  if (cell === undefined || !Number.isFinite(cell) || cell <= 0) {
    const spacing = area > 0 && count > 0 ? Math.sqrt(area / count) : 1;
    // The 0.5..5 m clamp is physical, so restate it in source units — otherwise a
    // foot cloud clamps at 0.5..5 ft and derives a different-size grid than the
    // equivalent metre cloud, changing the classification.
    const lin = opt.linearUnitToMetres && opt.linearUnitToMetres > 0 ? opt.linearUnitToMetres : 1;
    cell = Math.min(5 / lin, Math.max(0.5 / lin, spacing * 2.5));
  }
  // Grow the cell until both grid dimensions fit the cap.
  const fits = (c: number): boolean =>
    Math.ceil(w / c) + 1 <= maxDim && Math.ceil(h / c) + 1 <= maxDim;
  while (!fits(cell)) cell *= 1.5;
  return cell;
}

/**
 * Fill empty (NaN) footprint cells so the bare-earth grid has no holes. Each
 * hole is filled with the mean of its finite 4-neighbours, propagating real
 * ground inward from the footprint boundary over a bounded number of passes
 * (snapshot per pass so the fill is order-independent / deterministic). Any
 * cell still empty after the cap — a deeply enclosed void — takes the global
 * mean. This is a true 2-D fill, not a 1-D streak.
 */
function fillHoles(grid: Float32Array, W: number, H: number): void {
  let holes = 0, sum = 0, finite = 0;
  for (const value of grid) {
    if (Number.isFinite(value)) { sum += value; finite++; }
    else holes++;
  }
  if (holes === 0) return;
  if (finite === 0) { grid.fill(0); return; } // pathological; keep it finite
  const mean = sum / finite;

  const PASSES = 24;
  for (let pass = 0; pass < PASSES && holes > 0; pass++) {
    const snap = grid.slice();
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (Number.isFinite(snap[i])) continue;
        let s = 0, c = 0;
        if (x > 0     && Number.isFinite(snap[i - 1])) { s += snap[i - 1]; c++; }
        if (x < W - 1 && Number.isFinite(snap[i + 1])) { s += snap[i + 1]; c++; }
        if (y > 0     && Number.isFinite(snap[i - W])) { s += snap[i - W]; c++; }
        if (y < H - 1 && Number.isFinite(snap[i + W])) { s += snap[i + W]; c++; }
        if (c > 0) { grid[i] = s / c; holes--; }
      }
    }
  }
  if (holes > 0) {
    for (let i = 0; i < grid.length; i++) if (!Number.isFinite(grid[i])) grid[i] = mean;
  }
}

/**
 * Reject gross below-ground returns from the minimum-elevation grid, in place.
 *
 * A cell is a spike when its lowest return sits more than `gap` below the MEDIAN
 * of its measured 8-neighbours. The comparison is against the NEIGHBOURS and not
 * within the cell on purpose: a cell on a building edge legitimately holds one
 * ground return under several roof returns, and a within-cell rule would discard
 * that ground and lift the surface onto the roof. A blunder is low relative to
 * the terrain around it; a ground return under a roof is not.
 *
 * A spike falls back to the cell's SECOND-lowest return, which on a blunder cell
 * is the real bare earth. A cell holding only ONE return is left alone: one
 * return is one measurement, and discarding it would leave a void where there
 * was data, which the void gates then read as ground that was never observed.
 * `classifyGroundSmrf` takes the same position for the same reason — a cell with
 * too few returns carries no evidence that either of them is a blunder — and
 * measuring it on the corpus showed the alternative trading a rejected spike for
 * an abstention on a point above it.
 *
 * ONE PASS, and it says so: a cell holding TWO blunders falls back to the second
 * one and stays low. `gap <= 0` disables the step entirely.
 *
 * A cell with fewer than three measured neighbours is left alone. At the
 * footprint edge there is not enough surrounding terrain to call anything an
 * outlier, and guessing there would trade a blunder for an invented cliff.
 *
 * Returns the number of cells rejected, for the warning list.
 */
export function rejectLowOutliers(
  gridMin: Float32Array,
  gridMin2: Float32Array,
  measured: Uint8Array,
  W: number,
  H: number,
  gap: number,
): number {
  if (gap <= 0 || !Number.isFinite(gap)) return 0;
  // Snapshot so the pass is order-independent: a cell already rejected must not
  // change the median its neighbour is judged against.
  const snap = gridMin.slice();
  const neigh = new Float64Array(8);
  let rejected = 0;
  for (let cy = 0; cy < H; cy++) {
    for (let cx = 0; cx < W; cx++) {
      const c = cy * W + cx;
      // Measured, and holding a runner-up to fall back to. A single-return cell
      // is left alone rather than emptied — see the doc comment.
      if (measured[c] === 0 || !Number.isFinite(gridMin2[c])) continue;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = cy + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const xx = cx + dx;
          if (xx < 0 || xx >= W) continue;
          const j = yy * W + xx;
          if (measured[j] === 0) continue;
          const v = snap[j];
          // Insertion sort into a fixed 8-slot buffer: eight elements, so this
          // is cheaper than allocating and sorting an array per cell.
          let k = n;
          while (k > 0 && neigh[k - 1] > v) {
            neigh[k] = neigh[k - 1];
            k--;
          }
          neigh[k] = v;
          n++;
        }
      }
      if (n < 3) continue;
      const median = n % 2 === 1 ? neigh[(n - 1) / 2] : (neigh[n / 2 - 1] + neigh[n / 2]) / 2;
      if (!(snap[c] < median - gap)) continue;
      gridMin[c] = gridMin2[c];
      rejected++;
    }
  }
  return rejected;
}

/**
 * Derive a coarse ASPRS classification for an unclassified cloud. Returns the
 * per-point codes plus honest provenance. Deterministic.
 */
export function deriveClassification(
  positions: Float32Array,
  count: number,
  options: DeriveClassificationOptions = {},
  onPhase?: (phase: string, fraction?: number) => void,
): DeriveClassificationResult {
  // Progress is best-effort. A phase is named when it starts; each long
  // per-point pass also reports how far it has got every PROGRESS_EVERY points,
  // so a worker's reply deadline measures real silence, not one long pass.
  let current = '';
  const phase = (p: string): void => { current = p; try { onPhase?.(p); } catch { /* progress is best-effort */ } };
  // A phase with two passes gives each its share of the fraction (`base`, `span`).
  const tick = (i: number, base = 0, span = 1): void => {
    if ((i & PROGRESS_MASK) !== 0 || i === 0) return;
    try { onPhase?.(current, base + span * (i / count)); } catch { /* progress is best-effort */ }
  };
  const o = { ...DEFAULTS, ...options };
  // A Y-up source is rotated into this module's Z-up frame first, on a COPY:
  // the caller's buffer is the live cloud, and the codes below are returned
  // by index, which the rotation preserves.
  if (options.upAxis === 'y') {
    positions = yUpToCanonicalZUp(positions.slice(0, count * 3));
  }
  const b = computeBounds(positions, count);

  const emptyResult = (reason: string): DeriveClassificationResult => ({
    codes: new Uint8Array(count).fill(DERIVED_UNCLASSIFIED),
    counts: { [DERIVED_UNCLASSIFIED]: count },
    cellSizeM: Number.NaN,
    gridWidth: 0,
    gridHeight: 0,
    derived: true,
    provenance: `Derived classification not computed (${reason}).`,
    confidence: Number.NaN,
    classConfidence: {},
    warnings: [`Classification not computed (${reason}).`],
    notes: [],
    // The run produced nothing, but WHICH classifier declined still belongs in
    // the record: a reader holding the file has to be able to tell an empty
    // result from a missing one. No grid was resolved, so no `cellSizeM` is
    // stated and no cue is claimed.
    classifier: {
      method: CLASSIFIER_METHOD_TAG,
      presetId: CLASSIFIER_PRESET.id,
      presetDigest: CLASSIFIER_PRESET.digest,
      parameters: { ...DEFAULTS },
      cues: [],
    },
  });

  if (count <= 0 || b.finite < 3 || b.maxX <= b.minX || b.maxY <= b.minY) {
    return emptyResult('insufficient or degenerate geometry');
  }

  const cell = chooseCellSize(b, count, options);
  const W = Math.max(1, Math.ceil((b.maxX - b.minX) / cell) + 1);
  const H = Math.max(1, Math.ceil((b.maxY - b.minY) / cell) + 1);

  const cellOf = (x: number, y: number): number => {
    let cx = Math.floor((x - b.minX) / cell);
    let cy = Math.floor((y - b.minY) / cell);
    if (cx < 0) cx = 0; else if (cx >= W) cx = W - 1;
    if (cy < 0) cy = 0; else if (cy >= H) cy = H - 1;
    return cy * W + cx;
  };

  // 1. Grid-minimum surface. The SECOND lowest return per cell is tracked
  //    alongside it, so the low-outlier rejection below has something real to
  //    fall back to rather than an interpolated guess.
  //    Producer noise (7, 18) and Withheld points are not terrain: they keep
  //    their codes but stay out of the surface, or a clustered patch below
  //    grade would drop the bare earth and lift real ground into vegetation.
  phase(CLASSIFY_PHASES[0]);
  const keptCodes = options.existingClassification?.length === count ? options.existingClassification : undefined;
  const flags = options.classificationFlags?.length === count ? options.classificationFlags : undefined;
  let surfaceExcluded = 0;
  const gridMin = new Float32Array(W * H).fill(Number.NaN);
  const gridMin2 = new Float32Array(W * H).fill(Number.NaN);
  for (let i = 0; i < count; i++) {
    tick(i);
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    if ((keptCodes && NOISE_CLASSES.has(keptCodes[i])) || (flags && isWithheld(flags[i]))) { surfaceExcluded++; continue; }
    const c = cellOf(x, y);
    const cur = gridMin[c];
    if (!Number.isFinite(cur) || z < cur) {
      gridMin2[c] = cur; // the old minimum becomes the runner-up (NaN first time)
      gridMin[c] = z;
    } else if (!Number.isFinite(gridMin2[c]) || z < gridMin2[c]) {
      gridMin2[c] = z;
    }
  }
  // MEASURED mask — which ground cells actually saw a point, captured BEFORE the
  // holes are filled. fillHoles fabricates a plausible bare earth inside voids
  // (so the math stays finite), but a height measured against fabricated ground
  // is not trustworthy. This mask lets the classifier (a) downgrade points that
  // sit over filled-in voids and (b) report an honest confidence + void warning,
  // instead of silently presenting an interpolated surface as if it were real.
  const measured = new Uint8Array(W * H);
  for (let c = 0; c < gridMin.length; c++) {
    if (Number.isFinite(gridMin[c])) measured[c] = 1;
  }

  // 1b. Low-outlier rejection, BEFORE the morphology. Grayscale opening removes
  //     peaks and not pits, so a below-ground blunder is never carved out by
  //     the steps that follow: it seeds the minimum grid, the erosion carries it
  //     across the whole structuring element, and once blunders are closer
  //     together than the largest window the opened surface collapses to
  //     blunder level everywhere.
  const despiked = rejectLowOutliers(gridMin, gridMin2, measured, W, H, o.despikeNeighbourFactor * (o.elevThresholdM + o.slope * cell));

  fillHoles(gridMin, W, H);

  // 2. Progressive morphological opening → bare-earth grid. Geometric window
  //    ladder 1,2,4,… up to maxObjectSize; the threshold grows with the window
  //    so larger structures need a larger drop to be carved out (slope-scaled).
  phase(CLASSIFY_PHASES[1]);
  const maxRadiusCells = Math.max(1, Math.round(o.maxObjectSizeM / cell));
  const ground = gridMin.slice();
  // The window ladder works on the grid, not on points, so the per-point tick
  // never fires here. Each window reports as a heartbeat with its share of the
  // ladder, so a slow device's long opening is never read as a dead worker.
  const windows = Math.floor(Math.log2(maxRadiusCells)) + 1;
  for (let r = 1, step = 0; r <= maxRadiusCells; r *= 2, step++) {
    if (step > 0) { try { onPhase?.(current, step / windows); } catch { /* progress is best-effort */ } }
    const opened = morphOpen(ground, W, H, r);
    const dhT = o.elevThresholdM + o.slope * (r * cell);
    for (let i = 0; i < ground.length; i++) {
      // Carve down to the opened surface where the raw stands proud by > dhT
      // (a building/tree the window can now see past) — this is the PMF object
      // test, applied to the grid so the surface converges to bare earth.
      if (Number.isFinite(ground[i]) && Number.isFinite(opened[i]) &&
          ground[i] - opened[i] > dhT) {
        ground[i] = opened[i];
      }
    }
  }

  // 3 + 4. Bilinear DTM sample + per-point HAG.
  phase(CLASSIFY_PHASES[2]);
  const dtmAt = (x: number, y: number): number => {
    const gx = (x - b.minX) / cell;
    const gy = (y - b.minY) / cell;
    let x0 = Math.floor(gx), y0 = Math.floor(gy);
    if (x0 < 0) x0 = 0;
    if (x0 > W - 2) x0 = Math.max(0, W - 2);
    if (y0 < 0) y0 = 0;
    if (y0 > H - 2) y0 = Math.max(0, H - 2);
    const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
    const fx = Math.min(1, Math.max(0, gx - x0));
    const fy = Math.min(1, Math.max(0, gy - y0));
    const v00 = ground[y0 * W + x0], v10 = ground[y0 * W + x1];
    const v01 = ground[y1 * W + x0], v11 = ground[y1 * W + x1];
    const a = v00 + (v10 - v00) * fx;
    const c2 = v01 + (v11 - v01) * fx;
    return a + (c2 - a) * fy;
  };

  // Ground support at a point: the fraction (0..1) of the four DTM bilinear
  // corner cells that were actually MEASURED (not hole-filled). A point's own
  // cell is always measured, so a real point scores ≥ 0.25; 1.0 means the local
  // ground is fully observed, while a low value means the height was sampled
  // mostly against fabricated void-fill and should not be trusted.
  const supportAt = (x: number, y: number): number => {
    const gx = (x - b.minX) / cell;
    const gy = (y - b.minY) / cell;
    let x0 = Math.floor(gx), y0 = Math.floor(gy);
    if (x0 < 0) x0 = 0;
    if (x0 > W - 2) x0 = Math.max(0, W - 2);
    if (y0 < 0) y0 = 0;
    if (y0 > H - 2) y0 = Math.max(0, H - 2);
    const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
    return (
      measured[y0 * W + x0] + measured[y0 * W + x1] +
      measured[y1 * W + x0] + measured[y1 * W + x1]
    ) / 4;
  };

  const hag = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    tick(i, 0, 0.5);
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      hag[i] = Number.NaN; continue;
    }
    const h = z - dtmAt(x, y);
    hag[i] = Number.isFinite(h) ? Math.max(0, h) : Number.NaN;
  }

  // 5. Per-cell roughness of ABOVE-GROUND HAG (Welford mean/variance) — the
  //    cheap geometry cue that separates smooth roofs from rough canopy.
  const cnt = new Float32Array(W * H);
  const mean = new Float32Array(W * H);
  const m2 = new Float32Array(W * H);
  for (let i = 0; i < count; i++) {
    tick(i, 0.5, 0.5);
    const h = hag[i];
    if (!Number.isFinite(h) || h <= o.groundBandM) continue;
    const x = positions[i * 3], y = positions[i * 3 + 1];
    const c = cellOf(x, y);
    const n = cnt[c] + 1; cnt[c] = n;
    const delta = h - mean[c];
    mean[c] += delta / n;
    m2[c] += delta * (h - mean[c]);
  }
  // Roughness is judged over the 3×3 cell NEIGHBOURHOOD, not a single cell:
  // at ~1 point per cell a lone roof cell can't be told from a stray return,
  // but a roof is locally smooth across several cells, so pooling the
  // neighbourhood's above-ground HAG gives a stable SD. The per-cell Welford
  // accumulators (cnt/mean/m2) are combined with Chan's parallel-variance
  // formula. A neighbourhood needs a minimum pooled count before it can be
  // called a planar structure.
  const MIN_PLANAR_POINTS = 6;
  const neighbourhoodIsPlanar = (cx: number, cy: number): boolean => {
    let accN = 0, accMean = 0, accM2 = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const yy = cy + dy;
      if (yy < 0 || yy >= H) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = cx + dx;
        if (xx < 0 || xx >= W) continue;
        const c = yy * W + xx;
        const nB = cnt[c];
        if (nB === 0) continue;
        const delta = mean[c] - accMean;
        const nTot = accN + nB;
        accMean += (delta * nB) / nTot;
        accM2 += m2[c] + (delta * delta * accN * nB) / nTot;
        accN = nTot;
      }
    }
    if (accN < MIN_PLANAR_POINTS) return false;
    return Math.sqrt(accM2 / (accN - 1)) <= o.buildingRoughnessMaxM;
  };

  // Optional RGB greenness cue (normalised Excess-Green). Only consulted to keep
  // a tall, locally-smooth GREEN patch from being mis-filed as a building —
  // never to invent vegetation where the geometry says ground. `colorStride`
  // (3 = RGB, 4 = RGBA) is inferred from the buffer length; an unusable buffer
  // disables the cue rather than throwing.
  const colors = options.colors;
  let colorStride = 0;
  if (colors && count > 0 && colors.length >= count * 3) {
    if (colors.length % count === 0 && colors.length / count === 4) colorStride = 4;
    else if (colors.length / count >= 3) colorStride = 3;
  }
  const greenAt = (i: number): number => {
    const j = i * colorStride;
    const r = colors![j], g = colors![j + 1], bl = colors![j + 2];
    const sum = r + g + bl;
    return sum > 0 ? (2 * g - r - bl) / sum : 0;
  };
  const useGreen = colorStride >= 3;
  // Opt-in: honour greenness INSIDE the ground band too, so a low green return
  // (a cover crop, a small plant) is Low vegetation (ASPRS class 3) rather than
  // Ground (class 2). A photosynthetic surface is vegetation regardless of
  // height; the same Excess-Green threshold that separates canopy from a roof
  // separates live foliage from bare soil here. Off by default — the
  // reclassified returns are dropped by the bare-earth ground filter, so this
  // trades DTM density over vegetated ground for label fidelity.
  const useLowVegGreen = useGreen && (options.lowVegByGreenness ?? false);

  // Optional return-number cue. A TALL point from a MULTI-return pulse
  // (returnCount > 1) penetrated a canopy — a solid roof reflects the whole pulse
  // in ONE return — so it reads as vegetation, not a building. The strongest
  // aerial veg-vs-structure signal; supplements geometry + greenness the same
  // way. Both arrays required and count-length; otherwise the cue is off.
  const retNum = options.returnNumber;
  const retCount = options.returnCount;
  const useReturns = !!(
    retNum && retCount && retNum.length >= count && retCount.length >= count
  );
  const vegByReturn = (i: number): boolean => retCount![i] > 1;

  // v3 structural-verticality rescue. A tall point the per-cell roughness rule
  // sends to vegetation is re-examined with eigen descriptors over a
  // `structuralNeighborRadiusM` neighbourhood: a planar-VERTICAL one is a wall
  // face (a building), not foliage — the frozen corpus's walls-roofs weakness. The
  // 3D hash is built lazily on the first candidate, so a scan with none pays
  // nothing; `structuralNeighborRadiusM = 0` restores v2 behaviour exactly.
  const structRadius = o.structuralNeighborRadiusM;
  let structHash: SpatialHash3d | null = null;
  let usedStructural = false;
  const isWall = (x: number, y: number, z: number): boolean => {
    if (!(structRadius > 0) || count < 3) return false;
    if (!structHash) structHash = new SpatialHash3d(positions, structRadius);
    const ids = structHash.queryRadius(x, y, z, structRadius);
    // A real wall face carries many points on one planar surface; a stray
    // vertical patch on natural terrain has few. Require a substantial
    // neighbourhood before trusting the descriptor (cf. MIN_PLANAR_POINTS).
    if (ids.length < STRUCT_MIN_NEIGHBORS) return false;
    // Stricter verticality than the default cue so a steep natural slope is not
    // read as a wall (see structuralVerticalityMin).
    const cueParams = { ...DEFAULT_VERTICALITY_CUE, verticalityHigh: o.structuralVerticalityMin };
    if (structureForNeighborhood(positions, ids, cueParams) === 'planar-vertical') {
      usedStructural = true;
      return true;
    }
    return false;
  };

  // 6. Rule classification + per-point ground support.
  phase(CLASSIFY_PHASES[3]);
  const codes = new Uint8Array(count);
  // Classify-the-gaps: keep every producer-assigned class (anything other than
  // 0/1) verbatim, overwriting only the derived value. The derived pass still
  // runs over ALL points (it needs them for the ground surface), but its output
  // fills only the unclassified holes, so a scan that arrived with Ground keeps
  // it and gains vegetation / building around it. Applied in the loop, so the
  // counts and per-class support below are taken over the FINAL codes without
  // keeping a per-point support array.
  const existing = options.existingClassification;
  const preserved = !!(existing?.length === count);
  // Null-prototype: the keys are classification codes read from the file, and
  // a plain object literal would resolve inherited names on lookup. The codes
  // are numeric, so this is defence rather than a fix, but two registries in
  // this release shipped with exactly that collision.
  const counts: Record<number, number> = Object.create(null) as Record<number, number>;
  const classSupportSum: Record<number, number> = Object.create(null) as Record<number, number>;
  let supportSum = 0;
  let supportN = 0;
  let lowSupportN = 0; // points whose ground was mostly hole-filled
  let voidDowngraded = 0;
  for (let i = 0; i < count; i++) {
    tick(i);
    const h = hag[i];
    let code: number;
    let s = 0; // 0..1 for a finite point; a non-finite one contributes 0
    if (!Number.isFinite(h)) {
      code = DERIVED_UNCLASSIFIED;
    } else {
      const x = positions[i * 3], y = positions[i * 3 + 1];
      s = supportAt(x, y);
      supportSum += s; supportN++;
      if (s < 0.5) lowSupportN++;
      if (h <= o.groundBandM) {
        // Ground band: bare earth, UNLESS the caller opted to honour greenness
        // here and this return reads as live foliage (see useLowVegGreen).
        code =
          useLowVegGreen && greenAt(i) >= o.vegGreennessMin ? DERIVED_LOW_VEG : DERIVED_GROUND;
      } else if (s < o.minGroundSupport) {
        // Tall point, but its height was sampled mostly against hole-filled
        // void — we cannot trust the HAG, so we refuse to guess a class here.
        code = DERIVED_UNCLASSIFIED;
        voidDowngraded++;
      } else {
        let cx = Math.floor((x - b.minX) / cell); if (cx < 0) cx = 0; else if (cx >= W) cx = W - 1;
        let cy = Math.floor((y - b.minY) / cell); if (cy < 0) cy = 0; else if (cy >= H) cy = H - 1;
        const planar = neighbourhoodIsPlanar(cx, cy);
        // A smooth, tall patch is a building UNLESS it reads strongly green — on
        // photogrammetry, canopy is often locally smooth and would otherwise be
        // mistaken for a roof. Green ⇒ fall through to the vegetation bands.
        const green = useGreen && greenAt(i) >= o.vegGreennessMin;
        // A multi-return pulse penetrated foliage — a solid roof would not. So a
        // tall smooth patch that is multi-return is canopy, not a building.
        const vegReturn = useReturns && vegByReturn(i);
        if (planar && h >= o.buildingMinHagM && !green && !vegReturn) {
          // A building also demands firmer ground than vegetation: an
          // extrapolated scan-edge DTM otherwise conjures tall smooth "roofs"
          // out of boundary slopes. Below the gate the height can't be trusted,
          // so leave it Unclassified rather than invent a structure.
          if (s >= o.buildingMinSupport) {
            code = DERIVED_BUILDING;
          } else {
            code = DERIVED_UNCLASSIFIED;
            voidDowngraded++;
          }
        } else if (
          // v3 structural rescue: not planar by roughness (a wall's per-cell HAG
          // is rough), but tall, well-supported, not-green, not-multi-return — and
          // its eigen neighbourhood is a planar VERTICAL face. That is a wall, not
          // vegetation. Same firm-ground gate a roughness building demands.
          h >= o.buildingMinHagM &&
          !green &&
          !vegReturn &&
          s >= o.buildingMinSupport &&
          isWall(x, y, positions[i * 3 + 2])
        ) {
          code = DERIVED_BUILDING;
        } else if (h < o.lowVegBandM) {
          code = DERIVED_LOW_VEG;
        } else if (h < o.medVegBandM) {
          code = DERIVED_MED_VEG;
        } else {
          code = DERIVED_HIGH_VEG;
        }
      }
    }
    if (preserved) {
      const ex = existing![i];
      if (ex !== DERIVED_UNCLASSIFIED && ex !== 0) code = ex;
    }
    codes[i] = code;
    // Counts + per-class support over the FINAL code, so the legend totals and
    // the per-class confidence both match what is rendered.
    counts[code] = (counts[code] ?? 0) + 1;
    classSupportSum[code] = (classSupportSum[code] ?? 0) + s;
  }
  const classConfidence: Record<number, number> = Object.create(null) as Record<number, number>;
  for (const k of Object.keys(counts)) {
    const c = Number(k);
    classConfidence[c] = counts[c] > 0 ? classSupportSum[c] / counts[c] : 0;
  }

  // Overall confidence — the mean ground support, tempered by density (returns
  // per ground cell) and grid coarseness (how far cellSize had to grow past the
  // ~1 m the literature grids at). Each factor is a 0..1 multiplier so any one
  // weak signal pulls the score down, and the score never overclaims.
  const meanSupport = supportN > 0 ? supportSum / supportN : 0;
  const ptsPerCell = (count / (W * H));
  const densityFactor = clamp01(ptsPerCell / (ptsPerCell + 1)); // 0.5 at ~1 pt/cell
  // The cell in metres where the frame gives a ground unit, else in source units.
  const cellInMetres = !o.linearUnitAssumed && o.groundGrid === undefined;
  const cellStated = cellInMetres && o.linearUnitToMetres && o.linearUnitToMetres > 0 ? cell * o.linearUnitToMetres : cell;
  const coarseness = clamp01(2 / (2 + Math.max(0, cellStated - 1))); // 1 at ≤1 m, decays as cell grows
  const confidence = clamp01(meanSupport * (0.5 + 0.5 * densityFactor) * coarseness);

  // Void measure is POINT-based (fraction of points sitting over interpolated
  // ground), NOT grid-based — an irregular scan footprint leaves the bounding
  // box full of out-of-footprint empty cells that say nothing about the data
  // under the actual points, so a grid-fill ratio would cry "voids" on a clean
  // diagonal scan. Support is measured only where points are.
  const lowSupportFraction = supportN > 0 ? lowSupportN / supportN : 0;
  const warnings: string[] = [];
  const cellUnit = cellInMetres ? 'm' : 'source units';
  // First, because the one-line summaries show only the first caveat, and an
  // assumed unit changes what every threshold meant.
  if (o.linearUnitAssumed) {
    warnings.push(
      'Linear unit unconfirmed. Thresholds set in metres were applied in source ' +
        'units, so the same geometry in another unit would classify differently.',
    );
  }
  if (o.groundGrid !== undefined) {
    warnings.push(
      `${o.groundGrid} grid units are not ground metres. Horizontal thresholds set in metres were ` +
        'applied in grid units, so the same object can classify differently at another latitude.',
    );
  }
  if (lowSupportFraction > 0.25) {
    warnings.push(
      `Large unsupported voids: ${Math.round(lowSupportFraction * 100)}% of points sit ` +
        `over interpolated ground; derived classification is unreliable there.`,
    );
  }
  if (meanSupport < 0.6) {
    warnings.push('Sparse ground support: many heights rest on interpolated ground.');
  }
  if (voidDowngraded > 0) {
    warnings.push(
      `${voidDowngraded} point${voidDowngraded === 1 ? '' : 's'} over voids were left ` +
        `Unclassified rather than guessed.`,
    );
  }
  if (cellStated > 1.5) {
    warnings.push(
      `Coarse classification grid (${cellStated.toFixed(1)} ${cellUnit}): fine structure may be missed.`,
    );
  }
  if (despiked > 0) {
    warnings.push(
      `${despiked} grid cell${despiked === 1 ? '' : 's'} held a return well below the ` +
        `surrounding terrain; it was rejected as a low outlier before the ground surface ` +
        `was built.`,
    );
  }

  const modeNotes: string[] = [];
  if (useGreen) modeNotes.push('RGB vegetation index');
  if (useReturns) modeNotes.push('multi-return vegetation cue');
  if (usedStructural) modeNotes.push('structural-verticality wall rescue');
  if (preserved) modeNotes.push('producer classes preserved (gaps only)');
  if (surfaceExcluded > 0) modeNotes.push('producer noise and withheld points kept out of the ground surface');
  const modeSuffix = modeNotes.length > 0 ? ` (${modeNotes.join('; ')})` : '';

  const cues: string[] = [];
  if (useGreen) cues.push(CUE_RGB);
  if (useReturns) cues.push(CUE_RETURNS);
  if (usedStructural) cues.push(CUE_STRUCTURAL);
  if (preserved) cues.push(CUE_PRESERVED);
  if (surfaceExcluded > 0) cues.push(CUE_NOISE_EXCLUDED);
  if (o.linearUnitAssumed) cues.push(CUE_UNIT_ASSUMED);
  if (o.groundGrid !== undefined) cues.push(CUE_GROUND_GRID);

  const classifier: ClassifierProvenance = {
    method: CLASSIFIER_METHOD_TAG,
    presetId: CLASSIFIER_PRESET.id,
    presetDigest: CLASSIFIER_PRESET.digest,
    // Numeric parameters only, projected key by key: `o` also carries the
    // caller's typed arrays (colours, returns, producer classes), and a record
    // meant to be serialised into an export must not drag a point buffer with
    // it. The RESOLVED grid is stated, not the requested one — `cellSizeM` is
    // derived from the point spacing when the caller omits it and grows again
    // to respect `maxGridDim`, so the request would misdescribe the run.
    parameters: numericParameters(o, cell),
    cues,
  };

  return {
    codes,
    counts,
    cellSizeM: cell,
    gridWidth: W,
    gridHeight: H,
    derived: true,
    provenance:
      `Derived (heuristic) classification: progressive morphological ground ` +
      `filter + height-above-ground ${cellInMetres ? `at ${cellStated.toFixed(2)} m grid` : `on a grid of ${cellStated.toFixed(2)} source units`}${modeSuffix}. ` +
      `${CLASSIFIER_METHOD_TAG}, preset ${CLASSIFIER_PRESET.id}. ` +
      `Not a survey-grade or producer classification; validate before relying on it.`,
    confidence,
    classConfidence,
    warnings,
    notes: modeNotes,
    classifier,
  };
}
