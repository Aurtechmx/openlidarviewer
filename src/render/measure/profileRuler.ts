/**
 * profileRuler.ts: the distance between two returns of a profile section.
 *
 * The section is drawn with its own height scale, so a distance cannot be read
 * off the screen. These figures come from the returns' own chainage, height
 * and offset across the line.
 */
import { feetPerMetre, type FootKind } from './format';
import type { ProfileSectionPoints } from './profileSectionBuilder';
import type { UnitSystem } from './types';

export interface ProfileRulerScale {
  /** Metres per unit along and across the line, and per unit of height. Null when unknown. */
  readonly horizontalToMetres: number | null;
  readonly verticalToMetres: number | null;
  /** True when the file declares no height unit and the horizontal one is used. */
  readonly heightAssumed?: boolean;
  /** True when the heights are depths, so a larger value lies lower. */
  readonly depth?: boolean;
}

/** Signed differences from return `a` to return `b`, in metres. */
export interface ProfileRulerReading {
  readonly alongM: number;
  readonly acrossM: number;
  /** Positive when `b` lies higher than `a`. */
  readonly upM: number;
  /** Length in the plane of the plot, which leaves out the offset across the line. */
  readonly sectionM: number;
  readonly spatialM: number;
}

const usable = (k: number | null): k is number => k !== null && Number.isFinite(k) && k > 0;

/** Null when either scale is unknown, or a return has no finite position. */
export function readProfileRuler(points: ProfileSectionPoints, a: number, b: number, scale: ProfileRulerScale): ProfileRulerReading | null {
  const { horizontalToMetres: h, verticalToMetres: v } = scale;
  if (!usable(h) || !usable(v)) return null;
  const alongM = (points.chainage[b]! - points.chainage[a]!) * h;
  const acrossM = (points.lateralOffset[b]! - points.lateralOffset[a]!) * h;
  const upM = (points.height[b]! - points.height[a]!) * v * (scale.depth ? -1 : 1);
  const spatialM = Math.hypot(alongM, acrossM, upM);
  if (!Number.isFinite(spatialM)) return null;
  return { alongM, acrossM, upM, sectionM: Math.hypot(alongM, upM), spatialM };
}

/** One line for the readout under the plot. Empty when there is nothing to state. */
export function profileRulerText(
  points: ProfileSectionPoints, a: number, b: number, scale: ProfileRulerScale, system: UnitSystem = 'metric', foot: FootKind = 'intl',
): string {
  if (a === b) return '';
  const r = readProfileRuler(points, a, b, scale);
  if (!r) return 'Distance not given: the unit is unknown';
  const k = system === 'imperial' ? feetPerMetre(foot) : 1;
  const unit = system === 'metric' ? 'm' : foot === 'us' ? 'US ft' : 'ft';
  const size = (m: number): string => `${Math.abs(m * k).toFixed(system === 'metric' ? 3 : 2)} ${unit}`;
  return [
    `From selected: ${size(r.sectionM)} in section`,
    `${size(r.spatialM)} in 3D`,
    `along ${size(r.alongM)}`,
    `across ${size(r.acrossM)}`,
    `${r.upM < 0 ? 'down' : 'up'} ${size(r.upM)}${scale.heightAssumed ? ' (height unit not declared)' : ''}`,
  ].join(' · ');
}
