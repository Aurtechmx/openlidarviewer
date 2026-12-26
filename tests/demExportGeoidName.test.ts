/**
 * The geoid model a scan names, in the DTM and DSM of a DEM package and in the
 * DTM of the contour package: written in the .prj and the GeoTIFF, read back by
 * Open reference terrain as the scan's own reference, and refused beside a scan
 * that names another model. demPackageGdal.test.ts reads the files with GDAL.
 */
import { describe, expect, it } from 'vitest';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { compareVerticalReferences } from '../src/geo/frameCompatibility';
import { crsFromWkt } from '../src/io/crs';
import { compoundWkt, wktForEpsg } from '../src/io/epsgWkt';
import { STATIC_WKT, VERT_CS_WKT } from '../src/io/epsgWktTable';
import { importReferenceGrid, probeReferenceGrid } from '../src/io/referenceGrid';
import { readAsciiGrid } from '../src/io/asciiGridRead';
import { compareWithReference, type ReferenceOutcome } from '../src/terrain/change/referenceComparison';
import { VERTICAL_CRS_UNITS } from '../src/terrain/export/demGeoTiff';
import { verticalNameWithGeoid } from '../src/terrain/export/verticalNameWithGeoid';
import { buildContourDeliverableFromResult } from '../src/terrain/export/contourDeliverableBuild';
import { DTM_CLAIMS, validatedDecision } from './helpers/exportDecisions';
import { extractEntry } from './helpers/zipReader';
import { fileOf } from './helpers/elevationTiff';
import { geoidPackage, geoidResult, type GeoidStatement } from './helpers/geoidPackage';
import { GEOKEY, readGeoTiff } from './helpers/geoTiffReader';

const text = (b: Uint8Array): string => new TextDecoder().decode(b);
const LABEL: GeoidStatement = { verticalEpsg: 5703, verticalDatum: 'NAVD88 height - Geoid12B (metre)' };
const NONE: GeoidStatement = { verticalEpsg: 5703, verticalDatum: 'NAVD88 height' };

/** The terrain of a scan that states `scan`, set against one exported raster. */
async function against(scan: GeoidStatement, exported: ReadonlyMap<string, Uint8Array>, ext: 'tif' | 'asc', unit = 1): Promise<ReferenceOutcome> {
  const names = ext === 'tif' ? ['terrain-dtm.tif'] : ['terrain-dtm.asc', 'terrain-dtm.prj'];
  const probe = await probeReferenceGrid(names.map((n) => fileOf(n, exported.get(n)!)));
  const grid = await importReferenceGrid(probe, { surface: 'dtm', readAscii: readAsciiGrid });
  const crs = { ...crsFromWkt(wktForEpsg(32610)!), verticalUnitToMetres: unit, ...scan };
  return compareWithReference({
    z: new Float32Array(4).fill(5), support: new Uint8Array(4).fill(2), originZ: 0, originX: 600000, originY: 4000000, cellSize: 1, cols: 2, rows: 2,
    context: spatialContextFrom(crs), coordinateEpoch: null, surface: 'dtm',
  }, grid);
}

describe('a scan that names a geoid model', () => {
  const stated: ReadonlyArray<readonly [string, GeoidStatement, number]> = [
    ['in the vertical datum name', LABEL, 1],
    ['beside the vertical datum name', { verticalEpsg: 5703, verticalDatum: 'NAVD88', verticalGeoid: 'Geoid12B' }, 1],
    ['in US survey feet', { verticalEpsg: 6360, verticalDatum: 'NAVD88 height - Geoid12B (ftUS)' }, 1200 / 3937],
  ];
  for (const [name, scan, unit] of stated) {
    for (const ext of ['tif', 'asc'] as const) {
      it(`${name}: its own exported .${ext} is compared`, async () => {
        const outcome = await against(scan, geoidPackage(scan, unit), ext, unit);
        expect(outcome).toMatchObject({ state: 'ready', value: { compared: 4, all: { largestAbsolute: 0 } } });
      });
    }
  }

  it('is refused beside a file that names another model or none, and so is the reverse', async () => {
    const files = geoidPackage(LABEL);
    for (const ext of ['tif', 'asc'] as const) {
      const other = await against({ verticalEpsg: 5703, verticalDatum: 'NAVD88 height - Geoid18 (metre)' }, files, ext);
      expect(other).toMatchObject({ state: 'refused', issues: [{ code: 'vertical.mismatch', detail: expect.stringContaining('Geoid12B') }] });
      expect(await against(NONE, files, ext)).toMatchObject({ state: 'refused', issues: [{ code: 'vertical.unverified' }] });
      expect(await against(LABEL, geoidPackage(NONE), ext)).toMatchObject({ state: 'refused', issues: [{ code: 'vertical.unverified' }] });
    }
  });

  it('is named in the DTM and DSM, with the EPSG codes and unit of the export without it', () => {
    const [files, plain] = [geoidPackage(LABEL), geoidPackage(NONE)];
    for (const product of ['dtm', 'dsm']) {
      const prj = text(files.get(`terrain-${product}.prj`)!);
      expect(prj).toBe(compoundWkt(wktForEpsg(32610)!, 5703)!.replaceAll('NAVD88 height', 'NAVD88 height - Geoid12B'));
      const [a, b] = [files, plain].map((f) => readGeoTiff(f.get(`terrain-${product}.tif`)!));
      expect([...a!.geoKeys].filter(([key]) => key !== 4097)).toEqual([...b!.geoKeys]);
      expect([a!.geoKeys.get(GEOKEY.VerticalCSType), a!.geoKeys.get(GEOKEY.VerticalUnits)]).toEqual([5703, 9001]);
      expect([...a!.samples]).toEqual([...b!.samples]);
    }
    for (const name of ['terrain-chm.tif', 'terrain-chm.prj', 'terrain-dtm.asc']) expect(files.get(name)).toEqual(plain.get(name));
  });
});

it('the DTM of the contour package names the model as the DEM package does', () => {
  const zip = (scan: GeoidStatement): Uint8Array => buildContourDeliverableFromResult(geoidResult(scan), {
    decision: validatedDecision(DTM_CLAIMS), basename: 'site', worldOrigin: { x: 600000, y: 4000000 }, isGeographic: false, verticalGeoid: scan.verticalGeoid ?? null,
    softwareVersion: '0.7.3', metricVersion: 'v0.4.1', generatedAt: new Date('2026-01-01T00:00:00.000Z'), exportPermit: null,
  });
  const citation = (scan: GeoidStatement): unknown => readGeoTiff(extractEntry(zip(scan), 'site_DTM.tif')!).geoKeys.get(4097);
  expect(citation({ verticalEpsg: 5703, verticalDatum: 'NAVD88', verticalGeoid: 'Geoid12B' })).toBe(readGeoTiff(geoidPackage(LABEL).get('terrain-dtm.tif')!).geoKeys.get(4097));
  expect(citation(LABEL)).toMatch(/^NAVD88 height - Geoid12B/);
  expect(citation(NONE)).toBeUndefined();
});

describe('a file written as if the scan named no model', () => {
  it('for a model the EPSG name states, a qualified datum, two models and a name of no known series', () => {
    expect(verticalNameWithGeoid({ verticalEpsg: 6647, verticalDatum: 'CGVD2013(CGG2013) height' }, 6647)).toBeNull();
    expect(verticalNameWithGeoid({ verticalEpsg: 5703, verticalDatum: 'NAVD88 local adjustment - Geoid12B' }, 5703)).toBeNull();
    expect(verticalNameWithGeoid({ verticalEpsg: 5703, verticalDatum: 'NAVD88 Geoid12B', verticalGeoid: 'Geoid18' }, 5703)).toBeNull();
    expect(verticalNameWithGeoid({ verticalEpsg: 5703, verticalDatum: 'NAVD88', verticalGeoid: 'County "A" model' }, 5703)).toBeNull();
    expect(verticalNameWithGeoid({ verticalEpsg: 5773, verticalDatum: 'NAVD88 height - Geoid12B' }, 5703)).toBeNull();
    expect(verticalNameWithGeoid({ verticalEpsg: 5703, verticalDatum: 'NAVD88 (2004.65)', verticalGeoid: 'Geoid03' }, 5703)).toBeNull();
    for (const [epsg, name] of [[3855, 'EGM2008 height'], [5714, 'MSL height - EGM2008']] as const) expect(verticalNameWithGeoid({ verticalEpsg: epsg, verticalDatum: name }, epsg)).toBeNull();
    expect(verticalNameWithGeoid(NONE, 5703)).toBeNull();
  });
});

it('every vertical code written keeps its code and unit with a geoid model in the name', () => {
  for (const [code, { name }] of Object.entries(VERTICAL_CRS_UNITS)) {
    const epsg = Number(code);
    const source = { verticalEpsg: epsg, verticalDatum: name, verticalGeoid: 'Geoid12B' };
    const named = verticalNameWithGeoid(source, epsg);
    expect(named).toBe(`${name} - Geoid12B`);
    expect(VERT_CS_WKT[epsg]).toContain(`VERT_CS["${name}"`);
    const [a, b] = [compoundWkt(STATIC_WKT[4326]!, epsg, named)!, compoundWkt(STATIC_WKT[4326]!, epsg)!].map(crsFromWkt);
    expect([a!.verticalEpsg, a!.verticalUnitToMetres, a!.verticalAxisDown, a!.verticalReferenceConflict]).toEqual([epsg, b!.verticalUnitToMetres, b!.verticalAxisDown, undefined]);
    expect(compareVerticalReferences(source, a!)).toBe('same');
  }
});
