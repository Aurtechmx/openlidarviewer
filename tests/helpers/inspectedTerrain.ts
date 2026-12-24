/**
 * A 14 by 10 terrain with evidence for each cell: a slope of measured cells, a
 * 3 by 2 block of low confidence, a 4 by 3 block filled far from any
 * measurement, and one cell with no height.
 */
import type { AnalyseContoursResult } from '../../src/terrain/contour/analyseContours';

export function flaggedTerrain(over: Record<string, unknown> = {}): AnalyseContoursResult {
  const cols = 14;
  const rows = 10;
  const n = cols * rows;
  const at = (c: number, r: number): number => r * cols + c;
  const z = Float32Array.from({ length: n }, (_, i) => 10 + (i % cols) * 0.1);
  const coverage = new Uint8Array(n).fill(2);
  const counts = new Uint32Array(n).fill(9);
  const confidence = new Float32Array(n).fill(95);
  const interpDistanceCells = new Float32Array(n);
  for (const c of [3, 4, 5]) for (const r of [2, 3]) confidence[at(c, r)] = 5;
  for (const c of [8, 9, 10, 11]) for (const r of [5, 6, 7]) {
    coverage[at(c, r)] = 1;
    counts[at(c, r)] = 0;
    interpDistanceCells[at(c, r)] = 12;
  }
  z[at(13, 9)] = Number.NaN;
  coverage[at(13, 9)] = 0;
  counts[at(13, 9)] = 0;
  return {
    dtm: { z, coverage, counts, confidence, interpDistanceCells, cols, rows, cellSizeM: 2, originH1: 100, originH2: 40, crs: 'EPSG:32616', horizontalEpsg: 32616, verticalEpsg: null, verticalUnitToMetres: 1 },
    verticalScaleResolved: true,
    ...over,
  } as unknown as AnalyseContoursResult;
}
