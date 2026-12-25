/**
 * eligibility.ts: what a terrain result lacks for an inspection. The panel
 * button and the command read the same answer.
 *
 * Pure: no DOM.
 */
import type { DtmGrid } from '../ground/cellConfidence';

const EVIDENCE = { z: 'height', coverage: 'coverage', counts: 'point count', confidence: 'confidence', interpDistanceCells: 'interpolation distance' } as const;

/** Names the first missing input, or null when the grid can be inspected. */
export function inspectionInputProblem(dtm: Partial<Pick<DtmGrid, keyof typeof EVIDENCE>> & Pick<DtmGrid, 'cols' | 'rows'>): string | null {
  for (const [key, name] of Object.entries(EVIDENCE) as Array<[keyof typeof EVIDENCE, string]>) {
    if (dtm[key]?.length !== dtm.cols * dtm.rows) return `This terrain result has no ${name} for each cell. Run terrain analysis again.`;
  }
  return null;
}
