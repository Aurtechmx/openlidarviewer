/**
 * recommendedWorkflow.ts
 *
 * Turns the two assessment axes into DECISIONS: a FIXED, ordered checklist of
 * the real workflows the app supports, each graded from the verdicts the
 * assessment already computed. No new geometry — pure projection of
 * {@link TerrainAssessment} (and, optionally, the contour gate) onto a stable
 * list of rows.
 *
 * TWO CLASSES OF ROW, keyed off the two axes (deliberately separated, just like
 * the assessment):
 *
 *   INSPECTION-class (Profile / Measurement / Surface sampling) — these only
 *   need an internally valid surface, so they key off SURFACE QUALITY
 *   (`status`): Good/Preview ⇒ good; Limited ⇒ caution; Blocked ⇒ blocked.
 *   Measurement alone is caution on coarse 32-bit source coordinates.
 *
 *   DELIVERABLE-class (DEM export / Contour generation / Map sheet) — these are
 *   a hand-off, so they key off EXPORT READINESS (the surface verdict further
 *   gated by a known CRS + vertical datum, plus the contour gate): Ready ⇒ good;
 *   Preview ⇒ caution; Blocked ⇒ blocked. A run that drew no contour lines
 *   blocks Contour generation and Map sheet, with the reason, while DEM export
 *   keeps its grade: a flat surface is still a good surface.
 *
 * v0.4.5 convergence: the grading + note table above no longer lives here —
 * it is {@link productGradesFor} in the readiness engine, the SAME table
 * {@link deriveReadiness} folds into its verdict. This module only assigns
 * the two class grades to the six fixed rows.
 *
 * Honesty contract: caution/blocked deliverable rows carry a short, plain note
 * (e.g. "preview only — additional validation recommended", "georeferencing
 * incomplete") that NEVER claims survey-grade. Deterministic and pure.
 */

import type { TerrainAssessment } from './terrainAssessment';
import { productGradesFor } from '../quality/readinessEngine';
import type { DtmQualityReport } from '../quality/dtmQualityGate';
import { NO_CONTOUR_LINES } from './contourCopy';

const COARSE_SOURCE_NOTE = 'source coordinates too coarse for some figures';

/** A single graded workflow row. */
export interface WorkflowItem {
  /** Stable, human label for the workflow. */
  readonly label: string;
  /** good ⇒ ✓, caution ⇒ ⚠, blocked ⇒ ✕. */
  readonly status: 'good' | 'caution' | 'blocked';
  /** Short, honest qualifier for caution/blocked rows (absent for good). */
  readonly note?: string;
}

/**
 * Project the assessment onto the fixed, ordered workflow checklist.
 *
 * Grades and deliverable notes come from the readiness engine's single
 * grading table ({@link productGradesFor}), fed the two tiers the assessment
 * already carries — so a row here can never grade apart from the engine's
 * verdict (or from the Terrain Products view downstream).
 *
 * `gate` gives the coverage mode and, when the relief is too small for any
 * interval, the sentence that says so. Export readiness does not carry that
 * case: the surface is not blocked for it. `linesDrawn: false` (the run traced
 * no contour lines) blocks the same two rows with the reason the contour
 * exports give.
 */
export function recommendedWorkflows(
  assessment: TerrainAssessment,
  gate?: DtmQualityReport,
  run?: { readonly linesDrawn?: boolean },
): WorkflowItem[] {
  const grades = productGradesFor(assessment.status, assessment.exportReadiness);
  const exportGrade = grades.deliverable.status;
  const note = assessment.deliverableNote ?? grades.deliverable.note;

  // No contour lines: the line-based rows cannot be made, whatever the surface.
  const noLines =
    exportGrade === 'blocked'
      ? undefined
      : (gate?.noContourReason ?? (run?.linesDrawn === false ? NO_CONTOUR_LINES : undefined));
  const lineGrade: WorkflowItem['status'] = noLines != null ? 'blocked' : exportGrade;
  const lineNote = noLines ?? note;

  const item = (label: string, status: WorkflowItem['status'], n?: string): WorkflowItem =>
    n != null ? { label, status, note: n } : { label, status };

  // A resident-only analysis is a PARTIAL stream: only the streamed-in nodes
  // were walked, so even the inspection-class workflows are provisional. Don't
  // promote them to a confident ✓ — hold them at caution (⚠) with an honest
  // qualifier. The deliverable rows are already gated by export readiness.
  const partialStream = gate?.coverageMode === 'resident-only';
  const surface: WorkflowItem['status'] =
    partialStream && grades.inspection.status === 'good' ? 'caution' : grades.inspection.status;
  const surfaceNote = partialStream && surface === 'caution' ? 'preliminary: partial stream' : undefined;
  // Source coordinates over the precision limit leave some measured figures
  // withheld, so measurement takes caution where the surface itself is good.
  const coarse = surface === 'good' && assessment.exportGaps?.includes('step');

  return [
    // Inspection-class — keyed off Surface Quality.
    item('Profile analysis', surface, surfaceNote),
    coarse ? item('Measurement review', 'caution', COARSE_SOURCE_NOTE) : item('Measurement review', surface, surfaceNote),
    item('Surface sampling / inspection', surface, surfaceNote),
    // Deliverable-class — keyed off Export Readiness (+ the contour gate upstream).
    item('DEM export', exportGrade, note),
    item('Contour generation', lineGrade, lineNote),
    item('Map sheet (PDF)', lineGrade, lineNote),
  ];
}
