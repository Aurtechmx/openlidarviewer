/**
 * profileSampler.ts
 *
 * Sample a height-vs-distance profile along a cross-section line. Pure,
 * unit-testable in Node (no three.js, no DOM). The v0.3.5 release shipped
 * the scalar geometry of a Profile measurement (`profileMetrics` in
 * `geometry.ts`); this module is the v0.3.7 chart half.
 *
 * The contract:
 *
 *   - Given two endpoints `a` and `b` in local render-space and a flat
 *     point cloud (positions Float32Array, x/y/z interleaved), return a
 *     polyline of `(distanceAlongLine, height)` samples whose count is
 *     `samples` (≥ 2). Each sample's height is a robust statistic of the
 *     cloud points inside that bin's corridor, measured along `up`.
 *
 *   - Bins are laid out at equal chainage steps along the section line, and
 *     each bin's corridor is evaluated in the plane perpendicular to `up`.
 *     A bin collects EVERY cloud point within `bandWidth` of the segment and
 *     reduces them to one elevation with a percentile estimator (see
 *     below). If a bin sees no points, the height is `NaN` — the consumer
 *     renders that gap as a discontinuity, never an interpolation.
 *
 *   - "Within the corridor" is measured in the horizontal (map) plane,
 *     perpendicular to `up`. This is the cartographer's definition: a
 *     cross-section is the surface seen edge-on along a transect.
 *
 * Why a percentile, not the nearest point (the scientific core):
 *
 *   A LiDAR corridor over real ground contains ground returns AND
 *   higher returns from vegetation, wires, vehicles, and noise. Picking
 *   the single nearest point per bin makes the chosen surface jump
 *   between canopy and ground from one bin to the next — a spiky line
 *   that is a SAMPLING ARTEFACT, not real micro-topography, and that
 *   corrupts any slope read off it. Instead each bin takes a low
 *   percentile of its corridor elevations (`groundPercentile`, default
 *   25). Because non-ground returns sit ABOVE the ground, a low
 *   percentile favours the lower returns in each bin, using
 *   MORE data, not less — de-noising by aggregation, never by inventing
 *   values between samples. The percentile is the standard type-7
 *   quantile (linear interpolation between order statistics), so the
 *   estimate is continuous and reproducible. A `groundPercentile` of 50
 *   gives the median (robust to symmetric noise but keeps real bumps);
 *   0 gives the strict floor, 100 the canopy top.
 *
 * The cost model is a single linear pass to bin the points, O(N), then a
 * per-bin sort, O(Σ b log b). For a 1 M-point cloud and 64 bins that is
 * tens of ms. The walk is synchronous on the caller's thread, and it runs
 * once per profile commit or resample, never per rendered frame.
 *
 * Streaming clouds sample only the resident points. This matches the live
 * inspector contract — what the user sees on screen is what gets sampled.
 */

import type { Vec3 } from '../navMath';
import type { LayerSpatialTransform } from '../../geo/ProjectSpatialFrame';
import { placeBufferInto } from '../layerPlacement';
import { NON_GROUND_CLASSES } from '../../terrain/ground/classificationFilter';
import { buildProfileFrame, DEGENERATE_HORIZONTAL_LENGTH } from './profileGeometry';
import { profileChainageFeedsStation, profileEndSlack } from './profileCorridor';
import { isWithheld } from '../../science/withheldPolicy';
import { quantileSorted } from '../../terrain/quantile';

/** A placed source buffer contributing to a combined profile walk. */
export interface ProfileSourceBuffer {
  readonly pos: Float32Array;
  /** Optional index-aligned classification channel. */
  readonly cls?: ArrayLike<number>;
  /** Float64 placement into the shared project frame; null/absent = identity. */
  readonly placement?: LayerSpatialTransform | null;
}

/** The concatenated positions (and optional class channel) a profile walk reads. */
export interface AssembledProfileBuffers {
  readonly positions: Float32Array;
  readonly classification?: Uint8Array;
}

/**
 * Concatenate placed source buffers into one project-frame positions array,
 * carrying an index-aligned classification channel when any buffer classifies.
 * Each layer's Float64 placement is folded into its points during the copy.
 * `total` is the summed element length (Σ pos.length).
 *
 * Identity placements bulk-copy with `set` — byte-for-byte — so a scene with
 * nothing mounted assembles exactly the buffer the pre-fold path did. The
 * class channel starts as the 255 "no class channel" sentinel and is filled
 * only where a buffer supplies one, matching the sampler's "keep" default.
 */
export function assembleProfileBuffers(
  buffers: ReadonlyArray<ProfileSourceBuffer>,
  total: number,
  anyClass: boolean,
): AssembledProfileBuffers {
  const positions = new Float32Array(total);
  const classification = anyClass ? new Uint8Array(total / 3).fill(255) : undefined;
  let off = 0;
  let coff = 0;
  for (const { pos, cls, placement } of buffers) {
    off = placeBufferInto(positions, off, pos, placement);
    const m = pos.length / 3;
    if (classification && cls) for (let i = 0; i < m; i++) classification[coff + i] = cls[i];
    coff += m;
  }
  return { positions, classification };
}

/**
 * The method tag a sampled series records (`methodRegistry.ts`). v4 feeds a
 * station only from points between the line ends; v2 leaves Withheld points
 * out; a stored profile with no tag was sampled under v1.
 */
export const PROFILE_SERIES_METHOD_TAG = 'olv.profile.corridor-percentile@4';

/**
 * The buffer with its Withheld points removed, and how many there were.
 *
 * `flags` must already be aligned to `buf.pos` (see `alignedFlags`). A buffer
 * with no Withheld point is returned as the same object, so a file without
 * them assembles exactly the bytes it did before the exclusion existed.
 * Overlap and every other flag are ignored: only Withheld is dropped.
 */
export function dropWithheld(
  buf: ProfileSourceBuffer,
  flags: ArrayLike<number>,
): { buffer: ProfileSourceBuffer; excluded: number } {
  const n = buf.pos.length / 3;
  let excluded = 0;
  for (let i = 0; i < n; i++) if (isWithheld(flags[i]!)) excluded++;
  if (excluded === 0) return { buffer: buf, excluded };
  const pos = new Float32Array((n - excluded) * 3);
  const cls = buf.cls ? new Uint8Array(n - excluded) : undefined;
  let o = 0;
  for (let i = 0; i < n; i++) {
    if (isWithheld(flags[i]!)) continue;
    pos[o * 3] = buf.pos[i * 3]!;
    pos[o * 3 + 1] = buf.pos[i * 3 + 1]!;
    pos[o * 3 + 2] = buf.pos[i * 3 + 2]!;
    if (cls) cls[o] = buf.cls![i]!;
    o++;
  }
  return { buffer: { pos, cls, placement: buf.placement }, excluded };
}

// The section frame (normalised up, horizontal direction, chainage origin)
// comes from `profileGeometry`, shared with the station walk and the report
// so all three project against the same geometry.
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** A single profile sample — distance along the line and elevation. */
export interface ProfileSample {
  /** Distance from `a` along the horizontal projection of the line, metres. */
  distance: number;
  /** Elevation at this distance (along `up`). NaN if no points were near. */
  height: number;
  /**
   * How many corridor points fed this bin's percentile estimate (0 for a
   * gap). Carried into the profile CSV so a reviewer can see the evidence
   * density behind each station, not just the reduced elevation. Optional in
   * the type (pre-v0.4.5 series and hand-built test fixtures omit it) but
   * `sampleProfile` always emits it.
   */
  count?: number;
}

/** Inputs to `sampleProfile`. */
export interface SampleProfileInput {
  /** Profile line start, local render-space. */
  a: Vec3;
  /** Profile line end, local render-space. */
  b: Vec3;
  /** World up vector in local render-space (usually [0, 0, 1] for Z-up). */
  up: Vec3;
  /** Interleaved x/y/z point positions (Float32Array length is 3 · N). */
  positions: Float32Array;
  /** Sample count along the line (clamped 2..512). */
  samples: number;
  /**
   * Horizontal band width on each side of the line, metres. A point further
   * than this from the SEGMENT a → b in the horizontal plane is ignored, so
   * the corridor is a capsule: a rectangle between the endpoints closed by a
   * half-disc of radius `bandWidth` at each end. Points past an end are held
   * to their distance from that endpoint, not to their perpendicular offset.
   * The default `null` means "auto": 5 % of the horizontal line length, which
   * `profileSampleParams` caps at 5 m on a scan with a metre scale.
   */
  bandWidth?: number | null;
  /**
   * Per-bin elevation percentile (0..100) used to reduce the corridor
   * points to one height. Default 25 gives a lower-percentile surface,
   * which favours the lower returns in each bin. It is not a bare-earth
   * product: only the classes in `excludeClasses` are dropped, and only
   * where a source supplies classification. 50 = median, 0 = strict floor,
   * 100 = highest return. `null` falls back to the default.
   */
  groundPercentile?: number | null;
  /**
   * Per-point ASPRS classification, index-aligned with `positions`. When
   * present, vegetation / building / noise returns are dropped from each
   * corridor BEFORE the percentile, so trees cannot pull the surface up.
   * Everything else reaches the percentile, including unclassified returns
   * and the sentinel a merged source without a class channel carries, so the
   * accepted set is not ground-only. Omit when the cloud carries no
   * classification (the percentile alone is used).
   */
  classification?: Uint8Array | ReadonlyArray<number> | null;
  /** ASPRS classes to drop when classification is supplied. Default veg/building/noise. */
  excludeClasses?: ReadonlyArray<number>;
}

const MIN_SAMPLES = 2;
const MAX_SAMPLES = 512;
/**
 * Default corridor percentile. Exported (v0.4.5) so the Viewer can pass the
 * value it actually sampled with into the measurement record for PDF/CSV
 * provenance, instead of the provenance layer hard-coding a second "25".
 */
export const DEFAULT_GROUND_PERCENTILE = 25;

// ── User-settable sampler bounds (v0.4.5, B7/B8) ────────────────────────────
// One source of truth shared by the MeasurePanel controls (input min/max),
// the MeasureController's clamp, and the tests — the rule can never fork.

/** Default bin count along the line — the pre-v0.4.5 fixed resolution. */
export const DEFAULT_PROFILE_SAMPLE_COUNT = 64;
/**
 * Sample-count choices the panel offers. The ceiling matches the sampler's
 * own MAX_SAMPLES clamp; the floor (32) keeps a chart readable, since the
 * renderer joins adjacent stations with straight segments and a coarse count
 * reads as a chain of long chords.
 */
export const PROFILE_SAMPLE_COUNT_OPTIONS = [32, 64, 128, 256, 512] as const;
/**
 * Corridor half-width the user may set, in METRES. The floor stops a corridor
 * thinner than typical point spacing (every bin would be an honest-but-useless
 * gap); the ceiling stops a swath so wide the "profile" averages the whole
 * site. Values outside clamp, they never error.
 */
export const MIN_CORRIDOR_HALF_WIDTH_M = 0.05;
export const MAX_CORRIDOR_HALF_WIDTH_M = 500;

/**
 * Normalise a panel resample request into sampler inputs (pure, B7/B8):
 * clamp the metre corridor to the bounds above THEN convert to render units
 * (÷ `unitToMetres` — the exact inverse of the B2 summary scaling, so what
 * the user typed is what the sampler walks on a foot-CRS scan), clamp the
 * percentile to 0..100, round the sample count (sampleProfile applies its
 * own 2..512 clamp). Null / non-finite fields stay null = "use the default".
 */
export function normaliseResampleParams(
  params: {
    corridorWidthM?: number | null;
    groundPercentile?: number | null;
    sampleCount?: number | null;
  },
  unitToMetres: number,
): {
  corridorWidth: number | null;
  groundPercentile: number | null;
  sampleCount: number | null;
} {
  const f = Number.isFinite(unitToMetres) && unitToMetres > 0 ? unitToMetres : 1;
  const corridorWidth =
    params.corridorWidthM != null && Number.isFinite(params.corridorWidthM)
      ? Math.min(
          MAX_CORRIDOR_HALF_WIDTH_M,
          Math.max(MIN_CORRIDOR_HALF_WIDTH_M, params.corridorWidthM),
        ) / f
      : null;
  const groundPercentile =
    params.groundPercentile != null && Number.isFinite(params.groundPercentile)
      ? Math.min(100, Math.max(0, params.groundPercentile))
      : null;
  const sampleCount =
    params.sampleCount != null && Number.isFinite(params.sampleCount)
      ? Math.round(params.sampleCount)
      : null;
  return { corridorWidth, groundPercentile, sampleCount };
}

// ── Sampler-preference persistence seam (v0.4.5, B7/B8) ─────────────────────
// The controller persists the last-applied sampler parameters through the
// guarded safeStorage wrapper so the user's choices survive a reload and
// shape the NEXT profile they draw, not just the row they tweaked. The
// JSON round-trip lives here as pure functions — the storage call sites
// stay one-liners and the validation rules are hand-testable in Node.

/** localStorage key for the persisted sampler preferences. */
export const PROFILE_SAMPLER_DEFAULTS_KEY = 'olv:measure:profile:samplerDefaults:v1';

/** The persisted shape — metre-space, matching the panel's request shape. */
export interface PersistedSamplerParams {
  readonly corridorWidthM: number | null;
  readonly groundPercentile: number | null;
  readonly sampleCount: number | null;
}

/**
 * Serialise sampler preferences for storage. Non-finite / absent fields
 * normalise to null, so a Reset (all nulls) persists as an explicit
 * "back to the defaults" record rather than leaving a stale preference.
 */
export function encodeSamplerParams(params: {
  corridorWidthM?: number | null;
  groundPercentile?: number | null;
  sampleCount?: number | null;
}): string {
  const num = (v: number | null | undefined): number | null =>
    v != null && Number.isFinite(v) ? v : null;
  return JSON.stringify({
    corridorWidthM: num(params.corridorWidthM),
    groundPercentile: num(params.groundPercentile),
    sampleCount: num(params.sampleCount),
  });
}

/**
 * Parse a persisted preference record. Returns null — "no stored
 * preference, use the standing defaults" — for absent storage, malformed
 * JSON, non-object payloads, and the all-null record a Reset writes.
 * Field values are validated for finiteness only; range clamping is
 * `normaliseResampleParams`'s job at the point of use, so a hand-edited
 * out-of-range value degrades to a clamp, never an error.
 */
export function decodeSamplerParams(raw: string | null): PersistedSamplerParams | null {
  if (raw == null) return null;
  try {
    const obj: unknown = JSON.parse(raw);
    if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const rec = obj as Record<string, unknown>;
    const num = (v: unknown): number | null =>
      typeof v === 'number' && Number.isFinite(v) ? v : null;
    const out: PersistedSamplerParams = {
      corridorWidthM: num(rec.corridorWidthM),
      groundPercentile: num(rec.groundPercentile),
      sampleCount: num(rec.sampleCount),
    };
    const allNull =
      out.corridorWidthM === null && out.groundPercentile === null && out.sampleCount === null;
    return allNull ? null : out;
  } catch {
    return null;
  }
}

/**
 * The corridor auto-rule: half-width = 5 % of the horizontal line length.
 * One constant, two consumers — `sampleProfile`'s `bandWidth: null` fallback
 * and `autoCorridorWidth` below — so the rule can never fork.
 */
export const AUTO_CORRIDOR_FRACTION = 0.05;

/**
 * The corridor half-width `sampleProfile` would choose for `bandWidth: null`:
 * 5 % of the horizontal (perpendicular-to-`up`) length of a → b. Exported so
 * the caller can compute the value FIRST, pass it explicitly, and stamp the
 * same number into the measurement's provenance (profile PDF header, B4) —
 * the alternative is every consumer printing "auto" and the analyst never
 * learning what width actually shaped the estimate.
 */
export function autoCorridorWidth(a: Vec3, b: Vec3, up: Vec3): number {
  return buildProfileFrame(a, b, up).horizontalLength * AUTO_CORRIDOR_FRACTION;
}

/**
 * The largest half-width the automatic corridor takes for a new profile, in
 * metres. 5 % of a long line reaches across the terrain beside it: on a 740 m
 * transect of a real survey the 37 m corridor read up to 1.0 m RMS from a 1 m
 * ground line, against 0.10 to 0.19 m at 5 m. A wider corridor stays one
 * explicit choice away. The bare 5 % rule above stays for a caller with no
 * frame; every path that samples a measurement settles through
 * `profileSampleParams`.
 */
export const AUTO_CORRIDOR_MAX_HALF_WIDTH_M = 5;

/**
 * What a profile is sampled with: the requested parameters, normalised, with an
 * automatic corridor settled here so the cap applies in the layer's own unit and
 * the width the series used is the width recorded with it.
 */
export function profileSampleParams(
  params: Parameters<typeof normaliseResampleParams>[0] | null | undefined,
  a: Vec3,
  b: Vec3,
  up: Vec3,
  frame: { readonly unitToMetres: number; readonly crsKnown: boolean; readonly geographic: boolean },
): ReturnType<typeof normaliseResampleParams> {
  const opts = normaliseResampleParams(params ?? {}, frame.unitToMetres);
  if (opts.corridorWidth !== null) return opts;
  const auto = autoCorridorWidth(a, b, up);
  // A cap in metres means nothing without a metre scale: a scan with no CRS may
  // be in millimetres, so it keeps the share of its length.
  const f = frame.unitToMetres;
  const capped = frame.crsKnown && !frame.geographic && Number.isFinite(f) && f > 0;
  return { ...opts, corridorWidth: capped ? Math.min(auto, AUTO_CORRIDOR_MAX_HALF_WIDTH_M / f) : auto };
}


/**
 * Sample a height-vs-distance profile along the segment a → b.
 *
 * Returns a `samples`-long array of `(distance, height)` pairs. Distance
 * is measured in the horizontal plane (perpendicular to `up`), so the
 * chart's X-axis matches what an engineer would draw on paper.
 *
 * Algorithm: for each cloud point, project it onto the horizontal line,
 * compute its distance to the SEGMENT (perpendicular between the endpoints,
 * radial past either end), and (if within `bandWidth`) add its elevation to
 * the bin its chainage falls in. After the linear pass, walk the bins and
 * emit `(distance, percentileHeight)` for each.
 */
export function sampleProfile(input: SampleProfileInput): ProfileSample[] {
  const samples = Math.max(MIN_SAMPLES, Math.min(MAX_SAMPLES, input.samples | 0));
  // Horizontal projection of the line a → b, from the shared section frame.
  const frame = buildProfileFrame(input.a, input.b, input.up);
  const u = frame.up;
  const horizontalLen = frame.horizontalLength;

  // Degenerate line (a == b in plan) — return two samples at a's elevation.
  if (horizontalLen < DEGENERATE_HORIZONTAL_LENGTH) {
    const aH = dot(input.a, u);
    // Degenerate line: the heights are the endpoint's own elevation, not a
    // corridor statistic — count 0 keeps the evidence column honest.
    return [
      { distance: 0, height: aH, count: 0 },
      { distance: 0, height: aH, count: 0 },
    ];
  }

  const hDir: Vec3 = frame.along;

  // Per-bin corridor collection. Every point within the band contributes
  // its elevation to its bin; the bin is later reduced to one height via
  // the percentile estimator. One growable array per bin.
  const binElevations: number[][] = new Array(samples);
  for (let i = 0; i < samples; i++) binElevations[i] = [];

  const band =
    input.bandWidth == null
      ? horizontalLen * AUTO_CORRIDOR_FRACTION
      : Math.max(0, input.bandWidth);
  const bandSq = band * band;
  const percentile = input.groundPercentile ?? DEFAULT_GROUND_PERCENTILE;

  const binStep = horizontalLen / (samples - 1);

  // a's horizontal anchor.
  const aH: Vec3 = frame.horizontalAnchor;
  const endSlack = profileEndSlack(frame);

  const positions = input.positions;
  const n = positions.length / 3;
  // Classification gate — drop vegetation / building / noise so they never
  // enter a corridor's elevation statistics. Only active when an aligned
  // classification channel was supplied.
  const cls = input.classification?.length === n ? input.classification : null;
  const drop = cls ? new Set(input.excludeClasses ?? NON_GROUND_CLASSES) : null;
  for (let i = 0; i < n; i++) {
    if (drop?.has(cls![i])) continue;
    const px = positions[i * 3];
    const py = positions[i * 3 + 1];
    const pz = positions[i * 3 + 2];

    // Horizontal vector from a to this point.
    const pHeight = px * u[0] + py * u[1] + pz * u[2];
    const dx = px - u[0] * pHeight - aH[0];
    const dy = py - u[1] * pHeight - aH[1];
    const dz = pz - u[2] * pHeight - aH[2];

    // Along-line scalar (distance along hDir from a's horizontal anchor).
    const along = dx * hDir[0] + dy * hDir[1] + dz * hDir[2];
    // A point with any non-finite coordinate (organized-cloud invalid
    // points are NaN per the PCD spec) surfaces here as a NaN `along`;
    // both corridor rejections below compare false on NaN, so without
    // this gate it would reach the bin array with a NaN index. No
    // elevation can be read off such a point — drop it.
    if (!Number.isFinite(along)) continue;
    // Cheap scalar reject before the three multiplies below. A point whose
    // chainage is further than `band` past either end is further than `band`
    // from the segment, because |d| >= |along| for a projection.
    if (along < -band || along > horizontalLen + band) continue;

    // Distance to the FINITE segment, squared, in the horizontal plane:
    // measured from the nearest point ON the segment, which is an endpoint
    // once `along` runs past that end. Between the endpoints `nearest`
    // equals `along` and this is the perpendicular distance.
    const nearest = along < 0 ? 0 : along > horizontalLen ? horizontalLen : along;
    const pdx = dx - hDir[0] * nearest;
    const pdy = dy - hDir[1] * nearest;
    const pdz = dz - hDir[2] * nearest;
    const nearSq = pdx * pdx + pdy * pdy + pdz * pdz;
    if (nearSq > bandSq) continue;

    // The corridor is a capsule, but only points between the line ends feed
    // a station height. A cap point lies on ground before the start or past
    // the end; on a slope it biases the first and last stations and invents
    // a steep end segment.
    if (!profileChainageFeedsStation(along, horizontalLen, endSlack)) continue;

    // Bin index (clamped against rounding at the ends).
    let binIndex = Math.round(along / binStep);
    if (binIndex < 0) binIndex = 0;
    if (binIndex > samples - 1) binIndex = samples - 1;

    binElevations[binIndex].push(pHeight);
  }

  // Reduce each bin's corridor elevations to one robust height.
  const out: ProfileSample[] = new Array(samples);
  for (let i = 0; i < samples; i++) {
    const els = binElevations[i];
    let height = Number.NaN;
    if (els.length > 0) {
      const sorted = Float64Array.from(els).sort();
      // Type-7 (NumPy / R / Excel PERCENTILE.INC); `percentile` is 0..100.
      height = quantileSorted(sorted, percentile / 100);
    }
    out[i] = { distance: i * binStep, height, count: els.length };
  }
  return out;
}

/**
 * Summary statistics over a profile sample series — for the chart card's
 * headline strip (min, max, span). NaN samples (no-coverage bins) are
 * skipped; if every sample is NaN the summary returns NaN fields and a
 * `coverage` of 0.
 */
export interface ProfileSummary {
  /** Minimum elevation seen across all bins (NaN if no hits). */
  minHeight: number;
  /** Maximum elevation seen across all bins (NaN if no hits). */
  maxHeight: number;
  /** maxHeight − minHeight (NaN if no hits). */
  heightSpan: number;
  /** Fraction of bins that have a hit (0..1). */
  coverage: number;
}

export function summariseProfile(samples: readonly ProfileSample[]): ProfileSummary {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let hits = 0;
  for (const s of samples) {
    if (!Number.isFinite(s.height)) continue;
    hits++;
    if (s.height < min) min = s.height;
    if (s.height > max) max = s.height;
  }
  if (hits === 0) {
    return { minHeight: Number.NaN, maxHeight: Number.NaN, heightSpan: Number.NaN, coverage: 0 };
  }
  return {
    minHeight: min,
    maxHeight: max,
    heightSpan: max - min,
    coverage: hits / samples.length,
  };
}
