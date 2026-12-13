/**
 * areaRunFacts.ts: what an area run records for its receipt, held weakly by the
 * surface it produced. A leaf; the receipt itself is built in areaReceipt.ts.
 */
import type { TerrainCoreParams } from '../contour/analyseContours';
import type { AnalysedArea } from './analysedBasis';

export interface AreaRunFacts {
  readonly area: AnalysedArea;
  /** Origin the analysed positions are relative to, source coordinates. */
  readonly renderOrigin: readonly [number, number, number];
  /** The whole run's settings. */
  readonly params: TerrainCoreParams;
  /** Points inside handed on after the class exclusion. */
  readonly groundEligible: number;
  /** SHA-256 of the analysed points: positions, then classes, then inside flags, margin included. */
  readonly inputs: { readonly xyz: string; readonly classes: string; readonly inside: string };
}

const runs = new WeakMap<object, AreaRunFacts>();

export function recordAreaRun(dtm: object, facts: AreaRunFacts | undefined): void {
  if (facts) runs.set(dtm, facts);
}

export function areaRunOf(dtm: object): AreaRunFacts | undefined {
  return runs.get(dtm);
}
