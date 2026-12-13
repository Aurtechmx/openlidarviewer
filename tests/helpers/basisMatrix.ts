/**
 * basisMatrix.ts: one analysed basis per form the basis line can take, with
 * and without a clip box on either side, shared by the report and map sheet
 * language tests.
 */
import type { AnalysedBasis, AnalysedClip } from '../../src/terrain/export/analysedBasis';

const CLIPS: ReadonlyArray<AnalysedClip | undefined> = [
  undefined,
  { kept: 400, total: 1000, mode: 'keep-inside' },
  { kept: 400, total: 1000, mode: 'keep-outside' },
];

export const BASIS_MATRIX: AnalysedBasis[] = (['full', 'partial', 'resident-only', 'sampled'] as const).flatMap((coverage) =>
  [null, 90_000].flatMap((declaredPointCount) =>
    [undefined, 4000].flatMap((residentPointCount) =>
      [null, 6].flatMap((loadStride) =>
        CLIPS.map((clip) => ({
          analysedPointCount: 1200, declaredPointCount, coverage, loadStride,
          ...(residentPointCount ? { residentPointCount } : {}),
          ...(clip ? { clip } : {}),
        }))))));
