/**
 * epsgWkt.test.ts — WKT synthesised from EPSG codes we can derive exactly.
 *
 * A LAS 1.4 file using point formats 6-10 must describe its CRS as OGC WKT
 * with global-encoding bit 4 set. The writer honours that whenever a WKT is
 * handed to it, but the only WKT ever supplied came from the source file, so
 * a scan georeferenced by a GeoTIFF GeoKey VLR — the common case for LAS 1.2
 * and for anything PDAL wrote — produced a 1.4 file carrying GeoKeys and a
 * clear bit 4. Correct codes, non-conformant encoding.
 *
 * Deriving the WKT is not the "parameterless WKT" the writer refuses to
 * fabricate: a WGS 84 UTM zone is fully determined by its zone number, so the
 * parameters are a computation, not a guess. Anything we cannot derive still
 * falls back to GeoKeys.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { wktForEpsg } from '../src/io/epsgWkt';

describe('wktForEpsg', () => {
  it('derives WGS 84 / UTM zone 29N with the right central meridian', () => {
    const wkt = wktForEpsg(32629);
    expect(wkt).not.toBeNull();
    expect(wkt).toContain('PROJCS["WGS 84 / UTM zone 29N"');
    // Zone n has central meridian 6n - 183. Zone 29 -> -9.
    expect(wkt).toContain('PARAMETER["central_meridian",-9]');
    expect(wkt).toContain('PARAMETER["scale_factor",0.9996]');
    expect(wkt).toContain('PARAMETER["false_easting",500000]');
    expect(wkt).toContain('PARAMETER["false_northing",0]');
    expect(wkt).toContain('AUTHORITY["EPSG","32629"]');
    expect(wkt).toContain('UNIT["metre",1');
  });

  it('gives southern-hemisphere zones the 10 000 km false northing', () => {
    const wkt = wktForEpsg(32729)!;
    expect(wkt).toContain('PROJCS["WGS 84 / UTM zone 29S"');
    expect(wkt).toContain('PARAMETER["false_northing",10000000]');
    expect(wkt).toContain('AUTHORITY["EPSG","32729"]');
  });

  it('spans the zone range at both ends', () => {
    expect(wktForEpsg(32601)).toContain('central_meridian",-177]');
    expect(wktForEpsg(32660)).toContain('central_meridian",177]');
  });

  it('derives geographic WGS 84', () => {
    const wkt = wktForEpsg(4326)!;
    expect(wkt).toContain('GEOGCS["WGS 84"');
    expect(wkt).toContain('AUTHORITY["EPSG","4326"]');
    expect(wkt).not.toContain('PROJCS');
  });

  it('has a WKT for every CRS the built-in registry names, so LAS 1.4 can be written for each', () => {
    // EPSG:3794 (Slovene National Grid) was in the registry but not in the WKT
    // table, so a GURS tile could only be written as LAS 1.2.
    const src = readFileSync('src/convert/epsg.ts', 'utf8');
    const block = src.slice(src.indexOf('const STATIC_DEFS'), src.indexOf('};', src.indexOf('const STATIC_DEFS')));
    const codes = [...block.matchAll(/^\s+(\d{4,5}):/gm)].map((m) => Number(m[1]));
    expect(codes).toContain(3794);
    for (const code of codes) expect(wktForEpsg(code), `EPSG:${code}`).not.toBeNull();
    expect(wktForEpsg(3794)).toMatch(/^PROJCS\["Slovenia 1996 \/ Slovene National Grid"/);
  });

  it('covers every zone of the common UTM families', () => {
    for (const [first, last] of [[32601, 32660], [32701, 32760], [26901, 26923], [6330, 6348], [26701, 26722], [25828, 25838], [28348, 28358], [7846, 7859]]) {
      for (let code = first; code <= last; code++) expect(wktForEpsg(code), `EPSG:${code}`).not.toBeNull();
    }
  });

  it('refuses codes it cannot derive rather than inventing them', () => {
    // 32600 and 32700 name the whole UTM grid system and 6201 has no WKT1 form;
    // 9990 has no stored definition; 5703 is vertical-only.
    for (const code of [32600, 32700, 6201, 9990, 5703, 0, -1, 1.5, NaN]) {
      expect(wktForEpsg(code)).toBeNull();
    }
  });

  it('emits ASCII only, since the VLR payload is written as 7-bit', () => {
    for (const code of [32629, 32729, 4326]) {
      // eslint-disable-next-line no-control-regex
      expect(wktForEpsg(code)!).toMatch(/^[\x20-\x7e]+$/);
    }
  });
});
