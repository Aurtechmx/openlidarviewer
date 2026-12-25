/**
 * DEM packages written by the exporter and read back by the reference terrain
 * reader: an asymmetric 2 by 2 grid, a grid whose edge cells have no height,
 * and the New York windows. The terrain each one was written from is kept, so
 * a test can set the two against each other.
 */
import { spatialContextFrom } from '../../src/geo/SpatialContext';
import { crsFromWkt } from '../../src/io/crs';
import { importReferenceGrid, probeReferenceGrid, type HeightSurface, type ReferenceGrid, type ReferenceWindow } from '../../src/io/referenceGrid';
import { readAsciiGrid } from '../../src/io/asciiGridRead';
import { compareWithReference, type ReferenceDifference } from '../../src/terrain/change/referenceComparison';
import { assembleDemPackage } from '../../src/terrain/export/demPackage';
import { demResultFor } from './demPackageFixture';
import { fileOf } from './elevationTiff';
import { buildNyPackages } from './nyDemPackages';
import { readGeoTiff } from './geoTiffReader';

export interface RoundTripPackage {
  readonly name: string;
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly originX: number;
  readonly originY: number;
  readonly cellSize: number;
  readonly cols: number;
  readonly rows: number;
  readonly epsg: number;
  readonly verticalEpsg: number;
  readonly originZ: number;
  readonly z: Float32Array;
  readonly support: Uint8Array;
}

function own(name: string, cols: number, z: readonly number[], support: readonly number[], origin: { x: number; y: number; z: number }, cellSize: number): RoundTripPackage {
  const rows = z.length / cols;
  const grid = { z: Float32Array.from(z), coverage: Uint8Array.from(support), counts: Uint32Array.from(support), confidence: new Float32Array(z.length).fill(90), interpDistanceCells: new Float32Array(z.length), originH1: 0, originH2: 0, cols, rows, cellSizeM: cellSize };
  const { entries } = assembleDemPackage(demResultFor(grid), { basename: 'terrain', worldOrigin: origin, linearUnit: 'metre', verticalUnitToMetres: 1, generationDateIso: '2026-01-01T00:00:00.000Z' });
  return { name, files: new Map(entries.map((e) => [e.name, e.bytes])), originX: origin.x, originY: origin.y, cellSize, cols, rows, epsg: 32610, verticalEpsg: 5703, originZ: origin.z, z: grid.z, support: grid.coverage };
}

let built: RoundTripPackage[] | null = null;

export function roundTripPackages(): RoundTripPackage[] {
  built ??= [
    own('asymmetric 2 by 2', 2, [1, 2, 3, 4], [2, 2, 2, 2], { x: 600010, y: 4000020, z: 0 }, 2),
    own('cropped edge', 4, [0, 1.25, 2.5, 0, 0, 3.1, -7.3, 9.9, 0, 0.1, 0, 0, 0, 0, 0, 0.7], [0, 2, 1, 0, 0, 2, 2, 1, 0, 2, 2, 0, 0, 0, 0, 2], { x: 600000.25, y: 4000000.5, z: 123.456 }, 0.5),
    ...buildNyPackages().filter((p) => p.verticalEpsg === 5703).map((p) => {
      // The terrain is the delivered raster less the origin the exporter added, as the panel holds it.
      const tif = readGeoTiff(p.files.get('terrain-dtm.tif')!);
      const south = [2, 3, 0, 1].map((i) => tif.samples[i]!);
      return {
        name: `New York ${p.name}`, files: p.files, originX: p.x, originY: p.y, cellSize: 1, cols: 2, rows: 2, epsg: 6347, verticalEpsg: 5703, originZ: 0,
        z: Float32Array.from(south, (h) => (h === -9999 ? 0 : h)), support: Uint8Array.from(south, (h) => (h === -9999 ? 0 : 2)),
      };
    }),
  ];
  return built;
}

/** The world height the package should hold in a cell, or null in one with none. */
export function deliveredHeight(p: RoundTripPackage, i: number): number | null {
  return p.support[i] === 0 ? null : p.z[i]! + p.originZ;
}

export async function readBack(
  p: RoundTripPackage, ext: 'tif' | 'asc', o: { readonly window?: ReferenceWindow; readonly product?: 'dtm' | 'chm'; readonly surface?: HeightSurface } = {},
): Promise<{ readonly grid: ReferenceGrid; readonly difference: ReferenceDifference }> {
  const stem = `terrain-${o.product ?? 'dtm'}`;
  const files = [`${stem}.${ext}`, ...(ext === 'asc' ? [`${stem}.prj`] : [])].map((name) => fileOf(name, p.files.get(name)!));
  const probe = await probeReferenceGrid(files);
  const grid = await importReferenceGrid(probe, { surface: o.surface ?? 'dtm', readAscii: readAsciiGrid, ...(o.window ? { window: o.window } : {}) });
  const prj = crsFromWkt(new TextDecoder().decode(p.files.get('terrain-dtm.prj')!));
  const current = {
    z: p.z, support: p.support, originZ: p.originZ, originX: p.originX, originY: p.originY, cellSize: p.cellSize, cols: p.cols, rows: p.rows,
    context: spatialContextFrom(prj), coordinateEpoch: null, surface: 'dtm' as const,
  };
  const outcome = await compareWithReference(current, grid);
  if (outcome.state === 'refused') throw new Error(outcome.issues.map((i) => i.detail).join('\n'));
  return { grid, difference: outcome.value };
}
