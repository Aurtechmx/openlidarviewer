/**
 * analyseContours.ts
 *
 * Integration facade — composes the whole pure-data pipeline
 * into one call so the UI layer (or a worker) has a single, testable
 * entry point and never re-implements the sequencing. This is the seam
 * the AnalysePanel and the contour worker call; everything it returns is
 * already honest (confidence measured, validated, interval gated).
 *
 * Flow: classify ground → rasterise DTM → per-cell confidence →
 * hold-out validation + calibration → gate intervals against the
 * measured RMSE → contour at the chosen interval → stitch → style →
 * build export model → tally evidence.
 *
 * The pipeline is split into two pure halves so the heavy work is never
 * redone when only the contour interval changes:
 *
 *   - {@link computeTerrainCore} runs everything that depends ONLY on the
 *     points + ground/grid/CRS parameters (classification, ground filter,
 *     DTM raster + hardening, void fill, hold-out validation, confidence
 *     calibration, the interval gate itself, quality + scoring, surface
 *     models). Its result is cacheable across interval changes.
 *   - {@link contoursFromCore} runs only the interval-dependent stages
 *     (the interval CHOICE, contours → stitch → style → smooth → labels →
 *     feature model → tally, and the requested-interval-aware grid
 *     recommendation).
 *
 * {@link analyseContours} is the composition of the two, so its public
 * result is byte-identical to the single-pass implementation.
 *
 * Input: a Float32Array of XYZ triples (length 3N) is the preferred,
 * zero-copy-friendly entry; `TerrainPoint[]` is still accepted for
 * existing callers. The typed-array form is boxed into points ONCE inside
 * the core, so an interval re-run never re-boxes.
 *
 * Pure data: no DOM, no three.js, no I/O. Deterministic.
 */

import type { TerrainPoint } from '../TerrainContracts';
import {
  classifyGroundSmrf, DEFAULT_MAX_WINDOW_CELLS,
  groundFromTrustedClassification,
  type GroundFilterParams,
  type GroundFilterResult, type GridExtent, type GridExtentOption,
  type VerticalAxis,
} from '../ground/groundFilter';
import { rasterizeDtm, type DtmAggregation } from '../ground/rasterizeDtm';
import { synthesisedNeighbourMask } from '../ground/terrainDerivatives';
import type { DtmGrid } from '../ground/cellConfidence';
import { buildSurfaceFromRaster, LIVE_INTERPOLATION } from '../ground/surfaceFromRaster';
import { LIVE_DTM_AGGREGATION } from '../ground/liveDtmConstants';
import { resolveGroundTrust } from '../ground/groundTrust';
import { computeCellMetrics, type CellMetricsSummary } from '../quality/cellMetrics';
import { terrainQualityScore, type TerrainQualityScore } from '../quality/terrainQualityScore';
import { demAccuracyStandards, type DemAccuracyStandards } from '../quality/demAccuracyStandards';
import {
  buildDsm,
  surfaceStats,
  heightAboveGround,
  type SurfaceGrid,
  type SurfaceSampleBasis,
  type SurfaceStats,
  type CanopyHeight,
} from '../surface/buildDsm';
import {
  slopeStats,
  type SlopeStats,
  type HillshadeResult,
} from '../surface/hillshade';
import { getTerrainRasterEngine } from '../engine/TerrainRasterEngine';
import {
  horizontalCellMetresXY,
  metresPerDegreeLatitude,
  metresPerDegreeLongitude, assertGeographicLatitudeSupported, gridUnitToMetres, gridGeometryInMetres,
} from '../ground/horizontalScale';
import { alignedClasses, excludeNonGroundClasses, isNoiseClass, HIGH_NOISE_CLASS, NO_CLASS_CODE, NOISE_CLASSES } from '../ground/classificationFilter';
import {
  areaDespiked, areaGroundCounts, areaMedianCount, areaWindow, cropCells, cropDtm, subsetFlags, workingExtent, type AreaReport,
} from '../ground/areaReport';
import type { GroundEvidence } from '../groundEvidence';
import { finitePlanBounds, frameGroundless, measureGroundEvidence } from '../ground/planFrame';
import { terrainExecution, type TerrainExecution } from '../ground/terrainExecution';
import { holdoutValidateDtm } from '../validate/holdoutRmse';
import { makeTrainOnlyReclassifier } from '../validate/trainOnlyReclassify';
import { splitReliability, type ReliabilitySplit } from '../validate/reliabilitySplit';
import { spatialBlockHoldout, type SpatialBlockResult } from '../validate/spatialBlockHoldout';
import { DtmSurfaceModel } from '../validate/dtmSurfaceModel';
import { axisGetters } from '../ground/axisGetters';
import { checkConfidenceOrdering } from '../validate/calibrationCheck';
import { fitConfidenceCalibration, tagDeliveredCells, applyConfidenceCalibration } from '../validate/calibrateConfidence';
import {
  tallyDtmCellStatus,
  type CellStatusTally,
} from '../quality/dtmCellStatus';
import { evaluateDtmQuality, type DtmQualityInput, type DtmQualityReport } from '../quality/dtmQualityGate';
import { recommendGrid, type GridRecommendation } from '../quality/recommendGrid';
import type { ConfidenceOrderingResult, ValidationReport } from '../validate/ValidationReport';
import {
  gateAtLevelOrigin,
  gateIntervals,
  namedVerticalUnit,
  type IntervalGateParams,
  type IntervalGateResult,
} from './intervalGate';
import { contoursAt, type ContourSet } from './contoursAt';
import { stitchContourSet, type StitchedLevel } from './stitchContours';
import { styleLevels, type ContourStyleResult } from './contourStyle';
import { buildFeatureModel, type ContourFeatureModel } from './contourFeatureModel';
import { tallyContourSet, type GradeTally } from './evidenceGrade';
import {
  styleContourLayer,
  defaultContourShapeStyle,
  GENERALIZE_EPS_CELLS,
  type ContourShapeStyle,
} from './contourShapeStyle';
import type { ContourGeneralizeMode } from './terrainAwareTolerance';
import { DASHED_LABEL_FLOOR, placeLabels, type ContourLabel } from './labelPlacement';
import { computeVerticalAccuracy, type VerticalAccuracy } from '../validate/verticalAccuracy';
import { pointsSha256 } from '../../science/pointsSha256';
import type { SourceCoordinateStep } from '../../io/sourceCoordinateStep';
import {
  summariseTerrainComplexity,
  type TerrainComplexitySummary,
} from '../complexity/complexitySummary';

/**
 * Core (interval-independent) options for {@link computeTerrainCore}. These
 * are exactly the parameters the heavy pipeline depends on — none of them
 * change when only the contour interval is re-picked.
 */
export interface TerrainCoreParams extends GridExtentOption {
  /**
   * Set by a drawn-area run: the points hold a margin round the area, and only
   * the area's cells and points are reported. Needs {@link gridExtent}.
   */
  readonly areaReport?: AreaReport;
  /** DTM / contour grid cell size, source linear units. Must be > 0. */
  readonly cellSizeM: number;
  /**
   * Ground-filter overrides (sensible defaults otherwise). Cell sizing stays
   * pipeline-owned: `cellSizeZUnits` is derived from `cellSizeM` and the CRS
   * units in {@link resolveGroundFilterParams}, never caller-supplied.
   */
  readonly ground?: Partial<
    Omit<GroundFilterParams, 'cellSizeM' | 'cellSizeZUnits' | 'verticalAxis' | 'gridExtent'>
  >;
  /** Horizontal CRS (required for usable exports; warns when null). */
  readonly crs?: string | null;
  /**
   * Name of the local frame the scan declares (a WKT LOCAL_CS or ENGCRS) when
   * `crs` is null. The texts then say local frame, not CRS unknown.
   */
  readonly localFrameName?: string | null;
  /** Numeric EPSG codes from the resolver — see DtmGrid. */
  horizontalEpsg?: number | null;
  verticalEpsg?: number | null;
  /**
   * True when the horizontal frame is geographic (degrees), so slope and
   * hillshade can convert the cell size to metres. Default false (projected).
   */
  readonly isGeographic?: boolean;
  /**
   * Representative latitude of the grid (its centre), in degrees, for a
   * geographic frame — the WORLD latitude (render-recentred local Y plus the
   * cloud's world origin), never the recentred local Y itself (which is ≈ 0,
   * silently degrading cos φ to 1). A degree of longitude spans
   * about `cos φ` times a degree of latitude (both from the WGS84 series in
   * horizontalScale.ts), so slope/aspect/hillshade and per-cell
   * densities scale the E–W axis by cos φ — at 60° latitude an uncorrected
   * estimate overstates the E–W run ~2×. Null / omitted keeps the isotropic
   * (cos φ = 1) estimate; ignored entirely for projected frames.
   */
  readonly latitudeDeg?: number | null;
  /**
   * Metres per source vertical unit (1 for metre data, ~0.3048 for feet). The
   * hold-out RMSE is reported in metres using this, so the quality score and
   * the "Vertical RMSE … m" readout are correct for feet-based CRSs. Default 1.
   */
  readonly verticalUnitToMetres?: number;
  /**
   * Whether the frame actually RESOLVED a vertical scale, stated separately from
   * the factor above. The live runner supplies the factor under the GeoTIFF
   * policy, which for an unresolved frame is the inert placeholder 1, because
   * the raster geometry (thresholds, despike floor, cell floors) must stay
   * self-consistent whatever the unit is. That is the right factor for
   * geometry and the wrong evidence for a claim: deriving "resolved" from the
   * factor's finiteness made every unit-withholding branch in this analysis
   * unreachable from the application, which never passes an undefined factor.
   * When omitted, the factor test stands in, which is what direct-call tests
   * exercise.
   */
  readonly verticalScaleKnown?: boolean;
  /** Same statement for the horizontal scale; see {@link verticalScaleKnown}. */
  readonly horizontalScaleKnown?: boolean;
  /**
   * Metres per source horizontal unit (1 for metre data, ~0.3048 for feet).
   * Densities, cell areas and slope runs are scaled by this so a feet-based
   * projected CRS reports genuine pts/m² and correct slope, mirroring
   * `verticalUnitToMetres` on the Z axis. Ignored when `isGeographic` (the
   * metres-per-degree scale is used instead). Default 1. */
  readonly horizontalUnitToMetres?: number;
  /** Vertical datum. */
  readonly verticalDatum?: string | null;
  /** Vertical axis of the source frame. Default 'z'. */
  readonly verticalAxis?: VerticalAxis;
  /**
   * Per-point ASPRS classification, index-aligned with the points. When
   * present, vegetation / building / noise returns are dropped before ground
   * filtering so the bare-earth surface never anchors to canopy or rooftops.
   * The DSM (top surface, for above-ground height) still uses the full cloud.
   */
  readonly classification?: ReadonlyArray<number> | Uint8Array;
  /**
   * Trust an authoritative ground classification instead of re-deriving one
   * with SMRF. When the caller already carries a usable ASPRS class-2 (ground)
   * set — a survey-delivered bare-earth cloud, or the lasso editor's ground
   * assignment — the DTM should be rasterised straight from those points, so
   * every ground node is a MEASURED cell and steep-slope ground SMRF's
   * progressive opening would drop stays exact. Interpreted as:
   *   - `true`  — force trust: use the class-2 points as the ground set and
   *               skip SMRF (falls back to SMRF with a warning if no class-2
   *               points are present).
   *   - `false` — never trust: always run SMRF (the historical behaviour).
   *   - omitted — AUTO: trust only when a class-2 set of sufficient size is
   *               present AND every ground candidate (after dropping
   *               vegetation/building/noise) is class-2, i.e. the cloud is
   *               fully ground-classified. This keeps mixed clouds (some
   *               unclassified ground) on the SMRF path, so unclassified
   *               ground is never silently dropped.
   * The RAW-cloud path (no `classification`) is byte-unchanged: with no
   * classification there is no class-2 set, so auto never engages.
   */
  readonly trustGroundClassification?: boolean;
  /** ASPRS classes to exclude before ground filtering. Default veg/building/noise. */
  readonly excludeClasses?: ReadonlyArray<number>;
  /** Hold-out PRNG seed for reproducible validation. Default 1. */
  readonly holdoutSeed?: number;
  /**
   * Scan-points per analysed point — `totalPoints / sampledPoints` from the
   * gather that strided the cloud down to this input. Per-cell densities (and
   * the USGS Quality Level graded from them) are multiplied by this so they
   * describe the SCAN, not the subsample: a stride-50 gather otherwise reports
   * a density 50× too low and an unfairly failing QL. Default 1 (input is the
   * full cloud, or the stride is unknown — density then describes the analysed
   * sample only). Coverage/confidence/RMSE are NOT scaled: they genuinely
   * measure the analysed points.
   */
  readonly samplePointScale?: number;
  /**
   * True when the analysed points are the currently-resident subset of a
   * still-streaming cloud (COPC/EPT), not the whole scan. The grid coverage
   * still reads 'full' (the resident nodes span the extent), but the DATA is
   * partial, so the surface coverageMode is reported as 'resident-only' and the
   * verdict reads "Preliminary" rather than a final 'Limited'. Default false.
   */
  readonly residentOnly?: boolean;
  /**
   * True when the points handed to this core are a strided subsample of a
   * larger static source (`StridedTerrainSample.sampled`), not the resident
   * subset of a stream. Same override as `residentOnly` above, for a
   * different cause: a static file whose points were strided down (by the
   * display budget, or by `gatherWithheldAwareTerrainCore`'s own re-decode)
   * is a sample of the WHOLE dataset, not a partial view of a live stream, so
   * it stamps `'sampled'` rather than `'resident-only'`. Without this, a DTM
   * built from a strided re-decode reads `coverageMode: 'full'` from
   * `rasterizeDtm` (which has no notion of stride) and disagrees with every
   * other surface (Contour Studio, the classification/surface capability
   * checks) that already reads the true stride off the same gather. Default
   * false.
   */
  readonly sampled?: boolean;
  /**
   * What the gather declared about Withheld points (see `DtmGrid`). The core
   * never filters on it; it stamps it on the DTM so every product read from
   * the surface can say which points it rests on.
   */
  readonly withheldExcluded?: boolean | null;
  /** Sampled points the gather left out as Withheld. */
  readonly withheldExcludedCount?: number;
  /**
   * Per-cell aggregation for the LIVE DTM. Default `'median'` (see
   * {@link LIVE_DTM_AGGREGATION}): the 50th percentile is outlier-resistant, so
   * a single high (vegetation) or low (multipath) ground return in a cell no
   * longer drags the cell's elevation the way the arithmetic mean did. The
   * hold-out validation rebuilds its DTM with the SAME aggregation, so the
   * reported RMSE measures the surface the user actually receives.
   */
  readonly aggregation?: DtmAggregation;
  /**
   * Void-fill method for the delivered surface. Default
   * {@link LIVE_INTERPOLATION}. Set only by the DEM sensitivity ensemble
   * (demSensitivity.ts, member 3); the interactive analysis never sets it.
   */
  readonly interpolation?: 'idw' | 'geodesic';
  /** Search-step ceiling of the geodesic fill; the fill's own default when omitted. */
  readonly geodesicNodeBudget?: number;
}

/**
 * The per-cell aggregation the live pipeline uses for the delivered DTM.
 *
 * Switched mean → median as a robustness upgrade: the mean lets one outlier
 * ground return (a high vegetation hit or a low multipath blunder) pull a
 * cell's elevation, whereas the median (breakdown point 50 %) rejects it. The
 * hold-out validation rasterises with this same value so the validated surface
 * is byte-for-byte the surface that ships, and the DEM provenance reports it.
 */
// Sourced from the shared, dependency-free constants module so the method
// descriptor (`science/liveDtmDescriptor`) reads the SAME literal without
// importing this heavy pipeline. See {@link LIVE_DTM_AGGREGATION}.

/**
 * Fraction of derivative cells built on a synthesised neighbour above which the
 * surface stage says so out loud.
 *
 * Not zero, deliberately. EVERY raster has an outer ring, so an unconditional
 * warning would fire on every scan and carry no information; on a 1000x1000 grid
 * the ring really is 0.4% and saying so would be noise. It stops being noise on a
 * small or void-riddled grid, where a visible share of the slope, aspect and
 * hillshade is estimated rather than measured. 5% is the point at which the ring
 * (or a hole halo) is a twentieth of the product — roughly a grid under 80 cells
 * on a side, or any grid with appreciable voids.
 */
const SYNTHESISED_WARN_FRACTION = 0.05;

/**
 * Interval-dependent options for {@link contoursFromCore}. Re-picking any of
 * these is cheap because the core is reused unchanged.
 */
export interface IntervalContourParams {
  /** Explicit contour interval; when omitted, the gate's recommendation is used. */
  readonly intervalM?: number;
  /** Every Nth contour is an index contour. Default 5. */
  readonly indexEvery?: number;
  /**
   * Shape style for the exported contour geometry (honesty-gated). Default
   * `'smooth'` — which reproduces the historical Chaikin ×2 default exactly, so
   * the live on-screen contours are unchanged. Takes precedence over `smooth`.
   */
  readonly shapeStyle?: ContourShapeStyle;
  /**
   * Generalization strength for the 'generalized' shape style, as a fraction of
   * the grid cell (the Douglas–Peucker epsilon is `generalizeToleranceCells ×
   * cell`). Contour Studio purposes set this per purpose so each deliverable
   * generalises at its own bounded tolerance (Survey exact = crisp, Terrain
   * Research light, Engineering moderate, Presentation strong). Ignored for every
   * style but 'generalized'; when omitted the default 0.5 is used, so callers that
   * never set it are byte-unchanged.
   */
  readonly generalizeToleranceCells?: number;
  /**
   * How the 'generalized' style distributes its tolerance across features:
   * 'uniform' (default when omitted, byte-unchanged) or 'terrain-aware' (scaled
   * DOWN per feature, never up). Ignored for every style but 'generalized'.
   */
  readonly generalizeMode?: ContourGeneralizeMode;
  /**
   * Legacy boolean toggle for smoothing. Honoured for back-compat when
   * `shapeStyle` is not given: `false` ⇒ `'crisp'`, otherwise the default
   * `'smooth'`. Prefer `shapeStyle`.
   */
  readonly smooth?: boolean;
  /** Label spacing along index contours, source units. Default 25×cellSize. */
  readonly labelSpacingM?: number;
  /**
   * World elevation of the local Z = 0 plane, so contour levels fall on
   * round world elevations (see `contoursAt`).
   */
  readonly levelOriginZ?: number | null;
}

/** Options for {@link analyseContours} — the union of the two halves. */
export interface AnalyseContoursParams extends TerrainCoreParams, IntervalContourParams {}

/**
 * Provenance of the actual generation run, populated from the real config the
 * pipeline used (not mirrored constants). The DEM README derives its
 * "Generation parameters" section from this so it can never drift from what
 * actually produced the surface.
 */
export interface AnalyseGenerationParams {
  /** Void-fill interpolation method the DTM builder ran with. */
  readonly interpolation: 'idw' | 'geodesic';
  /** The contour shape style applied to the exported geometry. */
  readonly contourStyle: ContourShapeStyle;
  /**
   * Generalization tolerance actually used (cells) for the 'generalized' style —
   * the Douglas–Peucker epsilon as a fraction of the cell size. Null for every
   * other style (crisp/smooth/rounded/semi-geometric do not run the per-purpose
   * generalize pass). Recorded from the real generation config so export
   * provenance names the exact tolerance a deliverable was simplified at, and can
   * never drift from the geometry that shipped.
   */
  readonly generalizeToleranceCells?: number | null;
  /**
   * Contour lines simplified less than the style sets, so that a small ring
   * keeps its area and no line crosses itself or another. Absent when none are.
   */
  readonly contourLinesSimplifiedLess?: number;
  /**
   * True when contour smoothing was applied. Derived as `style !== 'crisp'` and
   * kept for back-compat with any consumer that still reads a boolean.
   */
  readonly smoothing: boolean;
  /** True when the blunder-only despike pass ran before building the surface. */
  readonly despike: boolean;
  /** Per-cell aggregation the DTM raster was built with (e.g. `'median'`). */
  readonly aggregation: DtmAggregation;
}

/**
 * The interval-independent product of the pipeline. Everything here depends
 * only on the points + {@link TerrainCoreParams}; nothing reads the contour
 * interval. Cache one of these and re-run {@link contoursFromCore} for as many
 * intervals as the UI asks for.
 */
export interface TerrainCore {
  readonly dtm: DtmGrid;
  readonly validation: ValidationReport;
  /**
   * Measured-cell empirical reliability (with a Wilson CI) kept separate from
   * interpolated-cell model support, at tolerance τ = the calibration
   * tolerance. Null when there was too little held-out evidence to state one.
   */
  readonly reliabilitySplit: ReliabilitySplit | null;
  /**
   * Spatially-blocked hold-out RMSE (in metres) with a bootstrap CI. NOT a
   * like-for-like contrast with `validation`: that pass re-runs ground
   * classification on the training points only, this one scores against the
   * whole-cloud classification, so the two estimate different quantities and
   * neither is guaranteed the larger. Null when skipped (grid too large to
   * afford the k rebuilds, or too few blocks to split). Diagnostic, not field
   * accuracy.
   */
  readonly blockedAccuracy: SpatialBlockResult | null;
  /**
   * True when the frame stated a usable vertical scale, so every residual-derived
   * figure here (`validation`, `blockedAccuracy`, `accuracyStandards`) is in
   * METRES. False means the residuals stayed in the source Z unit — feet,
   * millimetres, arbitrary scanner units — and no renderer may caption them "m".
   */
  readonly verticalScaleResolved: boolean;
  /** Confidence→error ORDERING check (an honesty gate, not the PAV calibration). */
  readonly confidenceOrdering: ConfidenceOrderingResult;
  /** True when the reported confidence was recalibrated against measured error. */
  readonly confidenceCalibrationApplied: boolean;
  /** Vertical tolerance τ the calibrated confidence is defined against, or null. */
  readonly confidenceToleranceM: number | null;
  /** DTM quality gate verdict (ready / previewOnly / blocked) + metrics + reasons. */
  readonly quality: DtmQualityReport;
  /** Composite 0–100 terrain quality score + weighted component breakdown. */
  readonly qualityScore: TerrainQualityScore;
  /** Per-cell metric rollup: density, completeness, edge risk. */
  readonly cellMetrics: CellMetricsSummary;
  /** Classified vegetation/building/noise returns dropped before ground filtering. */
  /**
   * Share of source returns carrying ASPRS class 0 (created, never classified)
   * or 1 (unclassified), or null when the scan has no classification at all.
   * A file can be fully classified in the sense that every point holds a code
   * and still be almost entirely code 1, which is what a raw airborne tile
   * usually is; the fitness panel needs the measured share rather than the
   * mere presence of the attribute. `groundClassPresent`: any return is ASPRS class 2.
   */
  readonly unclassifiedFraction: number | null; readonly groundClassPresent: boolean;
  readonly excludedByClassification: number;
  /**
   * ASPRS-2014-style hold-out figures (NVA, VVA) plus the USGS 3DEP density
   * REFERENCE. Not a standards determination: the formulas are applied to
   * internally withheld ground points rather than independent checkpoints, and
   * ground-return density is not nominal pulse density.
   */
  readonly accuracyStandards: DemAccuracyStandards;
  /** Surface models: top-surface DSM, height-above-ground, slope, hillshade. */
  readonly surface: {
    readonly dsm: SurfaceStats;
    /** The top-surface DSM itself, on exactly the DTM grid (same origin, cols, rows,
     *  cell size), Z in the DTM's own vertical unit; NaN where a cell has no return. */
    readonly dsmGrid: SurfaceGrid;
    /** The DSM above-ground obstruction reads: `dsmGrid` without ASPRS noise
     *  (classes 7, 18). Null when no noise return was read, so `dsmGrid` is it. */
    readonly obstructionGrid: SurfaceGrid | null;
    /** Which points the obstruction surface rests on. */
    readonly obstructionBasis: SurfaceSampleBasis;
    readonly canopy: CanopyHeight;
    readonly slope: SlopeStats;
    readonly hillshade: HillshadeResult;
    /** Cached Horn gradient grids (slope tangent + aspect in radians) on the
     *  DTM grid, for interactive re-lighting and point sampling. */
    readonly relief: {
      readonly slope: Float32Array;
      readonly aspect: Float32Array;
      /** 1 where the Horn window used a synthesised neighbour (outer ring, or a
       *  hole halo). See `synthesisedNeighbourMask` in ground/terrainDerivatives. */
      readonly synthesised: Uint8Array;
    };
  };
  /** Per-status cell counts (measured / interpolated / empty / lowConfidence / edgeRisk). */
  readonly cellStatusTally: CellStatusTally;
  /**
   * Literature-defined terrain-complexity summary — VRM (Sappington et al.
   * 2007) median + IQR with its window, TPI (Weiss 2001) dominant slope-
   * position class with its radius, both with stated units and a derived
   * confidence. Null when nothing was measurable (no valid cells) — the UI
   * then renders an honest "—". Computed here, in the interval-independent
   * core (worker path), so it never runs on the interactive path.
   */
  readonly complexity: TerrainComplexitySummary | null;
  /** Interval gate (options + recommendation). Interval-independent: it is a
   *  function of cell size, relief and the measured RMSE only. Judged on the
   *  grid's LOCAL elevation bounds; {@link contoursFromCore} re-runs it on
   *  world bounds when a `levelOriginZ` anchors the levels elsewhere. */
  readonly gate: IntervalGateResult;
  /** The inputs {@link gate} (local bounds; null when flat) and {@link quality}
   *  were computed from, so the interval stage can re-gate on world bounds and
   *  re-judge quality without redoing validation. Absent ⇒ the core's own. */
  readonly gateParams?: IntervalGateParams | null;
  readonly qualityInput?: DtmQualityInput;
  /** ASPRS vertical accuracy derived from the validation pass. */
  readonly accuracy: VerticalAccuracy;
  readonly elevationRangeM: number;
  /** Min covered elevation, or NaN when there is no coverage. */
  readonly minZ: number;
  /** Max covered elevation, or NaN when there is no coverage. */
  readonly maxZ: number;
  /** Void-fill method that ran: 'idw' also when the geodesic pass was abandoned. */
  readonly interpolation: 'idw' | 'geodesic';
  /** Ground measured out of the returns read; absent on a hand-built core. */
  readonly groundEvidence?: GroundEvidence;
  /** What the run executed. Absent on a hand-built core. */
  readonly execution?: TerrainExecution;
  /** Per-cell aggregation the live + hold-out DTM rasters used (provenance). */
  readonly aggregation: DtmAggregation;
  /** True when the blunder-only despike pass ran. The trusted authoritative-
   *  classification path deliberately skips it, so this is not always true. */
  readonly despikeApplied: boolean;
  /** Resolved horizontal CRS (echoed for the contour stage + result). */
  readonly crs: string | null;
  /** Resolved vertical datum (echoed for the contour stage + result). */
  readonly verticalDatum: string | null;
  /**
   * Metres per source vertical unit, echoed for the contour stage: DTM
   * elevations (and therefore contour values) are in source units, so an
   * exporter naming that unit needs the factor. Null when unresolved.
   */
  readonly verticalUnitToMetres: number | null;
  /** Resolved grid cell size (source units). */
  readonly cellSizeM: number;
  /** Grid-recommendation geometry inputs (the contour stage adds the
   *  interval-dependent requested-interval term). */
  readonly gridGeometry: {
    readonly pointCount: number;
    readonly widthM: number;
    readonly depthM: number;
    readonly reliefM: number;
    /** Area the ground surface covers, m² (the density's footprint). Absent on an older core. */
    readonly dataAreaM2?: number;
    /**
     * Whether the extents above are genuinely metres.
     *
     * `cellSizeM` is in the SOURCE horizontal unit despite its name, and the
     * raw elevation range is in the source vertical unit. These fields used to
     * carry those numbers unconverted into a recommender that selects from
     * metre ladders, so a US-survey-foot capture was sized about 3.3 times too
     * large and advised accordingly. They are converted now; when no scale
     * resolves, the conversion is an inert 1 and this is false, which withholds
     * the recommendation rather than dressing source units as metres.
     */
    readonly unitResolved: boolean;
  };
  /** Ordered core warnings (classification, ground, despike, void-fill). The
   *  contour stage appends its interval-dependent warnings after these. */
  readonly coreWarnings: ReadonlyArray<string>;
  /**
   * SHA-256 over the exact XYZ the core read (`pointsSha256`), after the
   * gather's filters, Withheld exclusion and clipping. Absent on a core
   * restored from an older payload.
   */
  readonly inputSha256?: string;
}

/**
 * The spatially-blocked cross-validation's parameters, in one place.
 *
 * The terrain report prints them as prose so a reader can reproduce the figure.
 * They were literals here and a sentence there, which is a claim with no
 * producer that can check it: change the block size and the report keeps
 * stating the old one. The report builds its sentence from this object.
 */
export const BLOCKED_CV_PARAMS = {
  /** Block edge, in DTM cells. */
  blockCells: 8,
  folds: 4,
  /** Ground points are strided down to this many before the folds run. */
  pointCap: 20_000,
  /** Grids larger than this skip the blocked pass entirely. */
  cellCap: 250_000,
} as const;

/** Everything the UI needs from one analysis pass. */
export interface AnalyseContoursResult {
  /** The points came from a drawn area (set by the runner). */ readonly drawnArea?: boolean;
  /**
   * The coarsest step of 32-bit source coordinates among the scans read, set by
   * the runner when it passes the 10 mm budget. It caps the surface at Preview.
   */
  readonly sourceStep?: SourceCoordinateStep;
  readonly dtm: DtmGrid;
  readonly validation: ValidationReport;
  /** Measured-cell empirical reliability (Wilson CI) vs interpolated model
   *  support, at τ = the calibration tolerance. Null when unstated. */
  readonly reliabilitySplit: ReliabilitySplit | null;
  /** Spatially-blocked hold-out RMSE (metres) + bootstrap CI, or null when
   *  skipped. Withholds whole blocks rather than scattered points, so it
   *  measures sensitivity to withholding geometry; a larger figure than the
   *  random hold-out is a result of a given run, not a guarantee. The two also
   *  differ in TREATMENT — `validation` re-classifies ground on the training
   *  points only, this scores against the whole-cloud classification — so the
   *  difference between them is not attributable to geometry alone. */
  readonly blockedAccuracy: SpatialBlockResult | null;
  /** Passed through from the core. */
  readonly verticalScaleResolved: TerrainCore['verticalScaleResolved'];
  /** Passed through from the core: SHA-256 of the exact points the analysis read. */
  readonly inputSha256?: string;
  /**
   * Did a HORIZONTAL scale resolve? Densities and areas are per source unit
   * squared until one does, so a consumer that compares a density against a
   * per-square-metre threshold — or prints one — has to read this first.
   * `gridGeometry` itself is core-only, so this is how the fact leaves it.
   */
  readonly horizontalScaleResolved: TerrainCore['gridGeometry']['unitResolved'];
  /** Confidence→error ORDERING check (an honesty gate, not the PAV calibration). */
  readonly confidenceOrdering: ConfidenceOrderingResult;
  /** True when the reported confidence was recalibrated against measured error. */
  readonly confidenceCalibrationApplied: boolean;
  /** Vertical tolerance τ the calibrated confidence is defined against, or null. */
  readonly confidenceToleranceM: number | null;
  /** DTM quality gate verdict (ready / previewOnly / blocked) + metrics + reasons. */
  readonly quality: DtmQualityReport;
  /** Composite 0–100 terrain quality score + weighted component breakdown. */
  readonly qualityScore: TerrainQualityScore;
  /** Per-cell metric rollup: density, completeness, edge risk. */
  readonly cellMetrics: CellMetricsSummary;
  /** Classified vegetation/building/noise returns dropped before ground filtering. */
  /** Passed through unchanged from `TerrainCore`. */
  readonly unclassifiedFraction: TerrainCore['unclassifiedFraction']; readonly groundClassPresent: boolean;
  readonly excludedByClassification: number;
  /**
   * ASPRS-2014-style hold-out figures (NVA, VVA) plus the USGS 3DEP density
   * REFERENCE. Not a standards determination: the formulas are applied to
   * internally withheld ground points rather than independent checkpoints, and
   * ground-return density is not nominal pulse density.
   */
  readonly accuracyStandards: DemAccuracyStandards;
  /** Surface models: top-surface DSM, height-above-ground, slope, hillshade. */
  readonly surface: {
    readonly dsm: SurfaceStats;
    /** The top-surface DSM itself, on exactly the DTM grid (same origin, cols, rows,
     *  cell size), Z in the DTM's own vertical unit; NaN where a cell has no return. */
    readonly dsmGrid: SurfaceGrid;
    /** The DSM above-ground obstruction reads: `dsmGrid` without ASPRS noise
     *  (classes 7, 18). Null when no noise return was read, so `dsmGrid` is it. */
    readonly obstructionGrid: SurfaceGrid | null;
    /** Which points the obstruction surface rests on. */
    readonly obstructionBasis: SurfaceSampleBasis;
    readonly canopy: CanopyHeight;
    readonly slope: SlopeStats;
    readonly hillshade: HillshadeResult;
    /** Cached Horn gradient grids (slope tangent + aspect in radians) on the
     *  DTM grid, for interactive re-lighting and point sampling. */
    readonly relief: {
      readonly slope: Float32Array;
      readonly aspect: Float32Array;
      /** 1 where the Horn window used a synthesised neighbour (outer ring, or a
       *  hole halo). See `synthesisedNeighbourMask` in ground/terrainDerivatives. */
      readonly synthesised: Uint8Array;
    };
  };
  /** Per-status cell counts (measured / interpolated / empty / lowConfidence / edgeRisk). */
  readonly cellStatusTally: CellStatusTally;
  /**
   * Terrain-complexity summary (VRM median + IQR, TPI dominant class — with
   * windows, units, derived confidence, and caveats), or null when nothing
   * was measurable. Carried unchanged from the core (interval-independent).
   */
  readonly complexity: TerrainComplexitySummary | null;
  /** Recommended DTM grid + contour interval for this dataset. */
  /** Withheld (null) when no linear unit resolved — the ladders are metres. */
  readonly gridRecommendation: GridRecommendation | null;
  readonly gate: IntervalGateResult;
  /**
   * The interval of the contour levels actually emitted. Coarser than
   * {@link requestedIntervalM} when an over-fine request was thinned.
   */
  readonly intervalM: number | null;
  /** The interval that was requested (explicit or gate-recommended). */
  readonly requestedIntervalM: number | null;
  readonly contours: ContourSet;
  readonly stitched: StitchedLevel[];
  readonly style: ContourStyleResult;
  readonly model: ContourFeatureModel;
  readonly tally: GradeTally;
  /** Elevation labels placed along index contours (for overlay / SVG). */
  readonly labels: ContourLabel[];
  /** ASPRS vertical accuracy derived from the validation pass. */
  readonly accuracy: VerticalAccuracy;
  readonly elevationRangeM: number;
  /** Passed through from the core. */
  readonly groundEvidence?: GroundEvidence;
  readonly execution?: TerrainExecution;
  /** Actual generation parameters used (single source of truth for the README). */
  readonly generationParams: AnalyseGenerationParams;
  readonly warnings: string[];
}

const EMPTY_GATE: IntervalGateResult = { options: [], recommendedM: null, warnings: [] };

/**
 * Box a Float32Array of XYZ triples (length 3N) into `TerrainPoint[]`. The
 * adapter that lets the existing pure stages — which all speak
 * `TerrainPoint[]` — consume the zero-copy-friendly typed-array entry. Boxed
 * ONCE per core run, never per interval.
 */
function positionsToPoints(positions: Float32Array): TerrainPoint[] {
  const n = (positions.length / 3) | 0;
  const points: TerrainPoint[] = new Array(n);
  for (let i = 0; i < n; i++) {
    points[i] = { x: positions[i * 3], y: positions[i * 3 + 1], z: positions[i * 3 + 2] };
  }
  return points;
}

/**
 * Accepted point input: the preferred zero-copy-friendly Float32Array of XYZ
 * triples (length 3N), or a `TerrainPoint[]` for existing callers.
 */
export type TerrainPointInput = Float32Array | ReadonlyArray<TerrainPoint>;

/** XYZ of `points` as one Float32Array, for the input digest. */
function pointsXyz(points: ReadonlyArray<TerrainPoint>): Float32Array {
  const out = new Float32Array(points.length * 3);
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    out[i * 3] = p.x;
    out[i * 3 + 1] = p.y;
    out[i * 3 + 2] = p.z;
  }
  return out;
}

/** Normalise either accepted input form to the `TerrainPoint[]` the stages need. */
function normalisePoints(input: TerrainPointInput): ReadonlyArray<TerrainPoint> {
  return input instanceof Float32Array ? positionsToPoints(input) : input;
}

/** Refusal when an explicit trust request finds no source ground. */
export const TRUSTED_GROUND_UNAVAILABLE =
  'trusted source-ground treatment unavailable: trustGroundClassification was requested and no ASPRS class 2 (ground) points are present; no substitute ground filter was run';

/** The grid the filter and fill run on: a drawn area's extent with its margin, or the extent as given. */
function workGridExtent(params: TerrainCoreParams): GridExtent | undefined {
  const { gridExtent: e, areaReport: a } = params;
  return e && a ? workingExtent(e, params.cellSizeM, a.marginCells) : e;
}

/**
 * Resolve the ground-filter parameters the core actually runs with (caller
 * overrides + pipeline defaults). Exported as the SINGLE source of truth for
 * both the main classification pass and the hold-out validation's train-only
 * reclassifier — sharing one resolved object is what makes parameter drift
 * between the delivered surface and the validated one structurally
 * impossible (and lets tests mirror the exact shipped parameters).
 */
export function resolveGroundFilterParams(
  params: TerrainCoreParams,
  verticalAxis: VerticalAxis,
): GroundFilterParams {
  // The SMRF slope-scaled threshold multiplies a rise/run by the horizontal
  // cell run and compares the product against Δz, so that run must be handed
  // over in z's unit. Convert at this seam (metres per horizontal unit over
  // metres per vertical unit) — the same convert-at-the-boundary rule the
  // epoch alignment applies to ICP's metre-denominated gate. When both axes
  // share one linear unit the ratio is exactly 1 and the filter sees the
  // plain cell size; a geographic frame's degree-valued cell would otherwise
  // starve the growth term by ~1/111,000, pinning the threshold at its base
  // and rejecting legitimate slope ground.
  let horizToMetres: number;
  if (params.isGeographic) {
    // The meridional degree at the grid latitude (the mean when unknown).
    horizToMetres = metresPerDegreeLatitude(params.latitudeDeg);
  } else if (params.horizontalUnitToMetres && params.horizontalUnitToMetres > 0) {
    horizToMetres = params.horizontalUnitToMetres;
  } else {
    horizToMetres = 1;
  }
  const vertToMetres =
    params.verticalUnitToMetres && params.verticalUnitToMetres > 0
      ? params.verticalUnitToMetres
      : 1;
  // The SMRF tolerances are physical constants (0.5 m base, 2.5 m cap; Pingel
  // et al. 2013) but the filter compares them against source-unit Δz, so convert
  // metres → source vertical units here. On a foot frame a 0.5 m base tolerance
  // is 1.64 ft; left as 0.5 source-ft (0.15 m) it rejects real ground and warps
  // the DTM for the same physical terrain. The ratio is exactly 1 for a metre
  // frame, so metric clouds are unchanged.
  const zPerMetre = 1 / vertToMetres;
  return {
    cellSizeM: params.cellSizeM,
    cellSizeZUnits: params.cellSizeM * (horizToMetres / vertToMetres),
    maxWindowCells: params.ground?.maxWindowCells ?? DEFAULT_MAX_WINDOW_CELLS,
    slope: params.ground?.slope ?? 0.2,
    elevationThresholdM: (params.ground?.elevationThresholdM ?? 0.5) * zPerMetre,
    maxElevationThresholdM:
      (params.ground?.maxElevationThresholdM ?? 2.5) * zPerMetre,
    scalingFactorM:
      params.ground?.scalingFactorM != null
        ? params.ground.scalingFactorM * zPerMetre
        : undefined,
    // Despike by default in the pipeline (the leaf stays strict-min).
    floorPercentile: params.ground?.floorPercentile ?? 5,
    verticalAxis, ...(params.gridExtent ? { gridExtent: workGridExtent(params) } : {}),
  };
}

/**
 * Run every interval-INDEPENDENT stage of the pipeline. The expensive half:
 * classification → ground filter → DTM raster + hardening → void fill →
 * hold-out validation + confidence calibration → interval gate → quality +
 * scoring → surface models. The result is cacheable; feed it to
 * {@link contoursFromCore} for as many intervals as needed without redoing any
 * of this work.
 *
 * Accepts a Float32Array of XYZ triples (boxed once internally) or a
 * `TerrainPoint[]`. Deterministic.
 */
/**
 * Options for the DtmSurfaceModel the spatially-blocked hold-out rebuilds its
 * fold surfaces with.
 *
 * Exported as a pure seam so a test can pin the invariant dtmSurfaceModel.ts
 * states in caps: the validator MUST be handed the SAME `despike` and
 * `verticalUnitToMetres` the shipped surface used, or every fold scores a
 * surface the viewer never delivered. The trusted class-2 path turns the
 * despike OFF because a steep survey node is data, not a blunder, and the
 * vertical scale sizes the despike floor and the confidence roughness on
 * foot-vertical scans. A statistic cannot guard this: geometry the despike
 * would remove is also geometry a held-out block cannot predict, so the two
 * effects are confounded in any end-to-end RMSE.
 */
export function blockedHoldoutModelOptions(
  dtm: { originH1: number; originH2: number; cols: number; rows: number; cellSizeM: number },
  aggregation: DtmAggregation,
  despikeApplied: boolean,
  params: Pick<
    TerrainCoreParams,
    'isGeographic' | 'latitudeDeg' | 'horizontalUnitToMetres' | 'verticalUnitToMetres' | 'interpolation' | 'geodesicNodeBudget'
  >,
): ConstructorParameters<typeof DtmSurfaceModel>[0] {
  return {
    grid: {
      originH1: dtm.originH1,
      originH2: dtm.originH2,
      cols: dtm.cols,
      rows: dtm.rows,
      cellSizeM: dtm.cellSizeM,
    },
    aggregation,
    despike: despikeApplied,
    interpolation: params.interpolation,
    geodesicNodeBudget: params.geodesicNodeBudget,
    verticalUnitToMetres: params.verticalUnitToMetres,
    isGeographic: params.isGeographic,
    latitudeDeg: params.latitudeDeg,
    horizontalUnitToMetres: params.horizontalUnitToMetres,
  };
}

export function computeTerrainCore(
  input: TerrainPointInput,
  params: TerrainCoreParams,
): TerrainCore {
  const points = normalisePoints(input);
  const warnings: string[] = [];
  const verticalAxis: VerticalAxis = params.verticalAxis ?? 'z';
  const crs = params.crs ?? null;
  const localFrameName = crs == null ? params.localFrameName ?? null : null;
  const verticalDatum = params.verticalDatum ?? null;
  // A drawn area: points and cells outside it are margin, read but not reported.
  const report = params.areaReport;
  if (report && (!params.gridExtent || report.inside.length !== points.length)) {
    throw new RangeError('computeTerrainCore: an area report needs a grid extent and one flag per point');
  }
  const win = report ? areaWindow(params.gridExtent!, params.cellSizeM, report) : null;
  const reportedPoints = report ? points.filter((_, i) => report.inside[i] === 1) : points;
  const reportedClasses = report && params.classification
    ? Uint8Array.from(params.classification).filter((_, i) => report.inside[i] === 1)
    : params.classification;

  // A geographic frame with an unresolvable latitude proceeds with cos φ = 1
  // (no east–west correction) — a deliberate, honest fallback in
  // horizontalCellMetresXY, but one the user must SEE: away from the equator
  // the E–W cell span is overstated by 1/cos φ, skewing slope, aspect, area
  // and density. Push it into result.warnings instead of degrading silently.
  assertGeographicLatitudeSupported(params.isGeographic, params.latitudeDeg); // beyond ±89° the degree length cannot hold across the grid
  if (params.isGeographic && (params.latitudeDeg == null || !Number.isFinite(params.latitudeDeg))) {
    warnings.push(
      'Geographic frame with latitude unknown: the east–west scale is ' +
        'uncorrected (cos φ = 1), so slope/aspect/area derivatives are ' +
        'approximate away from the equator.',
    );
  }

  // 0) Honour existing classification — drop vegetation / buildings / noise
  // before ground filtering so the bare-earth surface can't anchor to canopy
  // or rooftops. The full cloud is still used for the DSM further down, so
  // above-ground height keeps measuring those very returns.
  const classFilter = excludeNonGroundClasses(points, params.classification, params.excludeClasses);
  // Measured from the same array the filter reads, so the reported share and
  // the exclusion tally cannot disagree.
  const unclassifiedFraction = ((): number | null => {
    const cls = reportedClasses;
    if (cls == null || cls.length === 0) return null;
    const n = cls.length;
    let unclassified = 0;
    for (let i = 0; i < n; i++) {
      const c = cls[i];
      if (c === 0 || c === 1) unclassified++;
    }
    return n > 0 ? unclassified / n : null;
  })();
  const groundClassPresent = reportedClasses != null && Array.prototype.includes.call(reportedClasses, 2);
  let groundPts: ReadonlyArray<TerrainPoint> = classFilter.points;
  const excludedByClassification = report
    ? excludeNonGroundClasses(reportedPoints, reportedClasses, params.excludeClasses).excludedCount
    : classFilter.excludedCount;
  if (excludedByClassification > 0) {
    warnings.push(
      `Excluded ${excludedByClassification.toLocaleString('en-US')} classified vegetation/building/noise return(s) before ground filtering.`,
    );
  }

  // 1) Ground classification. The resolved parameters are built ONCE (see
  // resolveGroundFilterParams) and shared with the hold-out validation's
  // train-only reclassifier below, so the per-split classification can never
  // drift from the pass that produced the delivered surface.
  //
  // When a usable ground classification is present (auto) — or the caller
  // forces it — TRUST the ASPRS class-2 set as the surface and skip the SMRF
  // re-derivation: the DTM is then rasterised straight from measured ground
  // returns, so steep-slope ground SMRF's progressive opening would discard
  // stays exact. `reclassifyForHoldout` follows the same decision so the
  // hold-out validates the surface the user actually receives.
  const groundParams = resolveGroundFilterParams(params, verticalAxis);
  const trust = resolveGroundTrust(
    points,
    params.classification,
    groundPts.length,
    params.trustGroundClassification,
  );
  // An EXPLICIT trust request with no class-2 points is refused, not replaced.
  // This fell back to the SMRF filter under a warning, so a run that asked for
  // the source classification received a surface from a different algorithm
  // under the same field names — the substitution the train-only hold-out
  // refusal already removes. Auto mode may still choose SMRF; explicit true
  // fails closed: no ground set, an empty surface, a blocked verdict.
  if (trust.requestedButUnavailable) {
    warnings.push(TRUSTED_GROUND_UNAVAILABLE);
    groundPts = [];
  }
  let groundPtsForSurface: ReadonlyArray<TerrainPoint>;
  let gf: GroundFilterResult;
  let reclassifyForHoldout:
    | ((points: ReadonlyArray<TerrainPoint>, isHeldOut: Uint8Array) => Uint8Array | ReadonlyArray<number>)
    | undefined;
  /** What that hook represents, for the report's classificationScope. */
  let reclassificationKind: 'train-only' | 'fixed-source-classification' = 'train-only';
  if (trust.trust) {
    groundPtsForSurface = trust.groundPoints;
    gf = groundFromTrustedClassification(groundPtsForSurface, {
      cellSizeM: params.cellSizeM,
      verticalAxis, gridExtent: workGridExtent(params),
    });
    warnings.push(...gf.warnings);
    warnings.push(
      `Trusted ${(report ? subsetFlags(points, report.inside, groundPtsForSurface).reduce((a, b) => a + b, 0) : gf.groundPointCount).toLocaleString('en-US')} ASPRS class 2 (ground) point(s) as the DTM ` +
        'surface; SMRF ground re-derivation skipped (every ground node is a measured cell).',
    );
    // The class-2 set is authoritative and independent of the hold-out split,
    // so a withheld point never helped decide its own ground membership — the
    // classification leak the SMRF path removes with a re-run simply does not
    // exist here. Feed the validator an all-ground mask (it excludes held-out
    // points from the fit itself), so it validates the delivered surface.
    reclassifyForHoldout = (pts) => new Uint8Array(pts.length).fill(1);
    // NOT a re-run classifier, and the record must not read as one. The hook
    // above is an all-ground pseudo-mask, indistinguishable at the hold-out
    // boundary from a real train-only pass, which made validation.json report
    // `train-only` for a path where no classifier ran at all.
    reclassificationKind = 'fixed-source-classification';
  } else {
    groundPtsForSurface = groundPts;
    gf = classifyGroundSmrf(groundPtsForSurface, groundParams);
    warnings.push(...gf.warnings);
    reclassifyForHoldout = makeTrainOnlyReclassifier(groundParams);
  }
  // No ground candidate leaves the filter no frame; the tops are still measured.
  gf = frameGroundless(gf, workGridExtent(params) ?? finitePlanBounds(points, verticalAxis), params.cellSizeM);
  // Every stage below that consumed `groundPts` reads the resolved surface set.
  groundPts = groundPtsForSurface;
  const groundInside = report ? subsetFlags(points, report.inside, groundPts) : undefined;
  const reported = groundInside
    ? areaGroundCounts(groundPts, groundInside, gf.isGround, verticalAxis)
    : { source: gf.sourcePointCount, analyzed: gf.analyzedPointCount, ground: gf.groundPointCount };

  // 2) DTM raster aligned to the filter grid + 3) per-cell confidence.
  // The live surface aggregates each cell by MEDIAN (the robustness upgrade over
  // the old mean): a lone high/low ground return no longer pulls the cell. The
  // hold-out validation below rebuilds with this SAME aggregation, so the RMSE
  // measures the delivered surface, and the DEM provenance reports it.
  const aggregation: DtmAggregation = params.aggregation ?? LIVE_DTM_AGGREGATION;
  const raster = rasterizeDtm(groundPts, gf.isGround, {
    grid: {
      originH1: gf.originH1,
      originH2: gf.originH2,
      cols: gf.cols,
      rows: gf.rows,
      cellSizeM: params.cellSizeM,
    },
    aggregation,
    verticalAxis,
  });
  // 2b + 3) DTM hardening (blunder-only despike with the 2 % safety cap) +
  // geodesic void fill + extrapolation-guarded confidence — all through the
  // ONE shared raster→grid constructor, so the hold-out validation below
  // provably builds the SAME kind of surface (it calls the same function).
  // The despike pass is part of every generation run EXCEPT the trusted-
  // classification path: there the ground returns are authoritative, so a
  // steep survey node must not be void-filled as a spike. The README derives
  // its provenance from this fact, not a mirrored constant.
  const despikeApplied = !trust.trust;
  const targetCount = win && raster.cols > 0 ? areaMedianCount(raster.counts, win) : undefined;
  const built = buildSurfaceFromRaster(raster, {
    targetCount,
    crs,
    localFrameName,
    horizontalEpsg: params.horizontalEpsg,
    verticalDatum,
    verticalEpsg: params.verticalEpsg,
    despike: despikeApplied,
    interpolation: params.interpolation,
    geodesicNodeBudget: params.geodesicNodeBudget,
    isGeographic: params.isGeographic,
    // WORLD grid-centre latitude for the confidence roughness slope's cos φ
    // E–W correction (the grid's own originH2 is render-recentred, ≈ 0).
    latitudeDeg: params.latitudeDeg,
    horizontalUnitToMetres: params.horizontalUnitToMetres,
    verticalUnitToMetres: params.verticalUnitToMetres,
  });
  const despikedCells = win && raster.cols > 0 ? areaDespiked(raster, built.raster, win) : built.despikedCellCount;
  if (despikedCells > 0) {
    warnings.push(`Removed ${despikedCells} outlier ground cell(s) before building the surface.`);
  } else if (built.cappedOutlierCount > 0) {
    warnings.push(
      `Outlier detection flagged ${built.cappedOutlierCount} cells (> 2% of data): left unchanged; the surface looks noisy rather than spiky.`,
    );
  }
  // Single source of truth for the void-fill method: the README's provenance
  // reads this back off the result, so it can't drift from what actually ran.
  const interpolation: 'idw' | 'geodesic' = built.dtm.fill?.executed ?? params.interpolation ?? LIVE_INTERPOLATION;
  let dtm: DtmGrid = {
    ...(win ? cropDtm(built.dtm, win, { source: reported.ground, analyzed: reported.ground }) : built.dtm),
    cellUnitToMetres: gridUnitToMetres(params),
    cellMetresXY: horizontalCellMetresXY(built.dtm.cellSizeM, params.isGeographic, params.latitudeDeg, params.horizontalUnitToMetres),
  };
  warnings.push(...dtm.warnings);

  // Elevation range over covered cells (drives gating + styling).
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < dtm.z.length; i++) {
    if (dtm.coverage[i] === 0 || !Number.isFinite(dtm.z[i])) continue;
    if (dtm.z[i] < minZ) minZ = dtm.z[i];
    if (dtm.z[i] > maxZ) maxZ = dtm.z[i];
  }
  const elevationRangeM = Number.isFinite(minZ) ? maxZ - minZ : 0;

  // 4) Validation + calibration.
  let validation = holdoutValidateDtm(groundPts, gf.isGround, {
    cellSizeM: params.cellSizeM,
    seed: params.holdoutSeed ?? 1,
    verticalAxis,
    // Validate the SAME surface the user gets: same per-cell aggregation as the
    // live DTM above (median) AND the same despike decision (off when trusting
    // the classification), so the RMSE isn't measuring a different surface.
    aggregation,
    despike: despikeApplied,
    interpolation: params.interpolation,
    geodesicNodeBudget: params.geodesicNodeBudget,
    isGeographic: params.isGeographic,
    latitudeDeg: params.latitudeDeg,
    verticalUnitToMetres: params.verticalUnitToMetres,
    horizontalUnitToMetres: params.horizontalUnitToMetres,
    collectSamples: true,
    // Close the classify-before-split leak (disclosed since v0.5.9): re-run
    // the SAME classifier with the SAME resolved parameters on the training
    // points only, so a held-out point never helps decide its own ground
    // membership. The hook flips the report's disclosure automatically.
    // Cost: the hold-out is a single deterministic split, so this is exactly
    // ONE extra SMRF pass over the training share of the analysed cloud
    // (already capped by the gather stride) — ground-filter cost ≤ 2× per
    // run, never K passes. On the trusted-classification path this is instead
    // an all-ground mask (no SMRF), so the hold-out validates the exact class-2
    // surface the user receives.
    reclassifyGround: reclassifyForHoldout,
    reclassificationKind,
    targetCount,
    // The raster the surface was built on, margin included.
    ...(gf.cols > 0 ? { grid: { originH1: gf.originH1, originH2: gf.originH2, cols: gf.cols, rows: gf.rows } } : {}),
    mayHoldOut: groundInside,
  });
  const confidenceOrdering = checkConfidenceOrdering(validation);
  const accuracy = computeVerticalAccuracy(validation);

  // Measured-cell empirical reliability (Wilson CI) kept separate from
  // interpolated-cell model support, at τ = the measured RMSE. Only stated when
  // there is real held-out evidence and a finite τ; a void has no truth to test.
  // The residuals are spatially correlated, so the interval is computed at the
  // spatial effective sample size from the held-out positions.
  const reliabilityTolerance =
    Number.isFinite(validation.rmse) && validation.rmse > 0 ? validation.rmse : null;
  const reliabilitySplit: ReliabilitySplit | null =
    reliabilityTolerance !== null && validation.samples && validation.samples.length > 0
      ? splitReliability(
          validation.samples
            .filter((s) => s.zone !== undefined)
            .map((s) => ({ absError: s.absError, zone: s.zone as 'measured' | 'interpolated', h1: s.h1, h2: s.h2 })),
          reliabilityTolerance,
        )
      : null;

  // Spatially-blocked hold-out — withholds whole blocks rather than scattered
  // points (see spatialBlockHoldout), so it measures sensitivity to withholding
  // geometry rather than guaranteeing any separation. It costs k
  // DTM rebuilds, so it is bounded: skipped on grids over CELL_CAP cells, and
  // the ground set is strided to POINT_CAP points. Diagnostic only; reported in
  // metres. Null when skipped or when there aren't enough blocks to split.
  const BLOCKED_CELL_CAP = BLOCKED_CV_PARAMS.cellCap;
  const BLOCKED_POINT_CAP = BLOCKED_CV_PARAMS.pointCap;
  // ONE resolution of "does this frame state a vertical scale", read by the
  // blocked hold-out below, the metre-named accuracy standards further down and
  // the panel that labels both. Three copies of this expression drifted apart
  // before: the standards were withheld on an unresolved frame while the blocked
  // RMSE beside them kept a source-unit number captioned "m".
  const verticalFactorUsable =
    Number.isFinite(params.verticalUnitToMetres) && (params.verticalUnitToMetres as number) > 0;
  // The frame's own statement wins; the factor test is the fallback for direct
  // callers that pass no flag. A placeholder factor of 1 is finite and positive,
  // which is exactly why the flag has to travel separately.
  const verticalScaleResolved = params.verticalScaleKnown ?? verticalFactorUsable;
  const vMetresB = verticalFactorUsable ? (params.verticalUnitToMetres as number) : 1;
  let blockedAccuracy: SpatialBlockResult | null = null;
  if (dtm.cols * dtm.rows <= BLOCKED_CELL_CAP) {
    const { getH1, getH2, getV } = axisGetters(verticalAxis);
    const groundXYZ: Array<{ x: number; y: number; z: number }> = [];
    for (let i = 0; i < groundPts.length; i++) {
      if (gf.isGround[i] !== 1 || groundInside?.[i] === 0) continue;
      const p = groundPts[i];
      if (!Number.isFinite(getH1(p)) || !Number.isFinite(getH2(p)) || !Number.isFinite(getV(p))) continue;
      groundXYZ.push({ x: getH1(p), y: getH2(p), z: getV(p) });
    }
    const stride = Math.max(1, Math.ceil(groundXYZ.length / BLOCKED_POINT_CAP));
    const sampled = stride > 1 ? groundXYZ.filter((_, i) => i % stride === 0) : groundXYZ;
    if (sampled.length >= 32) {
      const model = new DtmSurfaceModel(
        blockedHoldoutModelOptions(dtm, aggregation, despikeApplied, params),
      );
      const raw = spatialBlockHoldout(sampled, model, {
        blockSize: dtm.cellSizeM * BLOCKED_CV_PARAMS.blockCells,
        folds: BLOCKED_CV_PARAMS.folds,
        seed: params.holdoutSeed ?? 1,
        // The blocked pass scores against `gf.isGround`, whatever produced it.
        // On the SMRF path that is the whole-cloud mask, so it differs from the
        // random hold-out's train-only re-run. On the trusted path it is the
        // source's own class-2 set — the SAME classification the random pass
        // uses — so there both figures hold classification fixed and the
        // contrast is geometry alone. Stating one of those two cases for both
        // told trusted-path readers there was a treatment difference when there
        // was none.
        classificationScope:
          reclassificationKind === 'fixed-source-classification'
            ? 'fixed-source-classification'
            : 'whole-cloud',
      });
      // Scale residual-derived figures from source vertical units to metres.
      blockedAccuracy = {
        ...raw,
        rmse: raw.rmse * vMetresB,
        mae: raw.mae * vMetresB,
        ciLow: raw.ciLow === null ? null : raw.ciLow * vMetresB,
        ciHigh: raw.ciHigh === null ? null : raw.ciHigh * vMetresB,
      };
    }
  }

  // 4b) Recalibrate the reported confidence against measured error, so a
  // cell's % means "probability the height is within τ of truth" rather
  // than a bare heuristic. τ is the measured RMSE. When there isn't
  // enough held-out evidence the fit is not assessable and the grid is
  // left untouched — we never synthesise a calibration from noise.
  const confidenceCalibration = fitConfidenceCalibration(tagDeliveredCells(validation.samples ?? [], dtm), {
    toleranceM: Number.isFinite(validation.rmse) && validation.rmse > 0 ? validation.rmse : null,
  });
  if (confidenceCalibration.assessable) {
    dtm = applyConfidenceCalibration(dtm, confidenceCalibration);
  }
  // A still-streaming cloud is analysed on only its resident nodes. The raster
  // coverage reads 'full' (those nodes span the extent), but the DATA is a
  // partial, coarse subsample — so stamp the surface coverage as 'resident-only'
  // here, once, before the gate / quality / result / export model all read
  // dtm.coverageMode. This is what lets the assessment render a "Preliminary"
  // partial-stream verdict instead of a final 'Limited' on a scan that is still
  // loading. (Re-running once fully streamed gathers a non-resident set, so the
  // override no longer applies and the real grade shows.)
  if (params.residentOnly && dtm.coverageMode === 'full') {
    dtm = { ...dtm, coverageMode: 'resident-only' };
  }
  // A static source strided down before it reached this core (the display
  // budget, or `gatherWithheldAwareTerrainCore`'s own full-resolution
  // re-decode) is a sample of the WHOLE dataset — `rasterizeDtm` has no
  // notion of stride and always reports 'full', so that fact is stamped here
  // instead, once, before every reader of `dtm.coverageMode`. Without this,
  // the sealed run record could claim `coverage: 'full'`, `complete: true`
  // for the exact gather Contour Studio already read as a sample.
  if (params.sampled && dtm.coverageMode === 'full') {
    dtm = { ...dtm, coverageMode: 'sampled' };
  }
  // The hold-out builds its own raster from the training points, which always
  // reads 'full'. Its record carries the surface's coverage, so an exported
  // Validation.json does not claim a full walk of a resident-only or sampled run.
  if (validation.coverageMode !== dtm.coverageMode) {
    validation = { ...validation, coverageMode: dtm.coverageMode };
  }
  // The residuals are metres only when the vertical scale is known (the
  // declared vertical unit, or the horizontal unit when none is declared); the
  // record names its unit so Validation.json can say which.
  validation = { ...validation, residualUnit: verticalScaleResolved && verticalFactorUsable ? 'm' : 'source-z' };
  if (params.withheldExcluded !== undefined) {
    dtm = {
      ...dtm,
      withheldExcluded: params.withheldExcluded,
      withheldExcludedCount: params.withheldExcludedCount ?? 0,
    };
  }
  const confidenceCalibrationApplied = confidenceCalibration.assessable;
  const confidenceToleranceM = confidenceCalibration.assessable
    ? confidenceCalibration.toleranceM
    : null;

  // 5) Gate intervals against the measured RMSE. The gate is a function of
  // cell size, relief and the measured RMSE only — NOT of the chosen interval
  // — so it is part of the cacheable core. (The interval CHOICE happens in the
  // contour stage.)
  const gateParams: IntervalGateParams | null = elevationRangeM > 0
    ? {
        cellSizeM: params.cellSizeM,
        elevationRangeM,
        // UNIT CONSISTENCY: candidate intervals and the elevation range/bounds
        // are in the surface's SOURCE vertical units (contours draw against
        // `dtm.z`, which `contoursAt` uses raw). The hold-out RMSE is in METRES.
        // Feeding it raw made the "finer than 2×error" rule compare feet against
        // metres on foot-based data; express RMSE in the interval's own units.
        rmseM: Number.isFinite(validation.rmse) ? validation.rmse / vMetresB : null,
        // Real bounds unlock the EXACT level-crossing test for the coarse-
        // interval rule (a 1-unit interval on a 0.4–1.2-unit surface crosses 1.0).
        minZ: Number.isFinite(minZ) ? minZ : null,
        maxZ: Number.isFinite(maxZ) ? maxZ : null,
        // The unit the RMSE above is in, for the reason text; none when unresolved.
        unitLabel: verticalScaleResolved && verticalFactorUsable ? namedVerticalUnit(vMetresB) : null,
      }
    : null;
  const gate = gateParams ? gateIntervals(gateParams) : EMPTY_GATE;

  // 5b) DTM cell status, the quality gate (ready / previewOnly / blocked).
  // The gate decides whether the UI may offer the terrain-product (contour/DEM) export at all.
  const cellStatusTally = tallyDtmCellStatus(dtm);
  const groundPointRatio =
    reported.source > 0 ? reported.ground / reported.source : Number.NaN;
  // The gate's RMSE field means metres and is judged against a metre floor.
  // On a frame with no resolved vertical scale the residual is in source Z
  // units and used to be handed over regardless, so a foot residual was judged
  // as a metre one. NaN reads as "no figure" there; null does the same below.
  const rmseMetres = verticalScaleResolved && Number.isFinite(validation.rmse)
    ? validation.rmse
    : Number.NaN;
  const qualityInput: DtmQualityInput = {
    tally: cellStatusTally,
    meanCellConfidence: dtm.meanConfidence,
    holdoutRmseM: rmseMetres,
    // Validated in the source unit is still validated; only the METRE value
    // is withheld above.
    holdoutValidated: Number.isFinite(validation.rmse),
    groundPointRatio,
    coverageMode: dtm.coverageMode,
    crs,
    localFrameName,
    verticalDatum,
    recommendedIntervalM: gate.recommendedM,
    noIntervalReason: gate.reliefTooSmall ?? null,
  };
  const quality = evaluateDtmQuality(qualityInput);

  // Composite 0–100 terrain quality score + the per-cell metric rollup it
  // draws on (density, completeness, edge risk). Complements the verdict.
  // Effective metres per horizontal unit: metres-per-degree for a geographic
  // frame, else the projected unit scale (1 for metres, ~0.3048 for feet). Feeds
  // the density (pts/m²) through the cell AREA, which cellMetrics computes as
  // this scale SQUARED — so for a geographic frame the two axes' degree
  // lengths are folded in as their geometric mean:
  // area = (cell·Mlon)·(cell·Mlat) = (cell·√(Mlon·Mlat))² exactly. Without it a
  // 60°-latitude scan reports ~half the true pts/m² and an unfairly failing
  // USGS QL. Both fall back to the isotropic mean when latitude is unknown.
  let horizUnitToMetres: number;
  if (params.isGeographic) {
    horizUnitToMetres = Math.sqrt(
      metresPerDegreeLongitude(params.latitudeDeg) * metresPerDegreeLatitude(params.latitudeDeg),
    );
  } else if (params.horizontalUnitToMetres && params.horizontalUnitToMetres > 0) {
    horizUnitToMetres = params.horizontalUnitToMetres;
  } else {
    horizUnitToMetres = 1;
  }
  const cellMetrics = computeCellMetrics(dtm, {
    horizontalUnitToMetres: horizUnitToMetres,
    // Stride honesty: scale per-cell counts back to the SCAN so the density —
    // and the USGS QL graded from it below — describe the survey, not the
    // analysed subsample (see TerrainCoreParams.samplePointScale).
    countScale: params.samplePointScale,
  }).summary;
  // Express the validated accuracy in ASPRS/USGS 3DEP terms (NVA, VVA, QL) so
  // the surface can be judged against recognised accuracy standards.
  //
  // Withheld entirely when no vertical scale resolved. holdoutRmse computes
  // `residual = (z - predicted) * verticalUnitToMetres` and falls back to an
  // inert 1, so on an unresolved frame the residuals are in SOURCE Z units.
  // Every field below is named `rmseZM`, `nvaM`, `vvaM`: a property whose name
  // ends in M must never hold a value that might be feet or scanner units, and
  // a consumer reading those names has no way to discover that it does. All
  // three are already `number | null` and every consumer has a null path, so
  // the honest answer costs nothing but the figure itself.
  // Computed here rather than inline in the returned object: the density
  // reference below needs its horizontal-unit verdict.
  // The recommender reads the same density the panel reports: the stride-scaled
  // GROUND count over the covered footprint, not every analysed return. The sampled count over the grid rectangle
  // read a strided run as sparse ground and advised a grid several rungs coarse.
  const countScale = Number.isFinite(params.samplePointScale) && (params.samplePointScale as number) > 1
    ? (params.samplePointScale as number) : 1;
  const cellMetres = dtm.cellSizeM * horizUnitToMetres;
  const gridGeometry = {
    ...gridGeometryInMetres(params, dtm, reported.ground * countScale, elevationRangeM),
    dataAreaM2: cellMetrics.footprintCellCount * cellMetres * cellMetres,
  };
  const accuracyStandards = demAccuracyStandards(
    verticalScaleResolved && Number.isFinite(validation.rmse) ? validation.rmse : null,
    verticalScaleResolved && Number.isFinite(validation.p95) ? validation.p95 : null,
    cellMetrics.meanDensity,
    // The density's own unit question, which the vertical flags above do not
    // answer: the figure is per source unit squared until a horizontal scale
    // resolves.
    gridGeometry.unitResolved,
  );
  // Stride honesty: when the gather strided the cloud, the ground density is a uniform-stride
  // extrapolation from the analysed subsample up to the full scan, NOT a
  // directly counted figure. Surface that the same way the space-scan path does,
  // so the density figure is never read as an exact, directly-counted one. The
  // loaded points may be the whole file or a display sample, so the caveat says
  // "all loaded points". A strided basis usually withholds the USGS 3DEP
  // reference, but a multi-layer gather that is not flagged sampled can still
  // show it, so the caveat does not mention the reference either way. Only
  // when striding actually happened (scale > 1) and a density was measured.
  const densityScale =
    Number.isFinite(params.samplePointScale) && (params.samplePointScale as number) > 1
      ? (params.samplePointScale as number)
      : 1;
  if (densityScale > 1 && cellMetrics.meanDensity > 0) {
    warnings.push(
      'Ground density is scaled from the analysed subsample to all loaded points ' +
        '(uniform-stride assumption), not counted point by point.',
    );
  }
  const coveredCells =
    cellStatusTally.measured + cellStatusTally.interpolated +
    cellStatusTally.lowConfidence + cellStatusTally.edgeRisk;
  const qualityScore = terrainQualityScore({
    measuredOfCovered: coveredCells > 0 ? cellStatusTally.measured / coveredCells : 0,
    meanCellConfidence: Number.isFinite(dtm.meanConfidence) ? dtm.meanConfidence : 0,
    holdoutRmseM: Number.isFinite(rmseMetres) ? rmseMetres : null,
    groundPointRatio: Number.isFinite(groundPointRatio) ? groundPointRatio : null,
    boundaryMeasuredRatio: cellMetrics.boundaryMeasuredRatio,
    meanDensity: cellMetrics.meanDensity,
    // The score multiplies density by cell area. The density is per m² where a
    // horizontal scale resolved (cellMetrics converts with the same factor), so
    // the cell edge must be in metres too: a 1 ft cell handed over as 1 read as
    // 1 m², overstating returns per cell by 1/0.3048², about 10.8×. Without a
    // resolved scale both stay in source units and the product is still
    // returns per cell.
    cellSizeM: params.cellSizeM * horizUnitToMetres,
  });

  // Surface models — a top-surface DSM (all returns) on the DTM grid, the
  // height of everything above bare earth (canopy / buildings), and slope +
  // hillshade derived from the bare-earth DTM.
  // Built whatever the DTM holds: a top is measured where the ground is not known.
  const dsmGridSpec = {
    originH1: dtm.originH1, originH2: dtm.originH2,
    cols: dtm.cols, rows: dtm.rows, cellSizeM: dtm.cellSizeM,
  };
  const dtmHasCoverage = dtm.coverage.some((c) => c !== 0);
  const dsm = buildDsm(reportedPoints, { grid: dsmGridSpec, verticalAxis });
  // Above-ground obstruction reads the same top surface without noise
  // returns: one bird return 40 m up must not block a cell. A second grid is
  // built only when the gather read noise; otherwise the DSM is that surface.
  const obstructionBasis = surfaceSampleBasis(reportedPoints.length, params, dtm.coverageMode, alignedClasses(reportedClasses, reportedPoints.length));
  const obstructionGrid = obstructionBasis.noiseExcluded > 0
    ? buildDsm(reportedPoints, { grid: dsmGridSpec, verticalAxis, classification: reportedClasses, excludeClasses: NOISE_CLASSES })
    : null;
  // Slope/hillshade divide ΔZ (metres) by the horizontal cell size; when the
  // frame is geographic that cell size is in degrees, so convert to metres to
  // keep the gradient dimensionless. Per-axis: a degree of longitude spans
  // cos φ fewer metres than a degree of latitude, so the E–W run gets the
  // cos φ-corrected scale (projected frames return two identical values and
  // are byte-identical to the old single-scale path). Z-only products (DSM,
  // height-above-ground) need no such correction.
  const { x: horizCellEwM, y: horizCellNsM } = horizontalCellMetresXY(
    dtm.cellSizeM,
    params.isGeographic,
    params.latitudeDeg,
    params.horizontalUnitToMetres,
  );
  // Compute the Horn slope/aspect ONCE and reuse it for the slope stats, the
  // hillshade, and the exposed relief grids — re-lighting the surface at a new
  // sun angle in the UI is then a cheap per-cell pass with no Horn recompute.
  //
  // The derivative stage routes through the TerrainRasterEngine seam. This
  // synchronous pipeline uses the engine's SYNC entries — the CPU REFERENCE
  // path, pure delegation to hornSlopeAspect / shadeFromSlopeAspect, so the
  // output is byte-identical to calling them directly. The engine's async
  // entries are the GPU-eligible ones (per-session equivalence probe,
  // auto-fallback); the pipeline adopts them when this stage goes async.
  const engine = getTerrainRasterEngine();
  // `dtm.z` stays in native source vertical units (contours draw against it
  // raw), so the slope/aspect stage converts the rise with verticalUnitToMetres
  // to keep the rise/run ratio unit-consistent — a state-plane-feet DTM would
  // otherwise report slope ~1/0.3048 ≈ 3.28× too steep.
  // A drawn area takes its slopes on the grid with the margin, so its edge has real neighbours.
  const cut = win && dtm.cols > 0 ? win : null;
  const field = cut ? built.dtm : dtm;
  const working = engine.derivativesSync(
    field.z, field.cols, field.rows, horizCellEwM, horizCellNsM, params.verticalUnitToMetres,
  );
  const sa = cut
    ? { ...working, slope: cropCells(working.slope, cut, 0), aspect: cropCells(working.aspect, cut, 0) }
    : working;
  const slopeDegField = new Float32Array(sa.slope.length);
  for (let i = 0; i < sa.slope.length; i++) {
    slopeDegField[i] = (Math.atan(sa.slope[i]) * 180) / Math.PI;
  }
  // Which derivative cells leaned on a value that was not measured there: the
  // outer ring, where a neighbour is extrapolated, plus any hole halo, where a
  // non-finite neighbour was replaced by the centre.
  const workingSynthesised = synthesisedNeighbourMask(field.z, field.cols, field.rows);
  const synthesised = cut ? cropCells(workingSynthesised, cut, 0) : workingSynthesised;
  let synthesisedCount = 0;
  for (const flag of synthesised) synthesisedCount += flag;
  // Reported only when it is a material share of the grid — see
  // SYNTHESISED_WARN_FRACTION for why the threshold is not zero.
  if (synthesised.length > 0 && synthesisedCount / synthesised.length >= SYNTHESISED_WARN_FRACTION) {
    const pct = ((100 * synthesisedCount) / synthesised.length).toFixed(1);
    warnings.push(
      `Slope, aspect and hillshade on ${synthesisedCount} cell(s) (${pct}% of the grid) were computed ` +
      `using at least one synthesised neighbour: the raster's outer ring, where a neighbour is ` +
      `extrapolated, and any cell beside a void, where a missing neighbour falls back to the centre ` +
      `height. Those values are estimates, not measurements.`,
    );
  }
  const surface = {
    dsm: surfaceStats(dsm),
    dsmGrid: dsm,
    obstructionGrid,
    obstructionBasis,
    canopy: heightAboveGround(dsm, dtm.z, dtm.coverage),
    slope: slopeStats(slopeDegField, dtm.coverage),
    hillshade: engine.hillshadeSync(sa.slope, sa.aspect, dtm.coverage, dtm.cols, dtm.rows),
    // Cached gradient grids (slope tangent + aspect, radians) so the panel can
    // re-light a multi-directional or single-direction relief interactively.
    // `synthesised` rides along so a consumer can tell a derivative computed
    // entirely from measured neighbours from one that leaned on an extrapolated
    // or substituted value — the products themselves make those the same float.
    relief: { slope: sa.slope, aspect: sa.aspect, synthesised },
  };

  // Terrain-complexity summary (VRM per Sappington et al. 2007, TPI per
  // Weiss 2001) over the SAME Horn grids and coverage mask the surface
  // models use — nothing is recomputed, and the summary rides the core so
  // it is computed off the interactive path (worker or fallback), never
  // eagerly at attach. The scan-scaled ground density feeds the cited
  // ≥4 pts/m² reliability caveat (Münzinger et al. 2022); null when the
  // grid had nothing measurable, which downstream renders as "—".
  const complexity = dtmHasCoverage
    ? summariseTerrainComplexity({
        z: dtm.z,
        coverage: dtm.coverage,
        cols: dtm.cols,
        rows: dtm.rows,
        slope: sa.slope,
        aspect: sa.aspect,
        cellMetresX: horizCellEwM,
        cellMetresY: horizCellNsM,
        verticalUnitToMetres: params.verticalUnitToMetres,
        meta: {
          coverage: dtm.coverageMode,
          sourcePointCount: dtm.sourcePointCount,
          analyzedPointCount: dtm.analyzedPointCount,
        },
        groundDensityPerM2: cellMetrics.meanDensity,
        horizontalScaleResolved: gridGeometry.unitResolved,
        verticalScaleResolved,
      })
    : null;

  const execution = terrainExecution({
    trust: trust.trust, trustRequested: params.trustGroundClassification === true, gf, groundParams, reported, excludedByClassification,
    cellSize: params.cellSizeM, aggregation, despike: despikeApplied, despikedCells, coverageMode: dtm.coverageMode, fill: built.dtm.fill ?? null,
    validation, blocked: blockedAccuracy, reliability: reliabilitySplit, seed: params.holdoutSeed ?? 1, blockParams: BLOCKED_CV_PARAMS,
  });
  return {
    dtm,
    validation,
    reliabilitySplit,
    blockedAccuracy,
    confidenceOrdering,
    confidenceCalibrationApplied,
    confidenceToleranceM,
    quality,
    qualityScore,
    cellMetrics,
    unclassifiedFraction, groundClassPresent,
    excludedByClassification,
    accuracyStandards,
    verticalScaleResolved,
    surface,
    cellStatusTally,
    complexity,
    gate,
    gateParams,
    qualityInput,
    accuracy,
    elevationRangeM,
    minZ: Number.isFinite(minZ) ? minZ : Number.NaN,
    maxZ: Number.isFinite(maxZ) ? maxZ : Number.NaN,
    interpolation,
    execution,
    groundEvidence: measureGroundEvidence(reportedPoints, reportedClasses, groundPts, gf.isGround, {
      axis: verticalAxis, cellSize: params.cellSizeM, cellMetres: gridGeometry.unitResolved ? params.cellSizeM * horizUnitToMetres : null,
      sampled: dtm.coverageMode !== 'full' || densityScale > 1, groundInside,
    }),
    aggregation,
    despikeApplied,
    crs,
    verticalDatum,
    verticalUnitToMetres: params.verticalUnitToMetres ?? null,
    cellSizeM: params.cellSizeM,
    gridGeometry,
    coreWarnings: warnings,
    inputSha256: pointsSha256(input instanceof Float32Array ? input : pointsXyz(points)),
  };
}

/**
 * The `AnalyseContoursResult` fields `contoursFromCore` reports identically
 * whether or not an interval was chosen — the core/quality/gate facts, none
 * of which depend on the contour products below them. Factored out so the
 * no-interval early return and the normal return cannot drift apart.
 */
function coreResultFields(
  dtm: TerrainCore['dtm'],
  core: TerrainCore,
  gridRecommendation: GridRecommendation | null,
  gate: IntervalGateResult,
): Pick<
  AnalyseContoursResult,
  | 'dtm' | 'validation' | 'reliabilitySplit' | 'blockedAccuracy' | 'verticalScaleResolved'
  | 'horizontalScaleResolved' | 'confidenceOrdering' | 'confidenceCalibrationApplied'
  | 'confidenceToleranceM' | 'quality' | 'qualityScore' | 'cellMetrics' | 'surface'
  | 'unclassifiedFraction' | 'groundClassPresent' | 'excludedByClassification' | 'accuracyStandards'
  | 'cellStatusTally' | 'complexity' | 'gridRecommendation' | 'gate' | 'inputSha256' | 'execution' | 'groundEvidence'
> {
  return {
    ...(core.inputSha256 ? { inputSha256: core.inputSha256 } : {}),
    ...(core.execution ? { execution: core.execution } : {}),
    ...(core.groundEvidence ? { groundEvidence: core.groundEvidence } : {}),
    dtm,
    validation: core.validation,
    reliabilitySplit: core.reliabilitySplit,
    blockedAccuracy: core.blockedAccuracy,
    verticalScaleResolved: core.verticalScaleResolved,
    horizontalScaleResolved: core.gridGeometry.unitResolved,
    confidenceOrdering: core.confidenceOrdering,
    confidenceCalibrationApplied: core.confidenceCalibrationApplied,
    confidenceToleranceM: core.confidenceToleranceM,
    // The quality verdict reads the recommended interval, so it follows the
    // gate this result reports (re-evaluated when that is the world-bounds one).
    quality: gate === core.gate || !core.qualityInput
      ? core.quality
      : evaluateDtmQuality({
        ...core.qualityInput,
        recommendedIntervalM: gate.recommendedM,
        noIntervalReason: gate.reliefTooSmall ?? null,
      }),
    qualityScore: core.qualityScore,
    cellMetrics: core.cellMetrics,
    surface: core.surface,
    unclassifiedFraction: core.unclassifiedFraction, groundClassPresent: core.groundClassPresent,
    excludedByClassification: core.excludedByClassification,
    accuracyStandards: core.accuracyStandards,
    cellStatusTally: core.cellStatusTally,
    complexity: core.complexity,
    gridRecommendation,
    gate,
  };
}

/**
 * Run the interval-DEPENDENT half of the pipeline against a precomputed
 * {@link TerrainCore}: choose the interval, then contours → stitch → style →
 * smooth → feature model → tally → labels, plus the requested-interval-aware
 * grid recommendation. Cheap — no DTM, validation or surface work is redone.
 *
 * Composes the full {@link AnalyseContoursResult} from the core + the contour
 * products, so the returned shape is identical to a single-pass run.
 * Deterministic.
 */
export function contoursFromCore(
  core: TerrainCore,
  intervalParams: IntervalContourParams = {},
): AnalyseContoursResult {
  const { crs, verticalDatum, cellSizeM, dtm, minZ, maxZ } = core;
  // The core holds an inert 1 for an unresolved scale; the model states none.
  const verticalUnitToMetres = core.verticalScaleResolved ? core.verticalUnitToMetres : null;
  // Re-gate on world bounds (minZ + oz, maxZ + oz): the levels `contoursAt`
  // draws are anchored to world elevation through `levelOriginZ`.
  const gate = gateAtLevelOrigin(core.gateParams, core.gate, intervalParams.levelOriginZ);
  // The contour shape style for this run. Default 'smooth' reproduces the
  // historical Chaikin ×2 default exactly, so the live on-screen contours are
  // byte-identical. `shapeStyle` wins; otherwise the legacy `smooth:false`
  // boolean maps to 'crisp'. Captured once so every path agrees and the README
  // provenance reflects the real decision.
  const shapeStyle: ContourShapeStyle =
    intervalParams.shapeStyle ??
    (intervalParams.smooth === false ? 'crisp' : defaultContourShapeStyle);
  // Back-compat boolean: anything but raw geometry counts as "smoothed".
  const smoothingApplied = shapeStyle !== 'crisp';
  // The generalization tolerance actually applied (cells). Only the 'generalized'
  // style runs the Douglas–Peucker pass; for every other style it is null so the
  // provenance never claims a tolerance a style did not use. When the caller does
  // not specify one, the historical default (0.5) is what applyContourShapeStyle
  // uses, so we record that exact value.
  const generalizeToleranceCells =
    shapeStyle === 'generalized'
      ? (intervalParams.generalizeToleranceCells ?? GENERALIZE_EPS_CELLS)
      : null;
  // Interval-dependent warnings are appended AFTER the core warnings so the
  // composed `warnings` array is in the same order as a single-pass run.
  const warnings: string[] = [...core.coreWarnings];

  // The grid + interval recommendation reads the requested interval, so it is
  // part of the interval stage (the geometry inputs come from the core).
  // Withheld outright when no linear scale resolved: the ladders are metre
  // ladders, so advising from unconverted source coordinates would recommend a
  // cell size and an interval chosen for a site of the wrong size. No
  // recommendation is honest; a confident wrong one is not.
  const gridRecommendation = core.gridGeometry.unitResolved
    ? recommendGrid({
      pointCount: core.gridGeometry.pointCount,
      dataAreaM2: core.gridGeometry.dataAreaM2,
      widthM: core.gridGeometry.widthM,
      depthM: core.gridGeometry.depthM,
      reliefM: core.gridGeometry.reliefM,
      requestedIntervalM: intervalParams.intervalM ?? null,
    })
    : null;

  // Choose the interval: explicit > recommended.
  const intervalM = intervalParams.intervalM ?? gate.recommendedM ?? null;
  // Relief too small is a fact about the site, not about reliability; the
  // quality reasons already say it.
  if (intervalParams.intervalM == null && gate.recommendedM == null && !gate.reliefTooSmall) {
    warnings.push('no reliable contour interval for this scan');
  }

  const generationParams: AnalyseGenerationParams = {
    interpolation: core.interpolation,
    contourStyle: shapeStyle,
    generalizeToleranceCells,
    smoothing: smoothingApplied,
    despike: core.despikeApplied,
    aggregation: core.aggregation,
  };

  // 6-10) Contours → stitch → style → model → tally.
  if (intervalM == null) {
    const emptyContours: ContourSet = {
      levels: [],
      intervalM: 0,
      requestedIntervalM: 0,
      crs,
      verticalDatum,
      minZ: Number.isFinite(minZ) ? minZ : Number.NaN,
      maxZ: Number.isFinite(maxZ) ? maxZ : Number.NaN,
      warnings: ['no interval chosen'],
    };
    return {
      ...coreResultFields(dtm, core, gridRecommendation, gate),
      intervalM: null,
      requestedIntervalM: null,
      contours: emptyContours,
      stitched: [],
      style: { levels: [], warnings: [] },
      model: buildFeatureModel([], [], {
        crs,
        horizontalEpsg: dtm.horizontalEpsg,
        localFrameName: dtm.localFrameName,
        verticalDatum,
        verticalUnitToMetres,
        intervalM: 0,
        coverageMode: dtm.coverageMode,
        contourStyle: shapeStyle,
      }),
      tally: tallyContourSet(emptyContours),
      labels: [],
      accuracy: core.accuracy,
      elevationRangeM: core.elevationRangeM,
      generationParams,
      warnings,
    };
  }

  const contours = contoursAt(dtm, { intervalM, levelOriginZ: intervalParams.levelOriginZ });
  warnings.push(...contours.warnings);
  // The interval of the levels that were actually emitted. Thinning (an
  // over-fine request against the level cap) makes this coarser than
  // `intervalM`; everything downstream — styling, the export model, provenance
  // — describes the emitted levels, so it reads this.
  // `contoursAt` is called above without an explicit `levels` list, so it
  // always resolves a single spacing here; the null case belongs to the
  // explicit-levels API, which this path does not use.
  const emittedIntervalM = contours.intervalM ?? intervalM;
  // Cell-size-aware endpoint quantum: the fixed 1 mm key is ≈111 m in a
  // degree-denominated frame and would weld a fine geographic grid's
  // contours into one blob; scaling by the cell keeps the join unit-free.
  let stitched = stitchContourSet(contours, cellSizeM);

  // Index contours are chosen on WORLD elevation (local value + levelOriginZ),
  // the same frame `contoursAt` anchors the levels to, so index lines, their
  // labels, the exported contour_type and every weight derived from `isIndex`
  // fall on round world elevations rather than round local ones.
  const style = styleLevels(
    contours.levels.map((l) => l.value),
    {
      intervalM: emittedIntervalM,
      indexEvery: intervalParams.indexEvery ?? 5,
      originZ: intervalParams.levelOriginZ,
    },
  );

  // Beauty: apply the chosen shape style to the raw stitched runs. Every style
  // is honesty-gated (the smoother/simplifier provably never move a low-
  // confidence vertex or bridge a gap). 'crisp' is identity; 'smooth' (default)
  // is exactly the historical Chaikin ×2, so the live contours are unchanged.
  // All levels go in together, so lines of different levels are kept apart.
  const layer = styleContourLayer(stitched.flatMap((level) => level.polylines), shapeStyle, {
    cellSizeM,
    generalizeToleranceCells: intervalParams.generalizeToleranceCells,
    generalizeMode: intervalParams.generalizeMode,
  });
  let taken = 0;
  stitched = stitched.map((level) => ({
    value: level.value,
    polylines: layer.polylines.slice(taken, (taken += level.polylines.length)),
  }));
  const simplifiedLess = layer.linesSimplifiedLess;
  if (simplifiedLess > 0) {
    warnings.push(
      `Contour lines simplified less than the style sets: ${simplifiedLess} of ${layer.polylines.length}. ` +
        'At full strength a small ring would lose its area, or a line would cross itself or another line.',
    );
  }

  const model = buildFeatureModel(stitched, style.levels, {
    crs,
    horizontalEpsg: dtm.horizontalEpsg,
    localFrameName: dtm.localFrameName,
    verticalDatum,
    verticalUnitToMetres,
    intervalM: emittedIntervalM,
    requestedIntervalM: intervalM,
    coverageMode: dtm.coverageMode,
    contourStyle: shapeStyle,
  });
  const tally = tallyContourSet(contours);

  // Labels along index contours only.
  const indexValues = new Set(style.levels.filter((l) => l.isIndex).map((l) => l.value));
  const indexPolylines = stitched
    .filter((level) => indexValues.has(level.value))
    .flatMap((level) => level.polylines);
  // Labelled wherever the line is drawn as solid or dashed, as on the PDF
  // sheet; a low-confidence gap stays unlabelled. An index line over filled
  // cells still carries its height.
  const labels = placeLabels(indexPolylines, {
    spacingM: intervalParams.labelSpacingM ?? Math.max(cellSizeM * 25, 1),
    confidenceFloor: DASHED_LABEL_FLOOR,
  });

  return {
    ...coreResultFields(dtm, core, gridRecommendation, gate),
    intervalM: emittedIntervalM,
    requestedIntervalM: intervalM,
    contours,
    stitched,
    style,
    model,
    tally,
    labels,
    accuracy: core.accuracy,
    elevationRangeM: core.elevationRangeM,
    generationParams: simplifiedLess > 0
      ? { ...generationParams, contourLinesSimplifiedLess: simplifiedLess }
      : generationParams,
    warnings,
  };
}

/**
 * Run the full honest-contour pipeline on a point set. Composition of
 * {@link computeTerrainCore} (heavy, interval-independent) and
 * {@link contoursFromCore} (cheap, interval-dependent) so the result is
 * byte-identical to the original single-pass implementation.
 *
 * Accepts the preferred Float32Array of XYZ triples (zero-copy-friendly,
 * boxed once internally) or a `TerrainPoint[]`. Deterministic.
 */
export function analyseContours(
  input: TerrainPointInput,
  params: AnalyseContoursParams,
): AnalyseContoursResult {
  return contoursFromCore(computeTerrainCore(input, params), params);
}

/** Which points the obstruction surface rests on; see {@link SurfaceSampleBasis}. */
function surfaceSampleBasis(
  pointsRead: number,
  params: Pick<TerrainCoreParams, 'samplePointScale' | 'withheldExcluded' | 'withheldExcludedCount'>,
  coverage: SurfaceSampleBasis['coverage'],
  classes: ArrayLike<number> | undefined,
): SurfaceSampleBasis {
  let noiseExcluded = 0;
  let noClassReturns = 0; let highNoiseExcluded = 0;
  for (let i = 0; i < (classes?.length ?? 0); i++) {
    if (isNoiseClass(classes![i])) { noiseExcluded++; if (classes![i] === HIGH_NOISE_CLASS) highNoiseExcluded++; }
    else if (classes![i] === NO_CLASS_CODE) noClassReturns++;
  }
  const scale = params.samplePointScale;
  // The scale is source points per point read, Withheld ones included, so the
  // source estimate is built from the same base.
  const withheld = params.withheldExcludedCount ?? 0;
  const read = pointsRead + withheld;
  const sourcePoints = Number.isFinite(scale) && (scale as number) > 1 ? Math.round(read * (scale as number)) : read;
  const unread = sourcePoints - read;
  return {
    sampled: coverage !== 'full' || unread > 0,
    coverage,
    pointsRead,
    sourcePoints,
    noiseExcluded, ...(classes ? { noClassReturns, highNoiseExcluded } : {}),
    withheldExcluded: params.withheldExcluded ?? null,
  };
}
