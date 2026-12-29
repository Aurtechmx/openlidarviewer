/**
 * contourDownload.ts
 *
 * Integration helper — turn a contour feature model into a downloadable
 * file. The serialisation half is pure data (testable); the browser
 * trigger half is a thin, guarded DOM call kept separate so everything
 * worth testing stays testable.
 *
 * Formats: GeoJSON (cheapest real downstream path), SVG (print), DXF
 * (CAD). PDF is produced by the report subsystem, not here.
 */

import {
  shiftFeatureModelToWorld,
  type ContourFeatureModel,
  type ContourWorldOrigin,
} from './contourFeatureModel';
import type { ContourLabel } from './labelPlacement';
import { geojsonString, geojsonStringWgs84, GeoJsonFrameError, type ToLonLat } from './geojsonContours';
import { crsEpsg } from '../../export/crsIdentifier';
import { LonLatConversionError } from '../../export/lonLatMapper';
import { svgContours } from './svgContours';
import { svgContoursStyled, type SvgSheetRelief } from './svgContoursStyled';
import type { SheetTokens } from '../../export/sheetKit/tokens';
import type { SheetTrueNorth } from '../../export/sheetKit/trueNorth';
import { dxfContours, dxfUnits, type DxfLinearUnit } from './dxfContours';
import { notPlacedProvenance, type ExportProvenance } from '../export/exportProvenance';
import { triggerDownload } from '../../io/download';

/** Supported pure-data export formats. */
/**
 * `geojson` is RFC 7946 — WGS 84 degrees, no `crs` member — because that is
 * what the extension promises a reader. The third position element is written
 * only when the vertical reference is proven to be WGS 84 ellipsoidal height
 * AND the vertical unit resolves, and it carries the metre value RFC 7946
 * requires; otherwise the geometry is 2D and the elevation rides as a property
 * that names its own unit and datum. `geojson-native` keeps the source
 * projected frame and the pre-RFC `crs` member for GIS that wants the survey
 * grid, under a filename that says so — it is not RFC 7946.
 */
export type ContourFormat = 'geojson' | 'geojson-native' | 'svg' | 'dxf';

/** A serialised file ready to download. */
export interface ContourFile {
  readonly filename: string;
  readonly mime: string;
  readonly content: string;
}

const EXT: Record<ContourFormat, string> = { geojson: 'geojson', 'geojson-native': 'geojson', svg: 'svg', dxf: 'dxf' };
const MIME: Record<ContourFormat, string> = {
  geojson: 'application/geo+json',
  'geojson-native': 'application/geo+json',
  svg: 'image/svg+xml',
  dxf: 'application/dxf',
};

/**
 * Warning stamped onto an export whose caller could not supply a world
 * origin. Exported so tests / callers can match it without duplicating
 * the wording.
 */
export const LOCAL_FRAME_WARNING =
  'World origin unknown: coordinates are in the local (recentred) scan frame; CRS stamp omitted (local frame).';

/** Serialise a model to a named file in the requested format. Pure data. */
export function serializeContours(
  model: ContourFeatureModel,
  format: ContourFormat,
  opts: {
    basename?: string;
    labels?: ReadonlyArray<ContourLabel>;
    /** Unified provenance, stamped identically into whichever format is chosen. */
    provenance?: ExportProvenance;
    /**
     * World-frame origin the loader subtracted on load. When supplied, every
     * coordinate (and elevation, when `z` is present) is shifted back into
     * the model's CRS frame before serialisation — the same registration the
     * DEM package applies. When absent/null the geometry is left in the
     * LOCAL frame and the CRS stamp is OMITTED: stamping a real EPSG code on
     * recentred coordinates made a GIS drop the contours at the CRS origin
     * (v0.4.3 bug).
     */
    worldOrigin?: ContourWorldOrigin | null;
    /**
     * Resolved linear unit of the horizontal CRS. Drives the DXF `$INSUNITS`
     * header and the SVG scale note. Default 'metre' (the stack's standing
     * assumption); pass the resolved unit for feet-based CRSs.
     */
    linearUnit?: DxfLinearUnit;
    /** Metres per horizontal unit, for a unit the token cannot name. DXF only. */
    linearUnitToMetres?: number | null;
    /** The horizontal frame is degrees. DXF only. */
    isGeographic?: boolean;
    /** False when the vertical unit is only read from the horizontal one; the drawing is then 2D. */
    verticalUnitDeclared?: boolean;
    /**
     * Source frame → WGS 84 lon/lat. REQUIRED by the RFC 7946 `geojson`
     * format, which cannot be written honestly without it. Absent means the
     * export refuses rather than emitting projected numbers as degrees.
     */
    toLonLat?: ToLonLat;
    /** The lon/lat mapper's reason when `toLonLat` is absent, for the refusal. */
    lonLatRefusal?: string;
    /**
     * Light or Dark SVG: the style's tokens and, optionally, the relief and
     * footprint in the LOCAL frame (shifted here with the contours). Absent
     * keeps the Classic SVG. Other formats ignore it.
     */
    svgSheet?: { readonly tokens: SheetTokens; readonly relief?: SvgSheetRelief | null } | null;
    /** True north at the map centre, or why it is not given, for the SVG. Ignored without a world origin. */
    trueNorth?: SheetTrueNorth | null;
  } = {},
): ContourFile {
  const basename = opts.basename ?? 'contours';

  // ── Frame registration (world vs local) ───────────────────────────────
  let exportModel = model;
  let exportLabels = opts.labels;
  const origin = opts.worldOrigin;
  if (origin) {
    exportModel = shiftFeatureModelToWorld(model, origin);
    // Labels are placed in the same local frame as the geometry — shift
    // them identically so they stay on their lines (and state the world
    // elevation when a vertical origin is known).
    const oz = origin.z ?? 0;
    exportLabels = opts.labels?.map((l) => ({
      ...l,
      x: l.x + origin.x,
      y: l.y + origin.y,
      value: l.value + oz,
    }));
  } else if (model.crs != null) {
    // Honest fallback: never stamp an EPSG code on local coordinates.
    exportModel = {
      ...model,
      crs: null,
      warnings: [...model.warnings, LOCAL_FRAME_WARNING],
    };
  }
  // With no world origin the file holds local offsets and recentred heights,
  // so its provenance stamp names the CRS as the source, not placed.
  const provenance = opts.provenance && !origin ? notPlacedProvenance(opts.provenance) : opts.provenance;

  // Unit stamp for the human-facing formats. 'metre' is the standing default;
  // the abbreviation feeds the SVG's visible scale note.
  const linearUnit = opts.linearUnit ?? 'metre';
  let unitLabel: string;
  if (linearUnit === 'foot') {
    unitLabel = 'ft';
  } else if (linearUnit === 'us-survey-foot') {
    unitLabel = 'US ft';
  } else if (linearUnit === 'unknown') {
    unitLabel = 'unit';
  } else {
    unitLabel = 'm';
  }

  let content: string;
  switch (format) {
    case 'geojson':
      if (!opts.toLonLat) {
        throw new GeoJsonFrameError(
          opts.lonLatRefusal
            ? `${opts.lonLatRefusal} The native-frame GeoJSON can still be exported.`
            : 'Cannot write RFC 7946 GeoJSON: no conversion to WGS 84 longitude/latitude is '
              + 'available for this CRS. Export the native-frame GeoJSON instead.',
        );
      }
      try {
        content = geojsonStringWgs84(exportModel, opts.toLonLat, true, provenance);
      } catch (e) {
        // A line that runs past the grid of the scan's zone: the file is
        // refused with the reason, and a retry would give the same answer.
        throw e instanceof LonLatConversionError ? new GeoJsonFrameError(e.message) : e;
      }
      break;
    case 'geojson-native': {
      // A reader takes the coordinates in the unit of the code the crs member names.
      const conflict = exportModel.crs != null ? provenance?.crsOrigin.unitConflict : undefined;
      if (conflict) exportModel = { ...exportModel, crs: null, warnings: [...exportModel.warnings, `No crs member is written: ${conflict}`] };
      content = geojsonString(exportModel, true, provenance);
      break;
    }
    case 'svg':
      if (opts.svgSheet) {
        const r = opts.svgSheet.relief ?? null;
        const ox = origin?.x ?? 0, oy = origin?.y ?? 0;
        const shift = (p: { x: number; y: number; z: number } | null) => (p ? { x: p.x + ox, y: p.y + oy, z: p.z } : null);
        content = svgContoursStyled(exportModel, {
          tokens: opts.svgSheet.tokens,
          labels: exportLabels,
          provenance,
          unitLabel,
          trueNorth: origin ? opts.trueNorth ?? null : null,
          spotHeightOffset: origin?.z ?? 0,
          relief: r
            ? {
                href: r.href,
                extent: { minX: r.extent.minX + ox, minY: r.extent.minY + oy, maxX: r.extent.maxX + ox, maxY: r.extent.maxY + oy },
                outline: r.outline.map((ring) => ring.map(([x, y]) => [x + ox, y + oy] as const)),
                hasHoles: r.hasHoles,
                highest: shift(r.highest),
                lowest: shift(r.lowest),
              }
            : null,
        });
      } else {
        content = svgContours(exportModel, {
          labels: exportLabels,
          provenance,
          unitLabel,
          trueNorth: origin ? opts.trueNorth ?? null : null,
        });
      }
      break;
    case 'dxf':
      // Labels ride into the DXF too (their own TEXT layer), shifted into the
      // same frame as the geometry above.
      content = dxfContours(exportModel, {
        provenance,
        labels: exportLabels,
        linearUnit,
        linearUnitToMetres: opts.linearUnitToMetres,
        isGeographic: opts.isGeographic,
        verticalUnitDeclared: opts.verticalUnitDeclared,
      });
      break;
  }
  // The native file must be distinguishable at a glance from the RFC one —
  // two files with the same extension in one folder is how the wrong frame
  // gets loaded.
  const code = format === 'geojson-native' ? crsEpsg(exportModel.crs, exportModel.horizontalEpsg) : null;
  let stem = basename;
  if (format === 'geojson-native') {
    const epsgSuffix = code ? `-EPSG${code}` : '';
    stem = `${basename}-native${epsgSuffix}`;
  }
  // A drawing with no elevation in Z says so in its name.
  if (format === 'dxf' && dxfUnits(exportModel.verticalUnitToMetres, opts).scale === null) stem = `${basename}-2d`;
  return { filename: `${stem}.${EXT[format]}`, mime: MIME[format], content };
}

/**
 * Trigger a browser download for a serialised file. DOM-only; no-op
 * outside a browser (returns false so callers can detect it). Kept out
 * of the pure path on purpose.
 */
export function triggerBrowserDownload(file: ContourFile): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
    return false;
  }
  // Shared helper defers the object-URL revoke (Safari / iOS / large-blob safe).
  triggerDownload(new Blob([file.content], { type: file.mime }), file.filename);
  return true;
}
