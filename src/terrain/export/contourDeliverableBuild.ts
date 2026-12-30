/**
 * contourDeliverableBuild.ts
 *
 * Produce the complete Contour Studio deliverable ZIP from an analysis result:
 * gather the product bytes (contours GeoJSON, DTM GeoTIFF, provenance JSON),
 * decide the honest manifest (contourPackageManifest), and assemble the ZIP with
 * a SHA256SUMS integrity manifest (contourDeliverablePackage).
 *
 * Scope: the deliverable bundles the CURRENT contour geometry (honestly
 * labelled analytical vs cartographic by its actual style), the DTM raster, the
 * support raster (the DTM's per-cell provenance, serialized), the cartographic
 * DXF (when the geometry is cartographic), the validation JSON, the Contour
 * Studio settings JSON, provenance, a README and checksums. The remaining
 * rasters (hillshade / uncertainty) stay OMITTED with honest reasons — never
 * shipped as empty placeholders. Widening the set is additive.
 *
 * Pure and synchronous given the result: no DOM, no I/O. Reuses the same
 * serializers every other export uses, so a file in the package is byte-for-byte
 * what the standalone export would produce.
 */

import type { SheetStyle } from '../../export/sheetKit/tokens';
import type { ExportLocale } from '../../i18n/exportLocale';
import { safeEntryName } from '../../export/safeText';
import { crsUrn } from '../../export/crsIdentifier';
import { LONLAT_LOCAL_FRAME, LONLAT_NO_CRS } from '../../export/lonLatMapper';
import type { ExportDigests } from '../../science/exportDigestRecord';
import { upAxisLine, type AnalysedBasis } from './analysedBasis';
import type { AnalyseContoursResult } from '../contour/analyseContours';
import { resolvedVerticalFactor } from './attentionInputs';
import type { ExportPermitStamp, ExportProvenance } from './exportProvenance';
import type { PackageAnalysis } from '../contourStudio/contourPackageManifest';
import type { ScientificExportDecision } from '../../export/exportManifest';
import type { ContourWorldOrigin } from '../contour/contourFeatureModel';
import type { DxfLinearUnit } from '../contour/dxfContours';
import {
  buildExportProvenance,
  provenanceGeoTiffMetadata,
  provenanceJson,
  notPlacedProvenance,
  analysisRecordFromProvenance,
  contourArtifactClaims,
  contourIntervalText,
} from './exportProvenance';
import { buildContourPdfModel } from '../contourStudio/contourDeliverablePdfModel';
import { buildContourStudioPdf } from './contourStudioPdf';
import { serializeContours } from '../contour/contourDownload';
import type { ToLonLat } from '../contour/geojsonContours';
import { dxfUnits } from '../contour/dxfContours';
import { sourceSha256Text } from '../../science/exportDigestRecord';
import { validationDeliverableJson, contourStudioDeliverableJson } from './contourDeliverableJson';
import { verticalUnitLabel, horizontalUnitLabel } from '../../units/units';
import { writeGeoTiff, writeGeoTiffDroppingVerticalConflict, verticalUnitGeoKeyCode, rasterVerticalGeoKeys } from './demGeoTiff';
import { verticalNameWithGeoid } from './verticalNameWithGeoid';
import { parseEpsg, verticalCrsReadmeLines, LOCAL_FRAME_REASON, LOCAL_FRAME_STATE } from './demPackage';
export { localFrameReasonFor } from './demPackage';
import { outsideReportMask } from '../ground/coverageFootprint';
import {
  buildContourPackageManifest,
  type PackageRole,
} from '../contourStudio/contourPackageManifest';
import { assembleContourDeliverable } from './contourDeliverablePackage';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

/** The session's export language, from this lazy chunk so the panel need not load it. */
export { exportLocale } from '../../i18n/exportLocale';

export interface DeliverableBuildOptions {
  /** Sheet style of the package's PDF; Classic or none keeps it as before. */
  readonly sheetStyle?: SheetStyle | null;
  /** Language and number style of the package's PDF; English when absent. The other files stay as they are. */
  readonly locale?: ExportLocale;
  /** Source-file digest and CRS origin for the provenance record. */
  readonly digests?: ExportDigests | null;
  /** The granted export decision (from the §19 permit). */
  readonly decision: ScientificExportDecision;
  /** Project / basename stem for the files. */
  readonly basename: string;
  /** World origin the loader subtracted (for CRS registration). */
  readonly worldOrigin?: ContourWorldOrigin | null;
  /** Resolved horizontal linear unit ('metre' | 'foot' | …). */
  readonly linearUnit?: DxfLinearUnit;
  /** Metres per horizontal unit, for a unit the token cannot name. */
  readonly linearUnitToMetres?: number | null;
  /** False when the vertical unit is only read from the horizontal one; the drawing (DXF) is then 2D. */
  readonly verticalUnitDeclared?: boolean;
  /**
   * Metres-per-unit of the Z (elevation) axis, ONLY when the source declares a
   * vertical unit separately from the horizontal one. Absent/null ⇒ the
   * elevation unit is genuinely unknown and is reported as such — the vertical
   * unit is never inferred from the horizontal unit.
   */
  readonly verticalUnitToMetres?: number | null;
  /** The geoid model the source names, when it is not in the vertical datum name. */
  readonly verticalGeoid?: string | null;
  /** Source frame → WGS 84 lon/lat, for the RFC 7946 contour GeoJSON. */
  readonly toLonLat?: ToLonLat;
  /** Why `toLonLat` is absent, when a reason is known. */
  readonly lonLatRefusal?: string;
  /** Why a package with no world origin is in a local frame. Default {@link LOCAL_FRAME_REASON}. */
  readonly localFrameReason?: string;
  /** True when the horizontal CRS is geographic. */
  readonly isGeographic?: boolean;
  readonly softwareVersion: string;
  readonly metricVersion: string;
  readonly generatedAt: Date;
  /** The evidence-gate permit stamp, threaded into every file's provenance. */
  readonly exportPermit: ExportPermitStamp | null;
  /**
   * The contour geometry method actually bundled, as `id@version` (from the
   * Contour Studio export intent). Stamped into provenance so the deliverable
   * self-describes its geometry. Null ⇒ not set by Contour Studio.
   */
  readonly contourMethod?: string | null;
  /**
   * The Contour Studio purpose that produced this deliverable (e.g.
   * `presentation-map`). Stamped into provenance so a bundle records the purpose
   * it was built for. Null ⇒ no purpose context.
   */
  readonly deliverablePurpose?: string | null;
  /** The analysed basis the frame recorded; see `ExportProvenanceOptions.analysedBasis`. */
  readonly analysedBasis?: AnalysedBasis | null;
  /** The frame's `groundIsDerived`; see `ExportProvenanceOptions.groundIsDerived`. */
  readonly groundIsDerived?: boolean;
}

/** Honest one-line reasons for the products this package omits. */
const OMISSION_REASONS: Partial<Record<PackageRole, string>> = {
  'contour-map-pdf': 'Export separately via the Map sheet (PDF) product.',
  'contours-cartographic-dxf': 'Included only with a cartographic contour export.',
  'hillshade-raster': 'A shaded-relief raster is not yet part of this package.',
  'support-raster': 'Requires a DTM grid; none was produced for this scan.',
  'uncertainty-raster': 'A per-cell uncertainty raster is not yet part of this package.',
};

/**
 * The product bytes + honest availability flags shared by the sync (PDF-less)
 * and async (with-PDF) builders. Gathering these once keeps the two entry
 * points byte-for-byte identical for every product they both emit.
 */
interface GatheredDeliverable {
  readonly basename: string;
  readonly provenance: ReturnType<typeof buildExportProvenance>;
  readonly isAnalytical: boolean;
  readonly hasContours: boolean;
  readonly dtm: AnalyseContoursResult['dtm'] | null;
  /** Horizontal unit label: 'm' | 'ft' | 'units' | 'degrees', never 'm' for an unknown unit. */
  readonly horizontalUnit: string;
  /** Elevation unit label — a declared Z unit ('m'|'ft'|'units') or 'unknown'. */
  readonly verticalUnit: string;
  /**
   * Per-cell support split as a share of the surveyed cells, tallied from
   * dtm.coverage (0 = unsupported/void, 1 = interpolated, 2 = measured) — the
   * same states the Support.tif serializes. Null when there is no DTM.
   */
  readonly supportPct: {
    readonly measuredPct: number;
    readonly interpolatedPct: number;
    readonly unsupportedPct: number;
    readonly ofSelection?: boolean;
    readonly ofBoundary?: boolean;
  } | null;
  readonly bytes: Map<PackageRole, Uint8Array>;
  /** Why the WGS 84 GeoJSON was not written, or null. */
  readonly geojsonOmission: string | null;
  readonly geojsonCaveat: string | null;
  /** Why the DXF is 2D, or null. */
  readonly dxfTwoDReason: string | null;
  /** True when no world origin was given: every file is at project-frame offsets with no CRS. */
  readonly localFrame: boolean;
  /** True when the native GeoJSON carries a crs member (the CRS has an EPSG code in the unit of the coordinates). */
  readonly nativeCrsMember: boolean;
  /** Metres per height unit the scan claims, or null when none is known. */
  readonly verticalFactor: number | null;
}

/**
 * The grid summary in the deliverable's OWN horizontal unit — never a
 * hard-coded metre. A foot or geographic (degree) frame is labelled honestly,
 * mirroring the `horizontalUnit` the same provenance reports.
 */
export function deliverableGridLabel(
  dtm: AnalyseContoursResult['dtm'] | null,
  horizontalUnit: string,
  isGeographic: boolean | undefined,
): string {
  if (dtm == null) return 'unknown';
  const unit = isGeographic ? 'degrees' : horizontalUnit;
  return `${dtm.cols}x${dtm.rows} @ ${Number(dtm.cellSizeM.toPrecision(7))} ${unit}`;
}

function gatherDeliverable(
  result: AnalyseContoursResult,
  opts: DeliverableBuildOptions,
): GatheredDeliverable {
  const basename = safeEntryName(opts.basename || 'contour-deliverable', 'contour-deliverable');
  const provenance = buildExportProvenance(result, {
    digests: opts.digests ?? null,
    basename,
    generatedAt: opts.generatedAt,
    softwareVersion: opts.softwareVersion,
    metricVersion: opts.metricVersion,
    exportPermit: opts.exportPermit,
    // Contour Studio stamps the geometry method + purpose so the bundle
    // self-describes what it holds and which purpose produced it.
    contourMethod: opts.contourMethod ?? null,
    deliverablePurpose: opts.deliverablePurpose ?? null,
    analysedBasis: opts.analysedBasis ?? null,
    groundIsDerived: opts.groundIsDerived === true,
    // Label the contour interval in the real vertical unit, not a hard-coded metre.
    verticalUnitToMetres: opts.verticalUnitToMetres ?? null,
    // A bundle is never stronger than its weakest file. It carries the DTM
    // raster and the support raster alongside the geometry, so the DTM's own
    // shortfall against its required level governs the whole package.
    evidenceClaimIds: contourArtifactClaims(result),
  });

  // Honest geometry role: label the bundled GeoJSON by its ACTUAL style, so a
  // crisp/analytical export is never called cartographic and vice-versa.
  const model = result.model ?? null;
  const style = result.generationParams?.contourStyle ?? model?.contourStyle ?? null;
  const isAnalytical = style === 'crisp';
  const nativeGeojsonRole: PackageRole = 'contours-native-geojson';
  const geojsonRole: PackageRole = isAnalytical
    ? 'contours-analytical-geojson'
    : 'contours-cartographic-geojson';

  const dtm = result.dtm ?? null;
  const hasContours = (model?.features.length ?? 0) > 0;
  // `undefined` is a projected CRS with no UNIT clause, metre by the WKT
  // default this project pins; `'unknown'` is a resolved frame that could not
  // determine the unit, which the previous ternary also labelled 'm'.
  const horizontalUnit = opts.linearUnit === undefined && !opts.isGeographic
    ? 'm'
    : horizontalUnitLabel({ isGeographic: opts.isGeographic, linearUnit: opts.linearUnit });
  // Elevation unit is reported ONLY from a separately-declared Z axis — never
  // copied from the horizontal unit. Undeclared ⇒ honest 'unknown', matching the
  // convention the live Contour Studio uses (unknownUnit()).
  const vScale = opts.verticalUnitToMetres;
  const verticalUnit =
    vScale != null && Number.isFinite(vScale) && vScale > 0 ? verticalUnitLabel(vScale) : 'unknown';

  // With no world origin (open layers whose origins disagree) the surface and
  // lines sit at project-frame offsets with recentred heights, so no file is
  // stamped with a CRS, as in the DEM package.
  const localFrame = opts.worldOrigin == null;
  const bytes = new Map<PackageRole, Uint8Array>();
  let supportPct: GatheredDeliverable['supportPct'] = null;
  let geojsonOmission: string | null = null;
  let geojsonCaveat: string | null = null;
  let dxfTwoDReason: string | null = null;

  if (hasContours && model) {
    // The primary GeoJSON is WGS 84 degrees, or it is not written: the
    // source-CRS file always ships, and the manifest records the omission.
    const common = { basename, labels: result.labels, provenance, worldOrigin: opts.worldOrigin ?? null, linearUnit: opts.linearUnit };
    bytes.set(nativeGeojsonRole, enc(serializeContours(model, 'geojson-native', common).content));
    if (opts.toLonLat) {
      try {
        bytes.set(geojsonRole, enc(serializeContours(model, 'geojson', { ...common, toLonLat: opts.toLonLat }).content));
        geojsonCaveat = opts.toLonLat.datumCaveat ?? null;
      } catch (err) {
        geojsonOmission = `The longitude/latitude conversion failed: ${err instanceof Error ? err.message : String(err)}`;
      }
    } else {
      geojsonOmission = opts.lonLatRefusal
        ?? (localFrame ? (opts.localFrameReason ?? LOCAL_FRAME_REASON) : 'No conversion to WGS 84 longitude/latitude is available for this CRS.');
    }
    // Cartographic DXF for CAD — the CAD sibling of the cartographic line, so it
    // ships only when the bundled geometry IS cartographic. An analytical export
    // has no generalized line to honestly label 'cartographic'.
    if (!isAnalytical) {
      dxfTwoDReason = dxfUnits(model.verticalUnitToMetres, opts).twoDReason;
      bytes.set(
        'contours-cartographic-dxf',
        // Through serializeContours, as the standalone DXF: it adds the origin the
        // loader subtracted, so the lines land on their coordinates in CAD.
        enc(serializeContours(model, 'dxf', {
          basename, labels: result.labels, provenance,
          worldOrigin: opts.worldOrigin ?? null, linearUnit: opts.linearUnit,
          linearUnitToMetres: opts.linearUnitToMetres, isGeographic: opts.isGeographic, verticalUnitDeclared: opts.verticalUnitDeclared,
        }).content),
      );
    }
  }

  if (dtm != null) {
    // No code when its unit contradicts the source.
    const horizontalEpsg = localFrame || provenance.crsOrigin.unitConflict ? null : (dtm.horizontalEpsg ?? parseEpsg(dtm.crs));
    // Source digest, input digest and CRS origin, as Provenance.json states them.
    const metadata = provenanceGeoTiffMetadata(provenance, { notPlaced: localFrame });
    const ox = opts.worldOrigin?.x ?? 0;
    const oy = opts.worldOrigin?.y ?? 0;
    // Add the dropped vertical origin back so the packaged DTM raster reads real
    // source heights, matching the contour geometry in the SAME ZIP (which
    // serializeContours already shifts). Shifted COPY of covered cells only —
    // never mutate result.dtm.z; NODATA stays coverage-gated by the writer.
    const oz = opts.worldOrigin?.z ?? 0;
    let dtmValues: ArrayLike<number> = dtm.z;
    if (oz !== 0) {
      const shifted = Float64Array.from(dtm.z as ArrayLike<number>);
      for (let i = 0; i < shifted.length; i++) if (dtm.coverage[i] !== 0) shifted[i] += oz;
      dtmValues = shifted;
    }
    // The claimed height unit: the grid's own factor is a placeholder of 1 when no unit is known.
    const zFactor = resolvedVerticalFactor(result, opts.verticalUnitToMetres);
    const verticalEpsg = localFrame ? null : (dtm.verticalEpsg ?? parseEpsg(dtm.verticalDatum));
    const verticalKeys = rasterVerticalGeoKeys(verticalEpsg, verticalUnitGeoKeyCode(zFactor));
    bytes.set(
      'dtm-raster',
      // A vertical CRS code whose own unit contradicts the heights is left
      // off, with the unit kept as the band unit, as in the DEM package.
      writeGeoTiffDroppingVerticalConflict({
        values: dtmValues,
        coverage: dtm.coverage,
        cols: dtm.cols,
        rows: dtm.rows,
        cellSize: dtm.cellSizeM,
        xllCorner: ox + dtm.originH1,
        yllCorner: oy + dtm.originH2,
        // NoData is left to the writer: -9999 unless a height equals it.
        epsg: horizontalEpsg,
        isGeographic: opts.isGeographic ?? false,
        verticalEpsg,
        // Same grid, same vertical unit key as the standalone DEM package
        // writes: without 4099 a foot-height raster read as ambiguous between
        // metres and feet depending only on which product emitted it.
        verticalUnitCode: verticalUnitGeoKeyCode(zFactor),
        verticalCitation: verticalKeys.status === 'written'
          ? verticalNameWithGeoid({ verticalEpsg, verticalDatum: dtm.verticalDatum, verticalGeoid: opts.verticalGeoid ?? undefined }, verticalKeys.epsg) : null,
        metadata,
      }),
    );

    // Support raster — a categorical byte map on the SAME grid/CRS as the DTM,
    // serializing the per-cell provenance dtm.coverage already carries: 0 =
    // unsupported/void, 1 = interpolated, 2 = measured. Purely derived; no
    // surface height is read or touched. A full (all-ones) write mask keeps every
    // cell, since 0 is a real class (unsupported), not NODATA; noData 255 sits
    // outside {0,1,2} and is never written. No vertical CRS/unit — it is a
    // classification grid, not an elevation.
    const cov = dtm.coverage;
    // A drawn area's own cells only: beyond the polygon is NODATA, not unsupported.
    const supportMask = dtm.selection ?? new Uint8Array(cov.length).fill(1);
    bytes.set(
      'support-raster',
      writeGeoTiff({
        values: cov,
        coverage: supportMask,
        cols: dtm.cols,
        rows: dtm.rows,
        cellSize: dtm.cellSizeM,
        xllCorner: ox + dtm.originH1,
        yllCorner: oy + dtm.originH2,
        noData: 255,
        epsg: horizontalEpsg,
        isGeographic: opts.isGeographic ?? false,
        band: 'uint8',
        metadata,
      }),
    );

    // Coverage percentages for the README, tallied from the SAME array the
    // raster serializes, so the two never disagree. Shares are of the surveyed
    // area, or of the drawn area: no-data reaching the grid border lies outside
    // an inferred survey, and cells past the polygon outside a drawn area.
    const outside = outsideReportMask(dtm);
    let measured = 0;
    let interpolated = 0;
    let surveyed = 0;
    for (let i = 0; i < cov.length; i++) {
      if (outside[i] === 1) continue;
      surveyed++;
      if (cov[i] === 2) measured++;
      else if (cov[i] === 1) interpolated++;
    }
    const total = surveyed > 0 ? surveyed : 1;
    const measuredPct = (measured / total) * 100;
    const interpolatedPct = (interpolated / total) * 100;
    supportPct = {
      measuredPct,
      interpolatedPct,
      unsupportedPct: Math.max(0, 100 - measuredPct - interpolatedPct),
      ...(dtm.selection ? { ofSelection: true } : {}),
      ...(dtm.selection && provenance.analysedBasis?.area?.imported ? { ofBoundary: true } : {}),
    };
  }

  bytes.set('provenance-json', enc(JSON.stringify({
    ...provenanceJson(localFrame ? notPlacedProvenance(provenance) : provenance),
    contourFiles: {
      geographicGeojson: bytes.has(geojsonRole) ? 'included' : `omitted: ${geojsonOmission ?? 'no contours'}`,
      ...(geojsonCaveat ? { geographicGeojsonNote: geojsonCaveat } : {}),
      sourceCrsGeojson: !bytes.has(nativeGeojsonRole) ? 'omitted: no contours' : localFrame ? `included, in a ${LOCAL_FRAME_STATE}` : 'included',
      dxf: !bytes.has('contours-cartographic-dxf') ? 'omitted' : dxfTwoDReason ? `2D: ${dxfTwoDReason}` : '3D',
    },
  }, null, 2)));

  // Validation.json — the hold-out figures + their scope. A real analysis always
  // validates, so this ships whenever the report is present; non-finite
  // statistics become null, not NaN. Omitted (never fabricated) if absent.
  if (result.validation) {
    bytes.set(
      'validation-json',
      enc(JSON.stringify(validationDeliverableJson(result.validation, provenance.crsKnown), null, 2)),
    );
  }

  // ContourStudio.json — the exact generation settings that produced the bundle,
  // read from the real generation params so the run can be understood and repeated.
  if (result.generationParams) {
    bytes.set(
      'contour-studio-json',
      enc(
        JSON.stringify(
          contourStudioDeliverableJson(result.generationParams, {
            contourMethod: opts.contourMethod ?? null,
            purpose: opts.deliverablePurpose ?? null,
            // The interval is in the SOURCE vertical unit; it ships with its unit
            // label and the metres-per-unit factor (null when unknown), so the
            // JSON never puts a source-unit number in a metre-labelled field.
            interval: model?.intervalM ?? NaN,
            intervalUnit: verticalUnit,
            verticalUnitToMetres: vScale != null && Number.isFinite(vScale) && vScale > 0 ? vScale : null,
            software: provenance.software,
            softwareVersion: provenance.softwareVersion,
            generatedAt: opts.generatedAt.toISOString(),
          }),
          null,
          2,
        ),
      ),
    );
  }

  return { basename, provenance, isAnalytical, hasContours, dtm, horizontalUnit, verticalUnit, supportPct, bytes, geojsonOmission, geojsonCaveat, dxfTwoDReason, localFrame,
    nativeCrsMember: !localFrame && !provenance.crsOrigin.unitConflict && crsUrn(model?.crs, model?.horizontalEpsg) != null,
    verticalFactor: resolvedVerticalFactor(result, opts.verticalUnitToMetres) };
}

/** Basis, readiness and interval for the README and PDF, from the same record as Provenance.json. */
function analysisOf(p: ExportProvenance): PackageAnalysis {
  return {
    basis: p.analysedBasisLine, readiness: p.exportReadiness, readinessReason: p.exportReason, interval: contourIntervalText(p),
    ...(p.analysedBasis?.area ? { area: p.analysedBasis.area } : {}),
    ...((u) => (u ? { upAxis: u } : {}))(upAxisLine(p.analysedBasis)),
  };
}

/** Assemble the package manifest for a gathered deliverable. `pdf` flips when
 *  the multipage Contour Studio PDF is included (async path only). */
function manifestFor(g: GatheredDeliverable, opts: DeliverableBuildOptions, pdf: boolean) {
  const unitConflict = g.provenance.crsOrigin.unitConflict;
  const rasterNote = unitConflict && !g.localFrame
    ? `No horizontal CRS key is written: ${unitConflict} Confirm the unit of the source before you assign one.` : null;
  return buildContourPackageManifest({
    projectName: g.basename,
    decision: opts.decision,
    // Availability is read from the bytes actually gathered, so the manifest and
    // README can never claim a file the ZIP does not carry (or omit one it does).
    // Support ships whenever a DTM does; hillshade / uncertainty have no producer
    // yet, so they stay false.
    available: {
      pdf,
      analyticalGeojson: g.bytes.has('contours-analytical-geojson'),
      cartographicGeojson: g.bytes.has('contours-cartographic-geojson'),
      nativeGeojson: g.bytes.has('contours-native-geojson'),
      cartographicDxf: g.bytes.has('contours-cartographic-dxf'),
      dtm: g.bytes.has('dtm-raster'),
      hillshade: false,
      support: g.bytes.has('support-raster'),
      uncertainty: false,
      validationJson: g.bytes.has('validation-json'),
      provenanceJson: g.bytes.has('provenance-json'),
      studioJson: g.bytes.has('contour-studio-json'),
    },
    supportCoverage: g.supportPct ?? undefined,
    analysis: analysisOf(g.provenance),
    omissionReasons: {
      ...OMISSION_REASONS,
      [g.isAnalytical ? 'contours-cartographic-geojson' : 'contours-analytical-geojson']:
        g.isAnalytical ? 'This package holds the analytical contours.' : 'This package holds the cartographic contours.',
      ...(g.geojsonOmission
        ? { [g.isAnalytical ? 'contours-analytical-geojson' : 'contours-cartographic-geojson']: `${g.geojsonOmission} ${geojsonPointer(g.geojsonOmission, g.localFrame)}` }
        : {}),
    },
    // The native GeoJSON of a scan with no CRS or a declared local frame is in
    // the file's own coordinates, not a projected CRS.
    ...((d) => (d ? { descriptions: { 'contours-native-geojson': d } } : {}))(nativeGeojsonDesc(g.localFrame, g.provenance.crsKnown, opts.lonLatRefusal, g.nativeCrsMember, opts.isGeographic === true, unitConflict)),
    descriptionNotes: {
      ...(g.geojsonCaveat ? { [g.isAnalytical ? 'contours-analytical-geojson' : 'contours-cartographic-geojson']: g.geojsonCaveat } : {}),
      ...(g.dxfTwoDReason ? { 'contours-cartographic-dxf': `2D: ${g.dxfTwoDReason}, so no elevation is written to Z. Elevations are in the labels.` } : {}),
      ...(rasterNote ? { 'dtm-raster': rasterNote, 'support-raster': rasterNote } : {}),
    },
    provenance: {
      crs: g.provenance.horizontalCrs,
      // No file of a local-frame package carries a CRS: the map is in the project frame.
      ...(g.localFrame ? { localFrame: true } : {}),
      verticalDatum: g.provenance.verticalDatum,
      horizontalUnit: opts.isGeographic ? 'degrees' : g.horizontalUnit,
      verticalUnit: g.verticalUnit,
      software: g.provenance.software,
      softwareVersion: g.provenance.softwareVersion,
    },
    ...(g.localFrame ? { localFrame: { state: LOCAL_FRAME_STATE, reason: opts.localFrameReason ?? LOCAL_FRAME_REASON } } : {}),
    citation: `${g.provenance.software} ${g.provenance.softwareVersion}, ${g.basename} contour deliverable.`,
    // The same decision the DTM GeoTIFF writer makes from the same inputs.
    verticalCrsLines: g.dtm && g.bytes.has('dtm-raster') && !g.localFrame
      ? verticalCrsReadmeLines(
          rasterVerticalGeoKeys(g.dtm.verticalEpsg ?? parseEpsg(g.dtm.verticalDatum), verticalUnitGeoKeyCode(g.verticalFactor)),
          { files: 'the DTM GeoTIFF', holders: 'The DTM' },
        )
      : [],
  });
}

/**
 * Build the complete deliverable ZIP bytes from a result. Throws (via the
 * manifest) if the decision is blocked — a blocked product yields no package.
 *
 * SYNCHRONOUS + PDF-LESS. pdf-lib is async, so the multipage Contour Studio PDF
 * cannot be emitted here without changing this signature (which the existing
 * synchronous callers and `demExport.test.ts` depend on). Use
 * {@link buildContourDeliverableFromResultAsync} for the with-PDF package.
 */
export function buildContourDeliverableFromResult(
  result: AnalyseContoursResult,
  opts: DeliverableBuildOptions,
): Uint8Array {
  const g = gatherDeliverable(result, opts);
  return assembleContourDeliverable(manifestFor(g, opts, false), g.bytes);
}

/**
 * Build the complete deliverable ZIP bytes INCLUDING the multipage Contour
 * Studio PDF (`contour-map-pdf` role). Async because pdf-lib is async. Builds
 * the pure PDF content model from the result's provenance + honest support /
 * validation / geometry figures, emits the bytes via {@link buildContourStudioPdf},
 * flips `available.pdf` on, and adds the bytes to the package byte map. Throws
 * (via the model / manifest) for a blocked decision. Renders honest content
 * only — no fabricated numbers.
 */
export async function buildContourDeliverableFromResultAsync(
  result: AnalyseContoursResult,
  opts: DeliverableBuildOptions,
): Promise<Uint8Array> {
  const g = gatherDeliverable(result, opts);

  // The split the README prints and Support.tif serializes. The evidence tally
  // is not used: it files low-confidence and edge cells apart from interpolated
  // ones, and they are filled surface, not unsupported surface.
  const support = g.supportPct ?? { measuredPct: 0, interpolatedPct: 0, unsupportedPct: 100 };

  const validation = result.validation;
  const record = analysisRecordFromProvenance(g.provenance);

  const pdfModel = buildContourPdfModel({
    title: `${g.basename} - Contour deliverable`,
    name: g.basename,
    provenance: {
      software: g.provenance.software,
      softwareVersion: g.provenance.softwareVersion,
      gitCommit: g.provenance.build,
      generated: g.provenance.generated,
      crs: g.provenance.horizontalCrs,
      // No file of a local-frame package carries a CRS: the map is in the project frame.
      ...(g.localFrame ? { localFrame: true } : {}),
      verticalDatum: g.provenance.verticalDatum,
      horizontalUnit: opts.isGeographic ? 'degrees' : g.horizontalUnit,
      verticalUnit: g.verticalUnit,
      grid: deliverableGridLabel(g.dtm, g.horizontalUnit, opts.isGeographic),
      // The registered contour method actually exported, when Contour Studio set
      // it; otherwise none (never a fabricated id).
      methodIds: g.provenance.contourMethod ? [g.provenance.contourMethod] : [],
      sourceSha256: sourceSha256Text(g.provenance),
      recordHash: record.contentHash,
    },
    support,
    analysis: analysisOf(g.provenance),
    validation: {
      mode: validation.method,
      // A field named M holds metres. `holdoutRmse` scales residuals by
      // verticalUnitToMetres and falls back to an inert 1, so on a frame that
      // resolved no vertical scale the figure is in the source Z unit — and the
      // PDF prints "Vertical unit: unknown" two pages earlier while captioning
      // this one "m". Withheld there, as the ASPRS standards already are.
      rmseM:
        result.verticalScaleResolved && Number.isFinite(validation.rmse) ? validation.rmse : null,
      sampleSize: validation.sampleSize,
      // Hold-out only — no independent field checkpoints are supplied here.
      independentCheckpoints: false,
    },
    decision: opts.decision,
    // The bundled geometry is labelled by its actual style; the other variant is
    // not shipped in this package, so analyticalAvailable stays false.
    geometry: { cartographic: !g.isAnalytical, analyticalAvailable: false },
  }, opts.locale);

  const pdfBytes = await buildContourStudioPdf(pdfModel, { style: opts.sheetStyle });
  g.bytes.set('contour-map-pdf', pdfBytes);

  return assembleContourDeliverable(manifestFor(g, opts, true), g.bytes);
}

/** The native GeoJSON on a scan with no coordinate system. */
export const NATIVE_GEOJSON_NO_CRS_DESC =
  'The contours in the file\'s own coordinates. The scan has no coordinate system, so no crs member is written. Not georeferenced; not RFC 7946.';

/** The native GeoJSON on a scan whose CRS could not be identified (an unsupported code). */
export const NATIVE_GEOJSON_UNIDENTIFIED_CRS_DESC =
  'The contours in the file\'s own coordinates. The CRS could not be identified, so no crs member is written. Not RFC 7946.';

/** The native GeoJSON on a scan whose own CRS is geographic. */
export const NATIVE_GEOJSON_GEOGRAPHIC_DESC =
  'The same lines in the scan\'s own geographic CRS, in degrees, declared with the pre-RFC crs member. Not RFC 7946.';

/** The native GeoJSON on a scan that declares a local frame. */
export const NATIVE_GEOJSON_LOCAL_FRAME_DESC =
  'The contours in the scan\'s local frame, in the file\'s own coordinates. The frame has no tie to the Earth, so no crs member is written. Not RFC 7946.';

/**
 * The README description of the native GeoJSON when the default (the scan's
 * own projected CRS) is not true, or null to keep it. A package in a shared
 * project frame has its own local-frame description. `unitConflict` names the
 * unit of the code and the unit the source states, where they are not the same.
 */
export function nativeGeojsonDesc(
  localFrame: boolean, crsKnown: boolean, lonLatRefusal: string | undefined, crsMemberWritten = true, geographic = false, unitConflict?: string,
): string | null {
  if (localFrame) return null;
  if (unitConflict) return `The same lines in the coordinates of the source. No crs member is written: ${unitConflict} Not RFC 7946.`;
  if (lonLatRefusal === LONLAT_LOCAL_FRAME) return NATIVE_GEOJSON_LOCAL_FRAME_DESC;
  if (lonLatRefusal === LONLAT_NO_CRS || (!crsKnown && lonLatRefusal === undefined)) return NATIVE_GEOJSON_NO_CRS_DESC;
  // Another refusal (a CRS the app cannot resolve) does not mean the scan has none.
  // A named CRS with no EPSG code gets no crs member, so the default text would be false.
  if (!crsKnown || !crsMemberWritten) return NATIVE_GEOJSON_UNIDENTIFIED_CRS_DESC;
  return geographic ? NATIVE_GEOJSON_GEOGRAPHIC_DESC : null;
}

/** Where the README points for the contours when the lon/lat GeoJSON is left out. */
export function geojsonPointer(omission: string, localFrame: boolean): string {
  if (omission === LONLAT_NO_CRS) return 'The contours are in the GeoJSON in the file\'s own coordinates, with no CRS.';
  if (omission === LONLAT_LOCAL_FRAME) return 'The contours are in the GeoJSON in the scan\'s local frame.';
  return `The contours are in the ${localFrame ? 'local-frame' : 'source-CRS'} GeoJSON.`;
}
