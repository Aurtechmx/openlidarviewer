/**
 * epsgProjectedWkt.test.ts: the packed table of projected CRS definitions.
 *
 * The table must rebuild exactly the string projinfo writes for every code it
 * holds. The generator records a SHA-256 over projinfo's own output, and the
 * first test hashes the rebuilt strings for every code against it, so the
 * whole table is checked with or without PROJ installed. Where the PROJ release
 * that wrote the table is on PATH, one code of every projection layout is
 * compared directly as well.
 */

import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readProjectedWkt } from '../src/io/epsgProjectedWkt';
import { NO_WKT1_EPSG, PROJECTED_WKT_PROJ, PROJECTED_WKT_SHA256, STATE_PLANE_COUNT, WKT1_CHANGED_EPSG } from '../src/io/epsgProjectedWktTable';
import { compoundWkt, isUsableWkt, projectedWktCodes, wktForEpsg } from '../src/io/epsgWkt';
import { epsgCrsKind } from '../src/convert/epsg';
import { crsFromWkt, metresPerLinearUnit } from '../src/io/crs';

const CODES = projectedWktCodes();
/** The release line of projinfo's usage text; other releases carry another EPSG dataset, so names can differ. */
const PROJ_RELEASE = /Rel\. ([\d.]+),/.exec(spawnSync('projinfo', [], { encoding: 'utf8' }).stderr ?? '')?.[1] ?? 'none';
const projinfo = (id: string): string =>
  execFileSync('projinfo', [id, '-o', 'WKT1_GDAL', '--single-line', '-q'], { encoding: 'utf8' }).trim();

describe('the projected WKT table', () => {
  it('rebuilds the string projinfo wrote for every code', () => {
    const h = createHash('sha256');
    for (const c of CODES) h.update(`${c}\t${wktForEpsg(c)}\n`);
    expect(CODES.length).toBeGreaterThan(5000);
    expect(h.digest('hex')).toBe(PROJECTED_WKT_SHA256);
  });

  it('holds only projected codes in metres, feet or US survey feet, and each WKT states that unit and code', () => {
    let before = 0;
    for (const code of CODES) {
      expect(code).toBeGreaterThan(before);
      before = code;
      const info = epsgCrsKind(code);
      expect(info.kind, `EPSG:${code}`).toBe('projected');
      const wkt = wktForEpsg(code)!;
      expect(isUsableWkt(wkt), `EPSG:${code}`).toBe(true);
      const crs = crsFromWkt(wkt);
      expect([crs.epsg, crs.linearUnit], `EPSG:${code}`).toEqual([code, info.unit]);
      expect(Math.abs(crs.linearUnitToMetres - metresPerLinearUnit(info.unit as 'metre')), `EPSG:${code}`).toBeLessThan(1e-12);
    }
  });

  it('covers every State Plane zone of the four NAD83 realisations', () => {
    // The generator stops unless every SPCS83 code on these four is held.
    expect(STATE_PLANE_COUNT).toBeGreaterThan(800);
    // The NAD83 metre block, and one zone on each realisation. EPSG has no
    // code 26947, and 26979 is deprecated in favour of 2205.
    for (let code = 26929; code <= 26998; code++) {
      if (code === 26947 || code === 26979) expect(wktForEpsg(code)).toBeNull();
      else expect(wktForEpsg(code), `EPSG:${code}`).not.toBeNull();
    }
    expect(wktForEpsg(2205)).not.toBeNull();
    for (const code of [2229, 2874, 3498, 6424]) {
      expect(wktForEpsg(code), `EPSG:${code}`).toMatch(/^PROJCS\["NAD83[^"]* \/ California zone 5 \(ftUS\)"/);
      expect(wktForEpsg(code)).toContain('UNIT["US survey foot",0.304800609601219,AUTHORITY["EPSG","9003"]]');
    }
    // Metres, US survey feet and international feet, as EPSG defines each.
    expect(wktForEpsg(26945)).toContain('UNIT["metre",1,');
    expect(wktForEpsg(2222)).toContain('UNIT["foot",0.3048,AUTHORITY["EPSG","9002"]]');
    expect(wktForEpsg(6494)).not.toBeNull();
  });

  it.each([
    [28992, 'Amersfoort / RD New'], [3006, 'SWEREF99 TM'], [2180, 'ETRF2000-PL / CS92'], [25832, 'ETRS89 / UTM zone 32N'],
    [31370, 'BD72 / Belgian Lambert 72'], [5972, null], [3067, 'EUREF-FIN / TM35FIN(E,N)'], [2157, 'IRENET95 / Irish Transverse Mercator'],
    [2950, 'NAD83(CSRS) / MTM zone 8'], [3979, 'NAD83(CSRS) / Canada Atlas Lambert'], [7855, 'GDA2020 / MGA zone 55'],
    [2193, 'NZGD2000 / New Zealand Transverse Mercator 2000'], [6677, 'JGD2011 / Japan Plane Rectangular CS IX'],
    [31983, 'SIRGAS 2000 / UTM zone 23S'], [9377, 'MAGNA-SIRGAS 2018 / Origen-Nacional'], [4547, 'CGCS2000 / 3-degree Gauss-Kruger CM 114E'],
    [5186, 'KGD2002 / Central Belt 2010'], [2326, 'Hong Kong 1980 Grid System'], [6369, 'Mexico ITRF2008 / UTM zone 14N'],
  ])('EPSG:%i is %s', (code, name) => {
    const wkt = wktForEpsg(code);
    if (name == null) expect(wkt).toBeNull(); // a compound code, not a projected CRS
    else expect(wkt?.startsWith(`PROJCS["${name}",`), wkt ?? 'null').toBe(true);
  });

  it('holds no code PROJ cannot write as WKT1 or reads back changed', () => {
    expect(NO_WKT1_EPSG).toContain(6247); // MAGNA-SIRGAS / Bogota urban grid
    // S-JTSK / Krovak and the Gusterberg and St. Stephen grids count south and west, which their WKT1 does not say.
    for (const c of [5513, 8044, 8045]) expect(WKT1_CHANGED_EPSG).toContain(c);
    // Polar grids whose WKT1 PROJ labels with other axis directions, for the same easting and northing.
    for (const c of [3408, 3409, 27702]) expect(wktForEpsg(c), `EPSG:${c}`).not.toBeNull();
    for (const c of [...NO_WKT1_EPSG, ...WKT1_CHANGED_EPSG]) expect(wktForEpsg(c), `EPSG:${c}`).toBeNull();
  });

  it('refuses deprecated codes and codes in other units', () => {
    // 2600 LKS94 (deprecated), 32662 Plate Carree (deprecated), 2066 Tobago Grid (Clarke links), 3140 Viti Levu (links).
    for (const c of [2600, 32662, 2066, 3140]) expect(wktForEpsg(c), `EPSG:${c}`).toBeNull();
  });
});

describe('readProjectedWkt', () => {
  it('fills repeated names, shapes and values, and steps through runs', () => {
    const t = readProjectedWkt({
      spheroids: 'SPHEROID["S",1,2,AUTHORITY["EPSG","1"]]',
      frames: 'PRIMEM["G",0],UNIT["degree",0.1]',
      bases: '10|Base One||11|0|0\n20|Base Two|Two datum|21|0|0',
      shapes: 'PROJECTION["P"],PARAMETER["a",#],PARAMETER["b",#],UNIT["metre",1]',
      grids: '* / A|0|0,5\n* / B||,6\nOther * 1||1',
      runs: 'a,0,0,2;5,1,2',
    });
    expect(t.codes()).toEqual([10, 11, 16]);
    const one = 'GEOGCS["Base One",DATUM["Base_One",SPHEROID["S",1,2,AUTHORITY["EPSG","1"]],AUTHORITY["EPSG","11"]],PRIMEM["G",0],UNIT["degree",0.1],AUTHORITY["EPSG","10"]]';
    expect(t.get(10)).toBe(`PROJCS["Base One / A",${one},PROJECTION["P"],PARAMETER["a",0],PARAMETER["b",5],UNIT["metre",1],AUTHORITY["EPSG","10"]]`);
    expect(t.get(11)).toBe(`PROJCS["Base One / B",${one},PROJECTION["P"],PARAMETER["a",0],PARAMETER["b",6],UNIT["metre",1],AUTHORITY["EPSG","11"]]`);
    expect(t.get(16)).toContain('PROJCS["Other * 1",GEOGCS["Base Two",DATUM["Two datum",');
    expect(t.get(16)).toContain('PARAMETER["a",1],PARAMETER["b",6]');
    expect(t.get(12)).toBeNull();
  });
});

describe.skipIf(PROJ_RELEASE !== PROJECTED_WKT_PROJ)(`against projinfo ${PROJECTED_WKT_PROJ} (the one on PATH: ${PROJ_RELEASE})`, () => {
  it('one code of every projection layout', () => {
    const seen = new Set<string>();
    for (const code of CODES) {
      const wkt = wktForEpsg(code)!;
      const layout = wkt.slice(wkt.indexOf('PROJECTION[')).replace(/(PARAMETER\["[^"]*",)[^\]]*/g, '$1').replace(/AUTHORITY\["EPSG","\d+"\]\]$/, '');
      if (seen.has(layout)) continue;
      seen.add(layout);
      expect(wkt, `EPSG:${code}`).toBe(projinfo(`EPSG:${code}`));
    }
    expect(seen.size).toBeGreaterThan(30);
  }, 60_000);

  it.each([[2229, 6360], [2229, 5703], [2222, 8228], [28992, 5709], [6677, 6695]])('the compound of EPSG:%i and vertical EPSG:%i', (h, v) => {
    expect(compoundWkt(wktForEpsg(h)!, v)).toBe(projinfo(`EPSG:${h}+${v}`));
  });
});
