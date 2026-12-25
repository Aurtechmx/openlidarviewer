/**
 * heightUnit.ts: the unit of a scan's heights, as a summary or a page states it.
 */
import { verticalMetresPerUnit, type SpatialContext } from '../geo/SpatialContext';
import { verticalUnitSymbol } from '../units/units';

/** The scan's height unit, or 'units' when it is not known. */
export function heightUnit(ctx: SpatialContext): string {
  const v = verticalMetresPerUnit(ctx, 'horizontal-when-known');
  if (v === undefined) return 'units';
  return verticalUnitSymbol(v);
}
