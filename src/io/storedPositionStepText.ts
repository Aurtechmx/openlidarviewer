/**
 * The text of a glTF's stored position step, as the Scan Report and the
 * Project card state it. A decoding fact only: no accuracy figure reads it.
 */
import type { StoredPositionStep } from '../model/PointCloud';

/** The row label. Draco positions have a row of their own. */
export const STORED_POSITION_STEP_LABEL = 'Stored position step';

/** "0.0476 m", or "0.190 m (largest)" when the step is not the same everywhere. */
export function storedPositionStepText(s: StoredPositionStep): string {
  return `${s.step.toPrecision(3)} m${s.largest ? ' (largest)' : ''}`;
}
