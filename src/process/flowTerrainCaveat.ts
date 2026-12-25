/**
 * flowTerrainCaveat.ts
 *
 * Whether the terrain run behind a Flow Pulse result is usable, in the words
 * the Lab banner, the readiness checklist and the export README share. The
 * terrain quality gate's surface verdict decides it: a Blocked or Preview
 * surface still routes, but the result is an illustration, not a reading of
 * the ground. A run that analysed only part of the scan (a sample, a drawn
 * area, a streamed set) is held at Preview, as the terrain report holds it.
 * Pure and DOM-free.
 */

import type { DtmReadiness } from '../terrain/quality/dtmQualityGate';
import { dataBasisOf, isSampledBasis, type AnalysedBasis } from '../terrain/export/analysedBasis';
import { sourceInterpretationOf, type SourceInterpretationRecord } from '../science/sourceInterpretation';
import type { DtmGrid } from '../terrain/ground/cellConfidence';
import type { SimulationCoverage } from '../simulation/simulationInputBasis';

/** The banner's lead sentence, shown in the Flow Pulse status chip. */
export const FLOW_TERRAIN_BANNER = 'Terrain run not usable: read this as illustration only';

export interface FlowTerrainCaveat {
  /** The terrain quality gate's surface verdict, as the app names it. */
  readonly verdict: 'Blocked' | 'Preview';
  /** Interpolated cells as a whole-number percent of the covered surface. */
  readonly interpolatedPercent: number;
  /** Present when the run analysed only part of the scan. */
  readonly partialBasis?: true;
  /**
   * Present when the partial basis alone holds the run at Preview: the surface
   * itself passed the quality gate. Only then is the partial basis the cause.
   */
  readonly heldByBasis?: true;
}

/** The two quality facts the caveat reads; `AnalyseContoursResult['quality']` carries both. */
export interface FlowTerrainQuality {
  readonly readiness: DtmReadiness;
  readonly interpolatedOfSurfaceRatio: number;
}

/**
 * Whether the terrain run read only part of the scan, from the data basis the
 * terrain exports record ('sampled', 'area', 'resident-only', 'partial') or a
 * sampled grid. The terrain report holds such a run at Preview.
 */
export function partialTerrainBasis(dataBasis: string | null | undefined, coverageMode?: string | null): boolean {
  return coverageMode === 'sampled' || (dataBasis != null && dataBasis !== 'full' && dataBasis !== 'unknown');
}

/**
 * The caveat for a Blocked or Preview surface, or null for a ready one or none.
 * `partialBasis` holds a ready surface at Preview, as the terrain report does.
 */
export function flowTerrainCaveat(quality: FlowTerrainQuality | null | undefined, partialBasis = false): FlowTerrainCaveat | null {
  if (!quality || (quality.readiness === 'ready' && !partialBasis)) return null;
  const ratio = Number.isFinite(quality.interpolatedOfSurfaceRatio) ? quality.interpolatedOfSurfaceRatio : 0;
  return {
    verdict: quality.readiness === 'blocked' ? 'Blocked' : 'Preview',
    interpolatedPercent: Math.round(Math.min(1, Math.max(0, ratio)) * 100),
    ...(partialBasis ? { partialBasis: true as const } : {}),
    ...(partialBasis && quality.readiness === 'ready' ? { heldByBasis: true as const } : {}),
  };
}

/** The interpolated share as one clause, e.g. "99% of the ground surface is interpolated". */
export function interpolatedShareText(caveat: FlowTerrainCaveat): string {
  return `${caveat.interpolatedPercent}% of the ground surface is interpolated, not measured`;
}

/** Why a partial-basis run is held, in the words the terrain report uses. */
export const PARTIAL_BASIS_CAUSE = 'only part of the scan was analysed';

/** The partial basis stated as a further fact when the surface grade, not the basis, set the verdict. */
export const PARTIAL_BASIS_NOTE = `also, ${PARTIAL_BASIS_CAUSE}`;

/**
 * The verdict, its cause when the partial basis alone held the run, then the
 * interpolated share, e.g. "Preview, only part of the scan was analysed; 2% of
 * the ground surface is interpolated, not measured". When the surface grade
 * set the verdict (Blocked, or a Preview surface), the share leads and the
 * partial basis follows as a further fact: "Blocked; 99% of the ground surface
 * is interpolated, not measured; also, only part of the scan was analysed".
 * The banner, the README and the drainage sheet all state it so.
 */
export function terrainVerdictText(caveat: FlowTerrainCaveat): string {
  if (caveat.heldByBasis) return `${caveat.verdict}, ${PARTIAL_BASIS_CAUSE}; ${interpolatedShareText(caveat)}`;
  const note = caveat.partialBasis ? `; ${PARTIAL_BASIS_NOTE}` : '';
  return `${caveat.verdict}; ${interpolatedShareText(caveat)}${note}`;
}

/** The banner's full text: the lead sentence, the verdict with its cause and the interpolated share. */
export function flowTerrainBannerText(caveat: FlowTerrainCaveat): string {
  return `${FLOW_TERRAIN_BANNER}. Terrain verdict: ${terrainVerdictText(caveat)}.`;
}

// ── The data basis the labs state ────────────────────────────────────────
// Flow Pulse and Terrain Access must state the basis the terrain report and
// DEM README state. A fully loaded scan whose terrain gather analysed a
// subsample has analysed-basis coverage 'full', but the terrain exports call
// it 'sampled' (buildExportProvenance); handing the labs the raw coverage made
// them claim a full basis.

/** The data basis token the terrain exports record for this run; same rule as buildExportProvenance. */
export function labDataBasisOf(b: AnalysedBasis | null | undefined, coverageMode: string | undefined): string | undefined {
  if (b?.area?.complete) return dataBasisOf(b);
  const coverage = b?.coverage;
  return coverage === 'full' && (isSampledBasis(b) || coverageMode === 'sampled') ? 'sampled' : coverage;
}

/** The interpretation level and data basis a lab export records for the terrain run it read. */
export function labSourceInterpretation(b: AnalysedBasis | null | undefined, coverageMode: string | undefined): SourceInterpretationRecord {
  return sourceInterpretationOf(b?.interpretationLevel, labDataBasisOf(b, coverageMode));
}

/**
 * The input coverage a lab states for this run: 'sampled' when the run
 * analysed a sample of a scan whose grid says 'full' (the grid spans the
 * extent either way), otherwise undefined and the grid's own mode stands. A
 * drawn area is not a sample: every point inside it was read. The labs state
 * it from the data basis instead ({@link labRunCoverageOf}). Handed beside the
 * grid, never as a copy of it: the workspace names the held surface by the
 * grid object itself.
 */
export function labInputCoverageOf(dtm: DtmGrid, b: AnalysedBasis | null | undefined): 'sampled' | undefined {
  return dtm.coverageMode === 'full' && labDataBasisOf(b, dtm.coverageMode) === 'sampled' ? 'sampled' : undefined;
}

/**
 * The coverage a lab run records: 'area' for a terrain run over a drawn area
 * ('boundary-area' when the outline came from a file)
 * of a grid that says 'full', so the run states that only the drawn area was
 * analysed rather than a sample; otherwise the stated input coverage.
 */
export function labRunCoverageOf(
  dataBasis: string | null | undefined,
  coverageMode: string | null | undefined,
  inputCoverage?: SimulationCoverage,
): SimulationCoverage | undefined {
  return (dataBasis === 'area' || dataBasis === 'boundary-area') && coverageMode === 'full' ? dataBasis : inputCoverage;
}
