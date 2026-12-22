/**
 * changeDetection.ts
 *
 * Two-epoch terrain change detection — the pure math behind an A/B compare
 * ("how does this week's scan differ from last week's"). Given two DTM grids on
 * the SAME raster, it computes a per-cell elevation difference (b − a, so
 * positive = accretion / gain, negative = erosion / loss), classifies each cell
 * against a Level-of-Detection threshold, and reduces it to cut/fill volumes
 * and a change-significance summary.
 *
 * HONESTY CONTRACT (non-negotiable — change detection is the easiest analysis to
 * mislead with):
 *   - Co-registration is the user's responsibility. If the two grids are not on
 *     a common raster (same cell size + dimensions), the result is flagged
 *     `aligned: false` with a loud warning, because a cell-for-cell subtraction
 *     of misaligned grids measures misalignment, not change.
 *   - A difference within ±`levelOfDetection` is reported as NO CHANGE, not a
 *     tiny real change — below the survey's own noise floor, the sign is
 *     meaningless.
 *   - A cell that is empty in either epoch is incomparable (NaN), never 0.
 *
 * Pure data: no DOM, no three.js, no I/O. Deterministic. The wipe-slider UI that
 * visualises this is a separate, browser-verified layer.
 */

import { NeumaierSum } from '../../process/numerics';

/** A regular elevation grid. `values[y*width + x]` in metres; NaN = empty cell. */
export interface ChangeGrid {
  readonly width: number;
  readonly height: number;
  /** Cell size in metres (square cells). */
  readonly cellSizeM: number;
  readonly values: Float32Array;
}

export interface ChangeDetectionOptions {
  /**
   * Level of Detection (metres) — the minimum elevation difference that counts
   * as real change. Differences with |Δ| ≤ this are classified "no change"
   * (below the noise floor), by the tie rule of {@link isBeyondDetection}.
   * Default 0.1 m.
   */
  readonly levelOfDetectionM?: number;
  /**
   * Horizontal CRS unit → metres (1 for a metre CRS, ~0.3048 for feet). The
   * grids' `cellSizeM` is in the source CRS's units, so without this the cell
   * AREA — and therefore every cut/fill volume — is in source-unit², not m².
   * Default 1. Geographic (degree) grids can't be volumed and should not be
   * passed here.
   */
  readonly horizontalUnitToMetres?: number;
  /**
   * Vertical unit → metres for the elevation difference (defaults to the
   * horizontal factor). Without it the Level-of-Detection (in metres) is
   * compared against a source-unit Δz, and the extremes/mean are in source
   * units. Default = horizontal factor.
   */
  readonly verticalUnitToMetres?: number;
}

/** Per-cell change class. 0 = no change / incomparable, +1 = gain, −1 = loss. */
export type ChangeClass = 0 | 1 | -1;

export interface ChangeStats {
  /** Cells in the compared region (the common sub-rectangle). */
  readonly cells: number;
  /** Cells finite in BOTH epochs (the only ones that yield a difference). */
  readonly comparable: number;
  /** Comparable cells classified as gain / loss / unchanged. */
  readonly gained: number;
  readonly lost: number;
  readonly unchanged: number;
  /** Fraction of comparable cells that changed significantly, 0..1. */
  readonly significantFraction: number;
  /**
   * Volumes (m³) over ABOVE-LoD cells only: gain (Δ>+LoD), loss (Δ<−LoD), and
   * net = gain − loss. Thresholding is the right call for GROSS erosion/
   * deposition (Anderson, USGS pubs.usgs.gov/publication/70202166 — noise
   * inflates both sides equally, so dropping sub-LoD cells removes it), but
   * applying the SAME threshold to the NET is a bias: uncorrelated random
   * error that would cancel in a raw sum survives here because opposite-sign
   * sub-LoD cells are both zeroed out before they can offset each other. Use
   * {@link rawNetVolumeM3} for the net figure; these three remain exactly the
   * legacy `olv.change.dtm-difference` v1 quantities and are NOT redefined.
   */
  readonly gainVolumeM3: number;
  readonly lossVolumeM3: number;
  readonly netVolumeM3: number;
  /**
   * Net volume (m³) summed over EVERY comparable cell (no LoD threshold):
   * Σ Δz·cellArea. Per Anderson, this is the preferred net estimator UNDER A
   * ZERO-MEAN ERROR MODEL — uncorrelated sub-LoD noise of both signs is free
   * to cancel, instead of being clipped to zero on one side only. It was
   * called "the statistically correct net", which claims more than the model
   * supports: a systematic co-registration bias and spatially correlated error
   * do not cancel, and this sum carries them straight into the total. This is the primary net figure
   * (`olv.change.dtm-difference.raw-net`, introduced at v1); `netVolumeM3` above is kept
   * for `@1` provenance.
   */
  readonly rawNetVolumeM3: number;
  /** Alias of {@link gainVolumeM3} under `.raw-net@1` (above-LoD gain). */
  readonly detectableGainVolumeM3: number;
  /** Alias of {@link lossVolumeM3} under `.raw-net@1` (above-LoD loss). */
  readonly detectableLossVolumeM3: number;
  /** Alias of {@link netVolumeM3} under `.raw-net@1` (thresholded net, for gross/net comparison). */
  readonly detectableNetVolumeM3: number;
  /** Fraction of comparable cells whose |Δ| exceeds the LoD (same value as {@link significantFraction}, named for `@2`'s gross/net reconciliation). */
  readonly areaAboveLoDFraction: number;
  /** Mean |Δ| over comparable cells (m). */
  readonly meanAbsChangeM: number;
  /** Signed extremes (m): largest gain (≥0) and largest loss (≤0). */
  readonly maxGainM: number;
  readonly maxLossM: number;
}

export interface ChangeResult {
  /** b − a per cell over the compared region; NaN where either epoch is empty. */
  readonly diff: Float32Array;
  /** Per-cell {@link ChangeClass}. */
  readonly classes: Int8Array;
  /**
   * Largest error Float32 storage of the heights can put in each cell's
   * difference, metres ({@link isBeyondDetection}); 0 where incomparable.
   * Absent reads as 0.
   */
  readonly roundingM?: Float32Array;
  readonly width: number;
  readonly height: number;
  readonly cellSizeM: number;
  readonly stats: ChangeStats;
  /** True only when both grids shared cell size AND dimensions. */
  readonly aligned: boolean;
  /** Honest caveats (mis-registration, partial overlap, …). */
  readonly warnings: readonly string[];
}

/** Default Level-of-Detection (m): changes with |Δ| ≤ this read as no change. */
export const DEFAULT_LOD_M = 0.1;

/**
 * Rounding allowance per unit of height, 2^-23: one Float32 step relative to
 * the value. A stored height is rounded at most twice, in the loaded position
 * and in the grid cell, by at most half a step each time.
 */
const FLOAT32_STEP = 2 ** -23;

/**
 * Largest rounding error in the difference of two Float32 heights, in their
 * own unit. The last term covers a difference that is itself stored as Float32.
 */
function heightRounding(a: number, b: number): number {
  return FLOAT32_STEP * (Math.abs(a) + Math.abs(b) + Math.abs(b - a));
}

/**
 * The tie rule: a difference counts as change only when it exceeds the level
 * of detection by more than the rounding of the stored heights (`roundingM`).
 * A change equal to the level of detection is therefore unchanged at every
 * elevation, whichever way its two heights rounded.
 */
export function isBeyondDetection(d: number, lodM: number, roundingM: number): boolean {
  return Math.abs(d) > lodM + roundingM;
}

/**
 * Per-cell classification and the totals over one difference grid. Shared by
 * {@link detectChange} and {@link reclassifyChange}, so a corrected grid is
 * classified and summed by the same rules as the original.
 */
class ChangeTally {
  private comparable = 0;
  private gained = 0;
  private lost = 0;
  // Compensated: a large grid sums hundreds of thousands of cell volumes, and a
  // naive running total loses low-order bits in proportion to how far the
  // accumulator has drifted from the addend. That also makes the result depend
  // on traversal order, which two runs over the same data should not. The
  // hold-out aggregates are compensated for the same reason.
  private readonly gainAcc = new NeumaierSum();
  private readonly lossAcc = new NeumaierSum();
  private readonly rawNetAcc = new NeumaierSum();
  private readonly absAcc = new NeumaierSum();
  private maxGainM = 0;
  private maxLossM = 0;

  private readonly diff: Float32Array;
  private readonly classes: Int8Array;
  private readonly rounding: Float32Array;
  private readonly lod: number;
  private readonly cellArea: number;

  constructor(diff: Float32Array, classes: Int8Array, rounding: Float32Array, lod: number, cellArea: number) {
    this.diff = diff;
    this.classes = classes;
    this.rounding = rounding;
    this.lod = lod;
    this.cellArea = cellArea;
  }

  /** A cell empty in either epoch: incomparable, never 0. */
  empty(oi: number): void {
    this.diff[oi] = Number.NaN;
    this.classes[oi] = 0;
    this.rounding[oi] = 0;
  }

  /** A comparable cell with difference `d` and its height rounding (metres). */
  add(oi: number, d: number, roundingM: number): void {
    const { lod, cellArea } = this;
    this.diff[oi] = d;
    this.rounding[oi] = roundingM;
    this.comparable++;
    this.absAcc.add(Math.abs(d));
    if (d > this.maxGainM) this.maxGainM = d;
    if (d < this.maxLossM) this.maxLossM = d;
    // rawNetVolumeM3 integrates EVERY comparable cell, thresholded or not:
    // the correct net estimator (Anderson, USGS pubs.usgs.gov/publication/70202166):
    // uncorrelated sub-LoD noise of both signs is free to cancel here, unlike
    // the thresholded gain/loss volumes below.
    this.rawNetAcc.add(d * cellArea);
    // Detectable (above-LoD) gain/loss volumes, correct for GROSS
    // erosion/deposition, where thresholding out the noise floor stops
    // sub-LoD jitter from inflating cut/fill in either direction.
    if (!isBeyondDetection(d, lod, roundingM)) this.classes[oi] = 0;
    else if (d > 0) { this.classes[oi] = 1; this.gained++; this.gainAcc.add(d * cellArea); }
    else { this.classes[oi] = -1; this.lost++; this.lossAcc.add(-d * cellArea); }
  }

  stats(cells: number): ChangeStats {
    const { comparable, gained, lost } = this;
    const gainVolumeM3 = this.gainAcc.total;
    const lossVolumeM3 = this.lossAcc.total;
    const rawNetVolumeM3 = this.rawNetAcc.total;
    const absSum = this.absAcc.total;
    const unchanged = comparable - gained - lost;
    // With nothing comparable there is no estimate, and zero is the one value a
    // reader will mistake for one. Every derived quantity below is NaN in that
    // case, the same convention ValidationReport already uses for a statistic
    // with no sample. The COUNTS stay 0 because they are genuinely zero counts:
    // no cell gained, no cell was compared. The volumes and the means are not
    // zero change; they are undefined because no comparison was possible.
    const noSample = comparable === 0;
    const perComparable = (total: number): number => (noSample ? Number.NaN : total / comparable);
    const volume = (v: number): number => (noSample ? Number.NaN : v);
    return {
      cells,
      comparable,
      gained,
      lost,
      unchanged,
      significantFraction: perComparable(gained + lost),
      gainVolumeM3: volume(gainVolumeM3),
      lossVolumeM3: volume(lossVolumeM3),
      netVolumeM3: volume(gainVolumeM3 - lossVolumeM3),
      rawNetVolumeM3: volume(rawNetVolumeM3),
      detectableGainVolumeM3: volume(gainVolumeM3),
      detectableLossVolumeM3: volume(lossVolumeM3),
      detectableNetVolumeM3: volume(gainVolumeM3 - lossVolumeM3),
      areaAboveLoDFraction: perComparable(gained + lost),
      meanAbsChangeM: perComparable(absSum),
      // The extremes were left at their initial 0 while every other figure went
      // NaN, so an empty comparison reported a definite "largest gain 0.00 m".
      maxGainM: volume(this.maxGainM),
      maxLossM: volume(this.maxLossM),
    };
  }
}

/** Horizontal unit factor as {@link detectChange} reads it: 1 unless finite and positive. */
function unitFactor(v: number | undefined): number {
  return Number.isFinite(v) && (v as number) > 0 ? (v as number) : 1;
}

/**
 * Compare two DTM grids (epoch `a` = before, `b` = after). Both should be on the
 * same raster; when they are not, the comparison runs over the overlapping
 * top-left sub-rectangle and the result is flagged `aligned: false`.
 */
export function detectChange(
  a: ChangeGrid,
  b: ChangeGrid,
  options: ChangeDetectionOptions = {},
): ChangeResult {
  const lod = Math.max(0, options.levelOfDetectionM ?? DEFAULT_LOD_M);
  const warnings: string[] = [];

  const sameDims = a.width === b.width && a.height === b.height;
  const sameCell = Math.abs(a.cellSizeM - b.cellSizeM) < 1e-9;
  const aligned = sameDims && sameCell;
  if (!sameCell) {
    warnings.push(
      `Epochs use different cell sizes (${a.cellSizeM} m vs ${b.cellSizeM} m): ` +
        `resample both to one raster before comparing; differences below assume ` +
        `cell-for-cell correspondence and may reflect resolution, not change.`,
    );
  }
  if (!sameDims) {
    warnings.push(
      `Epochs have different dimensions (${a.width}×${a.height} vs ${b.width}×${b.height}): ` +
        `compared over the overlapping ${Math.min(a.width, b.width)}×${Math.min(a.height, b.height)} ` +
        `region only.`,
    );
  }

  const W = Math.min(a.width, b.width);
  const H = Math.min(a.height, b.height);
  const cellSizeM = a.cellSizeM; // report in epoch-a units (warned if they differ)
  // CRS-unit → metres so cut/fill is m³ and the elevation difference is metres
  // (the LoD is in metres). `cellSizeM` is in the source CRS's units; for a
  // foot CRS, hM ≈ 0.3048 makes the cell area m² and vM scales Δz to metres.
  const hM = unitFactor(options.horizontalUnitToMetres);
  const vM = Number.isFinite(options.verticalUnitToMetres) && (options.verticalUnitToMetres as number) > 0
    ? (options.verticalUnitToMetres as number)
    : hM;
  if (options.horizontalUnitToMetres != null && !(Number.isFinite(options.verticalUnitToMetres) && (options.verticalUnitToMetres as number) > 0)) {
    warnings.push('Vertical unit assumed equal to the horizontal unit: the source declares no height unit.');
  }
  const cellArea = (cellSizeM * hM) * (cellSizeM * hM);

  const diff = new Float32Array(W * H);
  const classes = new Int8Array(W * H);
  const roundingM = new Float32Array(W * H);
  const tally = new ChangeTally(diff, classes, roundingM, lod, cellArea);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const av = a.values[y * a.width + x];
      const bv = b.values[y * b.width + x];
      const oi = y * W + x;
      if (!Number.isFinite(av) || !Number.isFinite(bv)) tally.empty(oi);
      else tally.add(oi, (bv - av) * vM, heightRounding(av, bv) * vM); // elevation difference in metres
    }
  }
  const stats = tally.stats(W * H);
  const comparable = stats.comparable;

  if (comparable === 0) {
    warnings.push('No cells are populated in both epochs: nothing to compare.');
  }

  return { diff, classes, roundingM, width: W, height: H, cellSizeM, stats, aligned, warnings };
}

/** Options for {@link reclassifyChange}. */
export interface ReclassifyOptions {
  /** Subtracted from every comparable cell's difference (metres). */
  readonly offsetM: number;
  /** Largest height rounding in `offsetM` (metres), added to each cell's own. Default 0. */
  readonly offsetRoundingM?: number;
  /** The threshold to classify against (metres). */
  readonly levelOfDetectionM: number;
  /** Horizontal CRS unit to metres, for the cell area; the one {@link detectChange} was given. */
  readonly horizontalUnitToMetres?: number;
}

/**
 * The same comparison with `offsetM` subtracted from every comparable cell:
 * a new difference grid, its classes and its totals, by the rules of
 * {@link detectChange}. Incomparable cells stay NaN. The input is not changed.
 */
export function reclassifyChange(result: ChangeResult, options: ReclassifyOptions): ChangeResult {
  const n = result.width * result.height;
  const diff = new Float32Array(n);
  const classes = new Int8Array(n);
  const roundingM = new Float32Array(n);
  const hM = unitFactor(options.horizontalUnitToMetres);
  const cellArea = (result.cellSizeM * hM) * (result.cellSizeM * hM);
  const tally = new ChangeTally(diff, classes, roundingM, Math.max(0, options.levelOfDetectionM), cellArea);
  for (let i = 0; i < n; i++) {
    const v = result.diff[i];
    if (Number.isFinite(v)) tally.add(i, v - options.offsetM, (result.roundingM?.[i] ?? 0) + (options.offsetRoundingM ?? 0));
    else tally.empty(i);
  }
  return { ...result, diff, classes, roundingM, stats: tally.stats(result.stats.cells) };
}
