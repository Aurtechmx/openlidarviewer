/**
 * measureBreakdownRow.ts: the wording for a Distance or Area breakdown line,
 * and the tooltip of the line under a profile headline.
 *
 * `measureBreakdown` produces the numbers; this turns them into the one compact
 * line the Measurements panel puts under a headline, and the tooltip that
 * qualifies it. Split out of `MeasurePanel` so the wording can be tested
 * without a DOM, and so the panel keeps deciding layout rather than phrasing.
 *
 * Two wording rules carry real weight:
 *
 *   - The ring's plane area is labelled "Plane", never "Surface". Nothing here
 *     drapes over terrain between the vertices, so "surface area" would claim a
 *     quantity that was not computed.
 *   - Under a compound CRS the run and the rise stay exact while the slant, the
 *     plane area, the perimeter and the grade combine two linear units. Those
 *     are marked rather than dropped, so a reader keeps the figures that hold
 *     and is told which ones do not.
 *
 * Formatters are injected rather than imported so this module states no opinion
 * about units, and a test reads the composition instead of the number
 * formatting it already trusts elsewhere.
 *
 * Pure — no DOM.
 */

import type { UnitSystem } from '../render/measure/types';
import type { FootKind } from '../render/measure/format';
import type { AreaBreakdown, LineBreakdown } from '../render/measure/measureBreakdown';

/** The formatters this borrows from the measurement stack. */
export interface BreakdownFormatters {
  formatLength(metres: number, system: UnitSystem, foot?: FootKind): string;
  /**
   * Format in the unit band of `bandMetres`, so one line keeps one unit.
   * Absent: each figure picks its own band through `formatLength`.
   */
  formatLengthInBandOf?(metres: number, bandMetres: number, system: UnitSystem, foot?: FootKind): string;
  formatArea(squareMetres: number, system: UnitSystem, foot?: FootKind): string;
  formatGrade(percent: number): string;
  formatAngle(degrees: number): string;
}

/** The subset of a measurement summary this reads. */
export interface BreakdownSource {
  readonly kind: string;
  readonly lineMetrics?: LineBreakdown;
  readonly areaMetrics?: AreaBreakdown;
  /** Set in place of the two above when the points are on scans whose heights share no frame. */
  readonly mapMetrics?: { readonly runM: number } | { readonly areaM2: number; readonly vertexCount: number };
  /** The foot imperial figures read in; absent is the international foot. */
  readonly lengthFoot?: FootKind;
}

/** A rendered breakdown: the visible line, and the tooltip that qualifies it. */
export interface BreakdownLine {
  readonly text: string;
  readonly title: string;
}

/** The headline tooltip of a distance: the headline length is the slant, so the line does not repeat it. */
export const SLANT_NOTE = 'The length is the slant: the straight line through space between the two points.';

/** The tooltip of the line under a profile headline. */
export const PROFILE_BASIS_NOTE =
  'The 3D length, height change and grade are read between the two picked points. The grade is the height change ' +
  'over the horizontal distance. The profile summary reads the derived surface, so its figures can differ.';

/** Said on a line when a compound CRS declares a height unit unlike the horizontal one. */
const MIXED_UNITS_LINE_NOTE =
  'This scan declares a different unit for height than for the horizontal axes. ' +
  'The run and the rise are each converted to metres before the slant and the grade are computed.';

/** Said on a ring when a compound CRS makes some of the figures combine two units. */
const MIXED_UNITS_NOTE =
  'This scan declares a different unit for height than for the horizontal axes. ' +
  'Each axis is converted by its own unit before the plane area and the perimeter are computed.';

const PLANE_AREA_NOTE =
  'Plane is the area of the ring’s own best-fit plane, not a terrain surface: ' +
  'nothing is draped over the ground between the vertices.';

/** Said on a line or a ring whose points share no height frame. */
const MAP_ONLY_NOTE =
  'The points are on scans whose heights are not in one frame, so only the figure on the map is given. ' +
  'Measure on one scan for its heights.';

/**
 * Compose the breakdown line for `s`, or null when the measurement has none.
 *
 * A grade that is not finite belongs to a purely vertical pair, which has no
 * run to divide by. It is omitted rather than printed as infinity.
 */
export function breakdownParts(
  s: BreakdownSource,
  system: UnitSystem,
  fmt: BreakdownFormatters,
): BreakdownLine | null {
  const line = s.lineMetrics;
  if (line) {
    // One unit for the whole line, chosen by its largest figure.
    const band = Math.max(Math.abs(line.horizontalM), Math.abs(line.verticalM), Math.abs(line.length3dM));
    const len = (m: number): string =>
      fmt.formatLengthInBandOf ? fmt.formatLengthInBandOf(m, band, system, s.lengthFoot) : fmt.formatLength(m, system, s.lengthFoot);
    const parts = [
      `Run ${len(line.horizontalM)}`,
      `Rise ${len(line.verticalM)}`,
    ];
    if (Number.isFinite(line.gradePercent)) {
      parts.push(`Grade ${fmt.formatGrade(line.gradePercent)} (${fmt.formatAngle(line.gradeAngleDeg)})`);
    }
    return {
      text: parts.join(' · '),
      title: line.mixedUnits
        ? MIXED_UNITS_LINE_NOTE
        : 'Run is the map-plane distance, rise the height change.',
    };
  }

  const area = s.areaMetrics;
  if (area) {
    const parts = [
      `Horizontal ${fmt.formatArea(area.horizontalM2, system, s.lengthFoot)}`,
      `Plane ${fmt.formatArea(area.planarM2, system, s.lengthFoot)}`,
      `Perimeter ${fmt.formatLength(area.perimeterM, system, s.lengthFoot)}`,
      `${area.vertexCount} vertices`,
    ];
    return {
      text: parts.join(' · '),
      title: area.mixedUnits ? `${PLANE_AREA_NOTE} ${MIXED_UNITS_NOTE}` : PLANE_AREA_NOTE,
    };
  }

  const map = s.mapMetrics;
  if (map) {
    const text = 'runM' in map
      ? `Run ${fmt.formatLength(map.runM, system, s.lengthFoot)}`
      : `Horizontal ${fmt.formatArea(map.areaM2, system, s.lengthFoot)} · ${map.vertexCount} vertices`;
    return { text, title: MAP_ONLY_NOTE };
  }

  return null;
}
