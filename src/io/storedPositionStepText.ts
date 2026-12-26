/**
 * The text of the step a file stores its positions at, as the Scan Report and
 * the Project card state it: a glTF's integer or rounded positions, or the
 * 32-bit float coordinates of any file that holds them coarsely.
 */
import type { CloudMetadata, SourceFloat32Step, StoredPositionStep } from '../model/PointCloud';
import { groundMetresPermitted, verticalMetresPerUnit, type SpatialContext } from '../geo/SpatialContext';
import { PRECISION_BUDGET_M, PRECISION_GRADE_THRESHOLDS_M } from '../geo/inMemoryPrecision';

/** The row label. Draco positions have a row of their own. */
export const STORED_POSITION_STEP_LABEL = 'Stored position step';

/** Metres per degree of latitude, to the accuracy a threshold needs. */
const METRES_PER_DEGREE = 111_000;

/** "0.0476 m", or "0.190 m (largest)" when the step is not the same everywhere. */
export function storedPositionStepText(s: StoredPositionStep): string {
  return `${s.step.toPrecision(3)} m${s.largest ? ' (largest)' : ''}`;
}

/** The 32-bit step along the coarsest axis, in its own unit, and that step in metres for the thresholds. */
function float32Step(s: SourceFloat32Step, ctx: SpatialContext): { step: number; unit: 'm' | 'degrees' | 'source units'; metres: number } {
  const [x, y, z] = s.step;
  if (ctx.isGeographic) {
    const degrees = Math.max(x, y);
    if (degrees * METRES_PER_DEGREE >= z) return { step: degrees, unit: 'degrees', metres: degrees * METRES_PER_DEGREE };
    return { step: z, unit: 'source units', metres: z };
  }
  if (!groundMetresPermitted(ctx)) {
    const step = Math.max(x, y, z);
    return { step, unit: 'source units', metres: step };
  }
  const h = ctx.linearUnitToMetres;
  const v = verticalMetresPerUnit(ctx, 'horizontal') ?? h;
  const step = ctx.upAxis === 'y' ? Math.max(x * h, y * v, z * h) : Math.max(x * h, y * h, z * v);
  return { step, unit: 'm', metres: step };
}

/** What the Stored position step row says, and whether the step is over the precision budget. */
export interface StoredStepRow {
  readonly text: string;
  readonly coarse: boolean;
}

/**
 * The row for a scan's stored step, or null when there is nothing to state.
 * A 32-bit float step is stated from 1 mm up, so an ordinary local scan has no
 * row; when a glTF has both kinds of step, the coarser is stated. A step an
 * export states about its source is marked as the file's statement.
 */
export function storedStepRow(
  meta: Pick<CloudMetadata, 'storedPositionStep' | 'sourceFloat32'> | undefined,
  ctx: SpatialContext,
): StoredStepRow | null {
  const declared = meta?.storedPositionStep;
  const float = meta?.sourceFloat32 ? float32Step(meta.sourceFloat32, ctx) : null;
  if (float && float.metres > PRECISION_GRADE_THRESHOLDS_M.fine && !(declared && declared.step >= float.metres)) {
    return { text: `${float.step.toPrecision(3)} ${float.unit} (largest${meta?.sourceFloat32?.stated ? ', as the file states' : ''})`, coarse: float.metres > PRECISION_BUDGET_M };
  }
  return declared ? { text: storedPositionStepText(declared), coarse: false } : null;
}
