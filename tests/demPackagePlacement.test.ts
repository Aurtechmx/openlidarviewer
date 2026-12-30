/**
 * demPackagePlacement.test.ts — the DEM package tags its rasters with a CRS
 * only when it has placed them. With no world origin (open layers whose
 * origins disagree) the rasters sit at project-frame offsets, so the package
 * writes no .prj and no GeoKeys, and the README says the frame is local.
 */
import { describe, expect, it } from 'vitest';
import { compoundWkt, wktForEpsg } from '../src/io/epsgWkt';
import { rasterHorizontalWkt } from '../src/io/crs';
import { parseLasHeader } from '../src/io/lasHeader';
import { writeLas } from '../src/convert/writeLas';
import { buildDemPackage } from '../src/terrain/export/demPackage';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';
import { demResultAround, demResultFor, DEM_PKG_OPTS } from './helpers/demPackageFixture';
import { extractEntry } from './helpers/zipReader';

const grid = () => ({
  cols: 2, rows: 2, cellSizeM: 1, originH1: 10, originH2: 20,
  z: new Float32Array([1, 2, 3, 4]), coverage: new Uint8Array([2, 2, 2, 2]),
  confidence: new Float32Array(4).fill(90), counts: new Uint32Array(4).fill(1),
  interpDistanceCells: new Float32Array(4), meanConfidence: 90,
});

function geoKey(bytes: Uint8Array, want: number): number | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ifd = dv.getUint32(4, true);
  const n = dv.getUint16(ifd, true);
  for (let i = 0; i < n; i++) {
    const p = ifd + 2 + i * 12;
    if (dv.getUint16(p, true) !== 34735) continue;
    const count = dv.getUint32(p + 4, true);
    const off = dv.getUint32(p + 8, true);
    for (let k = 4; k + 4 <= count; k += 4) {
      if (dv.getUint16(off + k * 2, true) === want) return dv.getUint16(off + (k + 3) * 2, true);
    }
  }
  return null;
}

const text = (zip: Uint8Array, name: string) => new TextDecoder().decode(extractEntry(zip, name)!);
const WKT = 'PROJCS["NAD83 / UTM zone 10N"]';

describe('DEM package placement', () => {
  it('placed: .prj, EPSG and vertical GeoKeys, and a georeferenced README', () => {
    const zip = buildDemPackage(demResultFor(grid()), { ...DEM_PKG_OPTS, basename: 'site', wkt: WKT });
    expect(text(zip, 'site.prj')).toBe(WKT);
    expect(geoKey(extractEntry(zip, 'site-dtm.tif')!, 3072)).toBe(32610);
    expect(geoKey(extractEntry(zip, 'site-dtm.tif')!, 4096)).toBe(5703);
    expect(text(zip, 'site-README.txt')).not.toContain('not georeferenced');
  });

  it('names each grid projection and keeps the canopy height relative', () => {
    const horizontal = wktForEpsg(32610)!;
    const wkt = compoundWkt(horizontal, 5703)!;
    const zip = buildDemPackage(demResultFor(grid()), { ...DEM_PKG_OPTS, basename: 'site', wkt });
    expect(text(zip, 'site-dtm.prj')).toBe(wkt);
    expect(text(zip, 'site-dsm.prj')).toBe(wkt);
    expect(text(zip, 'site-chm.prj')).toBe(horizontal);
    expect(text(zip, 'site.prj')).toBe(wkt);
  });

  it('uses the written unit variant and only recognised EPSG definitions', () => {
    const horizontal = wktForEpsg(32610)!;
    const zip = buildDemPackage(demResultFor(grid(), 1200 / 3937), { ...DEM_PKG_OPTS, basename: 'site' });
    expect(text(zip, 'site-dtm.prj')).toBe(compoundWkt(horizontal, 6360));
    expect(text(zip, 'site-chm.prj')).toBe(horizontal);
  });

  it('writes no .prj from a code whose unit the scan contradicts, and the README says why', () => {
    // ProjectedCSType 2229 (US survey feet) with ProjLinearUnits 9001 resolves to an unknown unit.
    const header = writeLas(
      { count: 1, x: Float64Array.of(6500000), y: Float64Array.of(1900000), z: Float64Array.of(100) },
      { epsg: 2229, linearUnitCode: 9001 },
    );
    const crs = parseLasHeader(header.slice().buffer as ArrayBuffer).crs!;
    expect([crs.epsg, crs.linearUnit, crs.wkt]).toEqual([2229, 'unknown', undefined]);
    const result = () => {
      const r = demResultFor(grid());
      return { ...r, dtm: { ...r.dtm, crs: 'EPSG:2229', horizontalEpsg: 2229 } } as typeof r;
    };
    const names = ['site.prj', 'site-dtm.prj', 'site-dsm.prj', 'site-chm.prj'];
    const refused = buildDemPackage(result(), { ...DEM_PKG_OPTS, basename: 'site', wkt: null, linearUnit: crs.linearUnit });
    for (const name of names) expect(extractEntry(refused, name), name).toBeNull();
    const readme = text(refused, 'site-README.txt').replace(/\s+/g, ' ');
    expect(readme).toContain('.prj Not written. No .tif file here carries a horizontal CRS key: EPSG:2229 is defined in US survey feet, but the source does not confirm that unit');
    // The same code in its own unit, and a source WKT, are written.
    const agreed = buildDemPackage(result(), { ...DEM_PKG_OPTS, basename: 'site', linearUnit: 'us-survey-foot' });
    expect(text(agreed, 'site-chm.prj')).toBe(wktForEpsg(2229));
    expect(text(agreed, 'site-README.txt')).not.toContain('Not written. EPSG');
    const own = buildDemPackage(result(), { ...DEM_PKG_OPTS, basename: 'site', wkt: WKT, linearUnit: 'unknown' });
    expect(text(own, 'site.prj')).toBe(WKT);
  });

  it('extracts custom WKT2 horizontal coordinates without a guessed EPSG or vertical axis', () => {
    const horizontal = 'PROJCRS["Site, grid",BASEGEOGCRS["Local"],CS[Cartesian,2],LENGTHUNIT["metre",1]]';
    const wkt = `COMPOUNDCRS["Site",${horizontal},VERTCRS["Site heights",CS[vertical,1]]]`;
    expect(rasterHorizontalWkt(wkt)).toBe(horizontal);
    expect(rasterHorizontalWkt('COMPOUNDCRS["Vertical only",VERTCRS["Height"]]')).toBeNull();
    expect(rasterHorizontalWkt('GEOGCRS["3D",CS[ellipsoidal,3]]')).toBeNull();
  });

  it('unplaced: no .prj, an untagged GeoTIFF, and a README that says the frame is local', () => {
    const zip = buildDemPackage(demResultFor(grid()), { basename: 'site', wkt: WKT, generationDateIso: DEM_PKG_OPTS.generationDateIso });
    for (const name of ['site.prj', 'site-dtm.prj', 'site-dsm.prj', 'site-chm.prj']) {
      expect(extractEntry(zip, name)).toBeNull();
    }
    const tif = extractEntry(zip, 'site-dtm.tif')!;
    expect(geoKey(tif, 3072)).toBeNull();
    expect(geoKey(tif, 4096)).toBeNull();
    const readme = text(zip, 'site-README.txt');
    expect(readme).toContain('local frame, not georeferenced; elevations recentred');
    expect(readme).not.toContain('site.prj');
  });

  it('unplaced bounds are local offsets in the project frame unit, for a projected and a geographic frame', () => {
    const opts = { basename: 'site', generationDateIso: DEM_PKG_OPTS.generationDateIso };
    const projected = text(buildDemPackage(demResultFor(grid()), opts), 'site-README.txt');
    expect(projected).toContain('Bounds (local offsets in the project frame, m)');
    const geographic = text(buildDemPackage(demResultFor(grid()), { ...opts, isGeographic: true }), 'site-README.txt');
    expect(geographic).toContain('Bounds (local offsets in the project frame, degrees)');
    expect(geographic).not.toContain('lon/lat degrees');
    const placed = text(buildDemPackage(demResultFor(grid()), { ...DEM_PKG_OPTS, basename: 'site', isGeographic: true }), 'site-README.txt');
    expect(placed).toContain('Bounds (CRS units, lon/lat degrees)');
  });

  it('placed with no CRS: README names scan source coordinates', () => {
    // A scan with no CRS still has an origin, so the rasters sit at the scan's
    // own source coordinates. No CRS is written, and the README must not name one.
    const dtm = {
      ...grid(),
      crs: 'Local coordinates (no CRS)', horizontalEpsg: null, verticalDatum: null, verticalEpsg: null, verticalUnitToMetres: undefined,
      coverageMode: 'full', sourcePointCount: 100, analyzedPointCount: 100, warnings: [],
    } as unknown as DtmGrid;
    const zip = buildDemPackage(demResultAround(dtm), {
      basename: 's', worldOrigin: { x: 512.25, y: 1033.5, z: 0 }, linearUnit: 'unknown', isGeographic: false, wkt: null,
      generationDateIso: '2026-01-01T00:00:00.000Z',
    });
    const readme = text(zip, 's-README.txt');
    expect(readme).toContain('Frame          scan source coordinates; no CRS resolved; rasters carry no CRS');
    expect(readme).toContain('Bounds (scan source coordinates, units)');
    expect(readme).toContain('no CRS resolved');
    expect(readme).not.toContain('CRS units, projected');
    // Unchanged: a user-defined GeoTIFF at the scan's source coordinates, no .prj.
    const tif = extractEntry(zip, 's-dtm.tif')!;
    expect(geoKey(tif, 1024)).toBe(32767);
    expect(tiepointXY(tif)).toEqual([522.25, 1055.5]);
    expect(extractEntry(zip, 's-dtm.prj')).toBeNull();
  });
});

/** ModelTiepoint X, Y of the first IFD. */
function tiepointXY(bytes: Uint8Array): [number, number] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ifd = dv.getUint32(4, true);
  const n = dv.getUint16(ifd, true);
  for (let i = 0; i < n; i++) {
    const p = ifd + 2 + i * 12;
    if (dv.getUint16(p, true) !== 33922) continue;
    const off = dv.getUint32(p + 8, true);
    return [dv.getFloat64(off + 24, true), dv.getFloat64(off + 32, true)];
  }
  throw new Error('no ModelTiepoint');
}
