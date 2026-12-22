/**
 * stableGround.ts: the vertical offset between two epochs over ground the
 * user marked as stable.
 *
 * The epoch alignment solves yaw and x/y only, so a datum difference or a
 * sensor bias between the epochs reads as change everywhere. This check reads
 * the comparison's own difference grid inside a plan area the user marked
 * (a Keep-inside clip box) and states the median, NMAD and mean difference
 * there, set against the comparison's level of detection.
 *
 * The check itself changes nothing: the totals, classes, threshold and
 * uncertainty terms are read, never written. The area is the user's claim that
 * the ground there did not change; the figures describe the difference over
 * ground marked stable, not a measured bias.
 *
 * Correction (opt-in): {@link applyStableGroundOffset} returns a second
 * comparison with the median subtracted from every compared cell, its classes
 * and totals recomputed by the change core's own rules. The level of detection
 * keeps its own terms: the NMAD over the stable cells is not an independent
 * estimate of registration uncertainty, so it enters neither the threshold nor
 * the registration term. The comparison as computed is left as it was.
 *
 * Cells: the comparison's difference grid is NaN wherever an epoch has no
 * measured height (missing or interpolated cells), and the epochs reach it
 * with Withheld and noise-class points already left out, so the check reads
 * the same cells the comparison compared. A cell is inside the area when its
 * centre is (faces inclusive).
 *
 * Rule: |median| beyond the applied level of detection is reported as an
 * offset that suggests a datum difference or sensor bias. The level of
 * detection is a per-cell threshold; the median of many cells scatters far
 * less than one cell, so a median beyond it is well clear of noise.
 *
 * Pure data: no DOM, no I/O.
 */

import type { EpochComparison } from './compareDtms';
import { isBeyondDetection, reclassifyChange } from './changeDetection';
import type { VerticalCorrection } from './propagatedLod';

/** Fewest cells measured in both epochs inside the area before figures are given. */
export const STABLE_GROUND_MIN_CELLS = 30;

/** Scale from the median absolute deviation to a normal standard deviation. */
export const NMAD_SCALE = 1.4826;

/** A plan rectangle in the comparison grid's world SOURCE units. */
export interface StableArea {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** The grid placement the difference was computed on (the shared epoch grid). */
export interface StableGridPlacement {
  /** World x of the grid's west edge, source units. */
  readonly originH1: number;
  /** World y of the grid's south edge, source units. */
  readonly originH2: number;
}

export type StableGroundCheck =
  | {
      readonly status: 'figures';
      readonly area: StableArea;
      /** Cells inside the area measured in both epochs. */
      readonly cells: number;
      /** Median difference, after minus before, metres. */
      readonly medianM: number;
      /** Largest height rounding among those cells, a bound on the median's own, metres. */
      readonly medianRoundingM: number;
      /** 1.4826 x median absolute deviation from the median, metres. */
      readonly nmadM: number;
      readonly meanM: number;
      /** The comparison's applied level of detection, metres. */
      readonly levelOfDetectionM: number;
      /** True when |median| is beyond the level of detection. */
      readonly beyondLevelOfDetection: boolean;
    }
  | { readonly status: 'too-few'; readonly area: StableArea; readonly cells: number; readonly minCells: number }
  | { readonly status: 'withheld'; readonly area: StableArea };

/** Median of a sorted array. */
function sortedMedian(v: Float64Array): number {
  const n = v.length;
  const h = n >> 1;
  return n % 2 === 1 ? v[h] : (v[h - 1] + v[h]) / 2;
}

/**
 * The comparison's difference values inside `area`, read cell by cell.
 * 'withheld' when the comparison withholds its elevation differences (a
 * proven frame clash, an unknown linear unit, a grid defect, an unconfirmed
 * frame), the same cases in which `summarizeChange` prints none.
 */
export function stableGroundCheck(
  cmp: EpochComparison,
  grid: StableGridPlacement,
  area: StableArea,
): StableGroundCheck {
  if (cmp.frameIncompatible || cmp.horizontalUnitUnknown || cmp.gridMisaligned || !cmp.coregistered) {
    return { status: 'withheld', area };
  }
  const { diff, roundingM, width, height, cellSizeM } = cmp.result;
  const picked: number[] = [];
  let medianRoundingM = 0;
  if (Number.isFinite(cellSizeM) && cellSizeM > 0) {
    // Compare the represented centres directly. Inverting a rounded projected
    // coordinate can move an inclusive edge by a whole cell.
    const bound = (origin: number, count: number, edge: number, upper: boolean): number => {
      if (!Number.isFinite(origin) || Number.isNaN(edge)) return Number.NaN;
      let lo = 0, hi = count;
      while (lo < hi) {
        const mid = lo + Math.floor((hi - lo) / 2);
        const centre = origin + (mid + 0.5) * cellSizeM;
        if (centre < edge || (upper && centre === edge)) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const c0 = bound(grid.originH1, width, area.minX, false);
    const c1 = bound(grid.originH1, width, area.maxX, true) - 1;
    const r0 = bound(grid.originH2, height, area.minY, false);
    const r1 = bound(grid.originH2, height, area.maxY, true) - 1;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const i = r * width + c;
        const v = diff[i];
        if (!Number.isFinite(v)) continue;
        picked.push(v);
        medianRoundingM = Math.max(medianRoundingM, roundingM?.[i] ?? 0);
      }
    }
  }
  if (picked.length < STABLE_GROUND_MIN_CELLS) {
    return { status: 'too-few', area, cells: picked.length, minCells: STABLE_GROUND_MIN_CELLS };
  }
  const sorted = Float64Array.from(picked).sort();
  const medianM = sortedMedian(sorted);
  const dev = Float64Array.from(sorted, (v) => Math.abs(v - medianM)).sort();
  const nmadM = NMAD_SCALE * sortedMedian(dev);
  let sum = 0;
  for (const v of sorted) sum += v;
  const meanM = sum / sorted.length;
  const levelOfDetectionM = cmp.levelOfDetectionM;
  return {
    status: 'figures',
    area,
    cells: sorted.length,
    medianM,
    medianRoundingM,
    nmadM,
    meanM,
    levelOfDetectionM,
    beyondLevelOfDetection: isBeyondDetection(medianM, levelOfDetectionM, medianRoundingM),
  };
}

/** How figures are printed: a unit label and its length in metres. */
export interface StableGroundUnit {
  readonly label: string;
  readonly metresPerUnit: number;
}

export const METRE_UNIT: StableGroundUnit = { label: 'm', metresPerUnit: 1 };

const STABLE_HEAD = 'Stable ground check (ground marked stable by the Keep-inside clip box)';

export const STABLE_GROUND_DIAGNOSTIC =
  'The check is diagnostic only: the box selects cells for it alone, no offset is subtracted, and the change figures do not use it.';

/** The offset statement for a median beyond the level of detection. */
export const STABLE_GROUND_OFFSET_TEXT =
  'A vertical offset of this size over ground marked stable suggests a datum difference or sensor bias, which would show as change everywhere.';

/** The check's last line when its median was removed from the comparison. */
export const STABLE_GROUND_APPLIED =
  'The median above was removed from the comparison as a vertical offset; the figures of the check are from the difference before the removal.';

/**
 * The check as plain lines, for the compare panel, the metadata file and the
 * package. `applied`: the user removed the median from the comparison.
 */
export function stableGroundLines(check: StableGroundCheck, unit: StableGroundUnit = METRE_UNIT, opts: { readonly applied?: boolean } = {}): string[] {
  const k = unit.metresPerUnit > 0 && Number.isFinite(unit.metresPerUnit) ? unit.metresPerUnit : 1;
  const fixed = (m: number): string => (m / k).toFixed(3);
  const signed = (m: number): string => {
    const t = fixed(m);
    return Number(t) === 0 ? fixed(0) : Number(t) > 0 ? `+${t}` : t;
  };
  if (check.status === 'withheld') {
    return [`${STABLE_HEAD}: not reported, because the comparison reports no elevation differences.`];
  }
  if (check.status === 'too-few') {
    return [
      `${STABLE_HEAD}: not enough supported cells. ${check.cells} cells inside the box are measured in both epochs; at least ${check.minCells} are needed for figures.`,
    ];
  }
  const u = unit.label;
  const lines = [
    `${STABLE_HEAD}: ${check.cells} cells measured in both epochs. Median difference ${signed(check.medianM)} ${u}, NMAD ${fixed(check.nmadM)} ${u}, mean ${signed(check.meanM)} ${u} (after minus before).`,
    check.beyondLevelOfDetection
      ? `The median is beyond the ${fixed(check.levelOfDetectionM)} ${u} level of detection. ${STABLE_GROUND_OFFSET_TEXT}`
      : `The median is within the ${fixed(check.levelOfDetectionM)} ${u} level of detection.`,
    opts.applied ? STABLE_GROUND_APPLIED : STABLE_GROUND_DIAGNOSTIC,
  ];
  return lines;
}

/**
 * The comparison with the stable-ground median removed, or null when the
 * check gave no figures (fewer than {@link STABLE_GROUND_MIN_CELLS} cells, or
 * the comparison withholds its differences). The median is subtracted from
 * every compared cell; classes and totals are recomputed against the same
 * level of detection. `horizontalUnitToMetres` is the factor the comparison
 * was computed with, for the cell area.
 */
export function applyStableGroundOffset(
  cmp: EpochComparison,
  check: StableGroundCheck,
  opts: { readonly horizontalUnitToMetres?: number },
): EpochComparison | null {
  if (check.status !== 'figures' || cmp.verticalCorrection) return null;
  const result = reclassifyChange(cmp.result, {
    offsetM: check.medianM,
    offsetRoundingM: check.medianRoundingM,
    levelOfDetectionM: cmp.levelOfDetectionM,
    horizontalUnitToMetres: opts.horizontalUnitToMetres,
  });
  const { minX, minY, maxX, maxY } = check.area;
  const verticalCorrection: VerticalCorrection = { method: 'stable-ground-median', offsetM: check.medianM, cells: check.cells, area: { minX, minY, maxX, maxY } };
  return { ...cmp, result, verticalCorrection };
}

/** The parts of a clip box this check reads. */
export interface StableClip {
  readonly enabled: boolean;
  readonly mode: 'keep-inside' | 'keep-outside';
  readonly box: { readonly min: readonly number[]; readonly max: readonly number[] };
}

/**
 * The plan area a Keep-inside clip box marks, in world source units, or null
 * when no Keep-inside clip is on. The clip box lives in the project frame;
 * `projectToWorld` is the before epoch's shift from that frame to world
 * coordinates (its source origin less its offset into the project frame).
 * The box's height range is not used: the check reads ground cells in plan.
 */
export function stableAreaFromClip(
  clip: StableClip | null | undefined,
  projectToWorld: readonly [number, number, number],
): StableArea | null {
  if (!clip?.enabled || clip.mode !== 'keep-inside') return null;
  const [ox, oy] = projectToWorld;
  const area = { minX: clip.box.min[0] + ox, minY: clip.box.min[1] + oy, maxX: clip.box.max[0] + ox, maxY: clip.box.max[1] + oy };
  return [area.minX, area.minY, area.maxX, area.maxY].every(Number.isFinite) && area.minX <= area.maxX && area.minY <= area.maxY ? area : null;
}
