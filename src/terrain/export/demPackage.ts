/**
 * demPackage.ts
 *
 * Assemble a georeferenced DEM deliverable from an analysis result: the
 * bare-earth DTM, the top-surface DSM, and the canopy height model (CHM), each
 * as both an Esri ASCII Grid (.asc) and a Float32 GeoTIFF (.tif), plus an
 * optional .prj (CRS WKT) and a metadata README with the survey details, and
 * a six-band terrain evidence GeoTIFF (per-cell support on the DTM grid, see
 * demEvidence.ts) bound into the DTM passport. On request, a two-band
 * sensitivity GeoTIFF (model spread over a fixed ensemble, see
 * demSensitivity.ts) is added and bound the same way. Bundled into a single
 * store-only ZIP.
 *
 * Pure-data: returns the ZIP bytes; no DOM. The DSM is the result's own top
 * surface with its own NoData cells. A result saved without one is
 * reconstructed as DTM + canopy height, and the README says so.
 *
 * Honesty contract: the DEM export stays AVAILABLE even when the contour
 * quality gate is preview-only or the coverage is partial — the bare-earth
 * raster is still real data. But the README is then self-documenting about it:
 * it always carries the coverage mode, the quality-gate verdict, the warnings
 * list, the generation parameters, and a real bounds extent, and it leads with
 * a prominent PRELIMINARY caveat whenever the data is not full + ready.
 */

import { safeEntryName } from '../../export/safeText';
import type { ExportDigests } from '../../science/exportDigestRecord';
import {
  buildEvidenceContractView,
  type EvidenceContractView,
} from '../../validation/evidenceBoundaryInspector';
import { dtmCellsEvidenceText, dtmMeasuredCellsEvidence, liveDtmGridRule, type DtmGridRule } from '../../validation/scopedEvidence';
import { evidenceLabel, type EvidenceLevel } from '../../validation/evidenceLevel';
import { buildScientificArtifactPassport } from '../../science/scientificArtifactPassport';
import { demSurfaceDigest, DEM_SURFACE_DIGEST_VERSION, type DemSurfaceDigestInput } from './demSurfaceDigest';
import { areaReceiptBytes, buildAreaReceipt } from './areaReceipt';
import { areaRunOf } from './areaRunFacts';
import type { AnalysedBasis } from './analysedBasis';
import type { AnalyseContoursResult } from '../contour/analyseContours';
import { epsgFromCrsLabel } from '../../export/crsIdentifier';
import { isAnchorNotAnalysedRefusal } from '../../export/lonLatMapper';
import {
  buildExportProvenance,
  analysisRecordFromProvenance,
  processingManifestFromProvenance,
  provenanceLines,
  provenanceGeoTiffMetadata,
  dtmArtifactClaims,
  type ExportPermitStamp,
  coverageValue,
} from './exportProvenance';
import { writeAsciiGrid } from './demAsciiGrid';
import { crsFromWkt, rasterHorizontalWkt } from '../../io/crs';
import { compoundWkt, wktForEpsg } from '../../io/epsgWkt';
import { definitionForStatedUnit } from '../../convert/epsgUnitConflict';
import {
  isGeoTiffEpsgCode,
  verticalUnitGeoKeyCode,
  resolveVerticalGeoKeys,
  verticalUnitName,
  writeGeoTiffDroppingVerticalConflict,
  rasterVerticalGeoKeys,
  VERTICAL_CRS_UNITS,
  type VerticalGeoKeyResolution,
} from './demGeoTiff';
import { chooseNoData, DEFAULT_NO_DATA } from './demNoData';
import {
  hasEvidenceArrays,
  terrainEvidenceBands,
  writeTerrainEvidenceGeoTiff,
  terrainEvidenceReadmeLines,
  TERRAIN_EVIDENCE_METHOD_ID,
  type EvidenceGeoreference,
  type EvidenceGrid,
} from './demEvidence';
import {
  writeTerrainSensitivityGeoTiff,
  terrainSensitivityBands,
  terrainSensitivityReadmeLines,
  TERRAIN_SENSITIVITY_METHOD_ID,
  type SensitivityGeoreference,
  type SensitivityMemberGrid,
} from './demSensitivity';
import {
  reconstructionResidual,
  terrainAttentionBands,
  writeTerrainAttentionGeoTiff,
  verticalReferenceInUnit,
  demEvidenceTier,
  demEvidenceRecord,
  terrainAttentionReadmeLines,
  TERRAIN_ATTENTION_METHOD_ID,
  type AttentionBands,
  type AttentionGeoreference,
  type AttentionInputs,
  type DemEvidenceRecord,
  type ReconstructionResidual,
  ATTENTION_NO_DATA,
} from './demAttention';
import { horizontalCellMetresXY } from '../ground/horizontalScale';
import {
  evidenceCodeTable,
  attentionCodeTables,
  sensitivityMembersCodeTable,
  writePalettedQml,
  writePseudocolorQml,
  codeTablesReadmeLines,
  type CodeTable,
} from './demCodeTables';
import { buildZip, type ZipEntry } from '../../convert/zipStore';
import { buildSha256Manifest } from './sha256';
import { executionReadmeLines } from '../ground/terrainExecution';
import { interpretationLevelText } from '../../science/sourceInterpretation';
import { selectedAreaReadmeLines } from './selectedArea';
import { packageDsm, canopyMask, topsBelowTerrain, dsmReadmeLines, type PackageDsm } from '../surface/topSurface';
import {
  noiseEffect, noiseFreeSurface, noiseLeaveOutGap, noiseLeftOutMetadata, noiseReadmeLines, NOISE_SURFACE_GAP_TEXT, type NoiseEffect,
} from '../surface/noiseFreeSurface';
import { SURFACE_POLICY_JSON, SURFACE_POLICY_METHOD_VERSION, surfacePolicyBytes, type SurfacePolicy } from './surfacePolicyRecord';
import { basisOf } from '../../process/runRecord';
import type { ClassOrigin } from '../../model/PointCloud';
import { verticalUnitLabel, horizontalUnitLabel, UNIT_FACTORS } from '../../units/units';

// The integrity manifest moved beside the hash it is built from, where the
// contour package can reach it without importing a DEM module. Re-exported so
// the callers that knew it here still do.
export { buildSha256Manifest } from './sha256';
// Re-exported so the export dialog reaches the ensemble through the one lazy
// DEM chunk it already loads.
export { runDemSensitivity } from './demSensitivity';

/**
 * Resolved linear unit of a projected CRS — the SAME vocabulary the DXF
 * `$INSUNITS` seam uses. Drives the README's horizontal cell-size / bounds unit
 * (and, on a foot CRS, the elevation unit) so a foot-based scan never reads "m".
 */
export type DemLinearUnit = 'metre' | 'foot' | 'us-survey-foot' | 'unknown';

/**
 * Plain horizontal-unit label for a PROJECTED CRS (geographic frames label
 * "degrees" separately). A foot CRS (international or US survey) reads "ft"; an
 * omitted / metre / unknown unit keeps the standing metre default for
 * back-compat (the terrain stack's `unitToMetres` defaults to 1).
 */
function projectedUnitLabel(unit: DemLinearUnit | undefined): string {
  // Two different absences. `undefined` is a projected CRS with no UNIT clause,
  // and the WKT default for that is the metre, a convention this project pins
  // deliberately and the README tests state. `'unknown'` is a resolved frame
  // that could not determine the unit, which the previous ternary also read as
  // metres: the README printed "Cell size 1 m" for a scan whose unit never
  // resolved. Only the second is not metres.
  if (unit === undefined) return 'm';
  return horizontalUnitLabel({ isGeographic: false, linearUnit: unit });
}

/**
 * Elevation-unit word for the README, mapped from the units.ts short label
 * (`'m'` / `'ft'` / `'units'`). The DTM stores Z in the scan's SOURCE vertical
 * units, so the label is derived from the resolved VERTICAL factor the caller
 * CLAIMS (`opts.verticalUnitToMetres`), never the horizontal one — a compound CRS (metre
 * plan over a foot height, or the reverse) would otherwise stamp the README and
 * the GeoTIFF vertical GeoKey with different units for the SAME zip. `'units'`
 * (an absent / degenerate factor) reads `'unknown'`, the fail-closed contract
 * the contour deliverable already uses — never a fabricated metre.
 */
const ELEVATION_UNIT_NAME = { m: 'metres', ft: 'feet', units: 'unknown' } as const;

export interface DemPackageOptions {
  /**
   * Absolute world origin (cloud origin). `x`/`y` shift the grid frame; `z` (the
   * dropped vertical origin) is added back to the DTM and DSM elevation values so
   * a recentred scan writes real source heights, not the recentred-negative
   * local frame. CHM is a height DIFFERENCE (DSM−DTM) and is never shifted.
   */
  readonly worldOrigin?: { readonly x: number; readonly y: number; readonly z?: number } | null;
  /**
   * SHA-256 of the source file, when the loader verified one. Left unset where
   * no digest was taken, and the passport records that as unavailable rather
   * than as an absent field that might have held one.
   */
  readonly sourceSha256?: string | null;
  /** Source-file digest and CRS origin for the README provenance and the passport. */
  readonly digests?: ExportDigests | null;
  /** Why a package with no world origin is in a local frame ({@link localFrameReasonFor}). */
  readonly localFrameReason?: string;
  /** Base filename (no extension) for the entries. Default 'terrain'. */
  readonly basename?: string;
  /** Metres per source vertical unit, or null when the frame resolved none. */
  readonly verticalUnitToMetres?: number | null;
  /** CRS WKT for the .prj sidecar, when available. */
  readonly wkt?: string | null;
  /** True when the horizontal CRS is geographic (lat/lon, degree cells). */
  readonly isGeographic?: boolean;
  /**
   * Resolved linear unit of a projected CRS. Drives the README's cell-size /
   * bounds / elevation unit so a foot-based scan reads "ft" / "feet" instead of
   * the metre default. Omitted ⇒ the standing metre assumption (back-compat).
   */
  /**
   * Metres per horizontal unit when the CRS states a valid unit that
   * `linearUnit` cannot name (a centimetre or kilometre grid). Ground
   * distances (the attention residual's cell size) use it.
   */
  readonly horizontalUnitToMetres?: number | null;
  readonly linearUnit?: DemLinearUnit;
  /** ISO generation timestamp. Default `new Date().toISOString()`. */
  readonly generationDateIso?: string;
  /** Producing software name. Default 'OpenLiDARViewer'. */
  readonly softwareName?: string;
  /** Producing software version. Default 'unknown'. */
  readonly softwareVersion?: string;
  /** Terrain metric version (e.g. 'v0.4.1'). Default 'unknown'. */
  readonly metricVersion?: string;
  /**
   * The §19 evidence-gate permit stamp for this raster (from the unified
   * resolver, DTM claim). Stamped into the README provenance so the package
   * records the same gate decision as the contour exports. null / omitted when
   * the export did not route through the gate.
   */
  readonly exportPermit?: ExportPermitStamp | null;
  /** The analysed basis the frame recorded; see `ExportProvenanceOptions.analysedBasis`. */
  readonly analysedBasis?: AnalysedBasis | null;
  /**
   * The sensitivity ensemble's member grids (demSensitivity.ts), member 0 the
   * canonical run this result came from. Off by default: omitted or null writes
   * no sensitivity raster. The caller runs the ensemble; this only writes it.
   */
  readonly sensitivityGrids?: readonly SensitivityMemberGrid[] | null;
  /**
   * Write the attention raster (demAttention.ts) beside the evidence raster.
   * Off by default: on OLV-DS-090 it added 37.5% to the package export time,
   * above the 10% the cost rule in
   * validation/protocols/evidencedem-attention-v1.md allows for a default.
   */
  readonly attention?: boolean;
  /**
   * Which returns the DSM and CHM keep. Omitted keeps every return: the DSM is
   * the highest return per cell. `exclude-noise-7-18` leaves out returns
   * classed as noise, and throws with the reason when the result cannot tell
   * them apart or holds no surface without them.
   */
  readonly surfacePolicy?: SurfacePolicy;
  /** Where the classes the run read came from, when recorded. */
  readonly classOrigin?: ClassOrigin | null;
  /**
   * True when the run's ground is not confirmed as the producer's class 2 as
   * delivered (the frame's `groundIsDerived`). The README warnings then do not
   * call that class 2 trusted. Omitted keeps the trusted wording.
   */
  readonly groundIsDerived?: boolean;
}

/**
 * Parse an authority code from a CRS identifier, or null.
 *
 * This is fed the CRS DISPLAY label (`terrainAnalysisRunner` passes the
 * resolver's `name` through as `dtm.crs`; `verticalDatum` is a datum name), and
 * it previously matched any 3–6 digit run with the `EPSG:` prefix OPTIONAL. So
 * every CRS whose name carries a year stamped its GeoTIFF with that year:
 * `CH1903+ / LV95` wrote 1903 instead of 2056, `Mexico ITRF2008 / LCC` wrote
 * 2008 instead of 6362, `Baltic 1977` wrote 1977 instead of 5705. A raster
 * asserting the wrong CRS is worse than one asserting none, because a reader
 * places it confidently rather than asking.
 *
 * Delegates to the shared identifier helper so the rule for "does this label
 * name a code" lives in one place — it requires an explicit `EPSG:` token and
 * accepts both the bare form and the parenthesised form the parsers build.
 */
export function parseEpsg(id: string | null | undefined): number | null {
  return epsgFromCrsLabel(id);
}


// Wording for an export with no world origin. The terrain gather folds every
// shown layer into one project frame; when the contributing layers do not share
// one source origin (or one of several carries a placement) no origin is published, and
// the DEM and Complete packages write the surface at project-frame offsets with
// no CRS on any file. Both state that frame and its cause in these words.

/** What the files hold when no world origin was published. */
export const LOCAL_FRAME_STATE = 'local frame, not georeferenced; elevations recentred';

/** Why no world origin was published, and the step that places the export. */
export const LOCAL_FRAME_REASON =
  'The scan shares a project frame with another loaded layer, so this export is not placed in real coordinates. Open the scan on its own to export it placed.';

/**
 * Why a local-frame export is not placed, from the lon/lat refusal the export
 * carries: the anchor case (the active scan is not the scan analysed) names
 * its own cause and step; every other case is the shared project frame.
 */
export function localFrameReasonFor(lonLatRefusal: string | null | undefined): string {
  return lonLatRefusal && isAnchorNotAnalysedRefusal(lonLatRefusal) ? lonLatRefusal : LOCAL_FRAME_REASON;
}

/** Why the evidence raster marks every cell unresolved in a local-frame package. */
const LOCAL_FRAME_EVIDENCE_CAUSE = 'This package is in a local frame and carries no CRS';

/** Print a numeric coordinate at full precision, or an explicit fallback. */
function coord(v: number | null | undefined): string {
  return v != null && Number.isFinite(v) ? String(v) : 'unknown';
}

/** Options for {@link buildDemReadme}. */
export interface DemReadmeOptions {
  /** False when the rasters carry no world origin: no CRS is written and the README says so. Default true. */
  readonly placed?: boolean;
  /** Why the package is in a local frame, when it is. Default {@link LOCAL_FRAME_REASON}. */
  readonly localFrameReason?: string;
  /**
   * True when placed rasters carry no CRS: no EPSG code the GeoTIFF keys can
   * hold and no horizontal WKT, so they sit at the scan's own source
   * coordinates. The README then names that frame instead of a projected CRS.
   * Default false.
   */
  readonly sourceCoordinates?: boolean;
  readonly result: AnalyseContoursResult;
  /** Source-file digest and CRS origin for the provenance block. */
  readonly digests?: ExportDigests | null;
  readonly basename: string;
  readonly isGeographic: boolean;
  /** Metres per source vertical unit, or null when the frame resolved none. */
  readonly verticalUnitToMetres?: number | null;
  /**
   * What the DTM and DSM GeoTIFFs carry as their vertical CRS, from
   * {@link resolveVerticalGeoKeys}. Omitted or `none` prints no line.
   */
  readonly verticalGeoKeys?: VerticalGeoKeyResolution | null;
  /**
   * A horizontal EPSG code the GeoTIFF keys cannot hold (see
   * {@link isGeoTiffEpsgCode}), and whether a .prj from the source WKT is
   * written. Omitted or null prints no line.
   */
  readonly unstoredEpsg?: { readonly epsg: number; readonly inPrj: boolean } | null;
  /**
   * Why no .prj was built from the EPSG code: the code's unit is not the one the
   * source states. Omitted or null prints no line.
   */
  readonly prjWithheld?: string | null;
  /**
   * True when the GeoTIFFs carry no CRS key but each raster's .prj holds the
   * CRS: a GIS reading the GeoTIFF alone finds none. Default false.
   */
  readonly crsInPrjOnly?: boolean;
  /** The NoData value every raster in the package declares. Default -9999. */
  readonly noData?: number;
  /** The DTM band as the package writes it, for the surface digest. */
  readonly surfaceDigestInput?: DemSurfaceDigestInput;
  /** The DSM written to the package; omitted writes no line about it. */
  readonly dsm?: PackageDsm;
  /** Noise returns in the DSM and CHM, and whether they were left out; omitted writes no line. */
  readonly noise?: { readonly effect: NoiseEffect; readonly leftOut: boolean; readonly classOrigin: ClassOrigin | null };
  /**
   * Resolved linear unit of a projected CRS (ignored when `isGeographic`).
   * Omitted ⇒ the standing metre assumption.
   */
  readonly linearUnit?: DemLinearUnit;
  /** Bounds extent in CRS units (lower-left + upper-right). null when unknown. */
  readonly boundsMinX: number | null;
  readonly boundsMinY: number | null;
  readonly boundsMaxX: number | null;
  readonly boundsMaxY: number | null;
  readonly generationDateIso: string;
  readonly softwareName: string;
  readonly softwareVersion: string;
  readonly metricVersion: string;
  /** The evidence-gate permit stamp for this raster, or null. */
  readonly exportPermit?: ExportPermitStamp | null;
  readonly analysedBasis?: AnalysedBasis | null;
  /**
   * True when the run's ground is not confirmed as the producer's class 2 as
   * delivered (the frame's `groundIsDerived`). The README warnings then do not
   * call that class 2 trusted. Omitted keeps the trusted wording.
   */
  readonly groundIsDerived?: boolean;
  /**
   * Filename of the terrain evidence raster in the same package, or null /
   * omitted when the package carries none.
   */
  readonly evidenceFilename?: string | null;
  /** Vertical unit label of the evidence raster's dispersion band. Default 'unknown'. */
  readonly evidenceVerticalUnit?: string;
  /** False when the evidence raster marks every cell unresolved. Default true. */
  readonly evidenceFrameResolved?: boolean;
  /** The area receipt's file name, when the surface came from a drawn area. */
  readonly areaReceiptFilename?: string | null;
  /** Filename of the sensitivity raster in the same package, or null / omitted. */
  readonly sensitivityFilename?: string | null;
  /** Filename of the attention raster in the same package, or null / omitted. */
  readonly attentionFilename?: string | null;
  /** DEM evidence tier record; omitted writes no tier section. */
  readonly demEvidence?: DemEvidenceRecord | null;
  /**
   * The code tables of the code rasters the package holds, each with the
   * raster file and the QGIS style file that renders it; omitted writes no
   * code-table section. Built by buildDemPackage from the rasters it wrote.
   */
  readonly codeTables?: readonly { readonly table: CodeTable; readonly rasterFile: string; readonly styleFile: string }[] | null;
}

/** Heights "in metres" / "in feet" / "in US survey feet", by GeoTIFF unit code. */
const HEIGHT_UNIT_PLURAL: Record<number, string> = { 9001: 'metres', 9002: 'feet', 9003: 'US survey feet' };

const vcrsLabel = (code: number): string => {
  const e = VERTICAL_CRS_UNITS[code];
  return e ? `EPSG:${code} (${e.name})` : `EPSG:${code}`;
};

/** How the README names the rasters: the files, and what they hold. */
interface RasterNames { readonly files: string; readonly holders: string }
const DTM_AND_DSM: RasterNames = { files: 'the DTM and DSM GeoTIFFs', holders: 'The DTM and DSM' };

/**
 * README lines saying which vertical CRS the DTM and DSM GeoTIFFs carry, and
 * why none is written when the source's code and height unit do not give a
 * consistent one.
 */
export function verticalCrsReadmeLines(
  res: VerticalGeoKeyResolution | null | undefined,
  rasters: RasterNames = DTM_AND_DSM,
): string[] {
  if (res == null || res.status === 'none') return [];
  const pad = '                 ';
  if (res.status === 'written') {
    const lines = [`  Vertical CRS   ${vcrsLabel(res.epsg)} in ${rasters.files} (GeoTIFF 1.1 keys)`];
    const text = [
      res.epsg !== res.requestedEpsg
        ? `The source gave EPSG:${res.requestedEpsg} with heights in ${HEIGHT_UNIT_PLURAL[res.unitCode]}; EPSG:${res.epsg} is the same vertical reference in that unit.`
        : '',
      `The height unit is the source's vertical unit, or its horizontal unit when the source declares no vertical unit.`,
    ].filter(Boolean).join(' ');
    return [...lines, ...wrapReadme(text, pad)];
  }
  const unit = verticalUnitName(res.unitCode);
  const heights = res.unitCode != null ? HEIGHT_UNIT_PLURAL[res.unitCode] : null;
  const tail = unit
    ? `The GeoTIFFs record the height unit only as the band unit (GDAL UNITTYPE "${unit}").`
    : `The GeoTIFFs state no height unit.`;
  let why: string;
  if (res.status === 'conflict') {
    why = `The source gave ${vcrsLabel(res.requestedEpsg)}, which EPSG defines in ` +
      `${HEIGHT_UNIT_PLURAL[res.codeUnitCode]}, with heights in ${heights}. The code and the unit disagree, so no vertical CRS is written.`;
  } else if (res.reason === 'no-code-in-unit') {
    why = `The source gave ${vcrsLabel(res.requestedEpsg)} with heights in ${heights}, and EPSG has no vertical CRS for that reference in ${heights}.`;
  } else if (res.reason === 'depth-axis') {
    why = `The source gave ${vcrsLabel(res.requestedEpsg)}, a depth CRS whose axis points down. ${rasters.holders} hold heights, which that CRS would read with the sign reversed.`;
  } else if (res.reason === 'unverified-code') {
    why = `The source gave EPSG:${res.requestedEpsg}, which is not among the vertical CRS codes whose unit the writer can check.`;
  } else {
    why = `The source gave ${vcrsLabel(res.requestedEpsg)} but no recognised height unit, so the code's own unit cannot be checked against the heights.`;
  }
  return [`  Vertical CRS   not written to ${rasters.files}.`, ...wrapReadme(`${why} ${tail}`, pad)];
}

/**
 * The README line for a horizontal EPSG code the GeoTIFF keys cannot hold:
 * the rasters carry no CRS key, and the CRS is in the .prj when the source WKT
 * gave one.
 */
function unstoredEpsgReadmeLines(u: { readonly epsg: number; readonly inPrj: boolean } | null | undefined): string[] {
  if (u == null) return [];
  const pad = '                 ';
  const where = u.inPrj ? 'the CRS is in the .prj only.' : 'the rasters carry no CRS.';
  const lines = wrapReadme(`EPSG:${u.epsg} cannot be stored in GeoTIFF keys; ${where}`, pad);
  return lines.map((l, i) => (i === 0 ? `  CRS            ${l.slice(pad.length)}` : l));
}

/** Prose under a README label in the Raster block's column, wrapped. */
function labelledReadmeLines(label: string, text: string): string[] {
  const pad = '                 ';
  return wrapReadme(text, pad).map((l, i) => (i === 0 ? `  ${label.padEnd(pad.length - 2)}${l.slice(pad.length)}` : l));
}

/** Wrap prose to README width under a fixed indent. */
function wrapReadme(text: string, indent: string, width = 78): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && indent.length + line.length + 1 + word.length > width) {
      out.push(indent + line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) out.push(indent + line);
  return out;
}

/** Map a coverage mode to a one-line plain-English label. */
function coverageLabel(mode: string, sampledBasis = false): string {
  if (mode === 'full' && sampledBasis) return 'full (every point of the analysis subsample participated)';
  switch (mode) {
    // "every point the analysis was handed", not every point in the file: on a
    // display sample those differ, and the Analysed basis line below says by
    // how much. The old wording read as a claim about the whole file.
    case 'full': return 'full (every point handed to the analysis participated)';
    case 'resident-only': return 'resident-only (streaming scan: only resident nodes were walked)';
    case 'sampled': return 'sampled (a stride / random subset was analysed under budget)';
    default: return mode || 'unknown';
  }
}

/**
 * Build the metadata README that travels with the rasters. ALWAYS self-
 * documenting: CRS + status, vertical datum + status, no-data, cell size, a
 * real bounds extent, coverage mode, quality-gate verdict + status, the
 * warnings list, generation parameters, generation date, and software +
 * version + metric version. Leads with a PRELIMINARY caveat when the data is
 * not full + ready, so a partial / preview export can never read as final.
 */
/**
 * The evidence decision for this artifact, field by field.
 *
 * Answers the questions a reader has about a level: which claim it belongs to,
 * what the claim carries before any study is considered, what it resolved to
 * here, and what the resolver said about applicability. Where a scoped study
 * matched, each envelope field it was checked against is listed with its
 * verdict.
 *
 * This renders `buildEvidenceContractView`, which resolves through the one
 * evidence resolver. It holds no applicability rules of its own.
 */
function evidenceContractLines(result: AnalyseContoursResult): string[] {
  const claims = dtmArtifactClaims(result);
  if (claims.length === 0) return [];
  return renderEvidenceContract(buildEvidenceContractView(claims[0]), liveDtmGridRule(result.dtm));
}

/** Passport evidence block: the scoped decision, else the README's contract view. */
function passportEvidence(
  scoped: { baselineEvidence: string | null; effectiveEvidence: string | null; resolutionState: string; matchedScopedStudy: string | null; applicabilityVerdict: string } | null,
  claims: readonly string[],
) {
  const view = scoped == null && claims.length > 0 ? buildEvidenceContractView(claims[0]) : null;
  return {
    baseline: scoped?.baselineEvidence ?? view?.baselineEvidence ?? null,
    effective: scoped?.effectiveEvidence ?? view?.effectiveEvidence ?? null,
    resolutionState: scoped?.resolutionState ?? view?.resolutionState ?? 'unresolved',
    matchedStudy: scoped?.matchedScopedStudy ?? view?.matchedStudy ?? null,
    applicabilityVerdict: scoped?.applicabilityVerdict ?? view?.applicabilityVerdict ?? 'no scoped study applies',
  };
}

/**
 * The contract as lines, from a resolved view.
 *
 * Split from the resolving above so the absent-level wording can be read back
 * without standing up an analysis to produce it. A level that was never
 * recorded prints as `none recorded` rather than as an empty column: a blank
 * field reads as a level that exists and happens to be empty, which is the
 * opposite of what it means.
 */
function effectiveContractText(view: EvidenceContractView, grid?: DtmGridRule): string {
  if (view.effectiveEvidence != null) return view.effectiveEvidence;
  if (view.resolutionState !== 'external-evidence-out-of-scope') return 'none recorded';
  // The DTM as a whole is not covered, but its measured cells are: say both.
  return view.claimId === 'DTM' ? dtmCellsEvidenceText(grid) : 'not covered by the registered studies';
}

/** A registered level in words, "E4 (Cross-implementation validated)"; anything else as given. */
function levelText(level: string | null): string {
  if (level == null) return 'none recorded';
  return /^E\d_[A-Z_]+$/.test(level) ? `${level.slice(0, 2)} (${evidenceLabel(level as EvidenceLevel)})` : level;
}

const RESOLUTION_TEXT: Readonly<Record<string, string>> = {
  'validated-in-scope': 'inside a registered study',
  'external-evidence-out-of-scope': 'outside the registered studies',
  'applicability-unknown': 'applicability unknown',
};

/**
 * The verdict in words. Outside the registered studies, the resolver's
 * sentence lists study ids and says no level is inherited, while a DTM's
 * measured cells can still carry one (the Effective line). The README says
 * both halves instead.
 */
function verdictText(view: EvidenceContractView, grid?: DtmGridRule): string {
  if (view.resolutionState !== 'external-evidence-out-of-scope') return view.applicabilityVerdict;
  if (view.claimId !== 'DTM') return 'The registered studies do not cover this artifact, so it inherits no level.';
  const whole = 'The registered studies do not cover this surface as a whole, filled cells included, so it inherits no level as a whole.';
  return view.effectiveEvidence == null && dtmMeasuredCellsEvidence(grid) != null
    ? `${whole} Its measured cells are covered, at the level under Effective.`
    : whole;
}

export function renderEvidenceContract(view: EvidenceContractView, grid?: DtmGridRule): string[] {
  const lines = [
    `Evidence contract`,
    `  Claim          ${view.claimId}`,
    `  Baseline       ${levelText(view.baselineEvidence)}`,
    `  Effective      ${view.effectiveEvidence != null ? levelText(view.effectiveEvidence) : effectiveContractText(view, grid)}`,
    `  Resolution     ${RESOLUTION_TEXT[view.resolutionState] ?? view.resolutionState}`,
    `  Matched study  ${view.matchedStudy ?? 'none applies'}`,
    `  Verdict        ${verdictText(view, grid)}`,
  ];
  if (view.envelopeChecks.length > 0) {
    lines.push(`  Envelope`);
    for (const c of view.envelopeChecks) {
      lines.push(`    ${c.field.padEnd(22)} ${c.status}`);
    }
  }
  lines.push(``);
  return lines;
}

/**
 * The vertical factor the package states heights in: the claim factor, gated
 * on the result's own statement that a vertical scale resolved, falling back
 * to the geometry factor only when the caller states no claim. Null = unknown.
 */
function resolvedVerticalFactor(result: AnalyseContoursResult, claim: number | null | undefined): number | null {
  return result.verticalScaleResolved === false ? null : (claim ?? result.dtm.verticalUnitToMetres ?? null);
}

/** What the README states about the DSM beside the DTM. */
function dsmFacts(dsm: PackageDsm, dtm: AnalyseContoursResult['dtm'], noiseLeftOut: boolean): Parameters<typeof dsmReadmeLines>[0] {
  let withoutTerrain = 0;
  for (let i = 0; i < dsm.coverage.length; i++) if (dsm.coverage[i] === 1 && dtm.coverage[i] === 0) withoutTerrain++;
  return { source: dsm.source, withoutTerrain, belowTerrain: topsBelowTerrain(dsm, dtm.z, dtm.coverage), noiseLeftOut };
}

export function buildDemReadme(opts: DemReadmeOptions): string {
  const { result, basename, isGeographic } = opts;
  const dtm = result.dtm;
  const quality = result.quality;

  // ONE provenance object — the SAME builder every other export uses — so the
  // README's reference frame, verdicts, accuracy, software + version and date
  // are word-for-word identical to the GeoJSON / DXF / SVG / map sheet.
  const p = buildExportProvenance(result, {
    // Threaded, not defaulted: the README's reference frame is only "word-for-
    // word identical" to the other exports if it is stamped from the same
    // resolved scale they are.
    verticalUnitToMetres: opts.verticalUnitToMetres ?? null,
    digests: opts.digests ?? null,
    basename,
    generatedAt: opts.generationDateIso,
    softwareVersion: opts.softwareVersion,
    metricVersion: opts.metricVersion,
    exportPermit: opts.exportPermit ?? null,
    // The raster, plus the hold-out accuracy figure when the README prints one.
    evidenceClaimIds: dtmArtifactClaims(result),
    analysedBasis: opts.analysedBasis ?? null,
    groundIsDerived: opts.groundIsDerived === true,
  });

  const cov = (() => {
    let measured = 0; let interp = 0; let total = 0;
    for (let i = 0; i < dtm.coverage.length; i++) {
      if (dtm.selection && dtm.selection[i] !== 1) continue;
      total++;
      const c = dtm.coverage[i];
      if (c === 2) measured++;
      else if (c === 1) interp++;
    }
    return { measured, interp, total };
  })();
  const pct = (n: number): string => (cov.total ? `${Math.round((100 * n) / cov.total)}%` : '—');
  // Horizontal cell/bounds unit: degrees for a geographic frame, else the
  // resolved projected linear unit (m, or ft on a foot CRS) — the grid's
  // cellSizeM is stored in SOURCE units, so a foot CRS must read "ft" not "m".
  const hUnit = isGeographic ? 'degrees' : projectedUnitLabel(opts.linearUnit);
  // Elevation unit: the DTM stores Z in SOURCE vertical units, so the label
  // comes from the resolved VERTICAL factor — NOT opts.linearUnit (horizontal),
  // which is what the GeoTIFF's vertical GeoKey (4099) already keys off. Honoured
  // in both branches: a geographic frame's cells are degrees but its heights
  // still carry the declared vertical unit. An absent / degenerate factor reads
  // 'unknown' (fail-closed), never a fabricated metre.
  // `dtm.verticalUnitToMetres` is the GEOMETRY factor the runner pins to the
  // inert placeholder 1 for a scan with no CRS, so reading it here printed
  // "metres" for a frame whose own Provenance block, built from the CLAIM
  // factor threaded in as `opts.verticalUnitToMetres`, said the vertical unit
  // was unverified. Read the claim, gated on the result's own statement that a
  // vertical scale resolved; fall back to the geometry factor only when the
  // caller states no claim at all (a legacy direct call).
  const zFactor = resolvedVerticalFactor(result, opts.verticalUnitToMetres);
  const zUnit = zFactor == null
    ? 'unknown'
    : ELEVATION_UNIT_NAME[verticalUnitLabel(zFactor)];
  // The surface digest: taken over the DTM band exactly as the package writes
  // it (see demSurfaceDigest.ts for the canonical form), bound to the method
  // digest when the resolution supplied one. A direct call without the
  // writer's facts digests the grid as this README describes it.
  const surfaceDigest = demSurfaceDigest(
    opts.surfaceDigestInput ?? {
      values: dtm.z,
      coverage: dtm.coverage,
      cols: dtm.cols,
      rows: dtm.rows,
      cellSize: dtm.cellSizeM,
      originX: opts.boundsMinX ?? 0,
      originY: opts.boundsMinY ?? 0,
      horizontalEpsg: opts.placed === false ? null : parseEpsg(p.horizontalCrs),
      isGeographic,
      horizontalUnit: hUnit,
      verticalEpsg: opts.placed !== false && opts.verticalGeoKeys?.status === 'written' ? opts.verticalGeoKeys.epsg : null,
      verticalUnitCode: verticalUnitGeoKeyCode(zFactor),
      noData: opts.noData ?? DEFAULT_NO_DATA,
    },
    p.scopedEvidence?.methodDigest ?? null,
  );
  const reasons = quality?.reasons ?? [];
  const exportReasons = quality?.exportReasons ?? [];
  // The provenance's warnings, so the README states the ground as the other exports do.
  const warnings = p.warnings;

  // Prominent top caveat when the GEOREFERENCED export is anything short of full
  // coverage + export-ready. The DEM is the georeferenced deliverable, so its
  // caveat keys off the unified EXPORT readiness verdict (which already gates on
  // a known CRS + vertical datum) — a clean surface with an unknown datum still
  // reads PRELIMINARY here. The reason is named inline.
  const isFull = p.coverageMode === 'full';
  const isExportReady = p.exportReadiness === 'Ready';
  const caveatNote = p.exportReason ? ` (${p.exportReason})` : '';
  const lines: string[] = [];
  if (!isFull || !isExportReady) {
    lines.push(
      `*** PRELIMINARY DEM. Coverage: ${coverageValue(p)}; export readiness: ${p.exportReadiness}${caveatNote}. ***`,
      `*** Not for reliable terrain products. Treat heights and extents as`,
      `*** provisional and read the Quality check + Warnings sections below.`,
      ``,
    );
  }

  lines.push(
    `OpenLiDARViewer: DEM export`,
    ``,
    `Files`,
    `  ${basename}-dtm.asc / .tif   Bare-earth digital terrain model (ground)`,
    `  ${basename}-dsm.asc / .tif   Digital surface model (top surface: canopy + structures)`,
    `  ${basename}-chm.asc / .tif   ${opts.noise?.leftOut ? 'Height above ground' : 'Canopy height model'} (above-ground height = DSM - DTM, at least 0)`,
    ...(opts.evidenceFilename
      ? [`  ${opts.evidenceFilename.padEnd(28)} Terrain evidence: per-cell support for the DTM (see below)`]
      : []),
    ...(opts.sensitivityFilename
      ? [`  ${opts.sensitivityFilename.padEnd(28)} Terrain sensitivity: model spread for the DTM (see below)`]
      : []),
    ...(opts.attentionFilename
      ? [`  ${opts.attentionFilename.padEnd(28)} Terrain attention: where to inspect first, and why (see below)`]
      : []),
    ...(opts.areaReceiptFilename
      ? [`  ${opts.areaReceiptFilename.padEnd(28)} Area receipt: polygon, source, read and settings, to repeat the analysis`]
      : []),
    ...(opts.placed === false ? [] : [`  *.prj                        Coordinate reference system (WKT), when known`]),
    ...(opts.noise?.leftOut ? [`  ${SURFACE_POLICY_JSON.padEnd(28)} Which returns the DSM and CHM leave out, as JSON`] : []),
    `  SHA256SUMS.txt               SHA-256 of every file above (verify: sha256sum -c)`,
    ``,
    `Raster`,
    `  Grid size      ${dtm.cols} x ${dtm.rows} cells`,
    `  Cell size      ${dtm.cellSizeM} ${hUnit}`,
    `  NODATA value   ${opts.noData ?? DEFAULT_NO_DATA}`,
    ...(opts.dsm ? dsmReadmeLines(dsmFacts(opts.dsm, dtm, opts.noise?.leftOut === true)) : []),
    ...(opts.noise ? noiseReadmeLines(opts.noise.effect, opts.noise.leftOut, opts.noise.classOrigin) : []),
    `  Coverage       ${pct(cov.measured)} measured, ${pct(cov.interp)} interpolated${dtm.selection ? ' of the selected area' : ' (of grid)'}`,
    ...(p.selectedArea ? selectedAreaReadmeLines(p.selectedArea) : []),
    // The frame wording matches the flow package's `scan-source-coordinates`.
    // A resolved code the keys cannot hold is named by its own line instead,
    // since a CRS was resolved; the bounds below still name the source frame.
    ...(opts.placed === false
      ? labelledReadmeLines('Frame', `${LOCAL_FRAME_STATE}. ${opts.localFrameReason ?? LOCAL_FRAME_REASON}`)
      : opts.unstoredEpsg
        ? unstoredEpsgReadmeLines(opts.unstoredEpsg)
        : opts.sourceCoordinates
          ? ['  Frame          scan source coordinates; no CRS resolved; rasters carry no CRS']
          : []),
    ...(opts.prjWithheld
      ? labelledReadmeLines('.prj', `Not written. ${opts.prjWithheld} The GeoTIFFs record the code alone, and GIS software reads their coordinates in the unit of the code. Confirm the unit of the source before use.`)
      : []),
    // GDAL's GeoTIFF driver does not read a .prj beside a .tif, and the
    // evidence raster has no .prj of its own: the CHM's holds the horizontal CRS.
    // A stored vertical code still gives the DTM and DSM their vertical keys.
    ...(opts.placed !== false && opts.crsInPrjOnly
      ? labelledReadmeLines('GeoTIFF CRS', `No .tif file here carries a horizontal CRS key. Assign every GeoTIFF in this folder the horizontal CRS in ${basename}-chm.prj.`)
      : []),
    opts.placed === false
      ? `  Bounds (local offsets in the project frame, ${hUnit})`
      : opts.sourceCoordinates
        ? `  Bounds (scan source coordinates, ${hUnit})`
        : `  Bounds (CRS units, ${isGeographic ? 'lon/lat degrees' : 'projected'})`,
    `    min X / min Y  ${coord(opts.boundsMinX)} / ${coord(opts.boundsMinY)}`,
    `    max X / max Y  ${coord(opts.boundsMaxX)} / ${coord(opts.boundsMaxY)}`,
    `  Elevation unit ${zUnit}`,
    ...(opts.placed === false ? [] : verticalCrsReadmeLines(opts.verticalGeoKeys)),
    // The DERIVED-PRODUCT digest over the DTM band as written: heights with
    // the Z origin restored, coverage, placement, CRS codes and height unit.
    `  Surface digest ${DEM_SURFACE_DIGEST_VERSION} ${surfaceDigest}`,
    `                 A digest without the ${DEM_SURFACE_DIGEST_VERSION} tag comes from an earlier export.`,
    ``,
    ...(opts.evidenceFilename ? terrainEvidenceReadmeLines(
          opts.evidenceFilename,
          hUnit,
          opts.evidenceVerticalUnit ?? 'unknown',
          opts.evidenceFrameResolved ?? true,
          opts.placed === false ? LOCAL_FRAME_EVIDENCE_CAUSE : undefined,
        ) : []),
    ...(opts.sensitivityFilename
      ? terrainSensitivityReadmeLines(opts.sensitivityFilename, opts.evidenceVerticalUnit ?? 'unknown')
      : []),
    ...(opts.demEvidence ? terrainAttentionReadmeLines(opts.attentionFilename ?? null, opts.demEvidence) : []),
    ...codeTablesReadmeLines(opts.codeTables ?? []),
    `Coverage mode`,
    `  ${coverageLabel(p.coverageMode, p.sourceInterpretation.dataBasis === 'sampled')}`,
    `  Analysed basis: ${p.analysedBasisLine}`,
    `  Interpretation level: ${interpretationLevelText(p.sourceInterpretation.interpretationLevel)}`,
    `  Data basis: ${p.sourceInterpretation.dataBasis}`,
    ``,
    `Quality check`,
  );

  // Quality gate — the unified verdicts come from the provenance block below;
  // here we surface the gate's own per-axis REASON lists (surface + export
  // georeferencing) so a preview / blocked export explains itself in full.
  if (reasons.length) {
    lines.push(`  Surface reasons`);
    for (const r of reasons) lines.push(`    - ${r}`);
  }
  if (exportReasons.length) {
    lines.push(`  Export reasons (georeferencing)`);
    for (const r of exportReasons) lines.push(`    - ${r}`);
  }
  if (!reasons.length && !exportReasons.length) {
    lines.push(`  (no quality check reasons: see Export readiness in Provenance below)`);
  }
  lines.push(``, `Warnings`);
  if (warnings.length) {
    for (const w of warnings) lines.push(`  - ${w}`);
  } else {
    lines.push(`  (none)`);
  }
  lines.push(``);

  // Generation parameters are derived from the actual run (result.generationParams),
  // never mirrored constants. If the field is somehow absent we say "unknown"
  // rather than silently asserting geodesic/on/on — provenance must stay honest.
  // (The contour STYLE lives in the Provenance block below — single-sourced — so
  // it can't drift from what the other exports stamp.)
  const gp = result.generationParams;
  const interpStr = gp ? `${gp.interpolation} void fill` : 'unknown';
  let despikeStr: string;
  if (gp) despikeStr = gp.despike ? 'on (blunder-only outlier removal)' : 'off';
  else despikeStr = 'unknown';
  const aggStr = gp ? gp.aggregation : 'unknown';
  lines.push(
    `Generation parameters`,
    ...(result.execution ? executionReadmeLines(result.execution) : ['  Ground source  not recorded', `  Interpolation  ${interpStr}`]),
    `  Cell aggregation ${aggStr}`,
    `  Despike        ${despikeStr}`,
    `  Grid cell size ${dtm.cellSizeM} ${hUnit}`,
    ``,
    // The unified provenance block — IDENTICAL lines to every other export.
    `Provenance`,
    ...provenanceLines(p, { notPlaced: opts.placed === false }).map((l) => `  ${l}`),
    ``,
    // A read-only explanation of the evidence decision the resolver made:
    // which claim, what it starts at, what it resolved to, and why. The view is
    // built by the resolver itself rather than by a second reading of the same
    // rules, so this section cannot disagree with the decision it describes.
    ...evidenceContractLines(result),
    `The ASCII grids and GeoTIFFs describe the same surfaces; use whichever your`,
    `software prefers. Interpolated cells are real estimates between measured`,
    `ground; treat them with the coverage figure above in mind.`,
    ``,
  );

  return lines.join('\n');
}

/** Build a full DEM package (ZIP) from an analysis result. Returns ZIP bytes. */
/**
 * The intermediate products of one package build: for each code raster the
 * package wrote, the inputs the writer was given and the bytes it produced.
 * The independent Python readers under validation/terrain-evidence,
 * terrain-attention and terrain-sensitivity (each with an oracle/ reader) check a
 * raster against a JSON record of these same values, so a driver that builds
 * a package for a committed crop can write that record from here rather than
 * recomputing the inputs a second time. Null where the package holds no such
 * raster.
 */
export interface DemPackageProducts {
  /** NoData value every raster and the README share. */
  readonly noData: number;
  readonly evidence: {
    readonly filename: string;
    readonly grid: EvidenceGrid;
    readonly geo: EvidenceGeoreference;
    readonly bytes: Uint8Array;
  } | null;
  readonly sensitivity: {
    readonly filename: string;
    readonly grids: readonly SensitivityMemberGrid[];
    readonly geo: SensitivityGeoreference;
    readonly bytes: Uint8Array;
  } | null;
  readonly attention: {
    readonly filename: string;
    readonly inputs: AttentionInputs;
    readonly bands: AttentionBands;
    readonly residual: ReconstructionResidual;
    readonly geo: AttentionGeoreference;
    readonly bytes: Uint8Array;
  } | null;
}

/** The ZIP bytes of a DEM package; see {@link assembleDemPackage} for the entries and products. */
export function buildDemPackage(
  result: AnalyseContoursResult,
  options: DemPackageOptions = {},
): Uint8Array {
  return buildZip(assembleDemPackage(result, options).entries);
}

/**
 * Assemble the DEM package: every entry in ZIP order, plus the products the
 * code rasters were written from. `buildDemPackage` is this followed by the
 * ZIP writer; the split exists so a driver can write the readers' records
 * from the same values without a second build.
 */
export function assembleDemPackage(
  result: AnalyseContoursResult,
  options: DemPackageOptions = {},
): { readonly entries: readonly ZipEntry[]; readonly products: DemPackageProducts } {
  const dtm = result.dtm;
  const basename = safeEntryName(options.basename || 'terrain', 'terrain');
  // Defaulted once for the whole package. Two clocks read a millisecond apart
  // would stamp the README and the passport differently, so a rebuild from the
  // same inputs would not produce the same bytes and neither file would be
  // wrong enough to notice.
  const generationDateIso = options.generationDateIso ?? new Date().toISOString();
  const ox = options.worldOrigin?.x ?? 0;
  const oy = options.worldOrigin?.y ?? 0;
  const xll = ox + dtm.originH1;
  const yll = oy + dtm.originH2;
  const cellSize = dtm.cellSizeM;
  // Numeric codes from the resolver are authoritative; the label parse is the
  // defensive fallback for grids built before the codes travelled.
  // With no world origin (open layers whose origins disagree) the rasters sit
  // at project-frame offsets, so no CRS is written onto them: no EPSG or
  // vertical GeoKeys and no .prj. The README says the frame is local.
  const placed = options.worldOrigin != null;
  const epsg = placed ? (dtm.horizontalEpsg ?? parseEpsg(dtm.crs)) : null;
  const verticalEpsg = placed ? (dtm.verticalEpsg ?? parseEpsg(dtm.verticalDatum)) : null;
  // GeoTIFF unit code for the Z values, from the factor the analysis carried.
  const evFactor = resolvedVerticalFactor(result, options.verticalUnitToMetres);
  const verticalUnitCode = verticalUnitGeoKeyCode(evFactor);
  // The vertical CRS the DTM and DSM carry: the code in the heights' unit, or
  // none when the code and unit give no consistent one, including a code whose
  // own unit contradicts the heights. The README says which.
  const verticalGeoKeys = resolveVerticalGeoKeys(verticalEpsg, verticalUnitCode);
  const isGeographic = options.isGeographic ?? false;

  // A code the GeoTIFF keys cannot hold is not written to the rasters, and no
  // .prj is derived from it: only a source WKT can supply one.
  const unstorableEpsg = epsg != null && !isGeoTiffEpsgCode(epsg);
  // A definition built from the code states the code's unit, so it is withheld
  // where the source states another, and the README says why.
  const fromCode = !placed || options.wkt != null || unstorableEpsg
    ? { wkt: null, conflict: null }
    : definitionForStatedUnit(wktForEpsg(epsg), epsg, { unit: options.linearUnit, geographic: isGeographic });
  // ASCII Grid readers discover a .prj only under the raster's own stem.
  const horizontalWkt = placed ? rasterHorizontalWkt(options.wkt ?? fromCode.wkt) : null;
  let elevationWkt = horizontalWkt;
  if (horizontalWkt && verticalGeoKeys.status === 'written') {
    // Prefer a verified definition in the unit actually exported. A WKT2
    // horizontal cannot take a WKT1 vertical clause; keep a matching source
    // compound verbatim when its vertical axis and unit agree with our grid.
    const compound = compoundWkt(horizontalWkt, verticalGeoKeys.epsg);
    if (compound) elevationWkt = compound;
    else if (options.wkt && options.wkt.trim() !== horizontalWkt) {
      const source = crsFromWkt(options.wkt);
      if (source.verticalEpsg === verticalGeoKeys.epsg && !source.verticalAxisDown
          && verticalUnitGeoKeyCode(source.verticalUnitToMetres) === verticalGeoKeys.unitCode) {
        elevationWkt = options.wkt;
      }
    }
  }

  // Bounds extent in CRS units: lower-left corner of the lower-left cell to the
  // upper-right corner of the upper-right cell.
  const boundsMinX = xll;
  const boundsMinY = yll;
  const boundsMaxX = xll + dtm.cols * cellSize;
  const boundsMaxY = yll + dtm.rows * cellSize;

  // Each product keeps its own mask: a top exists where the ground is unknown.
  const allChm = result.surface.canopy.heightM;
  const allDsm = packageDsm(result.surface.dsmGrid, dtm.z, dtm.coverage, allChm);
  const noiseFree = options.surfacePolicy === 'exclude-noise-7-18' ? noiseFreeSurface(result) : null;
  const noiseGap = noiseFree && noiseLeaveOutGap(noiseFree);
  if (noiseGap || noiseFree?.available === false) {
    throw new Error(`Classified noise cannot be left out of the DSM and CHM. ${NOISE_SURFACE_GAP_TEXT[noiseGap ?? 'not-recorded']}`);
  }
  const chm = noiseFree ? noiseFree.canopy.heightM : allChm;
  const dsm = noiseFree ? packageDsm(noiseFree.dsm, dtm.z, dtm.coverage, chm) : allDsm;

  // Add the dropped vertical origin back to the ABSOLUTE-elevation grids (DTM,
  // DSM) so they write real source heights. A shifted COPY of covered cells only
  // (never mutate result.dtm.z — it backs the live viewer and later exports; and
  // NODATA is coverage-gated by the writers, so uncovered cells are untouched).
  // CHM is a height difference and is written exactly as-is.
  const oz = options.worldOrigin?.z ?? 0;
  const shiftZ = (values: ArrayLike<number>, coverage: ArrayLike<number>): ArrayLike<number> => {
    if (oz === 0) return values;
    const out = Float64Array.from(values as ArrayLike<number>);
    for (let i = 0; i < out.length; i++) if (coverage[i] !== 0) out[i] += oz;
    return out;
  };

  const grids: Array<{
    key: string;
    values: ArrayLike<number>;
    coverage: ArrayLike<number>;
    verticalEpsg: number | null;
    /** GeoTIFF unit code of the values; the CHM keeps it as its band unit. */
    unitCode: number | null;
  }> = [
    // CHM is DSM − DTM: a height ABOVE GROUND, not a coordinate in any absolute
    // vertical CRS. Stamping it with the DTM/DSM's VerticalCSType told a GIS
    // its canopy heights were NAVD88 elevations — a claim a reader acts on
    // (geoid corrections, benchmark comparisons). Only the absolute grids
    // carry the stamp; the relative one states no vertical reference. Its
    // heights are still in the source unit (feet on a feet scan), so the
    // unit code stays and is written as the band unit.
    { key: 'dtm', values: shiftZ(dtm.z, dtm.coverage), coverage: dtm.coverage, verticalEpsg, unitCode: verticalUnitCode },
    { key: 'dsm', values: shiftZ(dsm.z, dsm.coverage), coverage: dsm.coverage, verticalEpsg, unitCode: verticalUnitCode },
    { key: 'chm', values: chm, coverage: canopyMask(chm), verticalEpsg: null, unitCode: verticalUnitCode },
  ];

  // One NoData value for every raster and the README: -9999 unless a written
  // height reads back equal to it as a float32 or as three-place ASCII text.
  // With noise left out it also clears the heights of the all-returns DSM and
  // CHM, so the DTM and the evidence rasters keep the bytes of that package.
  const packageNoData = chooseNoData(noiseFree
    ? [...grids, { values: shiftZ(allDsm.z, allDsm.coverage), coverage: allDsm.coverage }, { values: allChm, coverage: canopyMask(allChm) }]
    : grids);
  // The vertical CRS the DTM GeoTIFF carries; a conflicting code is dropped by the writer.
  const dtmVerticalKeys = rasterVerticalGeoKeys(verticalEpsg, verticalUnitCode);

  // The provenance the README and the passport state. Every GeoTIFF below
  // carries its source digest, input digest and CRS origin as dataset-level
  // GDAL_METADATA items, in the README's wording.
  const packageProvenance = buildExportProvenance(result, {
    verticalUnitToMetres: options.verticalUnitToMetres ?? null,
    digests: options.digests ?? null,
    basename,
    generatedAt: generationDateIso,
    softwareVersion: options.softwareVersion ?? 'unknown',
    metricVersion: options.metricVersion ?? 'unknown',
    exportPermit: options.exportPermit ?? null,
    evidenceClaimIds: dtmArtifactClaims(result),
    analysedBasis: options.analysedBasis ?? null,
    groundIsDerived: options.groundIsDerived === true,
  });
  const metadata = provenanceGeoTiffMetadata(packageProvenance, { notPlaced: !placed });
  const topMetadata = noiseFree ? [...metadata, ...noiseLeftOutMetadata(noiseFree)] : metadata;

  const entries: ZipEntry[] = [];
  /** The code tables of the code rasters written below, for the README and its tests. */
  const codeTables: Array<{ table: CodeTable; rasterFile: string; styleFile: string }> = [];
  for (const g of grids) {
    const common = {
      values: g.values, coverage: g.coverage,
      cols: dtm.cols, rows: dtm.rows, cellSize, xllCorner: xll, yllCorner: yll, noData: packageNoData,
    };
    entries.push(
      {
        name: `${basename}-${g.key}.asc`,
        bytes: new TextEncoder().encode(writeAsciiGrid(common)),
      },
      {
        name: `${basename}-${g.key}.tif`,
        bytes: writeGeoTiffDroppingVerticalConflict({ ...common, epsg, isGeographic, verticalEpsg: g.verticalEpsg, verticalUnitCode: g.unitCode, metadata: g.key === 'dtm' ? metadata : topMetadata }),
      },
    );
    const prj = g.key === 'chm' ? horizontalWkt : elevationWkt;
    if (prj) entries.push({ name: `${basename}-${g.key}.prj`, bytes: new TextEncoder().encode(prj) });
  }

  // Terrain evidence raster: per-cell support on the DTM's grid and NoData
  // cells. Written whenever the grid carries its per-cell support arrays.
  const evidenceName = `${basename}_evidence.tif`;
  const hUnit = isGeographic ? 'degrees' : projectedUnitLabel(options.linearUnit);
  // Band 5's unit and the unresolved state (cell_state 6) follow the README's
  // own elevation-unit rule, plus a horizontal CRS code.
  const evVUnit = evFactor == null || verticalUnitLabel(evFactor) === 'units' ? 'unknown' : verticalUnitLabel(evFactor);
  const evFrameResolved = evVUnit !== 'unknown' && epsg != null;
  let evidenceBytes: Uint8Array | null = null;
  let evidenceProduct: DemPackageProducts['evidence'] = null;
  if (hasEvidenceArrays(dtm)) {
    const evidenceGeo: EvidenceGeoreference = {
      xllCorner: xll,
      yllCorner: yll,
      noData: packageNoData,
      epsg,
      isGeographic,
      horizontalUnit: hUnit,
      verticalUnit: evVUnit,
      frameResolved: evFrameResolved,
      demValues: grids[0].values,
      metadata,
    };
    evidenceBytes = writeTerrainEvidenceGeoTiff(dtm, evidenceGeo);
    evidenceProduct = { filename: evidenceName, grid: dtm, geo: evidenceGeo, bytes: evidenceBytes };
    entries.push({ name: evidenceName, bytes: evidenceBytes });
    // A QGIS layer style per code band, so the codes read as their meanings
    // in a GIS without the reader transcribing the README. The palette comes
    // from the same enum the writer stamps; see demCodeTables.ts.
    const t = evidenceCodeTable();
    codeTables.push({ table: t, rasterFile: evidenceName, styleFile: `${basename}_evidence.qml` });
    entries.push({ name: `${basename}_evidence.qml`, bytes: new TextEncoder().encode(writePalettedQml(t)) });
  }

  // Terrain sensitivity raster: written only when the caller ran the ensemble.
  const sensitivityName = `${basename}_sensitivity.tif`;
  let sensitivityBytes: Uint8Array | null = null;
  let sensitivityProduct: DemPackageProducts['sensitivity'] = null;
  if (options.sensitivityGrids && options.sensitivityGrids.length > 0) {
    const sensitivityGeo: SensitivityGeoreference = {
      xllCorner: xll,
      yllCorner: yll,
      noData: packageNoData,
      epsg,
      isGeographic,
      verticalUnit: evVUnit,
      demValues: grids[0].values,
      metadata,
    };
    sensitivityBytes = writeTerrainSensitivityGeoTiff(options.sensitivityGrids, sensitivityGeo);
    sensitivityProduct = { filename: sensitivityName, grids: options.sensitivityGrids, geo: sensitivityGeo, bytes: sensitivityBytes };
    entries.push({ name: sensitivityName, bytes: sensitivityBytes });
    // Band 1 is continuous: a colour ramp over the range the data spans.
    // Band 2 counts members: a palette from the ensemble size.
    const bands = terrainSensitivityBands(options.sensitivityGrids);
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of bands.range) {
      if (!Number.isFinite(v)) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    entries.push({
      name: `${basename}_sensitivity.qml`,
      bytes: new TextEncoder().encode(writePseudocolorQml(1, 'sensitivity_range', lo, hi, evVUnit)),
    });
    const t = sensitivityMembersCodeTable();
    codeTables.push({ table: t, rasterFile: sensitivityName, styleFile: `${basename}_sensitivity-members.qml` });
    entries.push({ name: `${basename}_sensitivity-members.qml`, bytes: new TextEncoder().encode(writePalettedQml(t)) });
  }

  // Terrain attention raster: where to inspect first, with one reason per
  // cell, from the evidence inputs, the reconstruction residual and (when
  // requested) the sensitivity range. Written only on request, and only
  // beside the evidence raster.
  const attentionName = `${basename}_attention.tif`;
  let attentionBytes: Uint8Array | null = null;
  let attentionProduct: DemPackageProducts['attention'] = null;
  let residual: ReturnType<typeof reconstructionResidual> | null = null;
  const vRef = evVUnit === 'unknown' ? null : verticalReferenceInUnit(evFactor);
  if (evidenceBytes && hasEvidenceArrays(dtm) && options.attention === true) {
    const byFactor = options.horizontalUnitToMetres;
    const hFactor = options.linearUnit === 'foot' ? UNIT_FACTORS.M_PER_FT
      : options.linearUnit === 'us-survey-foot' ? UNIT_FACTORS.M_PER_US_FT
        : options.linearUnit === 'unknown' && byFactor != null && Number.isFinite(byFactor) && byFactor > 0 ? byFactor : 1;
    const lat = isGeographic ? yll + (dtm.rows * cellSize) / 2 : 0;
    const step = horizontalCellMetresXY(cellSize, isGeographic, lat, hFactor);
    residual = reconstructionResidual(dtm, {
      cellMetresX: step.x,
      cellMetresY: step.y,
      verticalUnitToMetres: evFactor ?? 1,
    });
    const ev = terrainEvidenceBands(dtm, { frameResolved: evFrameResolved });
    const sens = options.sensitivityGrids && options.sensitivityGrids.length > 0
      ? terrainSensitivityBands(options.sensitivityGrids).range
      : null;
    const attentionInputs: AttentionInputs = {
      cols: dtm.cols,
      rows: dtm.rows,
      coverage: dtm.coverage,
      interpDistanceCells: dtm.interpDistanceCells,
      confidence: dtm.confidence,
      cellState: ev.cellState,
      residual: residual.residual,
      residualUnsampled: residual.unsampled,
      sensitivityRange: sens,
      verticalReference: vRef,
    };
    const bands = terrainAttentionBands(attentionInputs);
    const attentionGeo: AttentionGeoreference = {
      xllCorner: xll,
      yllCorner: yll,
      epsg,
      isGeographic,
      demValues: grids[0].values,
      metadata,
    };
    attentionBytes = writeTerrainAttentionGeoTiff(bands, dtm, attentionGeo);
    attentionProduct = { filename: attentionName, inputs: attentionInputs, bands, residual, geo: attentionGeo, bytes: attentionBytes };
    entries.push({ name: attentionName, bytes: attentionBytes });
    const [level, reason] = attentionCodeTables();
    codeTables.push({ table: level, rasterFile: attentionName, styleFile: `${basename}_attention.qml` });
    codeTables.push({ table: reason, rasterFile: attentionName, styleFile: `${basename}_attention-reason.qml` });
    const encoder = new TextEncoder();
    entries.push(
      { name: `${basename}_attention.qml`, bytes: encoder.encode(writePalettedQml(level, ATTENTION_NO_DATA)) },
      { name: `${basename}_attention-reason.qml`, bytes: encoder.encode(writePalettedQml(reason, ATTENTION_NO_DATA)) },
    );
  }
  const hasDtmTif = entries.some((e) => e.name === `${basename}-dtm.tif`);
  const demEvidence = demEvidenceRecord({
    tier: demEvidenceTier({
      passport: hasDtmTif,
      evidence: evidenceBytes != null,
      sensitivity: sensitivityBytes != null,
      attention: attentionBytes != null,
      verticalResolved: vRef != null,
    }),
    residual: attentionBytes ? residual : null,
    verticalReference: vRef,
    verticalUnit: evVUnit,
    sensitivityGrids: sensitivityBytes ? options.sensitivityGrids ?? null : null,
  });

  if (placed && options.wkt) {
    entries.push({ name: `${basename}.prj`, bytes: new TextEncoder().encode(options.wkt) });
  }
  const readme = buildDemReadme({
    placed,
    ...(options.localFrameReason ? { localFrameReason: options.localFrameReason } : {}),
    sourceCoordinates: placed && !isGeoTiffEpsgCode(epsg) && horizontalWkt == null,
    verticalUnitToMetres: options.verticalUnitToMetres ?? null,
    verticalGeoKeys,
    unstoredEpsg: unstorableEpsg ? { epsg, inPrj: horizontalWkt != null || !!options.wkt } : null,
    prjWithheld: fromCode.conflict,
    crsInPrjOnly: placed && !isGeoTiffEpsgCode(epsg) && horizontalWkt != null,
    noData: packageNoData,
    surfaceDigestInput: {
      values: grids[0].values,
      coverage: dtm.coverage,
      cols: dtm.cols,
      rows: dtm.rows,
      cellSize,
      originX: xll,
      originY: yll,
      horizontalEpsg: epsg,
      isGeographic,
      horizontalUnit: isGeographic ? 'degrees' : projectedUnitLabel(options.linearUnit),
      verticalEpsg: dtmVerticalKeys.status === 'written' ? dtmVerticalKeys.epsg : null,
      verticalUnitCode,
      noData: packageNoData,
    },
    dsm,
    noise: { effect: noiseFree ?? noiseEffect(result), leftOut: noiseFree != null, classOrigin: options.classOrigin ?? null },
    result,
    basename,
    isGeographic,
    linearUnit: options.linearUnit,
    boundsMinX, boundsMinY, boundsMaxX, boundsMaxY,
    generationDateIso,
    softwareName: options.softwareName ?? 'OpenLiDARViewer',
    softwareVersion: options.softwareVersion ?? 'unknown',
    metricVersion: options.metricVersion ?? 'unknown',
    exportPermit: options.exportPermit ?? null,
    analysedBasis: options.analysedBasis ?? null,
    groundIsDerived: options.groundIsDerived === true,
    digests: options.digests ?? null,
    evidenceFilename: evidenceBytes ? evidenceName : null,
    evidenceVerticalUnit: evVUnit,
    evidenceFrameResolved: evFrameResolved,
    sensitivityFilename: sensitivityBytes ? sensitivityName : null,
    attentionFilename: attentionBytes ? attentionName : null,
    areaReceiptFilename: areaRunOf(dtm) ? `${basename}-area-receipt.json` : null,
    demEvidence,
    codeTables,
  });
  entries.push({
    name: `${basename}-README.txt`,
    bytes: new TextEncoder().encode(readme),
  });

  const areaRun = areaRunOf(dtm);
  const areaReceiptEntry: ZipEntry | null = areaRun ? {
    name: `${basename}-area-receipt.json`,
    bytes: areaReceiptBytes(buildAreaReceipt({
      run: areaRun,
      dtm,
      sourceSha256: options.sourceSha256 ?? options.digests?.sourceSha256 ?? null,
      sourceSha256Note: options.digests?.sourceSha256Note ?? null,
      software: `${options.softwareName ?? 'OpenLiDARViewer'} ${options.softwareVersion ?? 'unknown'}`,
    })),
  } : null;
  if (areaReceiptEntry) entries.push(areaReceiptEntry);

  // A passport for the bare-earth raster, beside the raster. The artifact is
  // ONE file rather than the package: a passport digesting the ZIP it travels
  // inside could never verify, because adding it changes what it measured.
  //
  // This is a provenance record (self-consistency check, not a signature). It binds the
  // source identity, the analysis record, the processing manifest, the methods,
  // the evidence decision and the digest of the raster it names. A recipient
  // who rehashes that raster and reads the record can tell whether the file
  // they hold is the one this analysis produced; nothing here proves who
  // produced it.
  const dtmTif = entries.find((e) => e.name === `${basename}-dtm.tif`);
  if (dtmTif) {
    const passportProvenance = packageProvenance;
    const passport = buildScientificArtifactPassport({
      // The source digest is recorded when the loader verified one and left
      // null when it did not. Null reads as unavailable rather than as a
      // digest that happens to be missing.
      source: { name: passportProvenance.source, sha256: options.sourceSha256 ?? options.digests?.sourceSha256 ?? null },
      analysis: analysisRecordFromProvenance(passportProvenance),
      processing: processingManifestFromProvenance(passportProvenance),
      // Same resolver route as the README's evidence contract, so the two
      // files in one package record the same level.
      evidence: passportEvidence(passportProvenance.scopedEvidence ?? null, dtmArtifactClaims(result)),
      artifact: {
        filename: dtmTif.name,
        mediaType: 'image/tiff',
        bytes: dtmTif.bytes,
      },
      demEvidence: demEvidence as unknown as Record<string, unknown>,
      // The raster is in the local frame: the CRS echo names the source, not placed.
      ...(placed ? {} : { localFrame: true }),
      ...(areaReceiptEntry ? { areaReceipt: { filename: areaReceiptEntry.name, bytes: areaReceiptEntry.bytes } } : {}),
      ...(evidenceBytes || sensitivityBytes
        ? {
            companions: [
              ...(evidenceBytes
                ? [{ filename: evidenceName, mediaType: 'image/tiff', bytes: evidenceBytes, methodId: TERRAIN_EVIDENCE_METHOD_ID }]
                : []),
              ...(sensitivityBytes
                ? [{ filename: sensitivityName, mediaType: 'image/tiff', bytes: sensitivityBytes, methodId: TERRAIN_SENSITIVITY_METHOD_ID }]
                : []),
              ...(attentionBytes
                ? [{ filename: attentionName, mediaType: 'image/tiff', bytes: attentionBytes, methodId: TERRAIN_ATTENTION_METHOD_ID }]
                : []),
            ],
          }
        : {}),
    });
    entries.push({
      name: `${basename}-dtm.tif.olv-passport.json`,
      bytes: new TextEncoder().encode(`${JSON.stringify(passport, null, 2)}\n`),
    });
  }

  if (noiseFree) {
    const sourceSha256 = options.sourceSha256 ?? options.digests?.sourceSha256 ?? null;
    const files = (key: string): string[] => [`${basename}-${key}.asc`, `${basename}-${key}.tif`];
    entries.push({
      name: SURFACE_POLICY_JSON,
      bytes: surfacePolicyBytes({
        schemaVersion: 1,
        surfacePolicy: 'exclude-noise-7-18',
        methodVersion: SURFACE_POLICY_METHOD_VERSION,
        sourceId: sourceSha256 ? `sha256:${sourceSha256}` : `name:${packageProvenance.source}`,
        basis: options.analysedBasis ? basisOf(options.analysedBasis) : null,
        classProvenance: options.classOrigin ?? null,
        excluded7: noiseFree.noiseReturns - noiseFree.highNoiseReturns!,
        excluded18: noiseFree.highNoiseReturns!,
        changedFiniteTops: noiseFree.cellsChanged - noiseFree.noiseOnlyCells,
        lostTops: noiseFree.noiseOnlyCells,
        zUnit: evVUnit === 'unknown' ? null : evVUnit,
        noData: packageNoData,
        dsm: files('dsm'),
        chm: files('chm'),
      }),
    });
  }

  // Integrity manifest LAST: it hashes every file already assembled (README
  // included) so a recipient can verify the whole deliverable with a standard
  // `sha256sum -c`. It hashes everything except itself, per the sha256sum
  // convention, so its own presence doesn't need to be self-referential.
  entries.push({
    name: 'SHA256SUMS.txt',
    bytes: new TextEncoder().encode(buildSha256Manifest(entries)),
  });

  return {
    entries,
    products: {
      noData: packageNoData,
      evidence: evidenceProduct,
      sensitivity: sensitivityProduct,
      attention: attentionProduct,
    },
  };
}
