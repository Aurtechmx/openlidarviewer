/**
 * legendClassScope.ts
 *
 * The class scope the class legend's visibility puts on the Scan Report, the
 * exports and the point inspector, and the stamp string those surfaces carry.
 * Each answer is the full scope when the scan has no classification channel
 * or no class is hidden, so the unfiltered output is the same as without
 * class scoping.
 */

import type { PointCloud } from '../model/PointCloud';
import type { ClassLegendPanel } from '../ui/ClassLegendPanel';
import { countClasses } from '../render/class/classHistogram';
import { fullScope, scopeFrom, scopeStamp, type ClassScope } from '../render/class/classScope';
import { classificationLabel } from '../render/pointInfo';

/** The legend surface the scope reads. */
export type ScopeLegend = Pick<ClassLegendPanel, 'hasClasses' | 'getVisibility' | 'presentCodes' | 'nameOf'>;

/**
 * Derive the class scope for the active static cloud from the legend's
 * visibility and the classes present in the cloud. Returns `fullScope` when
 * there is no classification channel or nothing is filtered.
 */
export function cloudClassScope(cloud: PointCloud, legend: ScopeLegend): ClassScope {
  const cls = cloud.classification;
  if (!cls || cls.length === 0 || !legend.hasClasses()) return fullScope();
  const visibility = legend.getVisibility();
  if (!visibility.isFiltered()) return fullScope();
  const present = [...countClasses(cls).keys()];
  return scopeFrom(visibility.visibleCodes(), present, classificationLabel, cloud.metadata?.pointFormat);
}

/**
 * Derive the active class scope from the legend's list of present classes, which
 * a streaming scan has too (it has no resident classification array). Returns
 * `fullScope` when there is no classification channel or nothing is filtered,
 * so an export or copy is the same as one made without a scope.
 */
export function legendClassScope(legend: ScopeLegend): ClassScope {
  if (!legend.hasClasses()) return fullScope();
  const visibility = legend.getVisibility();
  if (!visibility.isFiltered()) return fullScope();
  const present = legend.presentCodes();
  if (present.length === 0) return fullScope();
  return scopeFrom(visibility.visibleCodes(), present, classificationLabel);
}

/**
 * The current class-scope stamp, `''` when nothing is filtered. The point
 * inspector (copy and JSON) and the exports write it, so what is copied or
 * exported under a filter says so.
 */
export function legendClassScopeStamp(legend: ScopeLegend): string {
  return scopeStamp(legendClassScope(legend), legend.nameOf);
}
