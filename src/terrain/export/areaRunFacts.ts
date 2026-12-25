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

/** The points an area run was built from, margin included. */
export interface AreaPoints {
  readonly xyz: Float32Array;
  readonly classification: Uint8Array;
  readonly inside: Uint8Array;
}

/** Reads a run's points from the source again, or throws when they are not the ones analysed. */
export type AreaReread = (signal?: AbortSignal) => Promise<AreaPoints>;

const runs = new WeakMap<object, AreaRunFacts>();
const rereads = new WeakMap<object, AreaReread>();

/** `reread` is kept rather than the points, so a surface on screen holds no second copy of them. */
export function recordAreaRun(dtm: object, facts: AreaRunFacts | undefined, reread?: AreaReread): void {
  if (facts) runs.set(dtm, facts);
  if (facts && reread) rereads.set(dtm, reread);
}

export function areaRereadOf(dtm: object): AreaReread | undefined {
  return rereads.get(dtm);
}

export function areaRunOf(dtm: object): AreaRunFacts | undefined {
  return runs.get(dtm);
}
