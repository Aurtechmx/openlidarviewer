/**
 * selectedArea.ts: how a drawn area's cells divide into measured, interpolated
 * and missing, for the export records. The survey inferred from the data is a
 * separate figure, and only says which missing cells lie at the selection's edge.
 */
import type { CellStatusTally } from '../quality/dtmCellStatus';

export interface SelectedAreaCells {
  readonly cells: number;
  readonly measured: number;
  readonly interpolated: number;
  readonly missing: number;
  /** Missing cells outside the survey inferred from the data. */
  readonly missingOutsideInferredSurvey: number;
  /** False when the run read part of the area's points. */
  readonly readComplete: boolean;
}

/** The selection's cell counts, or null when the run was not a drawn area. */
export function selectedAreaCells(t: CellStatusTally | null | undefined, coverageMode: string): SelectedAreaCells | null {
  if (t?.domain !== 'selection') return null;
  return {
    cells: t.total,
    measured: t.measured,
    interpolated: t.interpolated + t.lowConfidence + t.edgeRisk,
    missing: t.empty,
    missingOutsideInferredSurvey: t.missingOutsideSurvey ?? 0,
    readComplete: coverageMode === 'full',
  };
}

/** The same counts as a sentence for a text record. */
export function selectedAreaText(a: SelectedAreaCells): string {
  return `${a.cells} cells: ${a.measured} measured, ${a.interpolated} interpolated, ${a.missing} missing` +
    (a.readComplete ? '' : '; part of the points were read');
}

/** README lines under the raster block. */
export function selectedAreaReadmeLines(a: SelectedAreaCells): string[] {
  return [
    `  Selected area  ${selectedAreaText(a)}`,
    ...(a.missingOutsideInferredSurvey > 0
      ? [`                 Missing cells outside the survey inferred from the data: ${a.missingOutsideInferredSurvey}`]
      : []),
  ];
}
