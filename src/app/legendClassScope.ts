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
 * visibility and the classes actually present in the cloud. Returns `fullScope`
 * when there's no classification channel or nothing is filtered — so the
 * report renders exactly as it did before class scoping existed.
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
 * Derive the active class scope from the legend alone — works for both static
 * and streaming scans because it reads the legend's present-class roster
 * rather than a resident classification array (a streaming scan has none).
 * Returns `fullScope` when no classification channel exists or nothing is
 * filtered, so every export / copy path that consumes this stays
 * byte-identical to the pre-feature output when no class is hidden.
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
 * The current class-scope stamp string — `''` when the view is full /
 * unfiltered. Fed to the point-inspector (copy + JSON) and the export
 * surfaces so a copied / exported artifact made while filtering is
 * self-describing.
 */
export function legendClassScopeStamp(legend: ScopeLegend): string {
  return scopeStamp(legendClassScope(legend), legend.nameOf);
}
