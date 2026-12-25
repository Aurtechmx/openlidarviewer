/**
 * exportReferenceDifference.test.ts: the saved difference from a reference
 * terrain, with its raster read back by GDAL.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { crsFromWkt } from '../src/io/crs';
import { compoundWkt, wktForEpsg } from '../src/io/epsgWkt';
import { importReferenceGrid, probeReferenceGrid } from '../src/io/referenceGrid';
import { compareWithReference, type CurrentGrid } from '../src/terrain/change/referenceComparison';
import { referenceDifferenceZip, type ReferenceDifferenceExport } from '../src/terrain/change/referenceDifferenceExport';
import { sha256Hex } from '../src/terrain/export/sha256';
import { elevationTiff, fileOf } from './helpers/elevationTiff';
import { gdalPythonEnv, GDAL_PYTHON, requireGdalTools } from './helpers/requireGdal';
import { extractEntry, textOf } from './helpers/zipReader';

const HAS_GDAL = requireGdalTools(['gdalinfo', 'python3 osgeo.gdal + numpy']);
let dir = '';
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'olv-refdiff-')); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

const utm = crsFromWkt(wktForEpsg(32610)!)!;
const context = spatialContextFrom({ ...utm, epsg: 32610, verticalEpsg: 5703, verticalDatum: 'NAVD88 height', verticalLinearUnit: 'metre', verticalUnitToMetres: 1 });
/** Three columns by two rows of 2 m cells at (500010, 4000020), south row first. */
const terrain: CurrentGrid = {
  z: new Float32Array([1, 2.5, 3, 4, 5, 6]), support: new Uint8Array([2, 1, 2, 0, 2, 2]), cols: 3, rows: 2, cellSize: 2,
  originX: 500010, originY: 4000020, originZ: 100, context, crsWkt: compoundWkt(wktForEpsg(32610)!, 5703)!, coordinateEpoch: null, surface: 'dtm',
};

async function difference(over: Partial<ReferenceDifferenceExport> = {}, rows: number[][] = [[90, 104, 107], [100, 101, -9999]]): Promise<ReferenceDifferenceExport> {
  const file = fileOf('état & plan.tif', elevationTiff({ rows, noData: '-9999', place: [500010, 4000020, 2] }));
  const probe = await probeReferenceGrid([file], new AbortController().signal);
  const reference = await importReferenceGrid(probe, { surface: 'dtm', window: { col: 0, row: 0, width: 3, height: 2 } });
  const outcome = await compareWithReference(terrain, reference);
  if (outcome.state === 'refused') throw new Error(outcome.issues.map((i) => i.detail).join(' '));
  return { value: outcome.value, terrain, terrainFiles: ['ridge.laz'], terrainBasis: 'Terrain built from: 6 of 6 points (full read).', digests: { sourceSha256: 'a'.repeat(64), sourceSha256Note: null }, reference, software: 'OpenLiDARViewer 0.0.0', ...over };
}
const figuresOf = (zip: Uint8Array) => JSON.parse(textOf(zip, 'figures.json'));
const namesOf = (zip: Uint8Array): string[] => textOf(zip, 'SHA256SUMS.txt').trim().split('\n').map((l) => l.slice(66));

describe('the saved difference', () => {
  it('states both files, the sign, the references, the counts and that it is not an accuracy figure', async () => {
    const x = await difference();
    const f = figuresOf(referenceDifferenceZip(x));
    expect(f).toMatchObject({
      sign: 'terrain minus reference file, positive where the terrain is higher', unit: 'metre', surface: 'bare-earth terrain (DTM)',
      method: { id: 'olv.terrain.reference-difference', version: 1 },
      terrain: { files: ['ridge.laz'], sha256: 'a'.repeat(64), verticalReference: 'NAVD88 height (EPSG:5703)', metresPerHeightUnit: 1 },
      reference: { file: 'état & plan.tif', sha256: x.reference.source.sha256, noHeightValue: -9999, support: 'unknown' },
      coordinateSystem: { epsg: 32610, coordinateEpoch: null },
      grid: { originX: 500010, originY: 4000020, cellSize: 2, columns: 3, rows: 2 },
      cells: { shared: 6, compared: 4, missingInTerrain: 1, missingInReference: 1, missingInBoth: 0, refused: 0, terrainOutsidePartRead: 0, partReadOutsideTerrain: 0 },
      raster: { file: 'difference.tif', prj: 'difference.prj', epsg: 32610, noData: -9999 },
    });
    expect(f.reference.verticalReference).toContain('EPSG:5703');
    expect(f.statement).toContain('not an accuracy figure');
    // 101 - 100, 102.5 - 101, 105 - 104, 106 - 107.
    expect(f.figures.all).toEqual({ cells: 4, mean: 0.625, lowest: -1, highest: 1.5, meanAbsolute: 1.125, largestAbsolute: 1.5 });
    expect(f.figures.terrainInterpolated).toMatchObject({ cells: 1, mean: 1.5 });
  });

  it('lists the SHA-256 of every other file', async () => {
    const zip = referenceDifferenceZip(await difference());
    expect(namesOf(zip)).toEqual(['figures.json', 'difference.tif', 'difference.prj']);
    for (const line of textOf(zip, 'SHA256SUMS.txt').trim().split('\n')) expect(line.slice(0, 64)).toBe(sha256Hex(extractEntry(zip, line.slice(66))!));
    // The cells are differences, so no file gives them a vertical system.
    expect(textOf(zip, 'difference.prj')).toMatch(/^PROJ/);
    expect(textOf(zip, 'difference.prj')).not.toMatch(/VERT/);
  });

  it('gives the reason a digest is not known', async () => {
    const f = figuresOf(referenceDifferenceZip(await difference({ digests: { sourceSha256: null, sourceSha256Note: 'not available for streamed sources' } })));
    expect(f.terrain).toMatchObject({ sha256: null, sha256Note: 'not available for streamed sources' });
  });

  it('gives the unit of the grid beside the metres of the differences', async () => {
    const metres = figuresOf(referenceDifferenceZip(await difference()));
    expect([metres.unit, metres.grid]).toMatchObject(['metre', { unit: 'metres', metresPerUnit: 1 }]);
    const foot = { ...context, linearUnit: 'us-survey-foot', linearUnitToMetres: 1200 / 3937 } as typeof context;
    const feet = figuresOf(referenceDifferenceZip(await difference({ terrain: { ...terrain, context: foot } })));
    expect([feet.unit, feet.grid]).toMatchObject(['metre', { cellSize: 2, unit: 'US survey ft', metresPerUnit: 1200 / 3937 }]);
  });

  it('carries the credit the scan asks for, and none when the scan has none', async () => {
    const credit = { requiredCredit: 'Survey data by the Example Survey.', provider: 'Example Survey', survey: 'Ridge 2020', tile: null, period: null, source: 'https://example.org/ridge.laz', terms: 'CC BY 4.0', termsUrl: null };
    const zip = referenceDifferenceZip(await difference({ digests: { sourceSha256: 'a'.repeat(64), sourceSha256Note: null, credits: [credit] } }));
    expect(figuresOf(zip).terrain.credit).toContain('Survey data by the Example Survey.');
    expect(textOf(zip, 'difference.tif')).toContain('<Item name="TERRAIN_CREDIT">Survey data by the Example Survey.');
    const plain = referenceDifferenceZip(await difference());
    expect(figuresOf(plain).terrain).not.toHaveProperty('credit');
    expect(textOf(plain, 'difference.tif')).not.toContain('TERRAIN_CREDIT');
  });

  it('leaves the raster out when no coordinate system can be written for it, and says so', async () => {
    const zip = referenceDifferenceZip(await difference({ terrain: { ...terrain, crsWkt: null, context: { ...context, epsg: undefined } as typeof context } }));
    expect(namesOf(zip)).toEqual(['figures.json']);
    expect(figuresOf(zip)).toMatchObject({ raster: { file: null, reason: expect.stringContaining('could not be placed') }, figures: { all: { cells: 4 } } });
  });

  it('writes no EPSG code whose unit the coordinates contradict', async () => {
    const zip = referenceDifferenceZip(await difference({ terrain: { ...terrain, context: { ...context, linearUnit: 'us-survey-foot' } as typeof context } }));
    expect(figuresOf(zip).raster).toMatchObject({ file: 'difference.tif', prj: 'difference.prj', epsg: null });
  });

  it('is refused when no cell was compared', async () => {
    const x = await difference({}, [[-9999, -9999, -9999], [-9999, -9999, -9999]]);
    expect(() => referenceDifferenceZip(x)).toThrow('No shared cell has a height in both grids');
  });

  it.skipIf(!HAS_GDAL)('is read by GDAL with its place, cells, NoData and statements', async () => {
    const x = await difference();
    const file = join(dir, 'difference.tif');
    writeFileSync(file, extractEntry(referenceDifferenceZip(x), 'difference.tif')!);
    const info = JSON.parse(execFileSync('gdalinfo', ['-json', file], { encoding: 'utf8' }));
    expect(info.geoTransform).toEqual([500010, 2, 0, 4000024, 0, -2]);
    expect(info.size).toEqual([3, 2]);
    expect(info.coordinateSystem.wkt).toMatch(/^PROJCRS/);
    expect(info.coordinateSystem.wkt).toContain('32610');
    expect(info.bands[0]).toMatchObject({ type: 'Float32', noDataValue: -9999, unit: 'metre', description: 'Terrain minus reference' });
    expect(info.metadata['']).toMatchObject({
      SIGN: 'terrain minus reference file, positive where the terrain is higher', TERRAIN_FILE: 'ridge.laz', TERRAIN_SHA256: 'a'.repeat(64),
      REFERENCE_FILE: 'état & plan.tif', REFERENCE_SHA256: x.reference.source.sha256, TERRAIN_VERTICAL_REFERENCE: 'NAVD88 height (EPSG:5703)',
      CELLS_COMPARED: '4', CELLS_MISSING_IN_TERRAIN: '1', CELLS_MISSING_IN_REFERENCE: '1', CELLS_MISSING_IN_BOTH: '0', CELLS_REFUSED: '0',
    });
    expect(info.metadata[''].STATEMENT).toContain('not an accuracy figure');
    const script = 'import json,sys\nfrom osgeo import gdal\ngdal.UseExceptions()\nprint(json.dumps(gdal.Open(sys.argv[1]).ReadAsArray().tolist()))';
    const cells = JSON.parse(execFileSync(GDAL_PYTHON, ['-I', '-c', script, file], { encoding: 'utf8', env: gdalPythonEnv() }));
    expect(cells).toEqual([[-9999, 1, -1], [1, 1.5, -9999]]);
  });
});
