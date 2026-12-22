/**
 * datasetIntelligence.ts
 *
 * Pure-data classifiers that turn the Terrain Foundation's
 * deterministic outputs into compact, user-readable buckets — the
 * Inspector's "Dataset Intelligence" card renders these as text and
 * coloured chips.
 *
 * This layer DOES NOT classify points, does NOT extract ground, does
 * NOT generate a DTM/DSM/contours, and does NOT make survey-grade
 * claims. It is informational only.
 *
 * Inputs come from layers that already exist:
 *
 *   - point count + bounding-box volume + optional resident-neighbour
 *     density
 *   - aggregate slope / roughness / elevation variance over a
 *     bounded sample
 *   - terrain suggestion (classification histogram, optional)
 *   - coverage meta from TerrainAnalysisResult
 *
 * The output bands are chosen to be wide enough that small numeric
 * jitter at bucket boundaries doesn't make the card flicker. Every
 * band is documented with the analytic threshold it represents so
 * a reader can reason about why a dataset ended up in a given bucket.
 *
 * No DOM, no three.js, no I/O — usable from the engine, the worker,
 * or a future test harness without dragging the renderer along.
 */

/**
 * Single source of truth for the terrain metric schema version surfaced in
 * the Dataset Intelligence card. Bump this when the deterministic metric set
 * changes; callers reference the constant rather than hard-coding a string so
 * the version can never drift between call sites again.
 *
 * v0.4.4 — bumped because the release changed metric semantics:
 *   - aspect (and hillshade lighting) was mirrored north–south on the
 *     northing-up analysis grids; the formula was corrected, so aspect-derived
 *     values differ from v0.4.1 output for the same cloud;
 *   - contours are now registered to cell centres, removing a systematic
 *     half-cell southwest shift relative to the exported DEM;
 *   - horizontal linear units are read from the horizontal CRS only (a
 *     compound WKT's vertical UNIT no longer wins, fixing ~3.28× errors on
 *     US-survey-feet scans).
 */
export const TERRAIN_METRIC_VERSION = 'v0.4.4';

import type {
  TerrainCoverageMeta,
  TerrainCoverageMode,
} from './TerrainContracts';
import { groundEvidenceScore, groundEvidenceText, type GroundEvidence } from './groundEvidence';
import type { TerrainSuggestionResult } from '../render/terrainSuggestion';

// ── Output buckets ─────────────────────────────────────────────────

/**
 * Point-density bucket. `'unknown'` is the explicit "we have neither a
 * measured density nor the point-count / bbox to derive one" reading; the
 * UI renders it as "—" so a missing signal never displays a confident
 * "Sparse" reading that would suggest the dataset was actually that thin.
 */
export type DensityBucket = 'unknown' | 'sparse' | 'moderate' | 'dense' | 'very-dense';

/**
 * Terrain-complexity bucket. `'unknown'` is the explicit "we have no
 * usable slope / roughness / variance signal" reading; the UI renders
 * it as "—" so a missing engine pass never displays a confident
 * "Low" reading that would suggest the dataset was actually analysed.
 */
export type ComplexityBucket = 'unknown' | 'low' | 'moderate' | 'high' | 'very-high';

/**
 * Ground-visibility-estimate bucket. `'unknown'` is the explicit
 * "no classification histogram or roughness signal" reading. Same
 * honest-display rationale as `ComplexityBucket`.
 */
export type GroundVisibilityBucket = 'unknown' | 'poor' | 'fair' | 'good' | 'excellent';

/**
 * Streaming coverage bucket — the engine's TerrainCoverageMode plus one
 * card-only reading: `'display-sample'` is a STATIC load whose resident points
 * are a loader-strided display sample of the file (the full extent is present,
 * not every point). The engine never emits it; the load-time summary does.
 */
export type CoverageBucket = TerrainCoverageMode | 'display-sample';

/** Coverage meta as the card takes it — the engine's meta widened to {@link CoverageBucket}. */
export type IntelCoverageMeta = Omit<TerrainCoverageMeta, 'coverage'> & {
  readonly coverage: CoverageBucket;
  /**
   * True only when every point the source declares is resident/decoded. Distinct
   * from `coverage: 'full'`, which the engine emits when the grid spans the
   * extent. Gates that need the complete data read this, never the coverage.
   */
  readonly sourceComplete?: boolean;
  /** Points held in memory for display when a static load was strided. */
  readonly displayPointCount?: number;
  /** The file holds fewer records than its header declares: a partial read, not a sample. */
  readonly truncated?: boolean;
};

/** The Dataset Intelligence rows that carry a bucket. */
export type IntelDimension = 'density' | 'complexity' | 'groundVisibility' | 'coverage';

/**
 * Qualitative signal tier for a Dataset Intelligence row, used to drive a
 * quiet colour accent on the card. It maps the per-dimension buckets onto a
 * single honest scale:
 *   - `strong` / `moderate` / `weak` — the genuine quality axes (how much data,
 *     how visible the ground, how complete the coverage).
 *   - `neutral` — terrain complexity is DESCRIPTIVE, not a quality. A rugged
 *     site is not "worse" than a flat one, so complexity never gets a
 *     good/bad colour.
 *   - `unknown` — no signal; rendered muted, mirroring the `—` label.
 */
export type SignalTier = 'strong' | 'moderate' | 'weak' | 'neutral' | 'unknown';

/** Map a dimension's bucket onto its honest signal tier (see {@link SignalTier}). */
export function signalTier(dimension: IntelDimension, bucket: string): SignalTier {
  if (bucket === 'unknown') return 'unknown';
  switch (dimension) {
    case 'density':
      if (bucket === 'sparse') return 'weak';
      if (bucket === 'moderate') return 'moderate';
      return 'strong'; // dense, very-dense
    case 'groundVisibility':
      if (bucket === 'poor') return 'weak';
      if (bucket === 'fair') return 'moderate';
      return 'strong'; // good, excellent
    case 'coverage':
      if (bucket === 'full') return 'strong';
      if (bucket === 'resident-only') return 'moderate';
      if (bucket === 'display-sample') return 'neutral'; // a load fact, not a quality
      return 'weak'; // sampled — partial, carries the streaming caveat
    case 'complexity':
      return 'neutral'; // descriptive, never judged
  }
}

/**
 * Confidence colour band — drives the chip colour, not the value.
 *
 * v0.3.10 honesty pass — added `'unknown'`. Used when no engine pass
 * has produced a confidence measurement (the cheap header-only
 * summary that runs at load time has no terrain-stability signal).
 * Renders as a muted-gray chip with a "—" label so the card reads as
 * "we don't know yet" instead of fabricating a green/yellow/red band
 * from a hardcoded constant the way `60` and `50` used to.
 */
export type ConfidenceBand = 'green' | 'yellow' | 'red' | 'unknown';

// ── Input + result types ───────────────────────────────────────────

/**
 * Everything the orchestrator can hand the summariser. Every field is
 * optional so the card can render partial information without the
 * orchestrator having to lie about what it knows.
 */
export interface DatasetIntelligenceInput {
  /** Number of points the loader declared on the cloud. */
  readonly pointCount?: number;
  /**
   * Bounding-box volume in scan-local cubic units. Used together
   * with `pointCount` to estimate density. Pass the bbox volume in
   * metres-cubed when the source CRS uses metres; the summariser does
   * not apply a unit scale.
   */
  readonly bboxVolume?: number;
  /**
   * Bounding-box spans `[x, y, z]` in METRES. Optional, and only supplied when
   * the source CRS declares a real linear unit (same fail-closed gate as
   * `bboxVolume`). With the spans in hand the summariser can tell a flat
   * airborne swath from a tall interior scan and tier the flat one on points
   * per footprint m², which is the figure a surveyor reads. Without them the
   * density reading falls back to the volume-only estimate.
   */
  readonly bboxSpansM?: readonly [number, number, number];
  /**
   * Average resident-neighbour density (points per metre cubed)
   * measured by a sampled pass. Optional — when present
   * it overrides the bbox-derived estimate.
   */
  readonly residentDensity?: number;
  /**
   * Aggregate slope in degrees, averaged across the sampled
   * neighborhoods. Drives the complexity bucket together with
   * `meanRoughness` and `elevationVariance`.
   */
  readonly meanSlopeDeg?: number;
  /** Aggregate RMS roughness in metres. */
  readonly meanRoughness?: number;
  /** Aggregate elevation variance in metres-squared. */
  readonly elevationVariance?: number;
  /** Optional terrain-suggestion (classification histogram). */
  readonly terrainSuggestion?: TerrainSuggestionResult;
  /** Ground a finished terrain run measured out of every return it read. */
  readonly groundEvidence?: GroundEvidence;
  /** True once a terrain run's values have been folded in — drives the engine status. */
  readonly engineRan?: boolean;
  /**
   * ENGINE-DERIVED complexity (v0.5.4): the real VRM/TPI summary from a
   * finished terrain run. When present it OVERRIDES the heuristic
   * slope/roughness/variance bucket — the band label comes from the VRM
   * median and `detail` carries the numeric median + IQR with window and
   * units, pre-formatted by the lazily-loaded analysis chunk so this
   * always-loaded module stays passthrough. Absent until a run finishes;
   * the row then renders the heuristic bucket or an honest "—".
   */
  readonly complexityDerived?: DerivedComplexity;
  /** Coverage envelope from the Terrain Engine (or the load-time summary). */
  readonly coverageMeta?: IntelCoverageMeta;
  /**
   * Metric version label — surfaced in the Details panel so power
   * users can tell which v0.3.x cut produced the summary.
   */
  readonly metricVersion?: string;
  /**
   * The terrain verdict on screen already says only the streamed-in part was
   * analysed, so the coverage row does not repeat it as a callout.
   */
  readonly scopeStatedByBanner?: boolean;
}

/**
 * The engine-derived complexity payload a finished terrain run pushes into
 * the card (see {@link DatasetIntelligenceInput.complexityDerived}). All
 * strings are pre-formatted by the analysis chunk — single source, no drift.
 */
export interface DerivedComplexity {
  /** Band from the VRM median — never 'unknown' (absent means unknown). */
  readonly bucket: Exclude<ComplexityBucket, 'unknown'>;
  /** Band label ('Low' … 'Very High'). */
  readonly label: string;
  /** Numeric backing: VRM median [IQR] + window, TPI class + radius, units. */
  readonly detail: string;
}

/** The summarised, presentation-ready view. */
export interface DatasetIntelligence {
  readonly density: {
    readonly bucket: DensityBucket;
    readonly label: string;
    /**
     * Which measure produced the tier. The card and the scan story name the
     * row after this, so an areal reading is never presented as a volumetric
     * one.
     */
    readonly basis: DensityBasis;
  };
  readonly complexity: {
    readonly bucket: ComplexityBucket;
    readonly label: string;
    /**
     * Present only for the engine-derived (VRM/TPI) reading: the numeric
     * median + IQR, window/radius and units behind the band label.
     */
    readonly detail?: string;
  };
  readonly groundVisibility: {
    readonly bucket: GroundVisibilityBucket;
    readonly label: string;
    /**
     * The counts behind a run-measured bucket; absent when it was read from the
     * load-time classes.
     */
    readonly evidence?: GroundEvidence;
    /** {@link evidence} as a sentence. */
    readonly detail?: string;
  };
  readonly coverage: {
    readonly bucket: CoverageBucket;
    readonly label: string;
    readonly streamingWarning?: string;
  };
  readonly confidence: {
    readonly value: number;
    readonly band: ConfidenceBand;
    readonly label: string;
  };
  readonly details: {
    readonly coverageMode: string;
    readonly sourcePointCount: number | null;
    readonly analyzedPointCount: number | null;
    readonly metricVersion: string;
    readonly engineStatus: 'active' | 'idle';
  };
}

// ── Classifiers — every band reasoned about explicitly ─────────────

/**
 * Density bucket. Two paths:
 *  - If `residentDensity` is supplied (the engine ran a sampled pass),
 *    use empirical points-per-cubic-metre thresholds calibrated against
 *    typical airborne (low), drone (mid), terrestrial (high) scans.
 *  - Else fall back to `pointCount / bboxVolume` with the same scale.
 *
 * Returns 'unknown' when neither input is available — the card then
 * reads as "—" rather than a confident "Sparse" the data can't support.
 */
export function classifyDensity(
  input: Pick<DatasetIntelligenceInput, 'pointCount' | 'bboxVolume' | 'residentDensity'>,
): DensityBucket {
  // Prefer the engine-measured value when present.
  let candidate: number;
  if (input.residentDensity !== undefined && Number.isFinite(input.residentDensity)) {
    candidate = input.residentDensity;
  } else if (
    input.pointCount !== undefined &&
    input.bboxVolume !== undefined &&
    Number.isFinite(input.pointCount) &&
    Number.isFinite(input.bboxVolume) &&
    input.bboxVolume > 0
  ) {
    candidate = input.pointCount / input.bboxVolume;
  } else {
    candidate = Number.NaN;
  }
  if (!Number.isFinite(candidate) || candidate <= 0) return 'unknown';
  return densityBand(candidate, VOLUMETRIC_DENSITY_BANDS);
}

/**
 * Band edges in points per cubic metre. The bands are deliberately wide so a
 * typical drone scan reads as Dense, a typical airborne scan reads as Moderate,
 * and an interior terrestrial scan reads as Very Dense, without claiming
 * survey-grade accuracy.
 */
export const VOLUMETRIC_DENSITY_BANDS = [4, 40, 400] as const;

/** Band edges in points per square metre; see {@link classifyArealDensity}. */
export const AREAL_DENSITY_BANDS = [2, 8, 50] as const;

function densityBand(d: number, [moderate, dense, veryDense]: readonly [number, number, number]): DensityBucket {
  if (d < moderate) return 'sparse';
  if (d < dense) return 'moderate';
  if (d < veryDense) return 'dense';
  return 'very-dense';
}

/** Which density measure drove a headline density tier. */
export type DensityBasis = 'areal' | 'volumetric' | 'none';

/**
 * Tier an AREAL point density (points per m²) using bands aligned to the USGS
 * 3DEP nominal density floors the rest of the app references (QL2 ≥ 2 pts/m²,
 * QL1 ≥ 8). The output is a density word, never a quality level: below the QL2
 * floor is sparse, between the floors moderate, above QL1 dense, and
 * terrestrial / very low-altitude drone (≳ 50 pts/m²) very dense. Shares
 * {@link DensityBucket} with {@link classifyDensity} so an areal reading and a
 * volumetric one speak the same Sparse/Moderate/Dense language. Returns
 * 'unknown' for a non-finite or non-positive density.
 */
export function classifyArealDensity(pointsPerM2: number): DensityBucket {
  if (!Number.isFinite(pointsPerM2) || pointsPerM2 <= 0) return 'unknown';
  return densityBand(pointsPerM2, AREAL_DENSITY_BANDS);
}

/**
 * Vertical-to-horizontal span ratio at which a cloud stops reading as flat.
 * Above it the scene has real vertical structure (an interior, a façade) and
 * a per-volume density is the meaningful one; below it the scene is a sheet
 * (an aerial swath, a terrain tile) whose per-volume density is diluted by a
 * bounding box that is mostly empty air.
 */
export const TALL_EXTENT_RATIO = 0.5;

/**
 * Whether a bounding box counts as TALL under {@link TALL_EXTENT_RATIO}. Spans
 * are in metres; the comparison uses the SHORTER horizontal span so a long thin
 * corridor is not called tall just because its narrow axis is small.
 */
export function isTallExtent(spanX: number, spanY: number, spanZ: number): boolean {
  if (!Number.isFinite(spanX) || !Number.isFinite(spanY) || !Number.isFinite(spanZ)) return false;
  const minHoriz = Math.min(spanX, spanY);
  return minHoriz > 0 && spanZ > TALL_EXTENT_RATIO * minHoriz;
}

/** A density tier together with the measure it was judged on. */
export interface DensityTier {
  readonly bucket: DensityBucket;
  readonly basis: DensityBasis;
}

/**
 * Pick the headline density tier from the two measures.
 *
 * Flat clouds (vertical span much smaller than the footprint) read truest by
 * AREA: a thin airborne swath spread over a wide extent has a low per-m³
 * density that misclassifies as sparse even when its pts/m² is a comfortable
 * QL1. Tall clouds (interiors, façades) read truest by VOLUME. Whichever
 * measure is missing, the other is used rather than reporting nothing.
 *
 * Single source for both the streaming sample grade and the static
 * header-derived summary, so the two paths cannot drift apart.
 */
export function chooseDensityTier(input: {
  readonly arealDensityPerM2: number | null;
  readonly volumetricDensityPerM3: number | null;
  readonly isTall: boolean;
}): DensityTier {
  const arealBucket =
    input.arealDensityPerM2 != null ? classifyArealDensity(input.arealDensityPerM2) : 'unknown';
  const volumetricBucket =
    input.volumetricDensityPerM3 != null
      ? classifyDensity({ residentDensity: input.volumetricDensityPerM3 })
      : 'unknown';
  if (!input.isTall && arealBucket !== 'unknown') {
    return { bucket: arealBucket, basis: 'areal' };
  }
  if (volumetricBucket !== 'unknown') {
    return { bucket: volumetricBucket, basis: 'volumetric' };
  }
  if (arealBucket !== 'unknown') {
    return { bucket: arealBucket, basis: 'areal' };
  }
  return { bucket: 'unknown', basis: 'none' };
}

/**
 * The density tier the card shows, with the measure behind it.
 *
 * An engine-measured `residentDensity` is already a per-m³ figure, so it stays
 * volumetric. Otherwise, when the bbox SPANS are known in metres, the flat /
 * tall split above decides: a flat scan is tiered on points per footprint m²,
 * a tall one on points per m³. With no spans the reading falls back to the
 * volume-only estimate, unchanged.
 */
export function classifyDensityTier(
  input: Pick<
    DatasetIntelligenceInput,
    'pointCount' | 'bboxVolume' | 'residentDensity' | 'bboxSpansM'
  >,
): DensityTier {
  const volumeOnly = (): DensityTier => {
    const bucket = classifyDensity(input);
    return { bucket, basis: bucket === 'unknown' ? 'none' : 'volumetric' };
  };
  if (input.residentDensity !== undefined && Number.isFinite(input.residentDensity)) {
    return volumeOnly();
  }
  const spans = input.bboxSpansM;
  const n = input.pointCount;
  if (spans && n !== undefined && Number.isFinite(n) && n > 0) {
    const [sx, sy, sz] = spans;
    if (
      Number.isFinite(sx) && Number.isFinite(sy) && Number.isFinite(sz) &&
      sx > 0 && sy > 0 && sz >= 0
    ) {
      const footprintM2 = sx * sy;
      const volumeM3 = footprintM2 * sz;
      return chooseDensityTier({
        arealDensityPerM2: footprintM2 > 0 ? n / footprintM2 : null,
        volumetricDensityPerM3: volumeM3 > 0 ? n / volumeM3 : null,
        isTall: isTallExtent(sx, sy, sz),
      });
    }
  }
  return volumeOnly();
}

/** Human label for a density bucket. */
export function densityLabel(b: DensityBucket): string {
  switch (b) {
    case 'unknown':
      return '—';
    case 'sparse':
      return 'Sparse';
    case 'moderate':
      return 'Moderate';
    case 'dense':
      return 'Dense';
    case 'very-dense':
      return 'Very Dense';
  }
}

/**
 * Terrain complexity. Higher slope, roughness, and elevation variance
 * all push toward "Very High". The three signals are normalised then
 * combined with equal weight. A missing signal contributes 0 — the
 * resulting bucket is then a lower-bound estimate.
 */
export function classifyComplexity(
  input: Pick<DatasetIntelligenceInput, 'meanSlopeDeg' | 'meanRoughness' | 'elevationVariance'>,
): ComplexityBucket {
  // No engine signal yet → return 'unknown' so the UI renders an
  // honest "—" instead of fabricating a confident "Low" reading.
  const haveSlope = input.meanSlopeDeg !== undefined && Number.isFinite(input.meanSlopeDeg);
  const haveRough = input.meanRoughness !== undefined && Number.isFinite(input.meanRoughness);
  const haveVar = input.elevationVariance !== undefined && Number.isFinite(input.elevationVariance);
  if (!haveSlope && !haveRough && !haveVar) return 'unknown';
  const slopeNorm = normalise01(input.meanSlopeDeg, 0, 45);
  const roughNorm = normalise01(input.meanRoughness, 0, 0.5);
  const varNorm = normalise01(input.elevationVariance, 0, 25);
  const score = (slopeNorm + roughNorm + varNorm) / 3;
  // Score bands — picked so flat ground (< 5°, < 5 cm RMS) reads Low,
  // rolling hills (~15°, ~15 cm RMS) reads Moderate, foothills
  // (~25°, ~30 cm RMS) reads High, and mountainous terrain
  // (> 35°, > 40 cm RMS) reads Very High.
  if (score < 0.15) return 'low';
  if (score < 0.4) return 'moderate';
  if (score < 0.7) return 'high';
  return 'very-high';
}

/** Human label for a complexity bucket. */
export function complexityLabel(b: ComplexityBucket): string {
  switch (b) {
    case 'unknown':
      return '—';
    case 'low':
      return 'Low';
    case 'moderate':
      return 'Moderate';
    case 'high':
      return 'High';
    case 'very-high':
      return 'Very High';
  }
}

/**
 * Ground-visibility estimate. This is NOT a ground-classification
 * confidence — it is a heuristic for "if a future terrain extractor
 * tried to derive ground here, how successful is it likely to be?".
 * Inputs:
 *
 *   - terrainSuggestion.groundFraction: the share of points already
 *     classified as ground in the source file.
 *   - terrainSuggestion.vegetationFraction: penalises dense canopy.
 *   - groundEvidence: what a finished terrain run measured, in place of both.
 *   - meanRoughness: high local roughness pushes the bucket down.
 *
 * Returns 'poor' when nothing useful is available — the UI then
 * reads as "Poor" rather than claiming "Excellent" out of thin air.
 */
export function classifyGroundVisibility(
  input: Pick<
    DatasetIntelligenceInput,
    'terrainSuggestion' | 'meanRoughness' | 'residentDensity' | 'groundEvidence'
  >,
): GroundVisibilityBucket {
  // What a run measured replaces the load-time histogram: the lower of the
  // class 2 share of all returns and the share of occupied cells with ground.
  const measured = input.groundEvidence ? groundEvidenceScore(input.groundEvidence) : null;
  const suggest =
    measured === null ? input.terrainSuggestion : { groundFraction: measured, vegetationFraction: 0 };
  const haveClass = suggest !== undefined && Number.isFinite(suggest.groundFraction);
  const haveRough = input.meanRoughness !== undefined && Number.isFinite(input.meanRoughness);
  const haveDensity =
    input.residentDensity !== undefined && Number.isFinite(input.residentDensity);
  // No usable signal → return 'unknown'. The UI renders this as "—"
  // so the user never sees a confident "Poor" reading when nothing
  // was actually measured.
  if (!haveClass && !haveRough && !haveDensity) return 'unknown';
  // Prefer the source-classification signal when it's available —
  // it's the most direct evidence we have.
  let score = 0;
  if (suggest && Number.isFinite(suggest.groundFraction)) {
    score += clamp01(suggest.groundFraction);
    score -= 0.5 * clamp01(suggest.vegetationFraction ?? 0);
  } else if (haveDensity) {
    // Without classification, dense neighbourhoods get a small bump.
    score += clamp01((input.residentDensity ?? 0) / 200);
  }
  // Roughness penalty — fold local terrain disorder into the score.
  if (haveRough) {
    score -= clamp01((input.meanRoughness ?? 0) / 0.5) * 0.4;
  }
  if (score < 0.15) return 'poor';
  if (score < 0.35) return 'fair';
  if (score < 0.65) return 'good';
  return 'excellent';
}

/** Human label for a ground-visibility bucket. */
export function groundVisibilityLabel(b: GroundVisibilityBucket): string {
  switch (b) {
    case 'unknown':
      return '—';
    case 'poor':
      return 'Poor';
    case 'fair':
      return 'Fair';
    case 'good':
      return 'Good';
    case 'excellent':
      return 'Excellent';
  }
}

/** Coverage bucket maps the engine's coverage mode 1:1. */
export function classifyCoverage(meta: IntelCoverageMeta | undefined): CoverageBucket {
  // Without engine output the safest reading is "sampled" — that
  // triggers the streaming-warning string downstream so the user
  // never sees an over-confident result.
  if (!meta) return 'sampled';
  return meta.coverage;
}

/** Coverage row label for a truncated file, whatever the bucket. */
export const TRUNCATED_COVERAGE_LABEL = 'Truncated file';
/** Coverage caveat for a truncated file. */
export const TRUNCATED_COVERAGE_WARNING = 'The file is truncated: figures describe the points read, not the whole file.';

/**
 * Human label for a coverage bucket. A truncated file is named as such, never
 * a sample; one the loader also reduced for display states both facts.
 */
export function coverageLabel(b: CoverageBucket, truncated = false): string {
  if (truncated && b === 'display-sample') return `${TRUNCATED_COVERAGE_LABEL} · display sample`;
  if (truncated && b !== 'full') return TRUNCATED_COVERAGE_LABEL;
  switch (b) {
    case 'full':
      return 'Full dataset';
    case 'resident-only':
      return 'Resident nodes';
    case 'sampled':
      return 'Sampled points';
    case 'display-sample':
      return 'Full extent · display sample';
  }
}

/** Compact point count for the coverage note: "1.4 M", "850 K", "900". */
export function compactPointCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} M`;
  if (n >= 10_000) return `${Math.round(n / 1_000)} K`;
  return `${Math.round(n)}`;
}

/**
 * The caveat under the coverage row, worded by what the source really is.
 * Returns `undefined` for `full` coverage. Only a streaming source
 * (`resident-only`) talks about points still arriving; a local file reduced
 * to a display sample says so with its numbers, and an analysis that read a
 * sample of a finished load says that.
 */
export function coverageStreamingWarning(
  b: CoverageBucket,
  counts?: { readonly shown?: number; readonly total?: number },
  truncated = false,
): string | undefined {
  if (b === 'full') return undefined;
  if (truncated && b !== 'display-sample') return TRUNCATED_COVERAGE_WARNING;
  if (b === 'resident-only') {
    return 'Analysis is based on currently loaded data. Results may change as additional points stream.';
  }
  if (b === 'display-sample') {
    const shown = counts?.shown;
    const total = counts?.total;
    // A truncated file's total is the points read, so the sample is of those.
    const nums =
      shown !== undefined && total !== undefined && Number.isFinite(shown) && Number.isFinite(total) && total > shown
        ? ` ${compactPointCount(shown)} of ${compactPointCount(total)} points${truncated ? ' read' : ''}.`
        : '';
    if (truncated) {
      return `Display sample${nums ? `:${nums}` : '.'} The file is truncated, so figures describe a sample of the points read.`;
    }
    return `Display sample${nums ? `:${nums}` : '.'} Figures describe the sample, not every point.`;
  }
  return 'Analysis read a sample of the loaded points. Figures describe the sample, not every point.';
}

/**
 * Confidence colour band. The numeric value comes directly from the
 * engine's coverage-meta confidence; the band is purely a visual hint:
 *
 *   - undefined → unknown (no engine pass yet — render muted/"—")
 *   - 0..49     → red    ("low — interpret with caution")
 *   - 50..74    → yellow ("moderate")
 *   - 75..100   → green  ("high")
 *
 * v0.3.10 honesty pass — `'unknown'` is the new state for the cheap
 * header-only summary that runs at load time. Previously the loader
 * pushed a hardcoded `60`/`50` so the chip always rendered a green/
 * yellow band, implying the engine had measured stability when it
 * hadn't. Returning `'unknown'` when the input is absent or non-finite
 * lets the card surface "—" instead of a fake bucket.
 */
export function confidenceBand(confidence: number | undefined): ConfidenceBand {
  if (confidence === undefined || !Number.isFinite(confidence)) return 'unknown';
  if (confidence < 50) return 'red';
  if (confidence < 75) return 'yellow';
  return 'green';
}

// ── Top-level summariser ──────────────────────────────────────────

/**
 * Reduce a raw input bundle into a presentation-ready summary.
 * Returns `null` when the input is so empty there's nothing safe
 * to say — the card then renders its empty state.
 */
export function summariseDataset(input: DatasetIntelligenceInput): DatasetIntelligence | null {
  // Nothing useful at all? — let the UI fall back to the empty state.
  const hasAnyData =
    input.pointCount !== undefined ||
    input.residentDensity !== undefined ||
    input.meanSlopeDeg !== undefined ||
    input.meanRoughness !== undefined ||
    input.elevationVariance !== undefined ||
    input.terrainSuggestion !== undefined ||
    input.complexityDerived !== undefined ||
    input.coverageMeta !== undefined;
  if (!hasAnyData) return null;
  const densityTier = classifyDensityTier(input);
  // The engine-derived VRM/TPI reading (a real measurement with stated
  // window + units) outranks the heuristic bucket whenever a run supplied it.
  const derived = input.complexityDerived;
  const complexityBucket = derived ? derived.bucket : classifyComplexity(input);
  const groundBucket = classifyGroundVisibility(input);
  const coverageBucket = classifyCoverage(input.coverageMeta);
  const truncated = input.coverageMeta?.truncated === true;
  // v0.3.10 honesty pass — when no engine pass has produced a confidence
  // value, render "—" instead of fabricating a "0%" / "60%" badge. The
  // band returns 'unknown' for the same input so the chip styling
  // matches the textual state.
  const confidenceRaw = input.coverageMeta?.confidence;
  const confidenceHasSignal =
    typeof confidenceRaw === 'number' && Number.isFinite(confidenceRaw);
  const confidenceValue = confidenceHasSignal ? confidenceRaw : Number.NaN;
  const band = confidenceBand(confidenceRaw);
  const confidenceLabel = confidenceHasSignal
    ? `${Math.round(clamp(confidenceRaw, 0, 100))}/100 on measured cells`
    : '—';
  return {
    density: {
      bucket: densityTier.bucket,
      label: densityLabel(densityTier.bucket),
      basis: densityTier.basis,
    },
    complexity: derived
      ? { bucket: complexityBucket, label: derived.label, detail: derived.detail }
      : { bucket: complexityBucket, label: complexityLabel(complexityBucket) },
    groundVisibility: {
      bucket: groundBucket,
      label: groundVisibilityLabel(groundBucket),
      ...(input.groundEvidence && groundEvidenceScore(input.groundEvidence) !== null
        ? { evidence: input.groundEvidence, detail: groundEvidenceText(input.groundEvidence) }
        : {}),
    },
    coverage: {
      bucket: coverageBucket,
      label: coverageLabel(coverageBucket, truncated),
      // A streamed-in scope the terrain verdict already states is not said twice.
      streamingWarning: coverageBucket === 'resident-only' && input.scopeStatedByBanner
        ? undefined
        : coverageStreamingWarning(coverageBucket, {
          shown: input.coverageMeta?.displayPointCount,
          total: input.coverageMeta?.sourcePointCount,
        }, truncated),
    },
    confidence: { value: confidenceValue, band, label: confidenceLabel },
    details: {
      coverageMode: coverageLabel(coverageBucket, truncated),
      sourcePointCount:
        typeof input.coverageMeta?.sourcePointCount === 'number'
          ? input.coverageMeta.sourcePointCount
          : (input.pointCount ?? null),
      analyzedPointCount:
        typeof input.coverageMeta?.analyzedPointCount === 'number'
          ? input.coverageMeta.analyzedPointCount
          : null,
      metricVersion: input.metricVersion ?? TERRAIN_METRIC_VERSION,
      // Active only once a run's values arrived — a load-time coverageMeta is
      // header-derived and says nothing about the engine.
      engineStatus:
        input.engineRan || input.complexityDerived !== undefined || confidenceHasSignal
          ? 'active'
          : 'idle',
    },
  };
}

// ── tiny local helpers ────────────────────────────────────────────

/** Clamp into [0, 1]. */
function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.min(1, Math.max(0, x));
}

/** Clamp into [lo, hi]. */
function clamp(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo;
  return Math.min(hi, Math.max(lo, x));
}

/** Normalise a value to [0, 1] across [lo, hi]; 0 when missing. */
function normalise01(value: number | undefined, lo: number, hi: number): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  if (hi <= lo) return 0;
  return clamp01((value - lo) / (hi - lo));
}

// ─── Streaming scope stated by the terrain verdict ──────────────────────────
// The terrain panel records whether the verdict it shows says that only the
// streamed-in part of the scan was analysed; the Inspector card refreshers
// pass it to the card as `scopeStatedByBanner`, so the coverage callout does
// not say the same thing beside it.

let scopeBannerShown = false;
const scopeBannerListeners = new Set<() => void>();

/** Record whether the terrain verdict on screen states the streamed-in scope. */
export function setStreamingScopeBannerShown(next: boolean): void {
  if (next === scopeBannerShown) return;
  scopeBannerShown = next;
  for (const fn of scopeBannerListeners) fn();
}

export function streamingScopeBannerShown(): boolean {
  return scopeBannerShown;
}

/** Call `fn` whenever that verdict appears or goes. Returns the unsubscribe. */
export function onStreamingScopeBannerChange(fn: () => void): () => void {
  scopeBannerListeners.add(fn);
  return () => scopeBannerListeners.delete(fn);
}
