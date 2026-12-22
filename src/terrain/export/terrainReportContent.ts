/**
 * terrainReportContent.ts
 *
 * The PURE content model behind the one-click "Terrain Intelligence Report" — the
 * client-facing deliverable that ASSEMBLES everything the app already computed
 * into one report. NO new analysis: every string is sourced from an existing
 * module so the report can never disagree with the on-screen Analyse panel.
 *
 * Source-of-truth map (each section is fed by an existing module):
 *   - Executive Summary     ← {@link terrainAssessment} (the verdict + reason
 *                             joined into the one sentence the panel leads with,
 *                             plus export readiness and "best for").
 *   - Dataset Statistics    ← the DtmGrid + {@link buildExportProvenance}, plus
 *                             (when the caller supplies it) the Inspector's
 *                             {@link DatasetIntelligence} bucket labels — the
 *                             SAME strings the Dataset Intelligence card shows.
 *   - Terrain Assessment    ← {@link terrainAssessment} (Surface Quality verdict
 *                             + 0–100 score + reason; Export Readiness + reason).
 *   - Coverage Analysis     ← the DTM quality gate ratios + mean confidence.
 *   - Quality Metrics       ← {@link demAccuracyStandards} (RMSEz / NVA / VVA /
 *                             USGS 3DEP Quality Level), honestly null-able.
 *   - Warnings              ← `result.warnings` + {@link explainLimitations}
 *                             causes (deduped, each carrying its figure).
 *   - Recommended Workflows ← {@link recommendedWorkflows} (✓ / ⚠ / ✕).
 *   - Terrain Products      ← {@link terrainProducts} — the SAME view the
 *                             Analyse panel's products list renders, so the PDF
 *                             and the panel can never grade a product apart.
 *   - How to improve        ← {@link explainLimitations} fixes (only when the
 *                             surface is not fully-good).
 *   - Definitions           ← {@link METRIC_TOOLTIPS} — the panel's own metric
 *                             tooltips, imported so the two never drift.
 *   - Footer                ← {@link provenanceLines} + the not-survey-grade note.
 *
 * Honesty contract (non-negotiable, mirrors the rest of the terrain stack):
 *   - We NEVER claim survey-grade. The only allowed mention is the standing,
 *     negated {@link NOT_SURVEY_GRADE_NOTE} in the footer.
 *   - Null / unknown values render as an em-dash or the literal "unknown" —
 *     never a fabricated zero or a guessed CRS / datum / accuracy.
 *
 * Pure data: NO pdf-lib, NO DOM, NO I/O. Deterministic given a fixed
 * `generatedAt`. The PDF renderer ({@link buildTerrainReportPdf}) consumes this
 * so the two can never drift.
 */

import { assessmentOnBasis, densityRefNoteFor, readinessOnBasis } from './analysedBasis';
import { blockedCiClause } from '../validate/holdoutCiText';
import { BLOCKED_CV_PARAMS, type AnalyseContoursResult } from '../contour/analyseContours';
import { terrainAssessment } from '../contour/terrainAssessment';
import { groundDensityText } from '../quality/demAccuracyStandards';
import { readinessLine } from '../quality/readinessEngine';
import { recommendedWorkflows, type WorkflowItem } from '../contour/recommendedWorkflow';
import { terrainProducts } from '../contour/terrainProducts';
import { explainLimitations } from '../contour/whyNotReasons';
import type { GroundEvidence } from '../groundEvidence';
import type { DatasetIntelligence } from '../datasetIntelligence';
import { METRIC_TOOLTIPS, blockedTreatmentContrast } from '../contour/contourCopy';
import { horizontalUnitLabel } from '../../units/units';
import { EVIDENCE_REGISTRY } from '../../validation/claimRegistry.generated';
import { evidenceLabel, type EvidenceLevel } from '../../validation/evidenceLevel';
import { dtmCellsEvidenceText, liveDtmGridRule } from '../../validation/scopedEvidence';
import { interpretationLevelText } from '../../science/sourceInterpretation';
import {
  buildExportProvenance,
  provenanceLines,
  NOT_SURVEY_GRADE_NOTE,
  SOFTWARE_NAME,
  type ExportProvenance,
  type ExportProvenanceOptions,
  NO_RESOLVED_VERTICAL_SCALE,
  contourArtifactClaims,
  horizontalCrsText,
  verticalDatumText,
  notPlacedProvenance,
} from './exportProvenance';
import { groundWarningFor } from '../ground/terrainExecution';

const DASH = '—';

/** One label/value line in a report section. */
export interface TerrainReportRow {
  readonly label: string;
  readonly value: string;
  /** The English label of a translated row, which decides whether its value may be capped. */
  readonly capLabel?: string;
}

/** A titled block of label/value rows. */
export interface TerrainReportSection {
  readonly title: string;
  readonly rows: ReadonlyArray<TerrainReportRow>;
}

/** A graded workflow line (✓ / ⚠ / ✕) with an optional honest note. */
export interface TerrainReportWorkflow {
  readonly label: string;
  /** ✓ for good, ⚠ for caution, ✕ for blocked. */
  readonly mark: '✓' | '⚠' | '✕';
  readonly note?: string;
}

/** A take-away product the client can see the export status of at a glance. */
export interface TerrainReportProduct {
  readonly label: string;
  /** 'Available' (Ready) / 'Preview' (preview-only) / 'Blocked' (gate stopped). */
  readonly availability: 'Available' | 'Preview' | 'Blocked';
  /** Short, honest qualifier for Preview / Blocked products (absent for Available). */
  readonly note?: string;
  /**
   * Evidence level of the product's registered claim, e.g.
   * "E4 — Cross-implementation validated (baseline)". The DTM claim carries the
   * export resolver's effective level; every other claim prints its registry
   * baseline. Products without a single registered claim say so.
   */
  readonly evidence: string;
}

/**
 * Options for {@link buildTerrainReportContent}. Extends the provenance options
 * (the same bundle every other export passes) with the OPTIONAL Dataset
 * Intelligence summary — the pure bucket view the Inspector card renders. When
 * absent / null the intelligence rows are simply omitted (honest: the report
 * never re-derives buckets the card did not show).
 */
export interface TerrainReportContentOptions extends ExportProvenanceOptions {
  readonly intelligence?: DatasetIntelligence | null;
  /**
   * Resolved horizontal linear unit of the source CRS. The DTM grid's cell size
   * and the Footprint (extent) it derives are carried in the source HORIZONTAL
   * unit, so a foot CRS's footprint reads 'ft'. Omitted / metre / unknown keeps
   * the standing metre default (back-compat with metre-CRS reports).
   */
  readonly linearUnit?: 'metre' | 'foot' | 'us-survey-foot' | 'unknown' | null;
  /** True when the horizontal CRS is geographic — the footprint reads 'degrees'. */
  readonly isGeographic?: boolean | null;
  /**
   * True when the scan read has no world origin (the local frame): the report
   * then names the CRS as the source, not placed, as the contour files do.
   */
  readonly notPlaced?: boolean;
}

/** The complete, pure content model the PDF renderer lays out. */
export interface TerrainReportContent {
  readonly title: string;
  readonly subtitle: string;
  /** Label/value sections, in print order. */
  readonly sections: ReadonlyArray<TerrainReportSection>;
  /** The recommended-workflow checklist (✓ / ⚠ / ✕), assembled from the verdicts. */
  readonly workflows: ReadonlyArray<TerrainReportWorkflow>;
  /** What the client can take away — DEM / Contours / Map sheet, each graded. */
  readonly products: ReadonlyArray<TerrainReportProduct>;
  /** Deduped warnings (run warnings + why-not causes, each with its figure). */
  readonly warnings: ReadonlyArray<string>;
  /** How-to-improve fixes — empty when the surface is fully-good. */
  readonly howToImprove: ReadonlyArray<string>;
  /** The unified provenance (header / footer fields). */
  readonly provenance: ExportProvenance;
  /** Provenance lines for the footer (single-sourced from `provenance`). */
  readonly provenanceLines: ReadonlyArray<string>;
  /** The standing not-survey-grade note ({@link NOT_SURVEY_GRADE_NOTE}). */
  readonly notSurveyGrade: string;
  /** The panel's metric tooltips ({@link METRIC_TOOLTIPS}), printed as Definitions. */
  readonly definitions: ReadonlyArray<string>;
}

/**
 * Product label → registered claim id. Only products whose deliverable maps
 * to ONE registry claim are listed; the rest print "no single registered
 * claim" rather than a level picked from several. Contours and Map sheet
 * follow the contour style ({@link contourArtifactClaims}).
 */
const PRODUCT_CLAIM: Readonly<Record<string, string>> = {
  Profiles: 'MEAS-PROFILE',
  'DTM/DEM export': 'DTM',
};
const CONTOUR_PRODUCTS = new Set(['Contours', 'Map sheet']);

/**
 * The DTM row when no study covers the DTM as a whole: what its measured and
 * filled cells resolve to, for the grid this run used.
 */
export function dtmNotCovered(result: Pick<AnalyseContoursResult, 'dtm'>): string {
  return dtmCellsEvidenceText(liveDtmGridRule(result.dtm));
}

/** "E4 — Cross-implementation validated" from the registry level id. */
function fmtLevel(level: EvidenceLevel): string {
  return `${level.slice(0, 2)}: ${evidenceLabel(level)}`;
}

/**
 * The evidence line for one product. The DTM claim reuses the SAME resolution
 * the provenance was stamped from (scoped overlay included); with no study in
 * scope it does not inherit the registry baseline. Any other claim prints its
 * registry baseline and says so — the report path carries no artifact context
 * to resolve them against.
 */
function productEvidence(label: string, provenance: ExportProvenance, result: AnalyseContoursResult): string {
  const claimId = CONTOUR_PRODUCTS.has(label) ? contourArtifactClaims(result)[0] : PRODUCT_CLAIM[label];
  if (claimId == null) return 'no single registered claim';
  const res = provenance.evidenceResolution;
  if (res && res.claimId === claimId && res.effectiveEvidence != null) {
    if (res.matchedStudy != null) return `${fmtLevel(res.effectiveEvidence)} (in-scope study ${res.matchedStudy})`;
    if (claimId === 'DTM') return dtmNotCovered(result);
    return `${fmtLevel(res.effectiveEvidence)} (baseline)`;
  }
  if (claimId === 'DTM') return dtmNotCovered(result);
  const entry = EVIDENCE_REGISTRY[claimId];
  return entry ? `${fmtLevel(entry.current)} (baseline)` : 'unregistered (E0)';
}

/**
 * The spatially-blocked hold-out parameters analyseContours runs with —
 * echoed as text so the disclosure line names the real procedure. Mirrors
 * BLOCKED_CELL_CAP / BLOCKED_POINT_CAP / blockSize / folds / the 32-point
 * floor in analyseContours.ts; a change there must be mirrored here.
 */
const BLOCKED_CV_TEXT =
  `${BLOCKED_CV_PARAMS.blockCells}-cell blocks, ${BLOCKED_CV_PARAMS.folds} folds, `
  + `ground set strided to <= ${BLOCKED_CV_PARAMS.pointCap.toLocaleString('en-US')} points, `
  + `skipped on grids over ${BLOCKED_CV_PARAMS.cellCap.toLocaleString('en-US')} cells`;

/**
 * Format a metre value at 2 dp, or an em-dash when absent (never fabricated).
 *
 * The ' m' suffix is unconditional here and that is now SOUND, where it used to
 * be a documented gap. Every value this formats — `rmseZM`, `nvaM`, `vvaM`, and
 * nothing else — is withheld as null by `analyseContours` unless the frame
 * resolved a vertical scale, so an unresolved frame reaches this function with
 * null and prints the dash. Keep that true: a caller that routes some other
 * residual-derived figure through here reopens the gap.
 */
function fmtM(v: number | null | undefined): string {
  return v != null && Number.isFinite(v) ? `${v.toFixed(2)} m` : DASH;
}

/** Format an integer with thousands grouping, or an em-dash when absent. */
function fmtInt(v: number | null | undefined): string {
  return v != null && Number.isFinite(v) ? Math.round(v).toLocaleString('en-US') : DASH;
}

/** Format a 0..1 fraction as a whole percent, or an em-dash when absent. */
function fmtPct(frac: number | null | undefined): string {
  return frac != null && Number.isFinite(frac) ? `${Math.round(frac * 100)}%` : DASH;
}

/** Format the YYYY-MM-DD HH:MM UTC slice of an ISO timestamp. */
function fmtGenerated(iso: string): string {
  return `${iso.slice(0, 16).replace('T', ' ')} UTC`;
}

/** Map a workflow grade to its glyph mark. */
function markFor(status: WorkflowItem['status']): TerrainReportWorkflow['mark'] {
  if (status === 'good') return '✓';
  if (status === 'caution') return '⚠';
  return '✕';
}

/**
 * Assemble the Terrain Intelligence Report content from an analysis result. This
 * is a PURE PROJECTION of the existing modules — it computes nothing new. Missing
 * values are reported honestly (em-dash / "unknown"); the footer always carries
 * the not-survey-grade note. Deterministic given a fixed `generatedAt`.
 */
/** The counts behind a run-measured ground visibility. */
function groundEvidenceRows(e: GroundEvidence | undefined): TerrainReportRow[] {
  if (!e) return [];
  const of = (a: number, b: number): string => `${fmtInt(a)} of ${fmtInt(b)}`;
  const size = e.cellMetres === null ? `${Number(e.cellSize.toPrecision(3))} units` : `${Number(e.cellMetres.toPrecision(3))} m`;
  return [
    { label: 'Class 2 returns (of returns read)', value: e.class2Returns === null ? DASH : of(e.class2Returns, e.returns) },
    ...(e.unclassifiedReturns === null ? [] : [{ label: 'Unclassified returns (of returns read)', value: of(e.unclassifiedReturns, e.returns) }]),
    { label: 'Cells with ground returns (of occupied cells)', value: `${of(e.groundCells, e.occupiedCells)}, cells of ${size}` },
  ];
}

export function buildTerrainReportContent(
  result: AnalyseContoursResult,
  opts: TerrainReportContentOptions = NO_RESOLVED_VERTICAL_SCALE,
): TerrainReportContent {
  // The unified provenance — the SAME object every other export stamps — gives
  // the header / footer fields (software, version, date, CRS, datum, coverage,
  // verdicts, accuracy) and guarantees they match the GeoJSON / DXF / map sheet.
  const built = buildExportProvenance(result, opts);
  const provenance = opts.notPlaced ? notPlacedProvenance(built) : built;
  // The top-level verdict the panel renders — Surface Quality + score + reason,
  // and Export Readiness + reason. Single source of truth for the assessment.
  const assessment = assessmentOnBasis(terrainAssessment(result), opts.analysedBasis, result.dtm?.coverageMode);
  const limitations = explainLimitations(result, { localFrameName: result.dtm?.localFrameName });
  const workflowItems = recommendedWorkflows(assessment, result.quality, {
    linesDrawn: result.model.features.length > 0,
  });

  const dtm = result.dtm;
  const q = result.quality;
  const hasAcc = provenance.accuracy != null;

  // ── Executive Summary ───────────────────────────────────────────────────
  // The one-glance verdict a client reads first. Every fragment is an
  // assessment-minted string — status, reason, readiness, bestFor — joined
  // with the same " — " separator the provenance lines already use, so the
  // sentence can never carry prose the panel did not show.
  const executiveSummary: TerrainReportSection = {
    title: 'Executive Summary',
    rows: [
      { label: 'Verdict', value: verdictLine(assessment.status, assessment.reason) },
      {
        label: 'Export readiness',
        // The readiness engine's own "Tier — reason" formatting — identical
        // to the Export readiness provenance line stamped on every artifact.
        value: ((r) => readinessLine(r.tier, r.reason))(readinessOnBasis(assessment.exportReadiness, assessment.exportReason, provenance.analysedBasis, provenance.gridExtent)),
      },
      { label: 'Best for', value: assessment.bestFor },
    ],
  };

  // ── Dataset Statistics ──────────────────────────────────────────────────
  // Grid extent = cols/rows × cell size (up to one cell of padding per axis,
  // so not the point footprint). Honest when the grid is absent. "Non-ground
  // classes excluded" is whether the run dropped classified non-ground returns
  // (excludedByClassification > 0); the ground SOURCE is a separate fact,
  // read from the run's execution record. On a result without one:
  // despike is off only on the trusted class-2 path (analyseContours:
  // despikeApplied = !trust.trust), so generationParams.despike === false is
  // the result's own record that ASPRS class 2 built the DTM.
  const cols = Number.isFinite(dtm?.cols) ? dtm.cols : null;
  const rows = Number.isFinite(dtm?.rows) ? dtm.rows : null;
  const cell = Number.isFinite(dtm?.cellSizeM) && dtm.cellSizeM > 0 ? dtm.cellSizeM : null;
  // The cell size (and thus cols·cell × rows·cell) is in the source HORIZONTAL
  // unit, not necessarily metres — label it from the CRS so a foot / geographic
  // frame's footprint reads 'ft' / 'degrees' instead of a false 'm'.
  const footprintUnit = horizontalUnitLabel({
    isGeographic: opts.isGeographic,
    linearUnit: opts.linearUnit,
  });
  // Whole-unit rounding suits m / ft / source units, but a geographic grid is a
  // fraction of a degree (200 cells of 1e-5° is 0.002°) and rounds to "0 × 0".
  // Degrees are printed to three significant figures instead.
  const fmtExtent = (v: number): string =>
    footprintUnit === 'degrees' ? String(Number(v.toPrecision(3))) : Math.round(v).toLocaleString('en-US');
  const gridExtent =
    cols != null && rows != null && cell != null
      ? `${fmtExtent(cols * cell)} × ${fmtExtent(rows * cell)} ${footprintUnit}`
      : DASH;
  const density = provenance.pointDensityPerM2;
  const classesExcluded =
    (result.excludedByClassification ?? 0) > 0 ? 'Yes' : 'No';
  const executedGround = result.execution?.ground.source;
  const groundTrusted = executedGround ? executedGround === 'class-2' : result.generationParams?.despike === false;
  // Class 2 built the surface, but the run cannot vouch that it is the
  // producer's as delivered (edited, derived, or from a stream or area read).
  const class2Unconfirmed = groundTrusted && opts.groundIsDerived === true;
  const groundSource = executedGround === 'none'
    ? 'None (no ground candidates)'
    : class2Unconfirmed
    ? 'ASPRS class 2 (not confirmed as the producer\'s)'
    : groundTrusted
    ? 'ASPRS class 2 (trusted)'
    : 'SMRF filter (classification not trusted)';

  // Dataset Intelligence bucket rows — present ONLY when the caller passed the
  // card's summary through. The labels are the card's own strings, so the PDF
  // and the Inspector can never disagree on a bucket. A row whose bucket is
  // 'unknown' is OMITTED: the card renders "—" for it, and a dash in a report
  // reads as a pending measurement rather than an absent signal.
  const intel = opts.intelligence ?? null;
  const densityLabel =
    intel?.density.basis === 'volumetric'
      ? 'Volumetric point density (all returns, bounding box)'
      : 'Areal point density (all returns, header footprint)';
  const intelligenceRows: TerrainReportRow[] = intel
    ? [
        ...(intel.density.bucket !== 'unknown'
          ? [{ label: densityLabel, value: intel.density.label }]
          : []),
        ...(intel.complexity.bucket !== 'unknown'
          ? [{ label: 'Terrain complexity', value: intel.complexity.label }]
          : []),
        ...(intel.groundVisibility.bucket !== 'unknown'
          ? [{
            label: 'Ground visibility',
            value: intel.groundVisibility.label,
          },
          ...groundEvidenceRows(intel.groundVisibility.evidence)]
          : []),
        ...(intel.confidence.band !== 'unknown'
          ? [{ label: 'Metric stability', value: intel.confidence.label }]
          : []),
      ]
    : [];

  const datasetStatistics: TerrainReportSection = {
    title: 'Dataset Statistics',
    rows: [
      { label: 'Scan', value: provenance.source ?? 'Untitled scan' },
      // These count the GROUND returns the bare-earth DTM was built from (from
      // the analysis sample), not the file's total points — labelled plainly so
      // the client never reads them as the scan's point count. The scan's
      // file-scale density is the 'Ground density' row below.
      { label: 'Ground points', value: fmtInt(dtm?.sourcePointCount) },
      { label: 'Used in DTM', value: fmtInt(dtm?.analyzedPointCount) },
      { label: 'Grid extent', value: gridExtent },
      {
        label: 'Ground density (measured and interpolated cells, stride-scaled)',
        value: density != null ? `${groundDensityText(density)} pts/m²` : DASH,
      },
      ...intelligenceRows,
      {
        // This is the GRID's extent, not the read: a strided read still builds
        // a full grid, and the row below says which points were read. The bare
        // "Coverage mode / full" label read as a claim about the file and sat
        // directly above a basis line that said otherwise. Reads gridExtent,
        // the live field; `coverageMode` is its deprecated alias.
        label: 'Grid extent walked',
        value: provenance.gridExtent,
      },
      { label: 'Analysed basis', value: provenance.analysedBasisLine },
      { label: 'Interpretation level', value: interpretationLevelText(provenance.sourceInterpretation.interpretationLevel) },
      { label: 'Data basis', value: provenance.sourceInterpretation.dataBasis },
      { label: 'Horizontal CRS', value: horizontalCrsText(provenance) },
      { label: 'Vertical datum', value: verticalDatumText(provenance) },
      { label: 'Non-ground classes excluded', value: classesExcluded },
      { label: 'Ground source', value: groundSource },
      { label: 'Generated', value: fmtGenerated(provenance.generated) },
      {
        label: 'Software',
        value: `${SOFTWARE_NAME} ${provenance.softwareVersion}`,
      },
    ],
  };

  // ── Terrain Assessment ──────────────────────────────────────────────────
  // Derived complexity rows (v0.5.4) source the SAME pre-formatted strings
  // the provenance stamps and the Analyse panel renders (metric, window in
  // cells AND ground metres, Z units). The 0–100 figure is window
  // completeness (valid fraction × mean window support; interpolated cells
  // count as valid — complexityEnvelope.ts), not a confidence in the metric.
  // A run that measured nothing renders an honest em-dash, never a
  // fabricated band. The Export note row exists only when the engine gave a
  // reason; a Ready run prints no stand-in sentence.
  const cx = provenance.complexity;
  const assessmentSection: TerrainReportSection = {
    title: 'Terrain Assessment',
    rows: [
      { label: 'Surface quality', value: assessment.status },
      {
        label: 'Quality score',
        value: assessment.scoreKnown ? `${assessment.score}/100` : 'unknown',
      },
      { label: 'Reason', value: assessment.reason },
      { label: 'Export readiness', value: readinessOnBasis(assessment.exportReadiness, assessment.exportReason, provenance.analysedBasis, provenance.gridExtent).tier },
      ...(assessment.exportReason
        ? [{ label: 'Export note', value: assessment.exportReason }]
        : []),
      { label: 'Ruggedness (VRM)', value: cx ? cx.vrmText : DASH },
      { label: 'Landform (TPI)', value: cx ? cx.tpiText : DASH },
      {
        label: 'Complexity window completeness',
        value: cx ? `${cx.confidence}/100` : DASH,
      },
    ],
  };

  // ── Coverage Analysis ───────────────────────────────────────────────────
  // The gate's measured/interpolated/empty/edge ratios + mean confidence and
  // ground share — the same figures the panel's coverage block shows. Coverage
  // mode is printed once, under Dataset Statistics.
  const coverageSection: TerrainReportSection = {
    title: 'Coverage Analysis',
    rows: [
      // These three are shares of the WHOLE grid and sum to 100%. The verdict
      // and the gate reasons quote interpolatedOfSurfaceRatio instead, which
      // excludes empty cells, so both bases appear here and each says which one
      // it is. dtmQualityGate documents that the two are not interchangeable,
      // and a reader comparing an unlabelled 37% against an unlabelled 43%
      // cannot tell that they are different questions.
      // On a drawn area the gate's shares are of the cells its polygon reaches.
      ...(q?.emptySelectionRatio == null
        ? [
            { label: 'Measured grid cells (of grid)', value: fmtPct(q?.measuredCellRatio) },
            { label: 'Interpolated grid cells (of grid)', value: fmtPct(q?.interpolatedCellRatio) },
            { label: 'Empty grid cells (of grid)', value: fmtPct(q?.emptyCellRatio) },
          ]
        : [
            { label: 'Measured grid cells (of selected area)', value: fmtPct(q.measuredCellRatio) },
            { label: 'Interpolated grid cells (of selected area)', value: fmtPct(q.interpolatedCellRatio) },
            { label: 'Empty grid cells (of selected area)', value: fmtPct(q.emptyCellRatio) },
            { label: 'Empty grid cells (of survey inferred from the data)', value: fmtPct(q.emptySurveyRatio) },
          ]),
      {
        label: 'Interpolated grid cells (of covered surface)',
        value: fmtPct(q?.interpolatedOfSurfaceRatio),
      },
      { label: 'Edge risk (interpolated far from any measurement)', value: fmtPct(q?.edgeRiskRatio) },
      {
        // The verdict sentence quotes this share when it is high, so the sheet
        // prints it too. Without the row a reader met an unexplained 88% in the
        // verdict beside a 7% "Edge risk" and had no way to see that the two
        // count different cells: measured cells near the boundary here,
        // interpolated cells far from any measurement above.
        label: 'Measured cells near the data boundary',
        value: fmtPct(result.cellMetrics?.boundaryMeasuredRatio),
      },
      {
        // Not the same quantity as the "Ground visibility" bucket in Dataset
        // Statistics, which is a categorical read. groundPointRatio is
        // gf.groundPointCount / gf.sourcePointCount (analyseContours): on the
        // SMRF path the numerator is SMRF-labelled ground of the analysed
        // stride sample and the denominator is that sample AFTER
        // excludeNonGroundClasses dropped classes 3-7/18 — not all returns,
        // not the ground class. On the trusted class-2 path both counts are
        // the class-2 set, so the ratio is a meaningless 100%; say what
        // happened instead of printing it.
        label: 'Ground share of analysed candidates (after class exclusion)',
        value: class2Unconfirmed ? 'class 2 used as ground' : groundTrusted ? 'class 2 trusted' : fmtPct(q?.groundPointRatio),
      },
      // No pooled confidence row. `meanCellConfidence` averages calibrated
      // measured-cell probabilities with uncalibrated interpolated-cell
      // support, so it moves with the measured-to-interpolated mix as much as
      // with surface quality and cannot be read back as a statement about
      // either. The register prohibits a "single undifferentiated confidence"
      // for that reason. Both halves are already reported: the measured-cell
      // figure below as a share of hold-out residuals within 1 x RMSEz, and
      // the mix in the four coverage rows above. The quality gate still keys
      // on the pooled value; that is an internal threshold, not a published
      // statistic.
    ],
  };

  // ── Quality Metrics ─────────────────────────────────────────────────────
  // ASPRS / USGS 3DEP vocabulary, honestly null-able: when the run measured no
  // RMSEz the whole block reads em-dash / unknown rather than a fabricated zero.
  // ONE source. The fallback read the raw result when the provenance carried no
  // accuracy block, which is a second path to a figure the provenance had just
  // withheld — the shape of every unit leak on this page. The floors are empty
  // on a frame with no horizontal scale (demAccuracyStandards decides that
  // once), so the dash here means the same thing the provenance means.
  const qlValue =
    hasAcc && provenance.accuracy && provenance.accuracy.usgsDensityReferenceFloor !== 'none'
      ? provenance.accuracy.usgsDensityReferenceFloor
      : (hasAcc ? densityRefNoteFor(provenance.accuracy) : null) ?? DASH;
  // Phase 4 honesty figures, single-sourced from the same result the panel
  // shows. ASCII only (the PDF renderer strips non-Latin1), so "<=" not "≤".
  const pctOf = (x: number): string => `${Math.round(x * 100)}%`;
  // Vertical suffix for the residual-derived figures below. `holdoutRmse`
  // scales residuals by verticalUnitToMetres and falls back to an inert 1, so on
  // a frame that resolved no vertical scale they stay in the source Z unit. The
  // ASPRS rows above are already withheld there (rmseZM/nvaM/vvaM come back
  // null), but the blocked RMSE and the reliability tolerance are read straight
  // off the result and were formatted with a fixed " m". ASCII only, as above.
  // BOTH frames, for the reason the ASPRS rows below read the provenance: the
  // analysis states the scale it fitted under, the provenance states the one
  // this document is stamped with, and a report whose RMSEz row reads '—' while
  // its blocked RMSE two rows down reads ' m' describes two frames at once.
  const zInMetres = result.verticalScaleResolved && provenance.verticalUnitLabel !== 'unknown';
  const fmtZ = (v: number | null | undefined): string =>
    v != null && Number.isFinite(v)
      ? `${v.toFixed(2)}${zInMetres ? ' m' : ' source Z units'}`
      : DASH;
  const relM = result.reliabilitySplit?.measured;
  // The reliability tolerance IS the hold-out RMSEz (analyseContours:
  // reliabilityTolerance = validation.rmse), so the row is the share of
  // measured-cell residuals within 1 × RMSEz — ~68-76% for any Gaussian —
  // and is labelled as that, never as an independent tolerance.
  const hasRel = relM != null && relM.n >= 5 && Number.isFinite(relM.reliability);
  const reliabilityLabel = hasRel
    ? `Within 1 × hold-out RMSEz (${fmtZ(relM.tolerance)})`
    : 'Within 1 × hold-out RMSEz';
  const reliabilityValue = hasRel
    ? `${pctOf(relM.reliability)} of measured-cell hold-out residuals (diagnostic interval ${pctOf(relM.ciLow)}-${pctOf(relM.ciHigh)}, which held the true share in 350 of 600 held-out synthetic trials; it allows for spatial correlation within the scan but not for scan-wide variation in residual scale)`
    : DASH;
  const blk = result.blockedAccuracy;
  const hasBlk = blk != null && blk.n > 0 && Number.isFinite(blk.rmse);
  const blockedValue = hasBlk
    ? `${fmtZ(blk.rmse)} (${blockedCiClause(blk, fmtZ)})`
    : DASH;
  // One line that says what each RMSE tests, so the two figures are never
  // read as competing estimates of the same thing. Parameters are the ones
  // analyseContours runs with (BLOCKED_CV_TEXT).
  // The SAME two scopes the panel hint reads, so the PDF and the screen cannot
  // describe one comparison two ways.
  // Both scopes or neither. Defaulting a missing one would state a treatment
  // contrast nothing established, which is the failure this whole line exists
  // to avoid; an absent scope simply drops the sentence.
  const randomScope = result.validation?.classificationScope;
  const blockedScope = blk?.classificationScope;
  const treatmentContrast =
    randomScope != null && blockedScope != null
      ? `${blockedTreatmentContrast(randomScope, blockedScope)} `
      : '';
  const rmseText = hasAcc ? fmtM(provenance.accuracy?.rmseZM) : null;
  const holdoutRmse = result.validation?.rmse;
  const holdoutRmseText = holdoutRmse != null && Number.isFinite(holdoutRmse)
    ? `${fmtZ(holdoutRmse)} (hold-out, not an NVA-grade accuracy)`
    : DASH;
  const accuracyBases =
    rmseText != null && rmseText !== DASH
      ? `Random hold-out RMSEz (${rmseText}) tests interpolation between neighbouring ground points and feeds NVA/VVA. ` +
        `Blocked spatial CV (${BLOCKED_CV_TEXT}) withholds whole blocks instead of scattered points. ` +
        // Derived from the two scopes, not asserted. Stating the SMRF case for
        // every scan told trusted-survey readers there was a classification
        // difference between the two figures when both use the source's own
        // class-2 set and no classifier runs for either.
        treatmentContrast +
        (hasBlk
          ? `Report both figures (blocked ${fmtZ(blk.rmse)}) with the treatment each one ran under; ` +
            'neither is a field-checkpoint accuracy.'
          : 'The blocked pass was not run on this grid.')
      : null;
  const qualitySection: TerrainReportSection = {
    title: 'Quality Metrics',
    rows: [
      // No stamped ASPRS figure: show the hold-out RMSEz the tolerance row
      // below already quotes, labelled as hold-out, so the two rows agree.
      { label: 'Random hold-out RMSEz', value: rmseText != null && rmseText !== DASH ? rmseText : holdoutRmseText },
      // "-style (hold-out)" / "(estimated)": the report carries the same
      // qualifiers as the Analyse panel and the provenance stamp — hold-out
      // figures via the ASPRS formulas, never a checkpoint assessment.
      { label: 'NVA-style (95%, hold-out)', value: hasAcc ? fmtM(provenance.accuracy?.nvaM) : DASH },
      { label: 'VVA-style (95th pct, hold-out)', value: hasAcc ? fmtM(provenance.accuracy?.vvaM) : DASH },
      // Measured-cell empirical reliability (Wilson CI) and the spatially-blocked
      // RMSE — the same numbers the Analyse panel surfaces. "Less optimistic"
      // was the old wording here and it asserted an ordering this project does
      // not measure; the Accuracy bases row states what each figure ran under.
      { label: reliabilityLabel, value: reliabilityValue },
      { label: 'Blocked RMSE (spatial CV)', value: blockedValue },
      ...(accuracyBases != null ? [{ label: 'Accuracy bases', value: accuracyBases }] : []),
      // The stride-scaled ground density caveat used to live only in Warnings.
      {
        label: 'USGS density reference',
        value: qlValue === DASH || qlValue === densityRefNoteFor(provenance.accuracy) ? qlValue : `>= ${qlValue} floor (stride-scaled ground density)`,
      },
    ],
  };

  // ── Warnings (run warnings + why-not causes, deduped, with figures) ──────
  const warnings: string[] = [];
  const seenWarn = new Set<string>();
  const pushWarn = (w: string): void => {
    const t = (w ?? '').trim();
    if (t.length === 0 || seenWarn.has(t)) return;
    seenWarn.add(t);
    warnings.push(t);
  };
  // When the run cannot vouch for the class 2 that built the surface, the
  // Ground source row says so, and the warning must not call it trusted.
  for (const w of result.warnings ?? []) pushWarn(groundWarningFor(w, class2Unconfirmed));
  // Complexity caveats (ordered): envelope warnings + the cited density-
  // reliability caveat, deduped against the run warnings.
  for (const w of cx?.caveats ?? []) pushWarn(w);
  for (const c of limitations.causes) pushWarn(c.text);

  // ── How to improve (only when not fully-good) ───────────────────────────
  const howToImprove: string[] = [];
  if (assessment.status !== 'Good' || assessment.exportReadiness !== 'Ready') {
    const seenFix = new Set<string>();
    for (const f of limitations.fixes) {
      const t = f.text.trim();
      if (t.length === 0 || seenFix.has(t)) continue;
      seenFix.add(t);
      howToImprove.push(t);
    }
  }

  // ── Recommended Workflows (✓ / ⚠ / ✕) ───────────────────────────────────
  const workflows: TerrainReportWorkflow[] = workflowItems.map((w) =>
    w.note != null
      ? { label: w.label, mark: markFor(w.status), note: w.note }
      : { label: w.label, mark: markFor(w.status) },
  );

  // ── Terrain Products Available — the SAME view the panel renders ─────────
  // {@link terrainProducts} is the Analyse panel's products list (a pure
  // projection of the graded workflows). Reusing it verbatim — rather than
  // re-deriving availability from export readiness here — means the PDF lists
  // the same six products, with the same Ready/Preview/Blocked words and the
  // SAME engine-selected reason text (productReasonFor: the figure-quoting
  // surface line or the georef-gap export reason), as the on-screen card.
  // 'Ready' renames to 'Available' (the report speaks in take-away
  // vocabulary); Ready rows carry no reason in the view, so they carry no
  // note here either — a ready product needs no excuse.
  // Each row also carries its claim's evidence level (productEvidence).
  const products: TerrainReportProduct[] = terrainProducts(assessment, workflowItems).map(
    (p) => {
      const evidence = productEvidence(p.label, provenance, result);
      // The surface reason already stands in Terrain Assessment; a product row
      // repeats only a reason of its own (a georeferencing gap, for instance).
      return p.statusWord === 'Ready' || p.reason == null || p.reason === assessment.reason
        ? { label: p.label, availability: p.statusWord === 'Ready' ? ('Available' as const) : p.statusWord, evidence }
        : { label: p.label, availability: p.statusWord, note: p.reason, evidence };
    },
  );

  // The workflow + products lists are ALSO surfaced as label/value sections so
  // the `sections` array is the single canonical print order. The typed
  // `workflows` / `products` arrays above are kept for the renderer (glyph marks
  // / availability colouring); these section rows mirror them verbatim.
  const workflowSection: TerrainReportSection = {
    title: 'Recommended Workflows',
    rows: workflows.map((w) => ({
      label: `${w.mark} ${w.label}`,
      value: w.note ?? '',
    })),
  };
  const productsSection: TerrainReportSection = {
    title: 'Terrain Products Available',
    rows: products.map((p) => ({
      label: p.label,
      value: `${p.note ? `${p.availability}: ${p.note}` : p.availability} · Evidence level: ${p.evidence}`,
    })),
  };

  return {
    title: provenance.source ?? 'Untitled scan',
    subtitle: 'Terrain Intelligence Report',
    sections: [
      executiveSummary,
      datasetStatistics,
      assessmentSection,
      coverageSection,
      qualitySection,
      workflowSection,
      productsSection,
    ],
    workflows,
    products,
    warnings,
    howToImprove,
    provenance,
    provenanceLines: provenanceLines(provenance),
    notSurveyGrade: NOT_SURVEY_GRADE_NOTE,
    // The panel's tooltips verbatim — imported, never retyped.
    definitions: Object.values(METRIC_TOOLTIPS),
  };
}

/**
 * The Executive Summary verdict: the status word, then the reason. The gate's
 * "Preview only: ..." reason already opens with the status, so that opening is
 * dropped rather than printed twice.
 */
export function verdictLine(status: string, reason: string): string {
  const m = status === 'Preview' ? /^Preview only: (.+)$/.exec(reason) : null;
  const rest = m ? m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1) : reason;
  return `${status}: ${rest}`;
}
