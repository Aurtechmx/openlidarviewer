/**
 * contourDeliverableJson.ts
 *
 * The two JSON products of the complete contour package that carry already-
 * computed facts, not new geometry: Validation.json (the hold-out validation
 * figures + their scope) and ContourStudio.json (the exact generation settings
 * that produced the deliverable). Both are pure: they reshape values the
 * analysis already holds into a stable, honest JSON object — no fabrication, no
 * I/O. Non-finite statistics become `null` rather than `NaN`, and the validation
 * object states plainly that its accuracy is internal hold-out, not external.
 */

import { CRS_UNKNOWN_WARNING } from '../ground/cellConfidence';
import type { ValidationReport } from '../validate/ValidationReport';
import type { AnalyseGenerationParams } from '../contour/analyseContours';

/** A finite number, or null — so a `NaN`/`Infinity` statistic never ships as a bare value. */
function finiteOrNull(v: number): number | null {
  return Number.isFinite(v) ? v : null;
}

/**
 * The Validation.json payload: the hold-out figures with their estimand and an
 * explicit statement of scope. Deliberately omits the raw per-point `samples`
 * (a calibration input, not a deliverable). `independentCheckpoints` is always
 * false here — this package supplies no external field checkpoints.
 *
 * The hold-out rebuilds its surface without the scan's CRS, so its own "CRS
 * unknown" line is left out when the package's CRS is known.
 */
export function validationDeliverableJson(v: ValidationReport, crsKnown = false): Record<string, unknown> {
  const keep = (ws: readonly string[]): string[] => (crsKnown ? ws.filter((w) => w !== CRS_UNKNOWN_WARNING) : [...ws]);
  const refit = v.refitWarnings ?? [];
  return {
    schemaVersion: VALIDATION_JSON_SCHEMA,
    estimand: v.estimand,
    method: v.method,
    coverageMode: v.coverageMode,
    // The unit of every error figure below, per-band and per-zone included.
    // In a foot package the README's vertical unit is ft while these are
    // metres; unlabelled, a 0.049 m RMSE read as 0.049 ft.
    unit: validationUnit(v.residualUnit),
    rmse: finiteOrNull(v.rmse),
    mae: finiteOrNull(v.mae),
    p95: finiteOrNull(v.p95),
    p95Convention: P95_CONVENTION,
    bias: finiteOrNull(v.bias),
    nmad: finiteOrNull(v.nmad),
    sampleSize: v.sampleSize,
    uncoveredCount: v.uncoveredCount,
    // A refused run carries no fraction, so this follows the same finite-or-null
    // rule as the statistics rather than emitting a bare NaN.
    holdoutFraction: finiteOrNull(v.holdoutFraction),
    // WHICH TREATMENT produced the figures, and why there are none when there
    // are none. The package shipped the numbers without either: a reader could
    // not tell a train-only hold-out from a whole-cloud one, nor a scan with too
    // few ground returns from a refused statistical parameter.
    classificationScope: v.classificationScope,
    unavailableReason: v.unavailableReason,
    // The strata and the refit's caveats describe the surface the hold-out
    // rebuilt from the training returns, whose cells are not the delivered
    // DTM's. Unlabelled, its empty-cell count read as a clash with the
    // package's measured support.
    strataSurface: STRATA_SURFACE,
    perBand: v.perBand,
    perSlopeBand: v.perSlopeBand ?? null,
    perZone: v.perZone ?? null,
    warnings: keep(withoutRefit(v.warnings, refit)),
    trainingSurfaceWarnings: keep(refit),
    independentCheckpoints: false,
    scope: 'Internal hold-out validation only; no independent field checkpoints. Not survey-grade.',
  };
}

/** The Validation.json `unit` value: metres, the source Z unit, or unknown when the report does not say. */
function validationUnit(u: ValidationReport['residualUnit']): 'm' | 'source Z units' | 'unknown' {
  if (u === 'm') return 'm';
  if (u === 'source-z') return 'source Z units';
  return 'unknown';
}

/** Provenance/context stamped alongside the raw generation settings. */
export interface ContourStudioJsonContext {
  /** The registered contour geometry method as `id@version`, or null. */
  readonly contourMethod: string | null;
  /** The Contour Studio purpose that produced the deliverable, or null. */
  readonly purpose: string | null;
  /** The contour interval, in the SOURCE vertical unit (see {@link intervalUnit}). */
  readonly interval: number;
  /** The vertical unit the interval is in — `m` / `ft` / `ftUS` / `units` / `unknown`. */
  readonly intervalUnit: string;
  /**
   * Metres per vertical unit, when the source declares a resolvable vertical
   * unit — used to emit an SI `intervalMetres` alongside the source value. Null
   * when the unit is unknown, so no fake metre value is written.
   */
  readonly verticalUnitToMetres: number | null;
  readonly software: string;
  readonly softwareVersion: string;
  /** ISO timestamp the deliverable was generated. */
  readonly generatedAt: string;
}

/** Schema version of the {@link contourStudioDeliverableJson} payload. */
export const CONTOUR_STUDIO_JSON_SCHEMA = 2;
/** Schema version of the {@link validationDeliverableJson} payload. */
export const VALIDATION_JSON_SCHEMA = 4;

/** How `p95` picks its percentile. Checkpoint results use the nearest rank, which can differ on a small sample. */
export const P95_CONVENTION = 'linear interpolation between ranked absolute residuals (type 7)';

/** What `perBand`, `perSlopeBand`, `perZone` and `trainingSurfaceWarnings` describe. */
export const STRATA_SURFACE =
  'perBand, perSlopeBand, perZone and trainingSurfaceWarnings describe the surface the hold-out refits from the training returns on the delivered grid. They do not describe the delivered DTM.';

/** `warnings` without the refit's own caveats, which sit at its end. */
function withoutRefit(warnings: readonly string[], refit: readonly string[]): string[] {
  const left = [...warnings];
  for (const w of refit) {
    const at = left.lastIndexOf(w);
    if (at >= 0) left.splice(at, 1);
  }
  return left;
}

/**
 * The ContourStudio.json payload: the exact settings that produced this
 * deliverable, so the run can be understood and repeated. Reads the real
 * generation params (never a default) plus the method/purpose/build context.
 */
export function contourStudioDeliverableJson(
  params: AnalyseGenerationParams,
  ctx: ContourStudioJsonContext,
): Record<string, unknown> {
  const interval = finiteOrNull(ctx.interval);
  // SI value ONLY when the vertical unit resolves — an unknown unit ships no
  // metre value rather than a source-unit number in a metre-labelled field.
  const intervalMetres =
    interval !== null && ctx.verticalUnitToMetres != null && Number.isFinite(ctx.verticalUnitToMetres)
      ? interval * ctx.verticalUnitToMetres
      : null;
  return {
    schemaVersion: CONTOUR_STUDIO_JSON_SCHEMA,
    contourMethod: ctx.contourMethod,
    purpose: ctx.purpose,
    interval,
    intervalUnit: ctx.intervalUnit,
    intervalMetres,
    contourStyle: params.contourStyle,
    interpolation: params.interpolation,
    aggregation: params.aggregation,
    generalizeToleranceCells: params.generalizeToleranceCells ?? null,
    ...(params.contourLinesSimplifiedLess ? { contourLinesSimplifiedLess: params.contourLinesSimplifiedLess } : {}),
    smoothing: params.smoothing,
    despike: params.despike,
    software: ctx.software,
    softwareVersion: ctx.softwareVersion,
    generatedAt: ctx.generatedAt,
  };
}
