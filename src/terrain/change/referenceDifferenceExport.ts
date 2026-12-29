/**
 * referenceDifferenceExport.ts: the difference from a reference terrain as a
 * ZIP of `figures.json`, `difference.tif`, its .prj and SHA256SUMS.txt.
 *
 * The raster holds terrain minus reference in metres. It carries the
 * horizontal coordinate system only: the cells are differences, not heights on
 * a vertical datum. A raster that no coordinate system can be written for is
 * left out, and the figures file says why.
 *
 * Pure: no DOM, no I/O.
 */
import { definitionConflict } from '../../convert/epsgUnitConflict';
import { buildZip } from '../../convert/zipStore';
import { describeVerticalReference } from '../../geo/frameCompatibility';
import type { SpatialContext } from '../../geo/SpatialContext';
import { singleLine } from '../../export/safeText';
import { linearUnitLabel, rasterHorizontalWkt } from '../../io/crs';
import { wktForEpsg } from '../../io/epsgWkt';
import type { ReferenceGrid } from '../../io/referenceGrid';
import { creditText } from '../../model/sourceCredit';
import { sourceSha256Text, type ExportDigests } from '../../science/exportDigestRecord';
import { methodRef } from '../../science/methodRegistry';
import { isGeoTiffEpsgCode, writeGeoTiff } from '../export/demGeoTiff';
import { chooseNoData } from '../export/demNoData';
import { buildSha256Manifest, type NamedBytes } from '../export/sha256';
import { SURFACE_NAMES, type GridFrame, type ReferenceDifference } from './referenceComparison';

export const DIFFERENCE_SIGN = 'terrain minus reference file, positive where the terrain is higher';
export const NOT_ACCURACY = 'This is the difference between two surfaces. It does not say which one is right, and it is not an accuracy figure for either one.';

export interface ReferenceDifferenceExport {
  readonly value: ReferenceDifference;
  /** The whole terrain grid the shared cells are a part of. */
  readonly terrain: Pick<GridFrame, 'context' | 'crsWkt' | 'coordinateEpoch' | 'cols' | 'rows'>;
  /** The scan files the terrain was built from, empty when they have no name. */
  readonly terrainFiles: readonly string[];
  /** Which points the terrain was built from. */
  readonly terrainBasis: string;
  readonly digests: Pick<ExportDigests, 'sourceSha256' | 'sourceSha256Note' | 'credits'>;
  readonly reference: Pick<ReferenceGrid, 'source' | 'window' | 'context' | 'cols' | 'rows' | 'missing' | 'provenance'>;
  readonly software: string;
}

/** What places the raster, or why nothing can. */
function placement({ context: c, crsWkt }: ReferenceDifferenceExport['terrain']): { readonly epsg: number | null; readonly prj: string | null; readonly refusal: string | null } {
  const conflict = definitionConflict(c.epsg ?? null, { unit: c.linearUnit, geographic: c.isGeographic });
  const epsg = conflict === null && isGeoTiffEpsgCode(c.epsg) ? c.epsg : null;
  const prj = rasterHorizontalWkt(crsWkt?.trim() || (conflict === null ? wktForEpsg(c.epsg) : null));
  const refusal = epsg === null && prj === null ? `No definition can be written for ${c.crsName}, so the raster could not be placed.${conflict ? ` ${conflict}` : ''}` : null;
  return { epsg, prj, refusal };
}

const heights = (c: SpatialContext): { verticalReference: string; metresPerHeightUnit: number | null } => ({
  verticalReference: describeVerticalReference(c),
  metresPerHeightUnit: c.verticalUnitToMetres ?? null,
});

/** Refuses a comparison with no compared cell: it has no figure to write. */
export function referenceDifferenceZip(x: ReferenceDifferenceExport): Uint8Array {
  const { value: v, terrain, reference: r } = x;
  if (v.compared === 0) throw new Error('No shared cell has a height in both grids, so there is no difference to save.');
  const { cols, rows } = v.overlap;
  const { epsg, prj, refusal } = placement(terrain);
  const crs = terrain.context.crsName;
  const noData = chooseNoData([{ values: v.difference, coverage: v.support }], { serialisations: ['float32'] });
  const method = methodRef('olv.terrain.reference-difference');
  const terrainHeights = heights(terrain.context);
  const referenceHeights = heights(r.context);
  const credit = creditText(x.digests.credits);
  const cells = {
    shared: v.cells,
    compared: v.compared,
    missingInTerrain: v.missingInTerrain,
    missingInReference: v.missingInReference,
    missingInBoth: v.missingInBoth,
    // Grids that do not match are refused as a whole, so no single cell ever is.
    refused: 0,
    terrainOutsidePartRead: terrain.cols * terrain.rows - v.cells,
    partReadOutsideTerrain: r.cols * r.rows - v.cells,
  };
  const figures = {
    schemaVersion: 1,
    kind: 'reference-terrain-difference',
    statement: NOT_ACCURACY,
    sign: DIFFERENCE_SIGN,
    unit: 'metre',
    method: { id: method.id, version: method.version },
    software: x.software,
    surface: SURFACE_NAMES[v.surface],
    terrain: {
      files: x.terrainFiles,
      sha256: x.digests.sourceSha256,
      ...(x.digests.sourceSha256 === null ? { sha256Note: sourceSha256Text(x.digests) } : {}),
      ...(credit === null ? {} : { credit }),
      builtFrom: x.terrainBasis,
      ...terrainHeights,
    },
    reference: {
      file: r.source.name,
      prj: r.source.prj,
      sha256: r.source.sha256,
      format: r.provenance.format,
      sampleType: r.provenance.sampleType,
      scale: r.provenance.scale,
      offset: r.provenance.offset,
      noHeightValue: r.missing.value,
      cellsRead: r.window,
      cellsNotStored: r.provenance.absentCells,
      support: v.referenceSupport,
      ...referenceHeights,
    },
    coordinateSystem: { name: crs, epsg: terrain.context.epsg ?? null, coordinateEpoch: terrain.coordinateEpoch },
    grid: { originX: v.originX, originY: v.originY, cellSize: v.cellSize, unit: linearUnitLabel(terrain.context.linearUnit), metresPerUnit: terrain.context.linearUnitToMetres, columns: cols, rows },
    cells,
    figures: { all: v.all, terrainMeasured: v.measured, terrainInterpolated: v.interpolated },
    raster: refusal === null
      ? { file: 'difference.tif', prj: prj === null ? null : 'difference.prj', epsg, sampleType: 'float32', noData, verticalCoordinateSystem: 'none: the cells are differences' }
      : { file: null, reason: refusal },
  };
  const text = (s: string): Uint8Array => new TextEncoder().encode(s);
  const files: NamedBytes[] = [{ name: 'figures.json', bytes: text(`${JSON.stringify(figures, null, 2)}\n`) }];
  if (refusal === null) {
    const items: ReadonlyArray<readonly [string, string | number]> = [
      ['CONTENT', 'Signed height difference in metres, not a height on a vertical datum'],
      ['STATEMENT', NOT_ACCURACY],
      ['SIGN', DIFFERENCE_SIGN],
      ['METHOD', `${method.id} v${method.version}`],
      ['SOFTWARE', x.software],
      ['SURFACE', SURFACE_NAMES[v.surface]],
      ['TERRAIN_FILE', x.terrainFiles.join(', ') || 'not named'],
      ['TERRAIN_SHA256', sourceSha256Text(x.digests)],
      ...(credit === null ? [] : [['TERRAIN_CREDIT', credit] as const]),
      ['TERRAIN_BUILT_FROM', x.terrainBasis],
      ['TERRAIN_VERTICAL_REFERENCE', terrainHeights.verticalReference],
      ['REFERENCE_FILE', r.source.name],
      ['REFERENCE_SHA256', r.source.sha256],
      ['REFERENCE_VERTICAL_REFERENCE', referenceHeights.verticalReference],
      ['COORDINATE_SYSTEM', crs],
      ['CELLS_SHARED', cells.shared],
      ['CELLS_COMPARED', cells.compared],
      ['CELLS_MISSING_IN_TERRAIN', cells.missingInTerrain],
      ['CELLS_MISSING_IN_REFERENCE', cells.missingInReference],
      ['CELLS_MISSING_IN_BOTH', cells.missingInBoth],
      ['CELLS_REFUSED', cells.refused],
    ];
    files.push({
      name: 'difference.tif',
      bytes: writeGeoTiff({
        bands: [{ values: v.difference, description: 'Terrain minus reference', unit: 'metre' }],
        coverage: v.support, cols, rows, cellSize: v.cellSize, xllCorner: v.originX, yllCorner: v.originY, noData, epsg,
        metadata: items.map(([name, value]) => ({ name, value: singleLine(String(value)) })),
      }),
    });
    if (prj !== null) files.push({ name: 'difference.prj', bytes: text(prj) });
  }
  files.push({ name: 'SHA256SUMS.txt', bytes: text(buildSha256Manifest(files)) });
  return buildZip(files);
}
