/**
 * The EPSG code on a WKT vertical CRS names the reference when it is a
 * vertical CRS code. A loose name match read ten valid CRSs as another one
 * ("Baltic 1957 height", 8357, as Baltic 1977, 5705), and the wrong code went
 * into LAS exports. A datum code in that place (5103 for NAVD88) is not a CRS,
 * so there the name still decides.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { CrsService } from '../src/geo/CrsService';
import { EPSG_DEPTH_CODES, EPSG_VERTICAL_NAMES } from '../src/geo/epsgVerticalNameTable';
import { verticalCodeOfName, verticalDatumFamily } from '../src/geo/height';
import { DEPTH_AXIS_REFUSAL, elevationWorkflowRefusal, spatialContextFrom } from '../src/geo/SpatialContext';
import { crsFromGeoTiff, crsFromWkt, parseCrsFromVlrs, type CrsInfo } from '../src/io/crs';
import { wktForEpsg } from '../src/io/epsgWkt';
import { parseLasHeader } from '../src/io/lasHeader';
import { parseResolvedCrs } from '../src/io/sessionCrs';
import { PointCloud } from '../src/model/PointCloud';
import { geoKeyPayload, memoryPort } from './helpers/crsTestKit';

const FT_US = 0.304800609601219;

/** Vertical CRSs whose names contain another datum's name, per the EPSG dataset. */
const NAMED_LIKE_ANOTHER: readonly (readonly [number, string, number])[] = [
  [5740, 'ODN Orkney height', 1],
  [7707, 'ODN (Offshore) height', 1],
  [5786, 'Baltic 1982 height', 1],
  [8357, 'Baltic 1957 height', 1],
  [9650, 'Baltic 1986 height', 1],
  [9245, 'CGVD2013a(2010) height', 1],
  [20034, 'CGVD2013a(2002) height', 1],
  [20035, 'CGVD2013a(1997) height', 1],
  [10918, 'COH88 2025 (NAVD88) height', 1],
  [10919, 'COH88 2025 (NAVD88) height (ftUS)', FT_US],
];

const unitName = (toMetres: number): string => (toMetres === 1 ? 'metre' : 'US survey foot');

/** A WKT1 compound on UTM 14N with this vertical name, code and unit. */
const wkt1 = (name: string, code: number, toMetres = 1): string =>
  `COMPD_CS["c",${wktForEpsg(32614)!},VERT_CS["${name}",VERT_DATUM["d",2005],UNIT["${unitName(toMetres)}",${toMetres}],AXIS["Up",UP],AUTHORITY["EPSG","${code}"]]]`;

const wkt2 = (name: string, code: number, toMetres = 1, extra = ''): string =>
  `COMPOUNDCRS["c",PROJCRS["WGS 84 / UTM zone 14N",BASEGEOGCRS["WGS 84",DATUM["World Geodetic System 1984",ELLIPSOID["WGS 84",6378137,298.257223563,LENGTHUNIT["metre",1]]]],CONVERSION["UTM zone 14N",METHOD["Transverse Mercator"]],CS[Cartesian,2],AXIS["(E)",east],AXIS["(N)",north],LENGTHUNIT["metre",1],ID["EPSG",32614]],VERTCRS["${name}",VDATUM["d"],CS[vertical,1],AXIS["height (H)",up],LENGTHUNIT["${unitName(toMetres)}",${toMetres}]${extra},ID["EPSG",${code}]]]`;

/** GeoKeys for UTM 14N with a vertical code and an optional vertical citation. */
function fromKeys(code: number, citation?: string): CrsInfo {
  const bytes = geoKeyPayload([[1024, 1], [3072, 32614], [3076, 9001], [4096, code]]);
  if (citation === undefined) return crsFromGeoTiff(bytes, null, null);
  const dir = new Uint16Array(bytes.slice().buffer);
  const u16 = new Uint16Array([...dir, 4097, 34737, citation.length + 1, 0]);
  u16[3] += 1;
  return crsFromGeoTiff(new Uint8Array(u16.buffer), new TextEncoder().encode(`${citation}|`), null);
}

describe('the vertical code of a WKT CRS', () => {
  it.each(NAMED_LIKE_ANOTHER)('EPSG:%i "%s" resolves to its own code', (code, name, toMetres) => {
    for (const wkt of [wkt1(name, code, toMetres), wkt2(name, code, toMetres)]) {
      const crs = crsFromWkt(wkt);
      expect(crs.verticalEpsg).toBe(code);
      expect(crs.verticalDatum).toBe(name);
      expect(crs.verticalReferenceConflict).toBeUndefined();
    }
  });

  it.each([
    ['NAVD88 via Geoid09', 5103, 5703],
    ['NAVD88 (Geoid 12B)', 5103, 5703],
    ['EGM96 geoid', 5171, 5773],
    ['EGM2008 geoid', 1027, 3855],
  ] as const)('a datum code is not a CRS code: "%s" with %i is %i', (name, datumCode, crsCode) => {
    const crs = crsFromWkt(wkt1(name, datumCode));
    expect(crs.verticalEpsg).toBe(crsCode);
    expect(crs.verticalReferenceConflict).toBeUndefined();
  });

  it('falls back to a code the EPSG table does not hold when the name is unknown', () => {
    expect(crsFromWkt(wkt1('Harbour datum', 5103)).verticalEpsg).toBe(5103);
  });
});

describe('a vertical name and code that state different references', () => {
  const both = crsFromWkt(wkt1('EGM96 height', 3855));

  it('reports the code and records the conflict', () => {
    expect(both.verticalEpsg).toBe(3855);
    expect(both.verticalReferenceConflict).toBe('the vertical CRS is named "EGM96 height" but its code is EPSG:3855');
  });

  it.each([
    ['NAVD88 height', 5703, 1],
    ['NAVD88 height (ftUS)', 6360, FT_US],
    ['NAVD88 height (ftUS)', 5703, FT_US],
    ['NAVD88 height - Geoid12B (m)', 5703, 1],
    ['ODN height', 5701, 1],
    ['CGVD2013(CGG2013) height', 6647, 1],
  ] as const)('is not found in "%s" with %i', (name, code, toMetres) => {
    expect(crsFromWkt(wkt1(name, code, toMetres)).verticalReferenceConflict).toBeUndefined();
  });

  it('stays with the scan through a horizontal override and a saved session', () => {
    expect(both.verticalReferenceConflict).toBeDefined();
    for (const epsg of [32614, 32613]) {
      const svc = new CrsService(memoryPort());
      svc.resolveForScan({ name: 'a.las', detected: both, source: 'las-vlr' });
      svc.setOverride({ override: { epsg, kind: 'projected' }, detected: both, source: 'user-override' });
      expect(svc.context().verticalReferenceConflict).toBe(both.verticalReferenceConflict);
      const restored = parseResolvedCrs(JSON.parse(JSON.stringify(svc.current())));
      expect(restored?.verticalReferenceConflict).toBe(both.verticalReferenceConflict);
    }
  });
});

describe('a code the file does not state', () => {
  const loose = crsFromWkt(`COMPD_CS["c",${wktForEpsg(32614)!},VERT_CS["NAVD88 surface model",VERT_DATUM["d",2005],UNIT["metre",1]]]`);

  it('is marked as read from the name', () => {
    expect([loose.verticalEpsg, loose.verticalEpsgFromName]).toEqual([5703, true]);
    expect(crsFromWkt(wkt1('NAVD88 surface model', 5703)).verticalEpsgFromName).toBeUndefined();
    expect(crsFromWkt(wkt1('NAVD88 via Geoid09', 5103)).verticalEpsgFromName).toBeUndefined();
    expect(fromKeys(5703).verticalEpsgFromName).toBeUndefined();
  });

  it('stays marked through a horizontal override and a saved session', () => {
    const svc = new CrsService(memoryPort());
    svc.resolveForScan({ name: 'a.las', detected: loose, source: 'las-vlr' });
    expect(svc.context().verticalEpsgFromName).toBe(true);
    svc.setOverride({ override: { epsg: 32614, kind: 'projected' }, detected: loose, source: 'user-override' });
    expect(svc.context().verticalEpsgFromName).toBe(true);
    expect(parseResolvedCrs(JSON.parse(JSON.stringify(svc.current())))?.verticalEpsgFromName).toBe(true);
  });
});

describe('a depth axis', () => {
  it('stays with a CRS restored from a session', () => {
    for (const [name, code] of [['NAVD88 depth', 5703], ['Caspian depth', 5706]] as const) {
      const detected = crsFromWkt(wkt1(name, code).replace('AXIS["Up",UP],', ''));
      const svc = new CrsService(memoryPort());
      svc.resolveForScan({ name: 'a.las', detected, source: 'las-vlr' });
      const restored = parseResolvedCrs(JSON.parse(JSON.stringify(svc.current())))!;
      expect(restored.verticalAxisDown).toBe(true);
      expect(elevationWorkflowRefusal(spatialContextFrom(restored))).toBe(DEPTH_AXIS_REFUSAL);
    }
    expect(parseResolvedCrs(JSON.parse(JSON.stringify(new CrsService(memoryPort()).resolveForScan({ name: 'a.las', detected: fromKeys(5703), source: 'las-vlr' }))))?.verticalAxisDown).toBeUndefined();
  });
});

describe('the EPSG names of the vertical codes', () => {
  it('hold every vertical code, and name two height datums only by the Esri names that begin both', () => {
    const entries = EPSG_VERTICAL_NAMES.split(/\s/).map((e) => e.split(':')).map(([code, keys]) => [Number(code), keys.split(',')] as const);
    expect(entries).toHaveLength(299);
    const heights = new Map<string, Set<number>>();
    for (const [code, names] of entries.filter(([c]) => !EPSG_DEPTH_CODES.includes(c))) {
      for (const name of names) heights.set(name, (heights.get(name) ?? new Set()).add(verticalDatumFamily(code)));
    }
    expect([...heights].filter(([, families]) => families.size > 1).map(([name]) => name).sort()).toEqual(['baltic', 'cgvd2013', 'dunedin', 'ign1988', 'ngnc']);
  });

  it.each([
    ['NAP height', 5709], ['Normaal_Amsterdams_Peil', 5709], ['NAVD_1988', 5703], ['North American Vertical Datum of 1988', 5703],
    ['NN2000:2018 height', 5941], ['Baltic 1957 height', 8357], ['COH88_2025_(NAVD88)_height - Geoid18', 10918],
    ['CGVD2013(CGG2013a) height', 9245], ['MLLW depth', 5866], ['MLLW', undefined], ['Baltic', undefined], ['height', undefined],
    ['NAP height local', undefined], ['Geoid18', undefined],
  ])('read "%s" as %s', (name, code) => {
    expect(verticalCodeOfName(name)).toBe(code);
  });

  it('mark a code read from the name of the WKT', () => {
    const crs = crsFromWkt(`COMPD_CS["c",${wktForEpsg(32614)!},VERT_CS["Baltic 1957 height",VERT_DATUM["d",2005],UNIT["metre",1]]]`);
    expect([crs.verticalEpsg, crs.verticalEpsgFromName]).toEqual([8357, true]);
  });
});

describe('the geoid model a source names', () => {
  it('is read from the GeoTIFF vertical citation beside the code', () => {
    const crs = fromKeys(5703, 'NAVD88 - Geoid09 (Meters)');
    expect(crs.verticalEpsg).toBe(5703);
    expect(crs.verticalDatum).toBe('NAVD88');
    expect(crs.verticalGeoid).toBe('Geoid09');
    expect(fromKeys(5703).verticalGeoid).toBeUndefined();
    expect(fromKeys(5703, 'NAVD88').verticalGeoid).toBeUndefined();
  });

  it('is read from the WKT name, and from a single WKT2 GEOIDMODEL', () => {
    expect(crsFromWkt(wkt1('NAVD88 height - Geoid12B (m)', 5703)).verticalGeoid).toBe('Geoid12B');
    expect(crsFromWkt(wkt1('NAVD88 height - Geoid12B (ftUS)', 5703, FT_US)).verticalGeoid).toBe('Geoid12B');
    expect(crsFromWkt(wkt1('EGM96 geoid', 5171)).verticalGeoid).toBeUndefined();
    expect(crsFromWkt(wkt2('NAVD88 height', 5703, 1, ',GEOIDMODEL["GEOID18"]')).verticalGeoid).toBe('Geoid18');
    expect(crsFromWkt(wkt2('NAVD88 height', 5703, 1, ',GEOIDMODEL["GEOID12B"],GEOIDMODEL["GEOID18"]')).verticalGeoid).toBeUndefined();
  });

  it.each([
    ['AHD height (AUSGeoid09)', 5711, 'AUSGeoid09'],
    ['AHD height - AUSGeoid2020 (m)', 5711, 'AUSGeoid2020'],
    ['NZVD2016 height (NZGeoid2016)', 7839, 'NZGeoid2016'],
    ['ODN height (OSTN15_OSGM15)', 5701, 'OSGM15'],
    ['NGF-IGN69 height (RAF18b)', 5720, 'RAF18b'],
    ['CGVD2013(CGG2013) height', 6647, 'CGG2013'],
    ['CGVD28 height (HT2_1997)', 5713, 'HT2_1997'],
    ['NAVD88 height (USGEOID12B)', 5703, 'Geoid12B'],
  ] as const)('keeps the prefix of a national model: "%s"', (name, code, model) => {
    expect(crsFromWkt(wkt1(name, code)).verticalGeoid).toBe(model);
  });

  it.each([
    ['NAVD88 height', 5703], ['Height above geoid', 5714], ['NGF-IGN69 height', 5720], ['GGE 12', 5703], ['RH2000 height', 5613],
  ] as const)('is not found in "%s"', (name, code) => {
    expect(crsFromWkt(wkt1(name, code)).verticalGeoid).toBeUndefined();
  });

  it('is not taken from the only model PROJ lists for a CRS', () => {
    expect(crsFromWkt(wkt2('ODN height', 5701, 1, ',GEOIDMODEL["OSGM15"]')).verticalGeoid).toBeUndefined();
    expect(crsFromWkt(wkt2('COH88 2025 (NAVD88) height', 10918, 1, ',GEOIDMODEL["GEOID18"]')).verticalGeoid).toBeUndefined();
    expect(crsFromWkt(wkt2('NAP height', 5709, 1, ',GEOIDMODEL["harbour model"]')).verticalGeoid).toBe('harbour model');
  });

  it.each([
    ['a horizontal WKT', wktForEpsg(32614)!, 'Geoid09'],
    ['a WKT with the same vertical code', wkt1('NAVD88 height', 5703), 'Geoid09'],
    ['a WKT that names its own model', wkt1('NAVD88 height - Geoid18 (m)', 5703), 'Geoid18'],
    ['a WKT on another datum', wkt1('EGM96 height', 5773), undefined],
  ])('is kept from the GeoKeys beside %s', (_label, wkt, model) => {
    const horizontal = new TextEncoder().encode(`${wkt}\0`);
    const citation = new TextEncoder().encode('NAVD88 - Geoid09 (Meters)|');
    const dir = new Uint16Array(geoKeyPayload([[1024, 1], [3072, 32614], [4096, 5703]]).slice().buffer);
    const keys = new Uint16Array([...dir, 4097, 34737, citation.length, 0]);
    keys[3] += 1;
    const vlrs: [number, Uint8Array][] = [[2112, horizontal], [34735, new Uint8Array(keys.buffer)], [34737, citation]];
    const out = new Uint8Array(vlrs.reduce((n, [, p]) => n + 54 + p.length, 0));
    const v = new DataView(out.buffer);
    let at = 0;
    for (const [id, payload] of vlrs) {
      out.set(new TextEncoder().encode('LASF_Projection'), at + 2);
      v.setUint16(at + 18, id, true);
      v.setUint16(at + 20, payload.length, true);
      out.set(payload, at + 54);
      at += 54 + payload.length;
    }
    const crs = parseCrsFromVlrs(out.buffer, 0, vlrs.length)!;
    expect(crs.verticalEpsg).toBe(model === undefined ? 5773 : 5703);
    expect(crs.verticalGeoid).toBe(model);
  });
});

describe('LAS exports state the vertical code of the source', () => {
  /** VerticalCSTypeGeoKey (4096) of a LAS file, or undefined. */
  function verticalKey(bytes: Uint8Array): number | undefined {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let p = v.getUint16(94, true);
    for (let i = 0; i < v.getUint32(100, true); i++) {
      if (v.getUint16(p + 18, true) === 34735) {
        for (let k = 0; k < v.getUint16(p + 60, true); k++) {
          if (v.getUint16(p + 62 + k * 8, true) === 4096) return v.getUint16(p + 68 + k * 8, true);
        }
      }
      p += 54 + v.getUint16(p + 20, true);
    }
    return undefined;
  }

  it.each(NAMED_LIKE_ANOTHER)('EPSG:%i "%s" in LAS 1.2 and LAS 1.4', (code, name, toMetres) => {
    const detected = crsFromWkt(wkt1(name, code, toMetres));
    const resolved = new CrsService(memoryPort()).resolveForScan({ name: 's.las', detected, source: 'las-vlr' })!;
    const cloud = new PointCloud({
      positions: Float32Array.from([0, 0, 0, 10, 20, 10]), origin: [500000, 4000000, 100],
      sourceFormat: 'las', name: 's.las', metadata: { crs: detected },
    });
    for (const format of ['las', 'las14'] as const) {
      const { file } = convertCloud(cloud, { format, crsMode: 'keep', resolvedSourceCrs: resolved });
      expect(verticalKey(file!.bytes), format).toBe(code);
      expect(parseLasHeader(file!.bytes.slice().buffer as ArrayBuffer).crs?.verticalEpsg, format).toBe(code);
    }
  });
});
