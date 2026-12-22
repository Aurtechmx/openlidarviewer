/**
 * volumeSupportRules.ts
 *
 * The support rules a volume figure stands under, in one small module so the
 * live calculation (`volume.ts`, `stockpilePresenter.ts`,
 * `measureDerivations.ts`) and the stored-record check
 * (`volumeRecordCheck.ts`) read the same thresholds and the same wording.
 * Kept free of imports so the eager shell can load it without the lazy
 * volume chunk. The coverage cap on a confidence tier lives here too, so the
 * record check can apply it without importing the live derivations.
 *
 * The three footprint shares are fractions of the footprint area and
 * partition it: every grid cell inside the footprint is either supported
 * (observed), a gap inside the covered extent (interpolated) or a gap outside
 * it (excluded). Observed + interpolated + excluded is therefore 1.
 */

/**
 * A footprint share as a whole percent. A share strictly between 0 and 1
 * never reads as 0% or 100%: one that would round there prints as "<1%" or
 * ">99%", so a figure that stands is never shown with its whole footprint
 * outside the scan, nor one with a measured part as 0% measured.
 */
export function sharePercent(fraction: number): string {
  const p = fraction * 100;
  if (p > 0 && p < 0.5) return '<1%';
  if (p < 100 && p >= 99.5) return '>99%';
  return `${p.toFixed(0)}%`;
}

/** The verdict the interpolated share of a footprint puts on its volume. */
export type InterpolationVerdict = 'ok' | 'low-confidence' | 'withheld';

/** Interpolated share above which a volume is low-confidence. */
export const INTERPOLATED_LOW_CONFIDENCE = 0.25;
/** Interpolated share above which a volume is withheld. */
export const INTERPOLATED_WITHHOLD = 0.5;

/**
 * {@link sharePercent} for a share read against limits, each given as its
 * whole percent and whether the share is past it by the rule's own test. A
 * share past a limit that would print as that limit gets one decimal
 * ("50.2%"), or ">50%" when one decimal still reads as the limit, so the
 * text never puts it at the limit while the verdict treats it as past it.
 */
export function limitSharePercent(fraction: number, limits: readonly (readonly [percent: number, past: boolean])[]): string {
  const p = fraction * 100;
  for (const [percent, past] of limits) {
    if (past && p.toFixed(0) === String(percent)) {
      const one = p.toFixed(1);
      return Number(one) !== percent ? `${one}%` : `${p > percent ? '>' : '<'}${percent}%`;
    }
  }
  return sharePercent(fraction);
}

/** An interpolated share, read against the 25% low-confidence and 50% withhold limits. */
export function interpolatedSharePercent(fraction: number): string {
  return limitSharePercent(fraction, [[25, fraction > INTERPOLATED_LOW_CONFIDENCE], [50, fraction > INTERPOLATED_WITHHOLD]]);
}

/** The verdict and, when withheld, the reason, for an interpolated share. */
export function interpolationVerdict(fraction: number): { verdict: InterpolationVerdict; reason?: string } {
  const pct = interpolatedSharePercent(fraction);
  if (fraction > INTERPOLATED_WITHHOLD) {
    return { verdict: 'withheld', reason: `${pct} of the footprint interpolated, above the 50% limit` };
  }
  if (fraction > INTERPOLATED_LOW_CONFIDENCE) return { verdict: 'low-confidence' };
  return { verdict: 'ok' };
}

/** The lasso grid's reason when interpolation lowers a measured figure to preview. */
export function interpolatedPreviewReason(fraction: number): string {
  return `${interpolatedSharePercent(fraction)} interpolated, low confidence`;
}

/**
 * Lasso grid: share of the footprint inside the scanned extent
 * (1 - excluded) at or above which the figure is measured, and at or above
 * which it is a preview. Below the preview share it is withheld.
 */
export const EXTENT_MEASURED_MIN = 0.9;
export const EXTENT_PREVIEW_MIN = 0.6;

/**
 * A share outside the scanned extent, read against the lasso grid's limits:
 * with 90% of the footprint inside it is measured, with 60% a preview.
 */
export function outsideSharePercent(fraction: number): string {
  const inside = 1 - fraction;
  return limitSharePercent(fraction, [[10, inside < EXTENT_MEASURED_MIN], [40, inside < EXTENT_PREVIEW_MIN]]);
}

/**
 * Share of the fill above which the difference between a lasso volume's base
 * and its equal-area base is stated: the relative error above which a
 * stockpile volume is not graded high confidence.
 */
export const EQUAL_AREA_MIN_FILL_SHARE = 0.05;

/** What the effect of an equal-area base on a lasso volume is read from, in native units. */
export interface EqualAreaBaseFigures {
  readonly fill?: number;
  readonly footprintArea: number;
  readonly excludedFraction?: number;
  /** Equal-area base minus the base the volume was measured on. */
  readonly equalAreaBaseOffset?: number;
}

/**
 * About how much an equal-area base would change the fill, in whole percent of
 * it: the height difference over the area the volume covers. Undefined when no
 * equal-area base was kept, the volume is withheld or empty, a value is not
 * finite, or the effect rounds to zero.
 */
export function equalAreaFillPercent(v: EqualAreaBaseFigures): number | undefined {
  if (v.equalAreaBaseOffset === undefined || v.fill === undefined || !(v.fill > 0)) return undefined;
  const share = (Math.abs(v.equalAreaBaseOffset) * v.footprintArea * (1 - (v.excludedFraction ?? 0))) / v.fill;
  const pct = Math.round(share * 100);
  return Number.isFinite(pct) && pct > 0 ? pct : undefined;
}

/** The clause a lasso volume carries when its density moves its base, or undefined. */
export function equalAreaBaseClause(v: EqualAreaBaseFigures): string | undefined {
  const pct = equalAreaFillPercent(v);
  return pct === undefined ? undefined : `uneven point density: an equal-area base changes the fill by about ${pct}%`;
}

/** Lasso grid reasons for the two extent tiers below measured. */
export const EXTENT_REFUSED_REASON = 'insufficient observations';
export const EXTENT_PREVIEW_REASON = 'footprint gaps';

/** Reason shown when no measured point supports the footprint. */
export const NO_USABLE_COVERAGE_REASON =
  'No usable coverage: no measured points fall inside this footprint. Redraw the footprint over scanned ground, or include more of the scan.';

/**
 * Footprint coverage below which confidence is 'low' whatever the point count.
 * Coverage is the smaller of the measured share (`coverageFraction`) and the
 * share inside the scanned extent (`1 - excludedFraction`). More points packed
 * into the observed part say nothing about the unobserved part.
 */
const LOW_CONFIDENCE_COVERAGE = 0.5;
/** Footprint coverage below which confidence is at most 'medium'. */
const MEDIUM_CONFIDENCE_COVERAGE = 0.8;

/** The footprint shares a confidence tier is capped by. */
export interface CoverageShares {
  readonly coverageFraction?: number;
  readonly excludedFraction?: number;
}

/** Smallest observed share of the footprint reported, or undefined when none is. */
function observedCoverage(shares: CoverageShares): number | undefined {
  const parts: number[] = [];
  if (shares.coverageFraction !== undefined && Number.isFinite(shares.coverageFraction)) parts.push(shares.coverageFraction);
  if (shares.excludedFraction !== undefined && Number.isFinite(shares.excludedFraction)) parts.push(1 - shares.excludedFraction);
  return parts.length > 0 ? Math.min(...parts) : undefined;
}

/**
 * Cap a confidence tier by the observed share of the footprint: below 50 %
 * it is low, below 80 % at most medium. Only ever lowers the tier. Every
 * record whose coverage shares are set or replaced reads this one rule.
 */
export function capConfidenceByCoverage(
  confidence: 'high' | 'medium' | 'low',
  shares: CoverageShares,
): 'high' | 'medium' | 'low' {
  const coverage = observedCoverage(shares);
  if (coverage === undefined) return confidence;
  if (coverage < LOW_CONFIDENCE_COVERAGE) return 'low';
  if (coverage < MEDIUM_CONFIDENCE_COVERAGE && confidence === 'high') return 'medium';
  return confidence;
}
