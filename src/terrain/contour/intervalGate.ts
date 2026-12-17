/**
 * intervalGate.ts
 *
 * Honesty gate for contour interval selection. Offering a 0.5 m
 * interval on a surface whose vertical error is 1 m is a lie generator:
 * it draws dense, authoritative-looking contours out of interpolation
 * noise. This module decides which candidate intervals a given DTM can
 * honestly support and recommends a sensible default — so the UI can
 * disable unsupported intervals with a stated reason rather than
 * silently drawing fiction.
 *
 * The key input is the validation RMSE: you cannot resolve
 * contours much finer than roughly twice the surface's measured vertical
 * error. This is where the validation harness pays off — it turns an
 * abstract "confidence" into a concrete cartographic constraint.
 *
 * Pure data: no DOM, no three.js, no I/O. Deterministic.
 */

import { verticalUnitLabel } from '../../units/units';

/** One candidate interval and whether it is honestly supported. */
export interface IntervalOption {
  readonly intervalM: number;
  readonly supported: boolean;
  /** Empty when supported; otherwise why it is disabled. */
  readonly reason: string;
}

/** Result of {@link gateIntervals}. */
export interface IntervalGateResult {
  readonly options: IntervalOption[];
  /** Recommended default interval, or null when nothing is supportable. */
  readonly recommendedM: number | null;
  readonly warnings: string[];
  /**
   * Set only when every candidate was refused because it draws no line, so the
   * relief is too small for the finest interval offered. It says so with the
   * figures, apart from a refusal for vertical error.
   */
  readonly reliefTooSmall?: string;
}

/** Inputs to {@link gateIntervals}. */
export interface IntervalGateParams {
  /** DTM cell size, source linear units. */
  readonly cellSizeM: number;
  /** Total elevation span of the surface (maxZ - minZ). */
  readonly elevationRangeM: number;
  /**
   * Measured vertical RMSE from the validation harness, or null/omitted
   * when no validation has run (then only the elevation-range rule
   * applies and a warning notes the missing constraint).
   */
  readonly rmseM?: number | null;
  /** Candidate intervals. Default [0.1, 0.25, 0.5, 1, 2, 5, 10]. */
  readonly candidates?: ReadonlyArray<number>;
  /**
   * Multiple of RMSE below which an interval is unsupported. Default 2.
   *
   * A POLICY safety factor, not a sampling theorem. It was described as
   * "≈ Nyquist on the vertical error floor", which lends it an authority it
   * does not have: a vertical RMSE is a dispersion, not a band limit, and
   * nothing here is a band-limited signal being sampled. The rule stands on
   * its own — an interval finer than twice the measured error draws lines the
   * surface cannot support — and two is the conservative factor this project
   * chose for that.
   */
  readonly rmseMultiple?: number;
  /**
   * Absolute elevation bounds of the surface (source units). When BOTH are
   * finite the coarse-interval rule uses the EXACT level-crossing test —
   * an interval is supported iff a multiple of it falls strictly inside
   * (minZ, maxZ), the rule `contoursAt` traces by. Without them the gate falls back to the
   * range-only heuristic `i < range`, which FALSELY rejects e.g.
   * minZ 0.4 / maxZ 1.2 at interval 1 (range 0.8 < 1, yet the level 1.0
   * exists).
   *
   * The bounds must be in the frame the contour levels are anchored to: when
   * levels sit on multiples of the interval in WORLD elevation (a recentred
   * grid with a known `levelOriginZ`), pass world bounds (local + origin),
   * or the crossing test answers for levels that are never drawn.
   */
  readonly minZ?: number | null;
  readonly maxZ?: number | null;
  /**
   * The source vertical unit the RMSE and the intervals are in ('m', 'ft'),
   * printed after the RMSE in a reason. Omitted when the unit is not known, so
   * the figure carries no unit rather than a wrong one.
   */
  readonly unitLabel?: string | null;
}

const DEFAULT_CANDIDATES = [0.1, 0.25, 0.5, 1, 2, 5, 10] as const;

/**
 * Candidates below this are recommended only when no candidate at or above it
 * is supported. Where the gate supports them they are always selectable.
 */
const FINE_BELOW = 0.5;

/** The reason an interval with no level strictly inside the relief is refused. */
const NO_LINES_REASON = 'coarser than the elevation range: yields no contours';
const FINE_NEEDS_RMSE_REASON = 'finer than 0.5 needs a measured surface RMSE';

/** A figure to three significant digits, without trailing zeros. */
function short(v: number): string {
  return String(Number(v.toPrecision(3)));
}

/**
 * 'm' or 'ft' for a metres-per-unit scale of the metre or a foot, else null:
 * the label a gate reason may print after a source-unit figure.
 */
export function namedVerticalUnit(metresPerUnit: number | null | undefined): 'm' | 'ft' | null {
  if (metresPerUnit == null) return null;
  const label = verticalUnitLabel(metresPerUnit);
  return label === 'units' ? null : label;
}

/**
 * Decide which contour intervals are honestly supported and recommend a
 * default. An interval is unsupported when it is finer than
 * `rmseMultiple × RMSE` (would draw noise) or when it is so coarse it
 * yields no contours over the elevation range.
 */
export function gateIntervals(params: IntervalGateParams): IntervalGateResult {
  const warnings: string[] = [];
  const candidates = (params.candidates ?? DEFAULT_CANDIDATES).filter(
    (c) => Number.isFinite(c) && c > 0,
  );
  const range = Number.isFinite(params.elevationRangeM) ? params.elevationRangeM : 0;
  const rmseMultiple = params.rmseMultiple ?? 2;

  const hasRmse = params.rmseM != null && Number.isFinite(params.rmseM) && params.rmseM >= 0;
  const minByError = hasRmse ? rmseMultiple * (params.rmseM as number) : 0;
  // Exact crossing test available only when the caller passed real bounds.
  const hasBounds =
    params.minZ != null &&
    params.maxZ != null &&
    Number.isFinite(params.minZ) &&
    Number.isFinite(params.maxZ) &&
    (params.maxZ as number) >= (params.minZ as number);
  // True when NO contour level (multiple of `intervalM`) lies STRICTLY inside
  // the surface's elevation span. `contoursAt` traces nothing at a level equal
  // to minZ or maxZ (every crossing there is a single point), so a level on a
  // bound does not count. The first level above minZ is `ceil(minZ/i)·i`, or
  // the next one when that equals minZ; the interval yields lines only when it
  // is below maxZ.
  const yieldsNoContours = (intervalM: number): boolean => {
    if (!hasBounds) return intervalM >= range;
    const lo = params.minZ as number;
    let first = Math.ceil(lo / intervalM) * intervalM;
    if (!(first > lo)) first += intervalM;
    return !(first < (params.maxZ as number));
  };
  if (!hasRmse) {
    warnings.push('no validation RMSE provided: interval support judged on elevation range only');
  }
  if (range <= 0) {
    warnings.push('elevation range is zero: no contours possible');
  }

  const options: IntervalOption[] = candidates
    .slice()
    .sort((a, b) => a - b)
    .map((intervalM) => {
      if (range <= 0) {
        return { intervalM, supported: false, reason: 'flat surface: no elevation range' };
      }
      if (!hasRmse && intervalM < FINE_BELOW) {
        return { intervalM, supported: false, reason: FINE_NEEDS_RMSE_REASON };
      }
      if (hasRmse && intervalM < minByError) {
        return {
          intervalM,
          supported: false,
          reason: `finer than ${rmseMultiple}× surface error (RMSE ${(params.rmseM as number).toFixed(2)}${params.unitLabel ? ` ${params.unitLabel}` : ''})`,
        };
      }
      if (yieldsNoContours(intervalM)) {
        return {
          intervalM,
          supported: false,
          reason: NO_LINES_REASON,
        };
      }
      return { intervalM, supported: true, reason: '' };
    });

  // Recommend: the smallest supported interval whose contour count is in
  // a legible band (4..40); fall back to the coarsest supported. Intervals
  // below FINE_BELOW are considered only when none at or above it is supported.
  const allSupported = options.filter((o) => o.supported).map((o) => o.intervalM);
  const standard = allSupported.filter((i) => i >= FINE_BELOW);
  const supported = standard.length > 0 ? standard : allSupported;
  let recommendedM: number | null = null;
  for (const intervalM of supported) {
    const count = range / intervalM;
    if (count >= 4 && count <= 40) {
      recommendedM = intervalM;
      break;
    }
  }
  if (recommendedM == null && supported.length > 0) {
    recommendedM = supported.at(-1)!;
  }

  // Every candidate refused only because it draws no line: the surface is too
  // flat for the finest interval, which is not a vertical-error verdict.
  const offered = options.filter((o) => o.reason !== FINE_NEEDS_RMSE_REASON);
  const noLines = offered.length > 0 && range > 0 && offered.every((o) => !o.supported && o.reason === NO_LINES_REASON);
  if (recommendedM == null && noLines) {
    const unit = params.unitLabel ? ` ${params.unitLabel}` : '';
    return {
      options,
      recommendedM,
      warnings,
      reliefTooSmall:
        `The relief (${short(range)}${unit}) is too small for the finest contour interval offered `
        + `(${short(offered[0]!.intervalM)}${unit}), so no contours are drawn.`,
    };
  }

  return { options, recommendedM, warnings };
}

/**
 * The interval gate in the frame the contour levels are anchored to.
 * `contoursAt` puts levels on multiples of the interval in WORLD elevation
 * when `levelOriginZ` is known, so the level-crossing rule must see world
 * bounds (local + origin). With no (or a zero) origin, or no recorded gate
 * inputs, this returns `localGate` unchanged; otherwise it re-runs
 * {@link gateIntervals} on the shifted bounds. Relief and RMSE do not depend
 * on the origin, so only the "yields no contours" rule can change.
 */
export function gateAtLevelOrigin(
  localParams: IntervalGateParams | null | undefined,
  localGate: IntervalGateResult,
  levelOriginZ: number | null | undefined,
): IntervalGateResult {
  const oz = Number.isFinite(levelOriginZ) ? (levelOriginZ as number) : 0;
  if (oz === 0 || !localParams) return localGate;
  const shift = (z: number | null | undefined): number | null =>
    z != null && Number.isFinite(z) ? z + oz : null;
  return gateIntervals({ ...localParams, minZ: shift(localParams.minZ), maxZ: shift(localParams.maxZ) });
}
