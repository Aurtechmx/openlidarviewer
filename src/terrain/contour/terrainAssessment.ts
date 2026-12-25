/**
 * terrainAssessment.ts
 *
 * The single, plain-language top-level verdict for an analysed scan — the line
 * a non-specialist should read first, above all the detailed metrics (density,
 * coverage, RMSE, NVA/VVA, readiness, quality score). It answers "can I trust
 * this surface, and what is it good for?" by combining the honest signals that
 * already exist on the result into one status, one folded 0–100 score, and a
 * short list of supporting metrics that each carry their own plain rating.
 *
 * TWO INDEPENDENT AXES (deliberately separated):
 *   - SURFACE QUALITY (`status`) — is the terrain surface internally valid?
 *     Derived from surface metrics only (coverage, interpolation, edge risk,
 *     density, ground visibility, RMSE). It is INDEPENDENT of CRS / vertical
 *     datum: a dense, clean, well-covered scan with an unknown datum can still
 *     read as Good.
 *   - EXPORT READINESS (`exportReadiness`) — is it georeferenced enough to hand
 *     off? = the surface verdict, further gated by a known CRS + vertical datum.
 *     An unknown CRS or datum caps export to Preview (with `exportReason`), even
 *     when surface quality is Good.
 *
 * Four surface statuses, never collapsed:
 *   Good     — surface is internally valid; suitable for terrain workflows.
 *   Preview  — suitable for inspection and measurement; additional validation
 *              recommended before deliverable use.
 *   Limited  — insufficient data quality for reliable terrain products.
 *   Blocked  — the quality gate blocked it, or there is no usable DTM at all.
 *
 * Three export-readiness verdicts (derived by quality/readinessEngine — the
 * single source of the verdict — and copied here verbatim):
 *   Ready    — surface is Good AND CRS + vertical datum are known.
 *   Preview  — surface is below Good, OR the surface is Good but CRS / datum is
 *              unknown (the reason names which).
 *   Blocked  — the surface is Blocked.
 *
 * Honesty contract (non-negotiable):
 *   - We NEVER claim "survey-grade", "certified", "guaranteed", or
 *     "professional accuracy" positively. The voice is fitness-for-use: the
 *     tool measures coverage, interpolation and RMSE and applies a gate — it
 *     does not certify a deliverable. A licensed surveyor, a control network,
 *     datum validation and regulatory acceptance are out of scope.
 *   - Unknown CRS or vertical datum does NOT reduce surface quality, but it
 *     DOES cap EXPORT READINESS to Preview (with a reason) — a georeferenced
 *     hand-off needs a known frame + datum. Nothing claims survey-grade.
 *   - High interpolation, resident-only / sampled coverage, and low ground
 *     visibility / density each cap the surface status below Good and stay
 *     visible in the supporting metrics.
 *   - Where a value is unknown we show "unknown" with rating 'unknown' — we
 *     never fabricate a figure.
 *
 * Pure-data: derived entirely from the existing quality report, quality score,
 * cell metrics, accuracy standards and coverage — so it never disagrees with
 * the detailed numbers shown beneath it.
 */

import type { AnalyseContoursResult } from './analyseContours';
import { sourceStepCap, sourceStepNote } from '../../io/sourceCoordinateStep';
import { groundDensityText } from '../quality/demAccuracyStandards';
import { analysedEveryPointRead, areaWords, isSampledBasis, type AnalysedBasis } from '../export/analysedBasis';

/**
 * What the assessment says of a surface built from the resident nodes of a
 * stream that has not all arrived. Every product drawn from that surface
 * carries the same sentence, the contours in the 3D scene among them.
 */
export const PARTIAL_STREAM_REASON =
  'Preliminary: only the streamed-in part of the scan has been analysed so far. Let the full cloud stream in, then re-run for a final assessment.';
import {
  deriveReadiness,
  joinReasons,
  type SurfaceTier,
  type ReadinessTier,
  type ReadinessGap,
} from '../quality/readinessEngine';

/**
 * Surface-quality tier. The vocabulary lives in the readiness engine (the
 * single source of the verdict grammar); this alias keeps the historical
 * name every consumer imports.
 */
export type TerrainStatus = SurfaceTier;

/** Export-readiness verdict — the surface verdict gated by georeferencing. */
export type ExportReadinessStatus = ReadinessTier;

/** A single supporting metric: a plain label, a formatted value, and a colour-only rating. */
export interface SupportingMetric {
  readonly label: string;
  readonly value: string;
  /** Drives colour only — 'unknown' for genuinely missing values (never fabricated). */
  readonly rating: 'good' | 'fair' | 'poor' | 'unknown';
}

export interface TerrainAssessment {
  /** SURFACE QUALITY — internal validity of the surface (CRS/datum-independent). */
  readonly status: TerrainStatus;
  /**
   * EXPORT READINESS — the surface verdict gated by a known CRS + vertical
   * datum. Ready only when the surface is Good AND both are known; otherwise
   * Preview (with `exportReason`), or Blocked when the surface is Blocked.
   */
  readonly exportReadiness: ExportReadinessStatus;
  /**
   * Why export readiness sits below "Ready" — names the georeferencing gap
   * (e.g. "vertical datum unknown") or the surface limitation. '' when Ready.
   */
  readonly exportReason: string;
  /** What holds export below Ready (CRS, datum, surface), as codes; empty when Ready or Blocked. */
  readonly exportGaps?: readonly ReadinessGap[];
  /** 0..100, folded in from the composite quality score (single source of truth). */
  readonly score: number;
  /**
   * Whether `score` is a real, assessed figure. When false the composite score
   * was absent/non-finite and `score` is a 0 placeholder for the type only —
   * consumers must render it as "unknown", never as "0/100" (no fabrication).
   */
  readonly scoreKnown: boolean;
  /** One-line, plain-language reason. */
  readonly reason: string;
  /** What this surface is suitable for. */
  readonly bestFor: string;
  /** Why the deliverable rows are held back, when the engine's note would not name the cause. */
  readonly deliverableNote?: string;
  /** What to be careful with, or '' when there is nothing to caution. */
  readonly useCaution: string;
  /** What this surface is honestly not suitable for, given its status. */
  readonly notRecommendedFor: string;
  /** Real values behind the verdict, each with a plain label + rating. */
  readonly supportingMetrics: ReadonlyArray<SupportingMetric>;
  /**
   * The ACTUAL causes of a below-Good surface verdict, in the order they are
   * applied: the surface caps that fired (each quoting its figure — the same
   * strings `reason` joins) followed by any supporting metric rated 'poor' that
   * no cap already names (DTM quality, vertical RMSE — the two that feed the
   * Limited rule without a cap of their own). Empty for Good and Blocked.
   * Disclosure only: nothing here changes a status.
   */
  readonly limiters?: ReadonlyArray<string>;
}

/** Status ordering for capping (Good is best). */
const RANK: Record<TerrainStatus, number> = { Good: 3, Preview: 2, Limited: 1, Blocked: 0 };

/** Cap a status so it can never exceed `ceiling`. */
function capStatus(status: TerrainStatus, ceiling: TerrainStatus): TerrainStatus {
  return RANK[status] <= RANK[ceiling] ? status : ceiling;
}

const pctStr = (frac: number): string => `${Math.round(frac * 100)}%`;

/** Interpolation fraction above which terrain products are no longer reliable. */
const HIGH_INTERP_FRACTION = 0.4;
/** Empty-cell fraction above which the grid is too gappy to read as Good. */
const HIGH_EMPTY_FRACTION = 0.4;
/** Edge-risk fraction above which too much surface is a long reach from data. */
const HIGH_EDGE_FRACTION = 0.15;
/** Ground returns / m² below which ground visibility is too thin to trust fully. */
const LOW_DENSITY_PER_M2 = 1.0;
/** Ground-return ratio below which the classifier saw too little bare earth. */
const LOW_GROUND_RATIO = 0.1;

// ── 'Limited' tier thresholds ───────────────────────────────────────────
// 'Limited' is the "weak but not gate-blocked" tier: a surface the gate let
// through (ready / previewOnly) that is nonetheless too deficient for reliable
// terrain products. It only ever LOWERS an already Preview-capped status — it
// can never raise Blocked and an all-green surface can never reach it.
/** Composite score below which the surface is too weak to read above Limited. */
const LIMITED_SCORE_FLOOR = 40;
/** Count of 'poor'-rated supporting metrics at/above which the surface is Limited. */
const LIMITED_POOR_METRIC_COUNT = 2;
/** Interpolation/empty-cell fraction above which the grid is severely deficient. */
const SEVERE_GAP_FRACTION = 0.6;

function describeCoverage(mode: string): { value: string; rating: SupportingMetric['rating'] } {
  if (mode === 'full') return { value: 'full', rating: 'good' };
  if (mode === 'resident-only') return { value: 'resident-only', rating: 'fair' };
  if (mode === 'sampled') return { value: 'sampled', rating: 'fair' };
  return { value: 'unknown', rating: 'unknown' };
}

/**
 * The supporting metrics with "Scan scope" restated for a display sample. The
 * grid reports 'full' whenever it spans the extent, but a load that held only
 * a sample of the file did not read every point; `sampled` is that fact, from
 * the analysed basis ({@link scanScopeOf}), and `sampleLabel` its word. A full
 * read returns `metrics` as is.
 *
 * `densityOnSample` is the fitness verdict's own test for a density stated
 * from a sample. That density is stated, not graded, so its chip takes the
 * neutral rating instead of a colour the verdict does not give it.
 */
export function scopeForSampledBasis(
  metrics: ReadonlyArray<SupportingMetric>,
  sampled: boolean,
  sampleLabel = 'display sample',
  densityOnSample = sampled,
): ReadonlyArray<SupportingMetric> {
  if (!sampled && !densityOnSample) return metrics;
  return metrics.map((m) => {
    if (sampled && m.label === 'Scan scope' && m.value === 'full') return { label: m.label, value: sampleLabel, rating: 'fair' };
    if (densityOnSample && m.label === 'Ground density' && m.rating !== 'unknown') return { ...m, rating: 'unknown' };
    return m;
  });
}

/**
 * The word the "Scan scope" chip takes for a run's analysed basis, or null
 * when the grid's own word stands. A display sample, a drawn area and a full
 * load analysed on a sample say so. A truncated file is not a sample of the
 * file: the chip names it, and a sample unless the run analysed every point
 * read, as the Contour Studio claim line does.
 */
export function scanScopeOf(basis: AnalysedBasis | null | undefined): string | null {
  if (basis?.coverage === 'partial' && !basis.area) return analysedEveryPointRead(basis) ? 'truncated file' : 'truncated file, analysis sample';
  const analysisSample = basis?.coverage === 'full' && isSampledBasis(basis);
  if (basis?.coverage !== 'sampled' && !analysisSample) return null;
  if (basis?.area) return areaWords('drawn area', basis.area.imported !== undefined);
  return analysisSample ? 'full load, analysis sample' : 'display sample';
}

/** Band a metric where a HIGHER value is better into good/fair/poor. NaN → 'poor'. */
export function bandHigh(v: number, goodMin: number, fairMin: number): SupportingMetric['rating'] {
  if (v >= goodMin) return 'good';
  if (v >= fairMin) return 'fair';
  return 'poor';
}

/** Band a metric where a LOWER value is better into good/fair/poor. NaN → 'poor'. */
export function bandLow(v: number, goodMax: number, fairMax: number): SupportingMetric['rating'] {
  if (v <= goodMax) return 'good';
  if (v <= fairMax) return 'fair';
  return 'poor';
}

/**
 * Collapse an analysis result into a single top-level assessment with TWO axes.
 *
 * SURFACE QUALITY (`status`) is derived in two passes: first the gate's surface
 * readiness gives a baseline (ready→Good, previewOnly→Preview, blocked→Blocked),
 * then a set of SURFACE caps from interpolation, coverage mode, edge risk and
 * ground visibility pull it down so no single weakness can read as Good. CRS /
 * vertical datum do NOT enter this axis. A surface with no usable DTM is Blocked.
 *
 * EXPORT READINESS (`exportReadiness`) then takes the surface verdict and gates
 * it on georeferencing: Blocked surface → Blocked; otherwise Ready only when the
 * surface is Good AND CRS + vertical datum are known, else Preview (with a reason
 * naming the gap). Export availability downstream keys off THIS axis.
 */
/** Why a run on SMRF ground sits below Good; the Terrain panel's wording. */
export const GROUND_FROM_SMRF_CAP = "ground for this run came from the SMRF filter, not the producer's class 2, so the surface carries lower confidence than one built from producer ground";
/** The same caveat as one sentence, for the Dataset Story. */
export const GROUND_FROM_SMRF_NOTE = 'G' + GROUND_FROM_SMRF_CAP.slice(1) + '.';
/** Why a coarse source coordinate step limits a run, for the Dataset Story. */
export { sourceStepNote };

export function terrainAssessment(result: AnalyseContoursResult): TerrainAssessment {
  const q = result.quality;
  const qs = result.qualityScore;
  const cm = result.cellMetrics;
  const acc = result.accuracyStandards;
  const tally = result.cellStatusTally;
  const crs = result.dtm.crs;
  const datum = result.dtm.verticalDatum;
  const coverageMode = result.dtm.coverageMode;

  // The composite score is the single source of truth, but it can be genuinely
  // absent. When missing we keep a numeric `score` of 0 for the type, but track
  // its absence so the supporting metric can read "unknown" (never "0/100") and
  // status gating below can ignore it (gating is readiness-driven, not score-
  // driven). Honesty rule: a missing figure is never fabricated as a real one.
  const scoreKnown = qs != null && Number.isFinite(qs.score);
  const score = scoreKnown ? qs.score : 0;

  // ── derived fractions ─────────────────────────────────────────────────
  const coveredCells =
    tally.measured + tally.interpolated + tally.lowConfidence + tally.edgeRisk;
  const interpFrac =
    coveredCells > 0 ? 1 - tally.measured / coveredCells : 1;
  // Gaps inside the surveyed area, over that area: no-data outside the survey
  // (the rest of a strip's bounding grid) is not a gap in the surface.
  const outsideCells = tally.outsideCoverage ?? 0;
  const surveyTotal = tally.total - outsideCells > 0 ? tally.total - outsideCells : 1;
  const emptyFrac = Math.max(0, tally.empty - outsideCells) / surveyTotal;
  const edgeFrac = Number.isFinite(cm?.boundaryMeasuredRatio) ? cm.boundaryMeasuredRatio : 0;
  // Returns per CELL AREA, and the cell size is in source units until a
  // horizontal scale resolves — so this is pts/m² only when one did. It is not
  // just a caption: the threshold below caps the surface at Preview, so an
  // unresolved frame had its readiness decided by a number whose unit nothing
  // established. Two scans identical but for their source unit graded
  // differently. Null means "not a metric density"; every use below reads that.
  const densityInMetres =
    result.horizontalScaleResolved !== false && Number.isFinite(cm?.meanDensity)
      ? cm.meanDensity
      : null;
  const groundRatio = Number.isFinite(q.groundPointRatio) ? q.groundPointRatio : Number.NaN;
  const crsKnown = crs != null;
  const datumKnown = datum != null;
  // Named for the field it comes from, not shortened: `rmseZM` is withheld by
  // `analyseContours` when the frame resolved no vertical scale, so a
  // null-guarded read of it cannot print a source-unit number as metres. The
  // name is what carries that guarantee to the caption below.
  const rmseZM = acc?.rmseZM;
  const rmseKnown = rmseZM != null && Number.isFinite(rmseZM);
  const noUsableDtm = coveredCells === 0;

  // ── baseline status from the gate ─────────────────────────────────────
  let status: TerrainStatus;
  if (q.readiness === 'blocked' || noUsableDtm) status = 'Blocked';
  else if (q.readiness === 'previewOnly') status = 'Preview';
  else status = 'Good';

  // ── SURFACE caps (each weakness pulls the ceiling down; never below gate) ──
  // CRS / vertical datum deliberately do NOT cap surface quality — they belong
  // to export readiness, computed separately below.
  if (interpFrac > HIGH_INTERP_FRACTION) status = capStatus(status, 'Preview');
  if (emptyFrac > HIGH_EMPTY_FRACTION) status = capStatus(status, 'Preview');
  if (edgeFrac > HIGH_EDGE_FRACTION) status = capStatus(status, 'Preview');
  if (coverageMode !== 'full') status = capStatus(status, 'Preview');
  if (densityInMetres != null && densityInMetres < LOW_DENSITY_PER_M2) {
    status = capStatus(status, 'Preview');
  }
  if (Number.isFinite(groundRatio) && groundRatio < LOW_GROUND_RATIO) {
    status = capStatus(status, 'Preview');
  }
  // Ground the run derived with SMRF, not the producer's class 2, carries
  // lower confidence: the same review level the Terrain panel gives it, so the
  // report and the Dataset Story cannot call it Good.
  const groundFromSmrf = result.execution?.ground.source === 'smrf';
  if (groundFromSmrf) status = capStatus(status, 'Preview');
  // Source coordinates held coarser than the budget limit every cell built from them.
  const sourceStep = result.sourceStep;
  const statusWithoutStep = status;
  if (sourceStep) status = capStatus(status, 'Preview');

  // ── supporting metrics (real values, each with a plain rating) ────────
  const cov = describeCoverage(coverageMode);
  const supportingMetrics: SupportingMetric[] = [
    // "Scan scope" — full / resident-only / sampled — is WHICH part of the
    // cloud was analysed, not a coverage percentage. Naming it 'Coverage' put
    // a non-numeric scope chip ("Coverage: resident-only") next to the measured
    // coverage figure ("Coverage 35%") under the same word; "Scan scope" keeps
    // the two distinct.
    { label: 'Scan scope', value: cov.value, rating: cov.rating },
    {
      // On a still-streaming scan the density is of the points loaded so far,
      // not of the file, so it is labelled that way and not graded: a coarse
      // first load must not read as a sparse survey.
      label: 'Ground density',
      value:
        densityInMetres == null || densityInMetres <= 0
          ? 'unknown'
          : coverageMode === 'resident-only'
            ? `${groundDensityText(densityInMetres)} pts/m² in loaded points`
            : `${groundDensityText(densityInMetres)} pts/m²`,
      rating:
        densityInMetres == null || densityInMetres <= 0 || coverageMode === 'resident-only'
          ? 'unknown'
          : bandHigh(densityInMetres, 2, LOW_DENSITY_PER_M2),
    },
    {
      label: 'DTM quality',
      value: scoreKnown ? `${score}/100` : 'unknown',
      rating: !scoreKnown ? 'unknown' : bandHigh(score, 70, 45),
    },
    {
      label: 'Interpolation',
      value: coveredCells > 0 ? pctStr(interpFrac) : 'unknown',
      rating: coveredCells === 0 ? 'unknown' : bandLow(interpFrac, 0.2, HIGH_INTERP_FRACTION),
    },
    {
      label: 'Empty cells',
      value: pctStr(emptyFrac),
      rating: bandLow(emptyFrac, 0.2, HIGH_EMPTY_FRACTION),
    },
    {
      // cellMetrics.boundaryMeasuredRatio: measured cells near the data
      // boundary (least neighbour support). The gate's 'edgeRisk' cell status
      // (interpolated cells far from any measurement) is a different quantity
      // and keeps that name.
      label: 'Boundary share',
      value: pctStr(edgeFrac),
      rating: bandLow(edgeFrac, 0.05, HIGH_EDGE_FRACTION),
    },
    {
      label: 'Vertical RMSE',
      value: rmseKnown ? `${(rmseZM as number).toFixed(2)} m` : 'unknown',
      rating: !rmseKnown ? 'unknown' : bandLow(rmseZM as number, 0.1, 0.25),
    },
    {
      label: 'CRS',
      value: crsKnown ? (crs as string) : result.dtm.localFrameName ? `local frame ${result.dtm.localFrameName}` : 'unknown',
      rating: crsKnown ? 'good' : 'unknown',
    },
    {
      label: 'Vertical datum',
      value: datumKnown ? (datum as string) : 'unknown',
      rating: datumKnown ? 'good' : 'unknown',
    },
  ];

  // ── 'Limited' cap (weak but not blocked) ──────────────────────────────
  // Applied after the Preview caps and computed from the real metrics above,
  // this further lowers an already preview-capped surface to 'Limited' when it
  // is seriously deficient. It only ever LOWERS (capStatus): Blocked stays
  // Blocked, and a surface that is still 'Good' here was all-green so it can
  // never be pulled down. A surface is Limited when ANY of:
  //   - the composite score is known and below LIMITED_SCORE_FLOOR, OR
  //   - LIMITED_POOR_METRIC_COUNT or more supporting metrics are rated 'poor', OR
  //   - interpolation or empty-cell fraction is above SEVERE_GAP_FRACTION.
  const poorMetricCount = supportingMetrics.filter((m) => m.rating === 'poor').length;
  const seriouslyDeficient =
    (scoreKnown && score < LIMITED_SCORE_FLOOR) ||
    poorMetricCount >= LIMITED_POOR_METRIC_COUNT ||
    interpFrac > SEVERE_GAP_FRACTION ||
    emptyFrac > SEVERE_GAP_FRACTION;
  // A 'resident-only' analysis is a PARTIAL stream — only the streamed-in octree
  // nodes were walked, typically a coarse overview far sparser than the full
  // cloud. Its interpolation / edge / density figures reflect how little has
  // loaded, not a final judgment of the scan, so a streaming scan that is
  // actually fine reads as 'Limited' with alarming "100% at the edge" reasons.
  // Don't render that definitive downgrade on incomplete data: hold the verdict
  // at the gate's 'Preview' (preliminary) and let a re-run on the fully-streamed
  // cloud (coverageMode 'full') give the real grade. A genuinely unusable
  // surface is still caught by the gate's Blocked path above, which is not
  // gated here.
  const partialStream = coverageMode === 'resident-only';
  if (seriouslyDeficient && !partialStream) status = capStatus(status, 'Limited');
  // The source coordinate step is the only thing below Good.
  const stepAlone = sourceStep !== undefined && statusWithoutStep === 'Good' && status === 'Preview';

  // ── reason (one plain line) ───────────────────────────────────────────
  const gateReason = q.reasons?.find((r) => r && r.trim().length > 0);
  let reason: string;
  const limiters: string[] = [];
  if (status === 'Blocked') {
    reason = noUsableDtm
      ? 'No usable bare-earth surface: too little measured ground to contour.'
      : (gateReason ?? 'The quality gate blocked this surface for terrain products.');
  } else if (status === 'Good') {
    reason = `${pctStr(1 - interpFrac)} measured ground: the surface passes the quality gate.`;
  } else {
    // Preview / Limited: surface reason only (CRS/datum live on export, below).
    const caps: string[] = [];
    if (coverageMode === 'resident-only') caps.push('only resident streaming nodes were walked');
    else if (coverageMode === 'sampled') caps.push('the surface was built from a sample of the points');
    if (interpFrac > HIGH_INTERP_FRACTION) caps.push(`${pctStr(interpFrac)} of the surface is interpolated`);
    if (emptyFrac > HIGH_EMPTY_FRACTION) caps.push(tally.domain === 'selection' ? `${pctStr(emptyFrac)} of the selected area has no data` : `${pctStr(emptyFrac)} of the surveyed area has no data`);
    // `edgeFrac` is cellMetrics.boundaryMeasuredRatio: the fraction of
    // MEASURED cells that sit within a couple of cells of the data boundary.
    // Those cells HAVE real returns; they are just least supported by
    // neighbours. The gate's tally of interpolated cells far from any
    // measurement (dtmCellStatus 'edgeRisk') is a different quantity and
    // gets its own wording in whyNotReasons; the two sentences used to be
    // identical, so a report could show 79% here and 7% there under one
    // description.
    if (edgeFrac > HIGH_EDGE_FRACTION) caps.push(`${pctStr(edgeFrac)} of measured cells lie within a few cells of the data boundary, where neighbour support is thinnest`);
    if (densityInMetres != null && densityInMetres < LOW_DENSITY_PER_M2) {
      caps.push(coverageMode === 'resident-only' ? 'ground returns are sparse in the loaded points' : 'ground returns are sparse');
    }
    if (groundFromSmrf) caps.push(GROUND_FROM_SMRF_CAP);
    // Every cap above has a matching 'poor' chip; only these two poor chips
    // have no cap of their own, yet count toward the Limited rule.
    // A Preview the gate set with no cap of its own (mean confidence, an
    // unvalidated hold-out) names the gate's cause, so the panel verdict and
    // the Dataset Story lead with the reason the report gives.
    const gateCause = q.readiness === 'previewOnly' && caps.length === 0 ? /^Preview only: (.+?)\.?$/.exec(gateReason ?? '')?.[1] : undefined;
    if (gateCause) limiters.push(gateCause);
    limiters.push(...caps);
    if (sourceStep) limiters.push(sourceStepCap(sourceStep));
    for (const m of supportingMetrics) {
      if (m.rating !== 'poor') continue;
      if (m.label === 'DTM quality') limiters.push(`DTM quality ${m.value} is rated poor`);
      else if (m.label === 'Vertical RMSE') limiters.push(`vertical RMSE ${m.value} is rated poor`);
    }
    if (coverageMode === 'resident-only') {
      // PARTIAL STREAM: lead with the honest "only part has loaded" framing, not
      // the sparse interpolation / edge figures (which are streaming artefacts
      // that firm up as more nodes arrive). The full breakdown still lives in
      // the supporting metrics + the "Why?" details for anyone who wants it.
      reason = PARTIAL_STREAM_REASON;
    } else if (status === 'Limited') {
      // The surface was downgraded BELOW the gate's preview tier, so do NOT
      // reuse the gate's "Preview only: …" wording — it would contradict the
      // Limited headline. State the Limited framing from the strongest caps.
      reason =
        caps.length > 0
          ? `Insufficient quality for reliable terrain products: ${joinReasons(caps)}.`
          : 'Insufficient data quality for reliable terrain products.';
    } else {
      // Preview: the gate's own "Preview only: …" wording matches this tier
      // when the gate set Preview. A ready gate lowered by a cap here names
      // the cap; its only reason is a relief note, which caps nothing.
      reason = stepAlone ? '' : (q.readiness === 'previewOnly' ? gateReason : undefined) ?? (caps.length > 0 ? capitalise(joinReasons(caps)) + '.' : 'Usable for inspection and measurement, not yet for terrain-product export.');
    }
    // A sentence of its own: the step caps at Preview, so it is not why a surface is Limited.
    if (sourceStep) reason = `${reason} ${sourceStepNote(sourceStep)}`.trimStart();
  }

  // ── EXPORT READINESS (surface verdict gated by georeferencing) ────────
  // Derived by THE readiness engine — the single source of the verdict — and
  // copied onto the assessment verbatim. The tier/reason rules (Blocked
  // surface ⇒ Blocked; Ready only when Good + CRS + datum; otherwise Preview
  // with a reason naming the gap) live in deriveReadiness, nowhere else.
  const verdict = deriveReadiness({
    surfaceTier: status,
    surfaceReason: reason,
    crsKnown,
    localFrameName: result.dtm.localFrameName,
    datumKnown,
  });
  const exportReadiness: ExportReadinessStatus = verdict.tier;
  const exportReason: string = verdict.reason;

  // ── bestFor / useCaution / notRecommendedFor (surface inspection verdict) ──
  // bestFor speaks to what the SURFACE supports. For a Good surface we only
  // advertise georeferenced DEM export when export readiness actually allows it
  // (known CRS + datum); otherwise we point at measurement/inspection and the
  // export recommendation is carried separately by exportReason. A run that
  // drew no contour lines names only the DEM, as its Products rows do.
  let bestFor: string;
  if (status === 'Good') {
    const noLines = q.noContourReason != null || result.model?.features?.length === 0;
    bestFor =
      exportReadiness !== 'Ready'
        ? 'measurement, inspection and terrain analysis'
        : noLines
          ? 'DEM export, measurement and inspection'
          : 'terrain products, DEM export, measurement and inspection';
  } else if (status === 'Preview') {
    // Coarse source coordinates withhold horizontal distances, so measurement is not named.
    bestFor = sourceStep ? 'profile review and terrain inspection' : 'profile review, measurement and terrain inspection';
  } else if (status === 'Limited') {
    bestFor = 'visual inspection only';
  } else {
    bestFor = 'reviewing the point cloud; this scan has no usable terrain surface';
  }

  let useCaution: string;
  if (status === 'Good') {
    useCaution = '';
  } else if (status === 'Preview') {
    useCaution = 'terrain products are preliminary: validate independently before relying on them';
  } else if (status === 'Limited') {
    useCaution = 'the surface is too incomplete for reliable terrain products';
  } else {
    useCaution = 'do not build terrain products from this scan';
  }

  let notRecommendedFor: string;
  if (status === 'Good') {
    notRecommendedFor = 'uses that legally require certified survey data';
  } else if (status === 'Preview') {
    notRecommendedFor = 'outputs requiring independent validation';
  } else {
    notRecommendedFor = 'terrain products, DEM export, contour generation';
  }

  return {
    status,
    exportReadiness,
    exportReason,
    exportGaps: sourceStep ? [...verdict.gaps.filter((g) => !(stepAlone && g === 'surface')), 'step'] : verdict.gaps,
    score,
    scoreKnown,
    reason,
    bestFor,
    useCaution,
    notRecommendedFor,
    supportingMetrics,
    limiters,
  };
}

function capitalise(s: string): string {
  return s.length > 0 ? s[0].toUpperCase() + s.slice(1) : s;
}
