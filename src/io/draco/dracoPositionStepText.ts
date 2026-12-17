/**
 * The text of a Draco position quantisation step, as the Scan Report and the
 * Project card state it. A decoding fact only: no accuracy figure reads it.
 */
import type { DracoPositionStep } from '../../model/PointCloud';

/** "0.0476 m", or "0.190 m (largest axis)" when the step differs by axis. */
export function dracoPositionStepText(s: DracoPositionStep): string {
  return `${s.step.toPrecision(3)} m${s.largestAxis ? ' (largest axis)' : ''}`;
}
