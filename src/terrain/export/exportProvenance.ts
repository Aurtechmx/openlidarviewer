/**
 * exportProvenance.ts
 *
 * ONE provenance object for EVERY contour / terrain export. Before this module
 * each exporter stamped its own ad-hoc subset of metadata — GeoJSON carried a
 * lone `contourStyle`, DXF / SVG a single style comment, the DEM README a rich
 * block, the map sheet its own title-block rows — so the same scan could
 * describe itself five slightly different ways. This collapses all of that into
 * a single {@link ExportProvenance} derived ONCE from the analysis run, plus two
 * formatters so every artifact carries word-for-word identical provenance:
 *
 *   - {@link provenanceLines} — plain `Key  Value` lines for text / DXF / SVG /
 *     README stamps.
 *   - {@link provenanceJson} — a structured record for the GeoJSON `metadata`.
 *
 * Honesty contract (non-negotiable, mirrors the rest of the terrain stack):
 *   - We NEVER claim survey-grade. Every artifact carries the export-readiness
 *     verdict + its reason and the standing not-survey-grade note, so a preview
 *     / blocked export can never read as a finished, certified deliverable.
 *   - Where a value is genuinely absent we say "unknown" / "not georeferenced" /
 *     "none" — we never fabricate a CRS, datum, interval, style or accuracy.
 *
 * The Surface-Quality and Export-Readiness verdicts are sourced from
 * {@link terrainAssessment} — the SAME top-level verdict the panel shows the
 * user — so an exported file can never disagree with what was on screen.
 *
 * Pure data: no DOM, no three.js, no I/O. Deterministic given a fixed
 * `generatedAt`.
 */

import { analysisInputsOf } from '../../io/streamedClouds';
import { creditText } from '../../model/sourceCredit';
import { executedMethodIds, executedMethodParams, groundWarningFor, type TerrainExecution } from '../ground/terrainExecution';
import { selectedAreaCells, selectedAreaText, type SelectedAreaCells } from './selectedArea';
import type { AnalyseContoursResult } from '../contour/analyseContours';
import {
  terrainAssessment,
  type TerrainStatus,
  type ExportReadinessStatus,
} from '../contour/terrainAssessment';
import { groundDensityText } from '../quality/demAccuracyStandards';
import { readinessLine } from '../quality/readinessEngine';
import { contourShapeStyleLabel, type ContourShapeStyle } from '../contour/contourShapeStyle';
import { exportGate, EVIDENCE_REGISTRY } from '../../validation/evidenceRegistry';
import { evidenceRank, INDEPENDENCE_FLOOR } from '../../validation/evidenceLevel';
import { governingClaim } from '../../validation/evidenceComposition';
import {
  dtmCellsEvidenceText,
  liveDtmGridRule,
  resolveExportEvidence,
  type DtmGridRule,
  type EvidenceContext,
  type ExportEvidenceResolution,
  type ScopedEvidenceRecord,
} from '../../validation/scopedEvidence';
import { buildIdentityProvenance } from '../../build/buildIdentity';
import { methodRef, methodTag } from '../../science/methodRegistry';
import {
  buildScientificAnalysisRecord,
  scientificRecordJson,
  type ScientificAnalysisRecord,
} from '../../science/scientificAnalysisRecord';
import {
  buildProcessingManifest,
  type ProcessingManifest,
  type ProcessingOpInput,
} from '../../science/processingManifest';

/** Producing software name — single source of truth for every export stamp. */
export const SOFTWARE_NAME = 'OpenLiDARViewer';

/**
 * The standing honesty note stamped on every artifact. Plain language about
 * what the output is suitable for — never an affirmative survey-grade claim.
 * (v0.4.5 wording: the previous "Fitness-for-use" QA jargon confused users.)
 *
 * Defined in the dependency-free `exportNotes` leaf and re-exported here so the
 * evidence gate can reach it without dragging this (lazy) module into the eager
 * bundle; every existing importer of it from `exportProvenance` is unchanged, and
 * this module still uses it internally (hence import-and-re-export, not a bare
 * `export ... from`, which would not create a usable local binding).
 */
import { NOT_SURVEY_GRADE_NOTE } from './exportNotes';
import { verticalUnitLabel, verticalUnitSymbol } from '../../units/units';
import { analysedBasisLine, dataBasisOf, upAxisLine, densityRefBasisFlags, densityRefNoteFor, densityReferenceFloorFor, isSampledBasis, readinessOnBasis, type AnalysedBasis } from './analysedBasis';
import type { TransformProvenance } from '../../convert/transformProvenance';
import type { OrganizedRangeSet } from '../../model/OrganizedRange';
import { sourceTopologyRecord } from '../../science/sourceTopology';
import { interpretationLevelText, sourceInterpretationOf, type SourceInterpretationRecord } from '../../science/sourceInterpretation';
import { crsOriginOf, crsSourceSentence, datumNotPlacedText, sourceCrsNotPlacedText, type CrsOriginRecord } from '../../science/crsOrigin';
import { INPUT_NOT_RECORDED_NOTE, SOURCE_NOT_SUPPLIED_NOTE, sourceSha256Text, type ExportDigests } from '../../science/exportDigestRecord';
import type { GeoTiffMetadataItem } from './demGeoTiff';
import { sourceStepValue, type SourceCoordinateStep } from '../../io/sourceCoordinateStep';
export { NOT_SURVEY_GRADE_NOTE };

/**
 * The evidence-gate note, DERIVED from the runtime evidence registry (not
 * asserted): the terrain raster products are all below their required evidence
 * level today, so `exportGate` marks every terrain export exploratory. Stamped
 * on the artifact so a downstream reader sees the gate verdict, per the evidence
 * model. When a product reaches its required level the note flips automatically.
 */
export const EVIDENCE_GATE_NOTE: string = !exportGate('DTM').exploratoryOnly
  ? 'Evidence: meets the required validation level for this product.'
  : evidenceRank(EVIDENCE_REGISTRY['DTM'].current) >= evidenceRank(INDEPENDENCE_FLOOR)
    ? 'Evidence: exploratory export. The independent-tool cross-checks cover DTM median gridding on measured cells only, at cell sizes from 0.1 to 10 m with the grid origin at the data minimum; other cell sizes and filled cells are not covered. They cover a 3x3 TPI, which this export does not use (the TPI here uses a 2 to 10 cell radius). The DTM has not reached its required external field-validation level and is not field-validated against ground control. Do not present as a validated deliverable.'
    : 'Evidence: exploratory export. Terrain products are validated only against synthetic known-truth (pre-E4): not cross-validated against an independent tool, and not field-validated. Do not present as a validated deliverable.';

/**
 * Derived terrain-complexity record (v0.5.4), present only when the run
 * measured it. Reproducible parameters by construction: metric names,
 * window/radius in CELLS and ground METRES, TPI's Z unit, the slope/aspect
 * convention note, the derived confidence, and the ordered caveats
 * (including the cited density-reliability warning). The display strings
 * (`vrmText` / `tpiText`) are the SAME pre-formatted strings the panel and
 * card render, so no artifact can word the figures apart.
 */
export interface ExportProvenanceComplexity {
  /** VRM median over valid cells (Sappington et al. 2007), dimensionless. */
  readonly vrmMedian: number;
  /** VRM interquartile range (dispersion is mandatory). */
  readonly vrmIqr: number;
  /** VRM moving-window edge length in cells (3 = 3×3). */
  readonly vrmWindowCells: number;
  /** VRM window edge in ground metres, or null when metres were unknown. */
  readonly vrmWindowGroundM: number | null;
  /** 'median 0.0340 [IQR 0.0210], 3×3-cell window (≈3 m), dimensionless'. */
  readonly vrmText: string;
  /** TPI neighbourhood radius in cells (Weiss 2001). */
  readonly tpiRadiusCells: number;
  /** TPI radius in ground metres, or null when metres were unknown. */
  readonly tpiRadiusGroundM: number | null;
  /** Dominant Weiss slope-position class name, or null when not derived. */
  readonly tpiDominantClass: string | null;
  /** The TPI display line (dominant class, median [IQR] + Z unit, radius). */
  readonly tpiText: string;
  /** Z unit TPI is expressed in ('m' / 'ft' / 'z-units'). */
  readonly zUnit: string;
  /** Slope/aspect convention + metric definitions note. */
  readonly convention: string;
  /** Derived 0–100 confidence (valid fraction × window support, min of cores). */
  readonly confidence: number;
  /** Ordered caveats, incl. the cited < 4 pts/m² density-reliability warning. */
  readonly caveats: ReadonlyArray<string>;
}

/**
 * The evidence-gate permit a scientific export was minted under (§19). Present
 * only when the export was routed through {@link resolveContourExportPermit} (the
 * enforced path). Records the decision the gate returned — a `validated` or
 * downgraded-to-`exploratory` verdict, its watermark, and the caveats — so the
 * file itself carries proof of the gate that permitted it, not just an ambient
 * readiness note.
 */
export interface ExportPermitStamp {
  readonly status: 'validated' | 'exploratory';
  /** The decision badge ('Internal validation' / 'Exploratory'). */
  readonly label: string;
  /** The exploratory watermark, or null for a validated permit. */
  readonly watermark: string | null;
  /** The gate's caveats (not-survey-grade note + any downgrade reasons). */
  readonly caveats: readonly string[];
}

/**
 * What the exported accuracy figures actually are, for the machine-readable
 * blocks whose keys carry no room for the "-style (hold-out)" / "(estimated)"
 * qualifiers the text surfaces put in the label.
 */
export const ACCURACY_BASIS_NOTE =
  'RMSEz, NVA and VVA are computed from hold-out residuals within this cloud using the '
  + 'ASPRS 2014 formulas: withheld ground points, not independent survey checkpoints, and '
  + 'the VVA figure is the 95th percentile of all hold-out residuals rather than '
  + 'vegetated-class checkpoints. The quality level compares measured ground density and '
  + 'that hold-out RMSEz against the 3DEP thresholds. This is not an ASPRS conformance '
  + 'assessment and not a USGS 3DEP determination.';

/** Validated vertical-accuracy figures, present only when the run measured them. */
export interface ExportProvenanceAccuracy {
  /** Vertical RMSEz in metres. */
  readonly rmseZM: number | null;
  /** Non-vegetated Vertical Accuracy (95% conf) in metres. */
  readonly nvaM: number | null;
  /** Vegetated Vertical Accuracy (95th pct) in metres. */
  readonly vvaM: number | null;
  /**
   * The strongest USGS 3DEP nominal-pulse-density FLOOR the measured
   * ground-return density clears (e.g. 'QL2'), or 'none'. A reference threshold,
   * NOT a quality-level determination — ground-return density is not pulse density.
   */
  readonly usgsDensityReferenceFloor: string;
  /** True when the hold-out figures come from a sampled analysis; the density reference is then withheld. */
  readonly accuracyOnSample?: boolean;
  /**
   * True when the hold-out figures come from a drawn-area run. Every point in
   * the area was read, so it is not a sample, but the density reference is
   * withheld for the same reason: the floors describe the whole cloud.
   */
  readonly accuracyOnArea?: boolean;
  /** With `accuracyOnArea`: the area's outline came from a boundary file. */
  readonly accuracyOnBoundary?: boolean;
  /**
   * True when the run read a truncated file. With `accuracyOnSample` the run
   * analysed a sample of the points read; without it, every point read.
   */
  readonly accuracyOnTruncated?: boolean;
}

/**
 * The scope-aware evidence resolution stamped into a terrain export (§7/§8/§43).
 * Present only when the export path supplies a `methodDigest` / `evidenceContext`
 * so applicability can be assessed; absent (null) on the common path, which keeps
 * existing artifacts byte-identical. Records the baseline vs effective level, the
 * matched study (or null), the applicability verdict and the method digest, so a
 * downstream reader can see the artifact was NOT silently promoted out of scope.
 */
export interface ExportScopedEvidence {
  /** The DTM-family claim resolved (e.g. 'DTM'). */
  readonly claimId: string;
  /** Baseline registry level (before any scoped overlay). */
  readonly baselineEvidence: string | null;
  /** Effective level after scoped overlay — equals baseline unless matched in scope. */
  readonly effectiveEvidence: string | null;
  /** Matched study id when in-scope, else null. */
  readonly matchedScopedStudy: string | null;
  /** Human-readable applicability verdict. */
  readonly applicabilityVerdict: string;
  /** The explicit resolution state string. */
  readonly resolutionState: string;
  /** The method digest the resolution was keyed on, or null when not supplied. */
  readonly methodDigest: string | null;
  /** The DTM grid this run used, which decides whether its measured cells are covered. */
  readonly dtmGrid?: DtmGridRule;
}

/**
 * The unified provenance of one analysis run, stamped identically into every
 * export. Absent values are honest: `null` / "unknown" / "not georeferenced".
 */
export interface ExportProvenance {
  /** Producing software name ('OpenLiDARViewer'). */
  readonly software: string;
  /** Producing software version (the `__APP_VERSION__` Vite stamps). */
  readonly softwareVersion: string;
  /**
   * Exact build identity that produced the artifact — version, commit, channel
   * and build time (from {@link buildIdentityProvenance}). Records which BUILD,
   * not just which release, so two builds of the same version stay traceable.
   */
  readonly build: string;
  /** Terrain metric version (e.g. 'v0.4.1'). */
  readonly metricVersion: string;
  /** ISO 8601 generation timestamp. */
  readonly generated: string;
  /** Source scan basename, or null when not supplied. */
  readonly source: string | null;
  /** The credit the source's publisher asks for; absent when none is recorded. */
  readonly sourceCredit?: string;
  /** The coarsest step of 32-bit source coordinates, when it passes the 10 mm budget. */
  readonly sourceStep?: SourceCoordinateStep;
  /** Horizontal CRS string, or the literal 'not georeferenced' when unknown. */
  readonly horizontalCrs: string;
  /** True when a horizontal CRS is known. */
  readonly crsKnown: boolean;
  /**
   * True for a file written in the local frame (no world origin): the text
   * stamps then name the CRS as the source, not placed, and the GeoJSON
   * metadata carries `localFrame`. Set by {@link notPlacedProvenance}.
   */
  readonly notPlaced?: boolean;
  /** Vertical datum string, or the literal 'unknown' when unknown. */
  readonly verticalDatum: string;
  /** True when a vertical datum is known. */
  readonly datumKnown: boolean;
  /**
   * The DTM grid's extent flag ('full' / 'resident-only' / 'sampled' /
   * 'unknown'). This is grid extent, not read coverage: a strided static read
   * has a 'full' grid. Read coverage is {@link analysedBasis}.
   */
  readonly gridExtent: string;
  /** @deprecated Alias of {@link gridExtent}, kept one release for consumers of the JSON. */
  readonly coverageMode: string;
  /** How many points the analysis was built from, of how many the source declares; null when not recorded. */
  readonly analysedBasis: AnalysedBasis | null;
  /** The one printed sentence for {@link analysedBasis}; 'unknown' when null. */
  readonly analysedBasisLine: string;
  /** Probe interpretation level and data basis, from {@link analysedBasis}. */
  readonly sourceInterpretation: SourceInterpretationRecord;
  /** SHA-256 of the source file bytes, or null with the reason in {@link sourceSha256Note}. */
  readonly sourceSha256: string | null;
  readonly sourceSha256Note: string | null;
  /** SHA-256 of the exact points the analysis read (`TerrainCore.inputSha256`), or null when not recorded. */
  readonly analysisInputSha256: string | null;
  /** Where the CRS came from; every field 'unknown' when the export path resolved none. */
  readonly crsOrigin: CrsOriginRecord;
  /**
   * Contour interval of the levels actually emitted (source units), or null when
   * none was chosen. Coarser than {@link contourRequestedIntervalM} when an
   * over-fine request was thinned against the level cap.
   */
  readonly contourIntervalM: number | null;
  /**
   * The same emitted interval converted to metres, or null when there is none
   * or the vertical unit is unknown. Serialised as `contourIntervalM`; the
   * source-unit value is serialised as `contourInterval`.
   */
  readonly contourIntervalMetres?: number | null;
  /** The interval that was requested, when it differs from what was emitted. */
  readonly contourRequestedIntervalM: number | null;
  /** Vertical-unit label for the interval ('m' | 'ft' | 'units'); absent/'unknown' ⇒ unverified. */
  readonly contourIntervalUnit?: string;
  /**
   * The resolved SOURCE vertical unit for this run ('m' / 'ft' / 'units'), or
   * 'unknown' when the Z axis never resolved one.
   *
   * Every vertical figure a consumer prints — RMSEz, NVA, VVA, blocked RMSE,
   * a contour interval — is in this unit. The record previously carried the
   * unit only on `contourIntervalUnit` (contour-specific) and inside the
   * nullable `complexity` block, so a report with neither had no way to know,
   * and its formatters stamped a hardcoded 'm' on values that are only metres
   * if the unit resolved. Deliberately NOT serialised by `provenanceJson`: it
   * is derived from state already recorded there, and adding a key would move
   * every manifest digest.
   */
  readonly verticalUnitLabel?: string;
  /** Contour shape style the geometry was produced with, or null when unknown. */
  readonly contourStyle: ContourShapeStyle | null;
  /** Human label for {@link contourStyle}; 'none' when the run drew no lines, else 'unknown' when not recorded. */
  readonly contourStyleLabel: string;
  /** Contour geometry method actually exported (`id@version`), or null. */
  readonly contourMethod: string | null;
  /**
   * Generalization tolerance (cells) the exported geometry was simplified at when
   * the 'generalized' style ran — the per-purpose Douglas–Peucker epsilon as a
   * fraction of the cell. Null for exact/other styles. Read from the run's actual
   * generation config, so the deliverable names the exact tolerance it used.
   */
  readonly contourGeneralizeToleranceCells: number | null;
  /** Contour lines simplified less than the style sets; absent when none are. */
  readonly contourLinesSimplifiedLess?: number;
  /** Contour Studio purpose that produced this deliverable, or null. */
  readonly deliverablePurpose: string | null;
  /** Surface-quality verdict (Good / Preview / Limited / Blocked). */
  readonly surfaceQuality: TerrainStatus;
  /** Export-readiness verdict (Ready / Preview / Blocked). */
  readonly exportReadiness: ExportReadinessStatus;
  /** Why export readiness sits below Ready, or '' when Ready. */
  readonly exportReason: string;
  /** Validated accuracy, or null when the run could not measure it. */
  readonly accuracy: ExportProvenanceAccuracy | null;
  /** Derived terrain complexity, or null when the run measured none. */
  readonly complexity: ExportProvenanceComplexity | null;
  /** Mean ground returns per square metre, or null when unknown. */
  readonly pointDensityPerM2: number | null;
  /** Measured DTM cell count, or null when unavailable on the result. */
  readonly measuredCells: number | null;
  /** Total DTM cell count, or null when unavailable on the result. */
  readonly totalCells: number | null;
  /** A drawn area's own cells; absent on any other run. `totalCells` is then this count. */
  readonly selectedArea?: SelectedAreaCells;
  /** What the run executed; absent on a result saved without it. */
  readonly execution?: TerrainExecution;
  /** Active class-filter scope (optional), or null when no filter was applied. */
  readonly classScope: string | null;
  /** The run's warnings (ordered, as produced by the pipeline). */
  readonly warnings: ReadonlyArray<string>;
  /** The standing not-survey-grade note ({@link NOT_SURVEY_GRADE_NOTE}). */
  readonly notSurveyGrade: string;
  /**
   * The evidence-gate permit this export was minted under, or null when the
   * export did not route through the enforced permit (e.g. a non-contour path).
   * §19: a contour file that carries no permit stamp was not gate-approved.
   */
  readonly exportPermit: ExportPermitStamp | null;
  /**
   * The coordinate transform this export's geometry was reprojected through, or
   * `null` when the export path did not reproject (the common case — terrain
   * products are built in the source CRS). Optional/disclosure metadata: it
   * discloses WHICH operation moved the coordinates, its accuracy, the
   * source/target datum + realization, and the source coordinate epoch (see
   * {@link TransformProvenance}). Never a user-visible number — it changes no
   * figure the export already stated.
   */
  readonly transform?: TransformProvenance | null;
  /**
   * The scope-aware evidence resolution for this export, or null when the path
   * supplied no artifact context (the common case — absent keeps the artifact
   * byte-identical to before). Never promotes above baseline unless a registered
   * study envelope matched the artifact context.
   */
  readonly scopedEvidence?: ExportScopedEvidence | null;
  /**
   * The SINGLE authoritative evidence resolution this export was stamped from
   * (§18). Every evidence surface — the `Evidence` provenance line, the GeoJSON
   * `evidence` field, the scope-aware disclosure block, and the analysis
   * record's `evidenceExploratory` flag — derives its note, baseline/effective
   * level and gate verdict from THIS one object, so no two surfaces can ever
   * disagree (one saying E5 while another says E4). With the empty shipped
   * record set the effective level equals the baseline for every real artifact.
   *
   * Optional only so a hand-built provenance literal (test fixtures) need not
   * spell it out; {@link buildExportProvenance} — the ONLY production path —
   * always populates it, and the formatters fall back to the conservative
   * baseline note/gate when it is absent.
   */
  readonly evidenceResolution?: ExportEvidenceResolution;
}

/** Options for {@link buildExportProvenance}. */
export interface ExportProvenanceOptions {
  /** Source scan basename (the downloaded-file base). */
  readonly basename?: string | null;
  /** Generation timestamp — a `Date` or ISO string. Default `new Date()`. */
  readonly generatedAt?: Date | string | null;
  /** Producing software version. Default 'unknown'. */
  readonly softwareVersion?: string | null;
  /** Terrain metric version. Default 'unknown'. */
  readonly metricVersion?: string | null;
  /** Active class-filter scope description, when a filter is in effect. */
  readonly classScope?: string | null;
  /**
   * Contour geometry method actually exported, as `id@version` (e.g.
   * `olv.contour.analytical@2` or `olv.contour.generalize@2`). Set by Contour
   * Studio so a deliverable is self-describing; null otherwise.
   */
  readonly contourMethod?: string | null;
  /** Contour Studio purpose that produced this deliverable, or null. */
  readonly deliverablePurpose?: string | null;
  /**
   * Metres-per-unit of the Z (elevation) axis, when the CRS resolves one. Lets
   * the provenance label the contour interval in the REAL vertical unit
   * (m / ft) instead of a hard-coded metre; absent ⇒ the interval is labelled
   * "vertical unit unverified" rather than falsely stamped metres.
   */
  /**
   * Metres per source vertical unit, or null when the frame never resolved one.
   *
   * REQUIRED, and nullable rather than optional, because the difference between
   * "we know it is unknown" and "nobody passed it" is the whole point. As an
   * optional field it read the same either way: two call sites omitted it and
   * shipped files that said `contourIntervalUnit: unknown` beside
   * `elevationUnit: metre` on every feature, and a map sheet whose title block
   * hedged "10 (vertical unit unverified)" ten rows above a note reading
   * "interval 10 m". Forgetting is now a compile error; declaring it unknown
   * stays one word.
   */
  readonly verticalUnitToMetres: number | null;
  /**
   * The evidence-gate permit the export was minted under (from
   * `resolveContourExportPermit`). Stamped into the file so the artifact records
   * which decision permitted it. Null / omitted for non-gated paths.
   */
  readonly exportPermit?: ExportPermitStamp | null;
  /**
   * The coordinate transform the exported geometry was reprojected through (from
   * `reprojectGlobal`'s result). Supplied only by a path that actually
   * reprojects; omitted/`null` otherwise, and the export then discloses no
   * transform. Pure disclosure metadata — it never alters an exported figure.
   */
  readonly transform?: TransformProvenance | null;
  /**
   * The DTM-family claim id to resolve scope-aware evidence for. Defaults to
   * 'DTM' when an evidence context or method digest is supplied.
   *
   * Prefer {@link evidenceClaimIds} for anything holding more than one product;
   * this single-claim form remains for a path that genuinely ships one.
   */
  readonly evidenceClaimId?: string;
  /**
   * EVERY product this artifact contains. The evidence resolves against the
   * weakest constituent (see `governingClaim`), because a reader may claim no
   * more about a bundle than about the least-supported thing inside it. A
   * contour cut from a DTM carries the DTM's shortfall whether or not the file
   * mentions it.
   *
   * Takes precedence over `evidenceClaimId`. Omit both and the resolution falls
   * back to 'DTM' — correct only for a DTM-only artifact, which is why the
   * bundle paths now name their contents explicitly.
   */
  readonly evidenceClaimIds?: readonly string[];
  /** Digest of the method that produced this artifact — the method-match anchor. */
  readonly methodDigest?: string | null;
  /** The artifact context checked against registered study envelopes. */
  readonly evidenceContext?: EvidenceContext | null;
  /**
   * Scoped evidence records to resolve against. Defaults to the empty shipped
   * set, so a real export never promotes above baseline. Supplied only by tests
   * or a future path that registers a real, frozen study.
   */
  readonly scopedRecords?: readonly ScopedEvidenceRecord[];
  /**
   * The analysed basis the frame recorded for this scan (from `ScanFacts` and
   * the gather count). Absent means the export path did not record one and the
   * stamp says 'unknown'; it is never derived from the grid, whose extent flag
   * reads 'full' for a strided read.
   */
  readonly analysedBasis?: AnalysedBasis | null;
  /** Source-file digest and CRS origin (`export/exportDigests.ts`). */
  readonly digests?: ExportDigests | null;
  /**
   * True when the run's ground is not confirmed as the producer's class 2 as
   * delivered (the frame's `groundIsDerived`). Class 2 that built the surface
   * is then not called trusted in the warnings. Omitted keeps the trusted wording.
   */
  readonly groundIsDerived?: boolean;
}

/** Resolve the generation timestamp to an ISO string. */
function toIso(at: Date | string | null | undefined): string {
  if (at instanceof Date) return at.toISOString();
  if (typeof at === 'string' && at.length > 0) return at;
  return new Date().toISOString();
}

/**
 * The standing options default: EXPLICITLY "no scale resolved" rather than
 * `{}`. A caller that passes no options at all still gets today's honest
 * answer; a caller that passes an options object must now state the scale,
 * because omitting it from a populated object is the mistake that shipped a
 * file saying `contourIntervalUnit: unknown` beside `elevationUnit: metre`.
 *
 * Frozen and shared rather than written inline at each default position, so
 * every entry point defaults to the same value and none of them can mutate it.
 */
export const NO_RESOLVED_VERTICAL_SCALE: ExportProvenanceOptions = Object.freeze({
  verticalUnitToMetres: null,
});

/**
 * Derive the single provenance object from an analysis result. SINGLE SOURCE OF
 * TRUTH — every exporter stamps from this so the values can never drift apart.
 * Missing values are reported honestly (never fabricated). Deterministic given a
 * fixed `generatedAt`.
 */
export function buildExportProvenance(
  result: AnalyseContoursResult,
  opts: ExportProvenanceOptions = NO_RESOLVED_VERTICAL_SCALE,
): ExportProvenance {
  // Surface-quality + export-readiness verdicts come from the SAME top-level
  // assessment the panel renders, so a file never disagrees with the UI.
  const assessment = terrainAssessment(result);

  // Resolve georeferencing + geometry provenance from the most reliable fields:
  // the DTM carries the resolved CRS / datum / coverage; the generation params
  // carry the style the geometry was actually produced with.
  const dtm = result.dtm;
  const crs = dtm?.crs ?? result.model?.crs ?? null;
  const datum = dtm?.verticalDatum ?? result.model?.verticalDatum ?? null;
  const coverageMode = dtm?.coverageMode ?? result.model?.coverageMode ?? 'unknown';
  // Normalize once so JSON, scientific records and human-readable exports agree.
  const readiness = readinessOnBasis(assessment.exportReadiness, assessment.exportReason, opts.analysedBasis, coverageMode);
  // The scan can be fully loaded while the terrain gather reads a bounded subset.
  const sourceCoverage = opts.analysedBasis?.coverage;
  const area = opts.analysedBasis?.area?.complete ? dataBasisOf(opts.analysedBasis) : undefined;
  const dataBasis = area ?? (sourceCoverage === 'full' && (isSampledBasis(opts.analysedBasis) || coverageMode === 'sampled')
    ? 'sampled' : sourceCoverage);
  // A run that drew no lines has no interval and no style: its empty model
  // carries a placeholder interval of 0, which is not a chosen interval.
  const noLines = Array.isArray(result.model?.features) && result.model.features.length === 0;
  const style = noLines
    ? null
    : result.generationParams?.contourStyle ?? result.model?.contourStyle ?? null;
  const intervalM = result.intervalM ?? (noLines ? null : result.model?.intervalM ?? null);
  // The requested interval is real provenance in its own right: it is what the
  // operator asked for, and it is not recoverable from the emitted spacing.
  const requestedIntervalM =
    result.requestedIntervalM ?? result.model?.requestedIntervalM ?? null;
  // The exact generalization tolerance the geometry was simplified at (cells),
  // read from the real generation config so provenance can never drift from the
  // shipped geometry. Null unless the 'generalized' style actually ran.
  const generalizeToleranceCells = result.generationParams?.generalizeToleranceCells ?? null;
  const linesSimplifiedLess = noLines ? 0 : result.generationParams?.contourLinesSimplifiedLess ?? 0;

  // Accuracy is present only when the hold-out validation measured an RMSEz;
  // otherwise the whole block is null (never a fabricated zero).
  //
  // AND only when THIS provenance resolved the vertical scale it is about to
  // label everything else with. The two were decided independently: a sheet
  // built from a frame that states no vertical unit printed "interval 10
  // (vertical unit unverified)" in one row and "RMSEz: 0.71 m" three rows
  // below, from the same object. Whatever produced a metre-named figure
  // upstream, a provenance whose own vertical unit reads "unknown" may not
  // carry one — the consumers all have a null path and print '—'.
  const verticalScaleStated =
    opts.verticalUnitToMetres != null &&
    Number.isFinite(opts.verticalUnitToMetres) &&
    opts.verticalUnitToMetres > 0 &&
    result.verticalScaleResolved !== false;
  const acc = result.accuracyStandards ?? null;
  const accuracy: ExportProvenanceAccuracy | null =
    verticalScaleStated && acc?.rmseZM != null && Number.isFinite(acc.rmseZM)
      ? {
          rmseZM: acc.rmseZM,
          nvaM: acc.nvaM ?? null,
          vvaM: acc.vvaM ?? null,
          // The floors list is empty on a frame with no horizontal scale —
          // demAccuracyStandards withholds the comparison there, because the
          // density is per source unit squared and the 3DEP floors are pulses
          // per square metre. Decided once, at the producer.
          //
          // Withheld when the analysed points are a sample: the density is
          // then a stride extrapolation, and the floors are a statement about
          // the full cloud.
          usgsDensityReferenceFloor:
            densityReferenceFloorFor(acc.densityReferenceFloorsMet, opts.analysedBasis, coverageMode) ?? 'none',
          ...densityRefBasisFlags(opts.analysedBasis, coverageMode),
        }
      : null;
  const pointDensityPerM2 =
    acc && Number.isFinite(acc.pointDensityPerM2) && acc.pointDensityPerM2 > 0
      ? acc.pointDensityPerM2
      : null;

  const tally = result.cellStatusTally ?? null;
  const selectedArea = selectedAreaCells(tally, coverageMode);

  // Derived complexity — present only when the run produced a banded summary
  // (a run that measured nothing stays null: no fabricated figures). The
  // fields are a straight projection of the summary the core computed.
  const cx = result.complexity ?? null;
  const complexity: ExportProvenanceComplexity | null =
    cx?.band != null
      ? {
          vrmMedian: cx.vrmMedian,
          vrmIqr: cx.vrmIqr,
          vrmWindowCells: cx.vrmWindowCells,
          vrmWindowGroundM: cx.vrmWindowGroundM,
          vrmText: cx.vrmText,
          tpiRadiusCells: cx.tpiRadiusCells,
          tpiRadiusGroundM: cx.tpiRadiusGroundM,
          tpiDominantClass: cx.tpiDominantClass,
          tpiText: cx.tpiText,
          zUnit: cx.zUnitLabel,
          convention: cx.slopeAspectConvention,
          confidence: cx.confidence,
          caveats: [...cx.warnings],
        }
      : null;

  const credit = creditText(opts.digests?.credits ?? analysisInputsOf(result)?.credits);

  return {
    software: SOFTWARE_NAME,
    softwareVersion: opts.softwareVersion ?? 'unknown',
    build: buildIdentityProvenance(),
    metricVersion: opts.metricVersion ?? 'unknown',
    generated: toIso(opts.generatedAt),
    source: opts.basename ?? null,
    ...(credit ? { sourceCredit: credit } : {}),
    ...(result.sourceStep ? { sourceStep: result.sourceStep } : {}),
    horizontalCrs: crs ?? 'not georeferenced',
    crsKnown: crs != null,
    verticalDatum: datum ?? 'unknown',
    datumKnown: datum != null,
    gridExtent: coverageMode,
    coverageMode,
    analysedBasis: opts.analysedBasis ?? null,
    analysedBasisLine: analysedBasisLine(opts.analysedBasis),
    sourceInterpretation: {
      ...sourceInterpretationOf(opts.analysedBasis?.interpretationLevel, dataBasis),
      ...(opts.digests ? { crsOrigin: opts.digests.crsOrigin } : {}),
    },
    sourceSha256: opts.digests?.sourceSha256 ?? null,
    sourceSha256Note: opts.digests ? opts.digests.sourceSha256Note : SOURCE_NOT_SUPPLIED_NOTE,
    analysisInputSha256: result.inputSha256 ?? null,
    crsOrigin: opts.digests?.crsOrigin ?? crsOriginOf(null),
    contourIntervalM: intervalM,
    contourIntervalMetres:
      intervalM != null && opts.verticalUnitToMetres != null &&
      Number.isFinite(opts.verticalUnitToMetres) && opts.verticalUnitToMetres > 0
        ? intervalM * opts.verticalUnitToMetres
        : null,
    contourRequestedIntervalM:
      requestedIntervalM != null && requestedIntervalM !== intervalM ? requestedIntervalM : null,
    // The interval is in the SOURCE vertical unit; label it from the resolved
    // Z-axis scale (never a hard-coded metre) and say "unknown" when unresolved.
    contourIntervalUnit:
      opts.verticalUnitToMetres != null &&
      Number.isFinite(opts.verticalUnitToMetres) &&
      opts.verticalUnitToMetres > 0
        ? verticalUnitLabel(opts.verticalUnitToMetres)
        : 'unknown',
    // Same resolution, kept as a first-class field so a consumer that prints a
    // vertical figure without touching contours can still label it honestly.
    verticalUnitLabel:
      opts.verticalUnitToMetres != null &&
      Number.isFinite(opts.verticalUnitToMetres) &&
      opts.verticalUnitToMetres > 0
        ? verticalUnitLabel(opts.verticalUnitToMetres)
        : 'unknown',
    contourStyle: style,
    contourStyleLabel: style ? contourShapeStyleLabel(style) : noLines ? 'none' : 'unknown',
    contourMethod: opts.contourMethod ?? null,
    contourGeneralizeToleranceCells: generalizeToleranceCells,
    ...(linesSimplifiedLess > 0 ? { contourLinesSimplifiedLess: linesSimplifiedLess } : {}),
    deliverablePurpose: opts.deliverablePurpose ?? null,
    surfaceQuality: assessment.status,
    exportReadiness: readiness.tier,
    exportReason: readiness.reason,
    accuracy,
    complexity,
    pointDensityPerM2,
    measuredCells: tally ? tally.measured : null,
    totalCells: tally ? tally.total : null,
    ...(selectedArea ? { selectedArea } : {}),
    ...(result.execution ? { execution: result.execution } : {}),
    classScope: opts.classScope ?? null,
    warnings: (result.warnings ?? []).map((w) => groundWarningFor(w, opts.groundIsDerived === true)),
    notSurveyGrade: NOT_SURVEY_GRADE_NOTE,
    exportPermit: opts.exportPermit ?? null,
    // Disclosure metadata: present only when a reprojecting path supplied it,
    // `null` otherwise — the terrain surface products build in the source CRS
    // and reproject nothing, so this is `null` for them.
    transform: opts.transform ?? null,
    // Scope-aware evidence: resolved only when the path supplied a context/digest.
    // Absent (null) otherwise, which keeps the export byte-identical to before.
    scopedEvidence: buildScopedEvidence(opts, liveDtmGridRule(dtm)),
    // The ONE authoritative resolution every evidence surface below derives from.
    evidenceResolution: buildEvidenceResolution(opts),
  };
}

/**
 * What a contour artifact actually contains, as claim ids.
 *
 * Always the surface it was cut from: the register's own CONTOURS assumption is
 * "depends on DTM validity", and a contour cannot be better evidenced than the
 * grid whose cells produced it. The geometry claim then follows the style that
 * really ran — a generalized line is `CONTOURS-CARTOGRAPHIC`, because the GDAL
 * cross-check that earned CONTOURS its E4 ran on the ANALYTICAL geometry and
 * generalization deliberately moves vertices off it.
 *
 * A hold-out accuracy figure is its own claim: printing an RMSEz makes a
 * statement the artifact must be able to support.
 */
export function contourArtifactClaims(result: AnalyseContoursResult): string[] {
  const style = result.generationParams?.contourStyle ?? result.model?.contourStyle ?? null;
  // 'crisp' is the analytical geometry; every other style has been generalized.
  const geometry = style === 'crisp' ? 'CONTOURS' : 'CONTOURS-CARTOGRAPHIC';
  const ids = [geometry, 'DTM'];
  if (result.accuracyStandards?.rmseZM != null) ids.push('HOLDOUT-RMSE');
  return ids;
}

/** What a DTM raster package contains. */
export function dtmArtifactClaims(result: AnalyseContoursResult): string[] {
  const ids = ['DTM'];
  if (result.accuracyStandards?.rmseZM != null) ids.push('HOLDOUT-RMSE');
  return ids;
}

/**
 * The ONE claim every evidence surface on this artifact resolves against. A
 * declared constituent set composes to its weakest member; a single declared
 * claim is used as given; nothing declared falls back to 'DTM'.
 */
function resolveClaimId(opts: ExportProvenanceOptions): string {
  const ids = opts.evidenceClaimIds;
  if (ids != null && ids.length > 0) return governingClaim(ids);
  return opts.evidenceClaimId ?? 'DTM';
}

/**
 * The single authoritative evidence resolution for this export (§18). Composes
 * the scoped overlay, the baseline registry gate and the note into one object
 * via {@link resolveExportEvidence}, keyed on whatever artifact context the path
 * supplied (undefined ⇒ conservative baseline). The terrain-specific baseline
 * wording ({@link EVIDENCE_GATE_NOTE}) is the note used when no scoped record
 * matches — the common case with today's empty record set — so the stamped note
 * is byte-identical to before, while every surface now reads the SAME object.
 */
function buildEvidenceResolution(opts: ExportProvenanceOptions): ExportEvidenceResolution {
  const claimId = resolveClaimId(opts);
  const hasSignal =
    opts.evidenceContext != null || (opts.methodDigest != null && opts.methodDigest !== '');
  const context: EvidenceContext | undefined = hasSignal
    ? {
        ...(opts.evidenceContext ?? {}),
        ...(opts.methodDigest != null && opts.evidenceContext?.methodDigest == null
          ? { methodDigest: opts.methodDigest }
          : {}),
      }
    : undefined;
  return resolveExportEvidence(claimId, context, opts.scopedRecords, EVIDENCE_GATE_NOTE);
}

/**
 * Resolve the scope-aware evidence block for an export, or null when the path
 * supplied no artifact context (no `evidenceContext` and no `methodDigest`). The
 * resolver defaults to the empty shipped record set, so with today's registry a
 * real export never rises above its baseline level.
 */
function buildScopedEvidence(opts: ExportProvenanceOptions, dtmGrid?: DtmGridRule): ExportScopedEvidence | null {
  const hasSignal =
    opts.evidenceContext != null || (opts.methodDigest != null && opts.methodDigest !== '');
  if (!hasSignal) return null;
  const claimId = resolveClaimId(opts);
  const context: EvidenceContext = {
    ...(opts.evidenceContext ?? {}),
    ...(opts.methodDigest != null && opts.evidenceContext?.methodDigest == null
      ? { methodDigest: opts.methodDigest }
      : {}),
    ...(dtmGrid && opts.evidenceContext?.dtmGrid == null ? { dtmGrid } : {}),
  };
  // Derived from the SAME authoritative resolver as the note / gate / analysis
  // record, so the disclosure block can never disagree with them.
  const r = resolveExportEvidence(claimId, context, opts.scopedRecords, EVIDENCE_GATE_NOTE);
  return {
    claimId,
    baselineEvidence: r.baselineEvidence,
    effectiveEvidence: r.effectiveEvidence,
    matchedScopedStudy: r.matchedStudy,
    applicabilityVerdict: r.applicabilityVerdict,
    resolutionState: r.applicabilityStatus,
    methodDigest: context.methodDigest ?? null,
    ...(dtmGrid ? { dtmGrid } : {}),
  };
}

/**
 * The registered methods a terrain run executed, from its execution record.
 * A result with no such record names no ground, surface or validation method.
 */
function terrainMethodIds(p: ExportProvenance): string[] {
  const ids = p.execution ? executedMethodIds(p.execution) : [];
  if (p.complexity) ids.push('olv.terrain.vrm', 'olv.terrain.tpi', 'olv.terrain.slope-horn');
  return ids;
}

/**
 * Derive the canonical {@link ScientificAnalysisRecord} for a terrain export
 * from its provenance — the FIRST consumer of the record (PR3). The linear unit
 * is intentionally omitted: this provenance object does not carry the resolved
 * unit token, and the record never fabricates one (a later step threads it from
 * the analysis result).
 */
export function analysisRecordFromProvenance(p: ExportProvenance): ScientificAnalysisRecord {
  return buildScientificAnalysisRecord({
    kind: 'terrain-dtm',
    source: p.source,
    generatedAt: p.generated,
    crs: {
      horizontal: p.horizontalCrs,
      horizontalKnown: p.crsKnown,
      verticalDatum: p.verticalDatum,
      verticalDatumKnown: p.datumKnown,
    },
    methodIds: terrainMethodIds(p),
    // An artifact that resolved no evidence is exploratory BECAUSE it resolved
    // none — not because some other claim happens to be exploratory today.
    // Borrowing `exportGate('DTM')` here tied this answer to one registry row:
    // promoting DTM to its required level, a one-line change in
    // `claim-register.yaml` and the stated goal of the E5 programme, would
    // have flipped every undeclared artifact to non-exploratory on the
    // strength of a claim it does not contain. DTM is exploratory today, so
    // this stamps exactly what it stamped before.
    evidenceExploratory: p.evidenceResolution?.gate.exploratoryOnly ?? true,
    summary: {
      surfaceQuality: p.surfaceQuality,
      exportReadiness: p.exportReadiness,
      rmseZM: p.accuracy?.rmseZM ?? null,
      usgsDensityReferenceFloor: p.accuracy?.usgsDensityReferenceFloor ?? 'none',
      pointDensityPerM2: p.pointDensityPerM2,
      measuredCells: p.measuredCells,
      totalCells: p.totalCells,
    },
  });
}

/**
 * The one honest wording for a manifest op whose parameters this slice does
 * not capture. The manifest binds only what the provenance object genuinely
 * holds — an op whose method ran with settings that never reached the
 * provenance says so with this note instead of fabricating values.
 */
export const PARAMS_NOT_CAPTURED_NOTE = 'params not captured in this slice';

/**
 * Assemble the verify-only processing manifest from what the provenance
 * ALREADY holds — the same derivation trick as {@link analysisRecordFromProvenance},
 * requiring no new capture wiring in the pipeline. The op order is the
 * pipeline order {@link terrainMethodIds} emits (ground extraction → gridded
 * surface → hold-out validation → complexity metrics), with the contour
 * geometry method appended last when the export stamped one, because contour
 * generation consumes the finished surface.
 *
 * Parameter honesty, op by op:
 *   - Ground, surface and validation ops bind what the run's execution record
 *     holds for them; an op it holds nothing for says so via
 *     {@link PARAMS_NOT_CAPTURED_NOTE}.
 *   - VRM / TPI bind the window / radius the run actually used (already on
 *     the complexity block, in cells and — when metres were known — ground
 *     metres), and TPI its Z unit.
 *   - Horn slope/aspect has no free parameters (a fixed 3×3 stencil on the
 *     DTM grid), which its note states so an empty params object cannot be
 *     misread as an omission.
 *   - The contour op binds the interval and shape style when present; a
 *     generalized method's tolerance band is not carried on this object, so
 *     that op honestly notes the gap instead.
 */
export function processingManifestFromProvenance(
  p: ExportProvenance,
  organizedRange?: OrganizedRangeSet,
): ProcessingManifest {
  const tag = (id: string): string => methodTag(methodRef(id));
  const ops: ProcessingOpInput[] = terrainMethodIds(p).map((id): ProcessingOpInput => {
    const executed = p.execution ? executedMethodParams(p.execution, id) : null;
    if (executed) return { method: tag(id), params: executed };
    switch (id) {
      case 'olv.terrain.vrm': {
        const cx = p.complexity!;
        return {
          method: tag(id),
          params: {
            windowCells: cx.vrmWindowCells,
            // Ground metres only when the run knew them — omission is the
            // honest form of "metres unknown", mirroring the null on the block.
            ...(cx.vrmWindowGroundM != null ? { windowGroundM: cx.vrmWindowGroundM } : {}),
          },
        };
      }
      case 'olv.terrain.tpi': {
        const cx = p.complexity!;
        return {
          method: tag(id),
          params: {
            radiusCells: cx.tpiRadiusCells,
            ...(cx.tpiRadiusGroundM != null ? { radiusGroundM: cx.tpiRadiusGroundM } : {}),
            zUnit: cx.zUnit,
          },
        };
      }
      case 'olv.terrain.slope-horn':
        return {
          method: tag(id),
          params: {},
          note: 'fixed 3×3 stencil; no free parameters',
        };
      // An id whose params the provenance does not carry: bind nothing, say so.
      default:
        return { method: tag(id), params: {}, note: PARAMS_NOT_CAPTURED_NOTE };
    }
  });
  // The contour geometry method (Contour Studio stamps it as an `id@version`
  // tag) is a genuine processing step of the exported artifact, appended after
  // the surface/validation ops it consumes. Interval and shape style are the
  // final parameters this provenance carries for it.
  if (p.contourMethod) {
    const capturesTolerance = p.contourGeneralizeToleranceCells != null;
    const params: Record<string, string | number> = {
      // In the source vertical unit, named by `intervalUnit`.
      ...(p.contourIntervalM != null ? { interval: p.contourIntervalM, intervalUnit: p.contourIntervalUnit ?? 'unknown' } : {}),
      // Only when thinning moved the emitted spacing off the request; the op's
      // `interval` always names the levels the artifact contains.
      ...(p.contourRequestedIntervalM != null
        ? { requestedInterval: p.contourRequestedIntervalM }
        : {}),
      ...(p.contourStyle ? { style: p.contourStyle } : {}),
      // The exact per-purpose generalization tolerance (cells) — so a generalized
      // deliverable is self-describing and two purposes are distinguishable from
      // provenance alone. Present only when the generalize pass actually ran.
      ...(capturesTolerance
        ? { generalizeToleranceCells: p.contourGeneralizeToleranceCells as number }
        : {}),
      ...(p.contourLinesSimplifiedLess ? { linesSimplifiedLess: p.contourLinesSimplifiedLess } : {}),
    };
    ops.push({
      method: p.contourMethod,
      params,
      // Only the legacy path (a generalize method whose tolerance was not
      // captured) carries the honest "not captured" caveat; once the tolerance is
      // recorded the params ARE the description.
      ...(p.contourMethod.includes('generalize') && !capturesTolerance
        ? { note: 'generalization tolerance band not captured in this slice' }
        : {}),
    });
  }
  return buildProcessingManifest({
    build: p.build,
    source: p.source,
    ops,
    // A cloud that never carried an acquisition grid records nothing here, which
    // is not the same as recording that its identity is intact.
    sourceTopology: sourceTopologyRecord(organizedRange),
    sourceInterpretation: p.sourceInterpretation,
  });
}

/** Format a metre value at 2 dp, or an em-dash when absent. */
function fmtM(v: number | null | undefined): string {
  return v != null && Number.isFinite(v) ? `${v.toFixed(2)} m` : '—';
}

const KEY_WIDTH = 18;
export function kv(key: string, value: string): string {
  // Keys wider than the column still need a gutter, or the stamp jams into
  // "NVA-style (95%, hold-out)0.27 m".
  return `${key.padEnd(Math.max(KEY_WIDTH, key.length + 2))}${value}`;
}

/** The contour interval with its unit, as every text export prints it. */
export function contourIntervalText(p: Pick<ExportProvenance, 'contourIntervalM' | 'contourIntervalUnit' | 'contourIntervalMetres'>): string {
  if (p.contourIntervalM == null) return 'none';
  if (p.contourIntervalUnit && p.contourIntervalUnit !== 'unknown') {
    // The metres beside a foot interval tell the US survey foot from the international one.
    const us = p.contourIntervalUnit === 'ft' && p.contourIntervalMetres != null && verticalUnitSymbol(p.contourIntervalMetres / p.contourIntervalM) === 'US ft';
    return `${p.contourIntervalM} ${us ? 'US ft' : p.contourIntervalUnit}`;
  }
  return `${p.contourIntervalM} (vertical unit unverified)`;
}

const notPlacedText = sourceCrsNotPlacedText;

/**
 * The provenance for a file written in the local frame (no world origin): its
 * coordinates are offsets and its heights recentred, so every text stamp names
 * the scan's CRS as the source, not placed, as the DEM README does.
 */
export function notPlacedProvenance(p: ExportProvenance): ExportProvenance {
  return p.notPlaced ? p : { ...p, notPlaced: true };
}

/** The Horizontal CRS value every text stamp prints. */
export function horizontalCrsText(p: Pick<ExportProvenance, 'horizontalCrs' | 'notPlaced'>, notPlaced = p.notPlaced === true): string {
  return notPlaced && p.horizontalCrs !== 'not georeferenced' ? notPlacedText(p.horizontalCrs) : p.horizontalCrs;
}

/** The Vertical datum value every text stamp prints. */
export function verticalDatumText(p: Pick<ExportProvenance, 'verticalDatum' | 'notPlaced'>, notPlaced = p.notPlaced === true): string {
  return notPlaced && p.verticalDatum !== 'unknown' ? datumNotPlacedText(p.verticalDatum) : p.verticalDatum;
}

/**
 * The source digest, input digest, CRS origin and any coarse source
 * coordinate step as the text stamps print
 * them, each with the GDAL_METADATA item name a GeoTIFF carries it under. A
 * digest that is absent gives its reason, as the README does.
 */
export function provenanceDigestFacts(
  p: ExportProvenance,
  opts?: { readonly notPlaced?: boolean },
): ReadonlyArray<{ readonly key: string; readonly item: string; readonly value: string }> {
  const local = opts?.notPlaced ?? p.notPlaced === true;
  const originKnown = p.crsOrigin.name !== 'unknown' || p.crsOrigin.epsg !== 'unknown';
  const origin = crsSourceSentence(p.crsOrigin);
  return [
    { key: 'Source SHA-256', item: 'SOURCE_SHA256', value: sourceSha256Text(p) },
    { key: 'Input SHA-256', item: 'INPUT_SHA256', value: p.analysisInputSha256 ?? INPUT_NOT_RECORDED_NOTE },
    { key: 'CRS origin', item: 'CRS_ORIGIN', value: originKnown && local ? notPlacedText(origin) : origin },
    ...(p.sourceStep ? [{ key: 'Source step', item: 'SOURCE_COORDINATE_STEP', value: sourceStepValue(p.sourceStep) }] : []),
  ];
}

/** {@link provenanceDigestFacts} as dataset-level GDAL_METADATA items. */
export function provenanceGeoTiffMetadata(
  p: ExportProvenance,
  opts?: { readonly notPlaced?: boolean },
): GeoTiffMetadataItem[] {
  return provenanceDigestFacts(p, opts).map((f) => ({ name: f.item, value: f.value }));
}

/**
 * Render the provenance as plain `Key  Value` lines for text stamps (DXF 999
 * comments, SVG metadata, the DEM README). The wording is identical to the
 * structured {@link provenanceJson} so every format agrees verbatim.
 */
export function provenanceLines(p: ExportProvenance, opts?: { readonly notPlaced?: boolean }): string[] {
  const contourIntervalValue = contourIntervalText(p);
  // A local-frame package holds no CRS: name the scan's CRS as its source, not
  // as the frame the files are placed in, as the README's Frame line does.
  const local = opts?.notPlaced ?? p.notPlaced === true;
  const lines: string[] = [
    kv('Software', `${p.software} ${p.softwareVersion}`),
    kv('Build', p.build),
    kv('Metric version', p.metricVersion),
    kv('Generated', p.generated),
    kv('Source', p.source ?? 'unknown'),
    ...(p.sourceCredit ? [kv('Source credit', p.sourceCredit)] : []),
    kv('Horizontal CRS', horizontalCrsText(p, local)),
    kv('Vertical datum', verticalDatumText(p, local)),
    kv('Coverage', coverageValue(p)),
    kv('Analysed basis', p.analysedBasisLine),
    ...((u) => (u ? [kv('Up axis', u)] : []))(upAxisLine(p.analysedBasis)),
    ...(p.selectedArea ? [kv('Selected area', selectedAreaText(p.selectedArea))] : []),
    kv('Interpretation', interpretationLevelText(p.sourceInterpretation.interpretationLevel)),
    kv('Data basis', p.sourceInterpretation.dataBasis),
    ...provenanceDigestFacts(p, { notPlaced: local }).map((f) => kv(f.key, f.value)),
    kv('Contour interval', contourIntervalValue),
    kv('Contour style', p.contourStyleLabel),
    ...(p.contourLinesSimplifiedLess ? [kv('Lines simplified less', String(p.contourLinesSimplifiedLess))] : []),
    kv('Surface quality', p.surfaceQuality),
    // The "Tier — reason" formatting is the readiness engine's, so this stamp
    // and the Terrain Intelligence Report row can never word the verdict apart.
    kv('Export readiness', readinessLine(p.exportReadiness, p.exportReason)),
    kv('Random hold-out RMSEz', p.accuracy ? fmtM(p.accuracy.rmseZM) : 'unknown'),
    // "-style (hold-out)": the stamp states the figures' true strength —
    // ASPRS 2014 FORMULAS on internally withheld points, not independent
    // checkpoints (see verticalAccuracy.ts for the honesty boundary).
    kv('NVA-style (95%, hold-out)', p.accuracy ? fmtM(p.accuracy.nvaM) : 'unknown'),
    kv('VVA-style (95th pct, hold-out)', p.accuracy ? fmtM(p.accuracy.vvaM) : 'unknown'),
    // A density REFERENCE, not a quality-level grade: it names the 3DEP
    // nominal-pulse-density floor the measured ground-return density clears.
    // Ground-return density is not a pulse-density determination.
    kv(
      'USGS density ref',
      p.accuracy && p.accuracy.usgsDensityReferenceFloor !== 'none'
        ? `${p.accuracy.usgsDensityReferenceFloor} density floor (reference)`
        : densityRefNoteFor(p.accuracy) ?? 'unknown',
    ),
    // Ground-return density over the covered cells (measured and interpolated),
    // stride-scaled, not the scan's all-returns point density.
    kv(
      'Ground density',
      p.pointDensityPerM2 != null ? `${groundDensityText(p.pointDensityPerM2)} pts/m²` : 'unknown',
    ),
  ];
  // Coordinate-transform disclosure — present ONLY when the export path
  // reprojected (p.transform set). Each line carries a real value: the operation
  // always, the datum realization / epoch / accuracy only when known, so a
  // reader never sees a fabricated figure. Absent entirely for the common
  // build-in-source-CRS terrain export.
  if (p.transform) {
    const t = p.transform;
    lines.push(kv('Transform operation', t.operation));
    if (t.sourceRealization) lines.push(kv('Source realization', t.sourceRealization));
    if (t.targetRealization) lines.push(kv('Target realization', t.targetRealization));
    lines.push(
      kv(
        'Transform accuracy',
        t.accuracyMetres != null
          ? `≈ ${t.accuracyMetres} m (datum-shift estimate, not survey-grade)`
          : 'not characterised (no cross-datum leg or unknown datums)',
      ),
    );
    if (t.coordinateEpoch != null) {
      lines.push(kv('Coordinate epoch', String(t.coordinateEpoch)));
    }
  }
  // Derived complexity (v0.5.4): metric, window/radius in cells AND ground
  // metres, Z units and the convention note — reproducible parameters, worded
  // identically to the panel/card (the texts are the same strings).
  if (p.complexity) {
    lines.push(
      kv('Ruggedness (VRM)', p.complexity.vrmText),
      kv('Landform (TPI)', p.complexity.tpiText),
      kv('Convention', p.complexity.convention),
      kv('Complexity conf.', `${p.complexity.confidence}/100 (derived from data support)`),
    );
  }
  if (p.classScope) lines.push(kv('Class scope', p.classScope));
  // The registered methods (id@version) that produced these figures, so a reader
  // can trace each number to the algorithm and revision behind it.
  const record = analysisRecordFromProvenance(p);
  lines.push(
    kv('Methods', record.methods.map(methodTag).join(', ') || (p.execution ? 'none ran' : 'not recorded')),
    kv('Record', `schema ${record.schemaVersion} · ${record.contentHash}`),
  );
  // The verify-only processing manifest: op count + shortened chain head so a
  // reader can match this stamp against the full manifest in the JSON
  // metadata (or a session file) and confirm the record is intact. Twelve hex
  // digits (48 bits) is ample for eyeball matching; the full head lives in
  // the structured form.
  const manifest = processingManifestFromProvenance(p);
  lines.push(
    kv(
      'Manifest',
      `schema ${manifest.schemaVersion} · ${manifest.head.slice(0, 12)} · ${manifest.ops.length} ops · verifiable`,
    ),
    kv('Note', p.notSurveyGrade),
    kv('Evidence', p.evidenceResolution?.note ?? EVIDENCE_GATE_NOTE),
  );
  // Scope-aware evidence disclosure — present only when the path assessed
  // applicability. Names the baseline vs effective level, the matched study (or
  // "none"), and the resolution state, so a reader sees no silent out-of-scope
  // promotion. Absent entirely for the common context-free export.
  if (p.scopedEvidence) {
    const s = p.scopedEvidence;
    lines.push(
      kv(
        'Scoped evidence',
        `${s.resolutionState}; baseline ${s.baselineEvidence ?? 'unregistered'} → effective `
          + `${s.effectiveEvidence ?? (s.resolutionState === 'external-evidence-out-of-scope' ? (s.claimId === 'DTM' ? dtmCellsEvidenceText(s.dtmGrid) : 'not covered by the registered studies') : 'unregistered')}; study ${s.matchedScopedStudy ?? 'none'}`,
      ),
    );
  }
  // The evidence-gate permit that authorised this file (§19). Absent only for a
  // non-gated path; a gated contour export always carries its decision here.
  if (p.exportPermit) {
    const perm = p.exportPermit;
    // The watermark is named only when it says more than the label: an
    // exploratory permit's mark is the label's own word in capitals.
    const mark = perm.watermark && perm.watermark.toLowerCase() !== perm.label.toLowerCase() ? perm.watermark : null;
    lines.push(kv('Export permit', mark ? `${perm.label}: ${mark}` : perm.label));
  }
  return lines;
}

/**
 * Render the provenance as a structured record for the GeoJSON `metadata`
 * member. The human-readable values (CRS, datum, style label, verdicts,
 * accuracy) match {@link provenanceLines} exactly.
 */
export function provenanceJson(p: ExportProvenance): Record<string, unknown> {
  return {
    software: p.software,
    softwareVersion: p.softwareVersion,
    build: p.build,
    metricVersion: p.metricVersion,
    generated: p.generated,
    source: p.source,
    ...(p.sourceCredit ? { sourceCredit: p.sourceCredit } : {}),
    ...(p.sourceStep ? { sourceCoordinateStep: { ...p.sourceStep, text: sourceStepValue(p.sourceStep) } } : {}),
    horizontalCrs: horizontalCrsText(p),
    crsKnown: p.crsKnown,
    // Coordinates are local offsets and heights recentred: the CRS above is the source's, not the file's.
    ...(p.notPlaced ? { localFrame: true } : {}),
    verticalDatum: p.verticalDatum,
    ...(p.notPlaced && p.verticalDatum !== 'unknown' ? { verticalDatumText: verticalDatumText(p) } : {}),
    datumKnown: p.datumKnown,
    gridExtent: p.gridExtent,
    coverageMode: p.coverageMode,
    analysedBasis: p.analysedBasis,
    analysedBasisLine: p.analysedBasisLine,
    sourceInterpretation: p.sourceInterpretation,
    sourceSha256: p.sourceSha256,
    sourceSha256Note: p.sourceSha256Note,
    analysisInputSha256: p.analysisInputSha256,
    crsOrigin: p.crsOrigin,
    // `contourInterval` is in `contourIntervalUnit`; `contourIntervalM` is
    // always metres (null when the unit is unknown).
    contourInterval: p.contourIntervalM,
    contourIntervalM: p.contourIntervalMetres ?? (p.contourIntervalUnit === 'm' ? p.contourIntervalM : null),
    contourRequestedInterval: p.contourRequestedIntervalM,
    contourIntervalUnit: p.contourIntervalUnit ?? null,
    contourStyle: p.contourStyle,
    contourStyleLabel: p.contourStyleLabel,
    ...(p.contourLinesSimplifiedLess ? { contourLinesSimplifiedLess: p.contourLinesSimplifiedLess } : {}),
    contourMethod: p.contourMethod,
    deliverablePurpose: p.deliverablePurpose,
    surfaceQuality: p.surfaceQuality,
    exportReadiness: p.exportReadiness,
    exportReason: p.exportReason,
    accuracy: p.accuracy
      ? {
          rmseZM: p.accuracy.rmseZM,
          nvaM: p.accuracy.nvaM,
          vvaM: p.accuracy.vvaM,
          usgsDensityReferenceFloor: p.accuracy.usgsDensityReferenceFloor,
          // The text surfaces qualify these in the label itself ("NVA-style
          // (95%, hold-out)", "USGS density ref: >= QL2 floor"). A JSON key
          // cannot, and a consumer reading `nvaM` has nothing telling it the
          // figure is not an ASPRS checkpoint result — so the qualifier is a field.
          basis: ACCURACY_BASIS_NOTE,
        }
      : null,
    // The record is already plain data — copy it wholesale (fresh caveats
    // array so the JSON owns its own copy).
    complexity: p.complexity ? { ...p.complexity, caveats: [...p.complexity.caveats] } : null,
    pointDensityPerM2: p.pointDensityPerM2,
    measuredCells: p.measuredCells,
    totalCells: p.totalCells,
    ...(p.selectedArea ? { selectedArea: { ...p.selectedArea } } : {}),
    ...(p.execution ? { execution: p.execution } : {}),
    classScope: p.classScope,
    warnings: [...p.warnings],
    notSurveyGrade: p.notSurveyGrade,
    evidence: p.evidenceResolution?.note ?? EVIDENCE_GATE_NOTE,
    // Scope-aware evidence block — emitted ONLY when applicability was assessed
    // (the key is absent otherwise, keeping the common export byte-identical).
    // Never promotes above baseline unless a registered study envelope matched.
    ...(p.scopedEvidence
      ? {
          scopedEvidence: {
            claimId: p.scopedEvidence.claimId,
            baselineEvidence: p.scopedEvidence.baselineEvidence,
            effectiveEvidence: p.scopedEvidence.effectiveEvidence,
            matchedScopedStudy: p.scopedEvidence.matchedScopedStudy,
            applicabilityVerdict: p.scopedEvidence.applicabilityVerdict,
            resolutionState: p.scopedEvidence.resolutionState,
            methodDigest: p.scopedEvidence.methodDigest,
          },
        }
      : {}),
    exportPermit: p.exportPermit
      ? {
          status: p.exportPermit.status,
          label: p.exportPermit.label,
          watermark: p.exportPermit.watermark,
          caveats: [...p.exportPermit.caveats],
        }
      : null,
    // The coordinate-transform disclosure (null when the path reprojected
    // nothing). Copied field-by-field so the JSON owns its own object; absent
    // datum/realization fields stay absent (never fabricated), and the
    // accuracy/epoch are the honest `null` when unknown.
    transform: p.transform
      ? {
          operation: p.transform.operation,
          accuracyMetres: p.transform.accuracyMetres ?? null,
          coordinateEpoch: p.transform.coordinateEpoch ?? null,
          ...(p.transform.sourceDatum ? { sourceDatum: p.transform.sourceDatum } : {}),
          ...(p.transform.targetDatum ? { targetDatum: p.transform.targetDatum } : {}),
          ...(p.transform.sourceRealization
            ? { sourceRealization: p.transform.sourceRealization }
            : {}),
          ...(p.transform.targetRealization
            ? { targetRealization: p.transform.targetRealization }
            : {}),
        }
      : null,
    // The canonical analysis record (PR3): the single structure every output can
    // derive from — build, CRS, registered methods, evidence verdict, a summary,
    // and a build-stable content fingerprint.
    record: scientificRecordJson(analysisRecordFromProvenance(p)),
    // The verify-only processing manifest (R5): the ordered, hash-chained
    // record of the methods + final parameters behind this artifact. Copied
    // field-by-field (fresh ops array, fresh params objects) so the JSON owns
    // its own data, like the record and complexity blocks above. Verification
    // is `verifyProcessingManifest` in src/science/processingManifest.ts.
    processingManifest: (() => {
      const m = processingManifestFromProvenance(p);
      return {
        schemaVersion: m.schemaVersion,
        build: m.build,
        source: m.source,
        ops: m.ops.map((op) => ({ ...op, params: { ...op.params } })),
        head: m.head,
      };
    })(),
  };
}

/** The coverage word, qualified when the analysis read a subsample, so a bare "full" never stands beside it. */
export function coverageValue(p: { readonly coverageMode: string; readonly sourceInterpretation: { readonly dataBasis: string } }): string {
  return p.coverageMode === 'full' && p.sourceInterpretation.dataBasis === 'sampled' ? 'full (analysis subsample)' : p.coverageMode;
}
