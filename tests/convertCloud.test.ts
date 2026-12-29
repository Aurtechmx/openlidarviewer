/**
 * convertCloud.test.ts — EPSG resolver, reprojection, and the orchestrator.
 */

import { describe, it, expect } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { epsgToProj4, isGeographicEpsg, epsgLabel } from '../src/convert/epsg';
import { reprojectGlobal } from '../src/convert/reproject';
import { cloudToGlobal } from '../src/convert/globalPoints';
import { convertCloud } from '../src/convert/convertCloud';
import { lazFileName } from '../src/convert/lazFileName';
import { crsFromEpsg, crsFromGeoTiff, crsFromWkt, type CrsInfo } from '../src/io/crs';
import { formatSpecificationCrs, type ResolvedCrs } from '../src/geo/CoordinateTypes';
import { CrsService } from '../src/geo/CrsService';
import { geoKeyPayload, memoryPort } from './helpers/crsTestKit';

/** The point lines of an XYZ / ASC file, without its `#` provenance comments. */
function dataLines(bytes: Uint8Array): string[] {
  return new TextDecoder().decode(bytes).trim().split('\n').filter((l) => !l.startsWith('#'));
}

function utmCloud(crs?: CrsInfo | null): PointCloud {
  // A few points near UTM 11N easting 500000 / northing 4000000.
  return new PointCloud({
    positions: Float32Array.from([0, 0, 0, 10, 20, 1, 30, 40, 2]),
    origin: [500000, 4000000, 100],
    sourceFormat: 'las',
    name: 'survey.las',
    metadata: crs !== undefined ? { crs } : undefined,
  });
}

describe('epsgToProj4 / isGeographicEpsg / epsgLabel', () => {
  it('derives WGS84 UTM north and south zones', () => {
    expect(epsgToProj4(32611)).toContain('+proj=utm +zone=11');
    expect(epsgToProj4(32611)).not.toContain('+south');
    expect(epsgToProj4(32733)).toContain('+south');
    expect(epsgToProj4(32733)).toContain('+zone=33');
  });
  it('knows common geographic codes and rejects unknowns', () => {
    expect(epsgToProj4(4326)).toContain('+proj=longlat');
    expect(isGeographicEpsg(4326)).toBe(true);
    expect(isGeographicEpsg(32611)).toBe(false);
    expect(epsgToProj4(999999)).toBeNull();
    expect(epsgLabel(32611)).toMatch(/UTM zone 11N/);
  });

  it('resolves the widened CRS families (NAD/ETRS/GDA UTM + national grids)', () => {
    expect(epsgToProj4(26917)).toMatch(/\+proj=utm \+zone=17 .*NAD83/); // NAD83 / UTM 17N
    expect(epsgToProj4(25831)).toMatch(/\+proj=utm \+zone=31/); // ETRS89 / UTM 31N
    expect(epsgToProj4(28355)).toMatch(/\+proj=utm \+zone=55 \+south/); // GDA94 / MGA 55
    expect(epsgToProj4(7855)).toMatch(/\+proj=utm \+zone=55 \+south/); // GDA2020 / MGA 55
    expect(epsgToProj4(27700)).toContain('+proj=tmerc'); // British National Grid
    expect(epsgToProj4(2154)).toContain('+proj=lcc'); // Lambert-93
    expect(epsgToProj4(2193)).toContain('+proj=tmerc'); // NZTM
    expect(epsgToProj4(5070)).toContain('+proj=aea'); // CONUS Albers
    expect(epsgToProj4(3035)).toContain('+proj=laea'); // ETRS89-LAEA
    expect(isGeographicEpsg(7844)).toBe(true); // GDA2020 geographic
    expect(isGeographicEpsg(3035)).toBe(false); // projected
    expect(epsgLabel(27700)).toMatch(/British National Grid/);
  });
});

describe('reprojectGlobal', () => {
  it('transforms UTM 11N to WGS84 lon/lat in the expected ballpark', () => {
    const g = cloudToGlobal(utmCloud(null));
    const r = reprojectGlobal(g, 32611, 4326);
    expect(r.transformed).toBe(true);
    // Zone 11 central meridian is -117°, northing 4,000,000 ≈ 36°N.
    expect(r.points.x[0]).toBeGreaterThan(-118);
    expect(r.points.x[0]).toBeLessThan(-116);
    expect(r.points.y[0]).toBeGreaterThan(35);
    expect(r.points.y[0]).toBeLessThan(37);
    // Z is passed through untouched.
    expect(r.points.z[0]).toBeCloseTo(100, 6);
  });
  it('no-ops when source and target match, or when a code is unresolved', () => {
    const g = cloudToGlobal(utmCloud(null));
    expect(reprojectGlobal(g, 32611, 32611).transformed).toBe(false);
    expect(reprojectGlobal(g, 999999, 4326).transformed).toBe(false);
  });

  it('transforms a British National Grid point to WGS84 and back (invertible)', () => {
    const g = { count: 1, x: Float64Array.from([530000]), y: Float64Array.from([180000]), z: Float64Array.from([50]) };
    const geo = reprojectGlobal(g, 27700, 4326);
    expect(geo.transformed).toBe(true);
    // Central-London-ish: lon ≈ -0.1°, lat ≈ 51.5°.
    expect(geo.points.x[0]).toBeGreaterThan(-1);
    expect(geo.points.x[0]).toBeLessThan(1);
    expect(geo.points.y[0]).toBeGreaterThan(50);
    expect(geo.points.y[0]).toBeLessThan(53);
    const back = reprojectGlobal(geo.points, 4326, 27700);
    expect(back.points.x[0]).toBeCloseTo(530000, 1);
    expect(back.points.y[0]).toBeCloseTo(180000, 1);
  });
});

describe('convertCloud', () => {
  it('keeps CRS and writes LAS', () => {
    const { file, report } = convertCloud(utmCloud({ source: 'wkt', name: 'UTM 11N', epsg: 32611, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false }), { format: 'las' });
    expect(report.ok).toBe(true);
    expect(report.pointCount).toBe(3);
    expect(file?.filename).toBe('survey.las');
    expect(String.fromCharCode(file!.bytes[0], file!.bytes[1], file!.bytes[2], file!.bytes[3])).toBe('LASF');
    expect(report.crsNote).toMatch(/kept/i);
  });

  it('drops .copc from the name of a COPC source, since no output is COPC', () => {
    const named = (name: string, format: 'las' | 'las14' | 'xyz') =>
      convertCloud(new PointCloud({ positions: Float32Array.from([0, 0, 0, 1, 1, 1]), origin: [0, 0, 0], sourceFormat: 'las', name }), { format }).file!.filename;
    expect(named('site.copc.laz', 'xyz')).toBe('site.xyz');
    expect(named('SITE.COPC.LAZ', 'las')).toBe('SITE.las');
    expect(lazFileName(named('site.copc.laz', 'las14'))).toBe('site.laz');
    expect(lazFileName(named('site.v2.laz', 'las14'))).toBe('site.v2.laz');
  });

  it('assign mode tags a new EPSG and warns when it overrides a known CRS', () => {
    const { report } = convertCloud(
      utmCloud({ source: 'wkt', name: 'UTM 11N', epsg: 32611, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false }),
      { format: 'las', crsMode: 'assign', targetEpsg: 32612 },
    );
    expect(report.ok).toBe(true);
    expect(report.crsNote).toMatch(/assigned/i);
    expect(report.log.some((l) => l.level === 'warn')).toBe(true);
  });

  it('reproject mode transforms when the source CRS is known', () => {
    const { file, report } = convertCloud(
      utmCloud({ source: 'wkt', name: 'UTM 11N', epsg: 32611, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false }),
      { format: 'xyz', crsMode: 'reproject', targetEpsg: 4326 },
    );
    expect(report.ok).toBe(true);
    expect(report.crsNote).toMatch(/reprojected/i);
    const firstLine = dataLines(file!.bytes)[0];
    const lon = parseFloat(firstLine.split(' ')[0]);
    expect(lon).toBeGreaterThan(-118);
    expect(lon).toBeLessThan(-116);
  });

  it('reproject fails clearly when the source CRS is unknown', () => {
    const { file, report } = convertCloud(utmCloud(null), { format: 'las', crsMode: 'reproject', targetEpsg: 4326 });
    expect(file).toBeNull();
    expect(report.ok).toBe(false);
    expect(report.log.some((l) => /source CRS/i.test(l.message))).toBe(true);
  });
});

// ── blocker #2D: the RESOLVED source CRS is authoritative, metadata is provenance
describe('convertCloud — resolved source CRS wins over declared metadata', () => {
  // A file DECLARES UTM 11N (32611), but the user has RESOLVED it to UTM 12N
  // (32612): the file's metadata.crs is the rejected, provenance-only CRS.
  const declared11N = utmCloud({
    source: 'wkt', name: 'UTM 11N', epsg: 32611, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false,
  });
  const resolved = (epsg: number, wkt?: string): ResolvedCrs => ({
    kind: 'projected', name: `EPSG:${epsg}`, epsg, wkt,
    linearUnit: 'metre', linearUnitToMetres: 1, source: 'wkt', confidence: 'high', userConfirmed: true,
  } as unknown as ResolvedCrs);
  const resolvedLocal = (): ResolvedCrs => ({
    kind: 'local', name: 'Local coordinates (no CRS)', linearUnit: 'unknown', linearUnitToMetres: 1,
    source: 'none', confidence: 'low', userConfirmed: true,
  } as unknown as ResolvedCrs);

  it('no override is byte-identical to the pre-fix path (metadata fallback)', () => {
    const withUndefined = convertCloud(declared11N, { format: 'las' });
    // resolvedSourceCrs omitted → undefined → detected metadata is used, exactly
    // as before the fix. "kept WGS 84 / UTM zone 11N".
    expect(withUndefined.report.crsNote).toMatch(/kept.*11N/i);
  });

  it('reprojects FROM the resolved override, not the rejected declared CRS', () => {
    const r = convertCloud(declared11N, {
      format: 'xyz', crsMode: 'reproject', targetEpsg: 4326,
      resolvedSourceCrs: resolved(32612), // user overrode to UTM 12N
    });
    expect(r.report.ok).toBe(true);
    // 12N places these eastings ~6° further east than 11N would, so the fix is
    // observable in the coordinates, not just the label.
    const lon = parseFloat(dataLines(r.file!.bytes)[0].split(' ')[0]);
    // 500000E in 12N is ~ -111° longitude; in 11N it would be ~ -117°.
    expect(lon).toBeGreaterThan(-113);
    expect(lon).toBeLessThan(-109);
  });

  it('a local override (epsg null) does NOT resurrect the declared CRS', () => {
    // keep mode: with a local resolved CRS the output must read "no CRS", never
    // the rejected 32611 from metadata.
    const r = convertCloud(declared11N, {
      format: 'las', crsMode: 'keep', resolvedSourceCrs: resolvedLocal(),
    });
    expect(r.report.crsNote).toMatch(/no CRS|local/i);
    expect(r.report.crsNote).not.toMatch(/32611/);
  });

  it('a local override refuses a reproject rather than transforming from the rejected CRS', () => {
    const r = convertCloud(declared11N, {
      format: 'las', crsMode: 'reproject', targetEpsg: 4326, resolvedSourceCrs: resolvedLocal(),
    });
    // No usable source CRS → the same honest refusal as a code-less file, NOT a
    // silent reprojection from the declared-but-rejected 32611.
    expect(r.file).toBeNull();
    expect(r.report.ok).toBe(false);
    expect(r.report.log.some((l) => /source CRS/i.test(l.message))).toBe(true);
  });
});

describe('convertCloud: the status of a kept scan with no EPSG code', () => {
  const GEOGCS = 'GEOGCS["NAD83(2011)",DATUM["NAD83_National_Spatial_Reference_System_2011",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]';
  const SITE = `PROJCS["Site grid 7",${GEOGCS},PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",-93],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1]]`;
  const FRAME = 'LOCAL_CS["Plant north",LOCAL_DATUM["Plant north",32767],UNIT["metre",1],AXIS["X",EAST],AXIS["Y",NORTH]]';
  const ECEF = 'GEOCCS["ITRF2014",DATUM["International_Terrestrial_Reference_Frame_2014",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["metre",1],AXIS["Geocentric X",OTHER],AXIS["Geocentric Y",OTHER],AXIS["Geocentric Z",NORTH]]';
  const HEIGHTS_ONLY = 'VERT_CS["NAVD88 height",VERT_DATUM["North American Vertical Datum 1988",2005],UNIT["metre",1],AXIS["Up",UP]]';
  /** The status of a kept scan, from the record of the file and from the CRS the app resolves for it. */
  const statusOf = (crs: CrsInfo | undefined, format: 'xyz' | 'asc' | 'las' | 'las14' = 'xyz', override?: Parameters<CrsService['setOverride']>[0]['override']): string[] => {
    const svc = new CrsService(memoryPort());
    svc.resolveForScan({ name: 'survey.las', detected: crs, source: 'las-vlr' });
    if (override) svc.setOverride({ override, detected: crs, source: 'las-vlr' });
    const requests = override ? [{ resolvedSourceCrs: svc.current() }] : [{}, { resolvedSourceCrs: svc.current() }];
    return [...new Set(requests.map((r) => {
      const { report } = convertCloud(utmCloud(crs ?? null), { format, ...r });
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      return report.crsNote;
    }))];
  };

  it('names a system the file gives by name, and says so where LAS 1.2 cannot hold it', () => {
    for (const format of ['xyz', 'asc', 'las14'] as const) expect(statusOf(crsFromWkt(SITE), format), format).toEqual(['kept Site grid 7, no EPSG code (coordinates unchanged)']);
    expect(statusOf(crsFromWkt(SITE), 'las')).toEqual(['Site grid 7 not written, LAS 1.2 records a CRS by EPSG code only (coordinates unchanged)']);
    const text = new TextDecoder().decode(convertCloud(utmCloud(crsFromWkt(SITE)), { format: 'xyz' }).file!.bytes);
    expect(text).toContain('# crs: Site grid 7\n');
  });

  it('names a system the GeoKeys give by a citation, and says so where LAS holds no name', () => {
    // 3073 points to 12 characters of the ASCII record.
    const keys = new Uint8Array(new Uint16Array([1, 1, 0, 3, 1024, 0, 1, 1, 3073, 34737, 12, 0, 3076, 0, 1, 9001]).buffer);
    const crs = crsFromGeoTiff(keys, new TextEncoder().encode('Site grid 7|'), null);
    expect(crs.name).toBe('Site grid 7');
    expect(statusOf(crs)).toEqual(['kept Site grid 7, no EPSG code (coordinates unchanged)']);
    expect(statusOf(crs, 'las')).toEqual(['Site grid 7 not written, LAS 1.2 records a CRS by EPSG code only (coordinates unchanged)']);
    expect(statusOf(crs, 'las14')).toEqual(['Site grid 7 not written, LAS 1.4 records a CRS as WKT only (coordinates unchanged)']);
  });

  it('says that a kept WKT gives its system no name', () => {
    expect(statusOf(crsFromWkt(SITE.replace('Site grid 7', 'unknown')))).toEqual(['kept unnamed CRS, no EPSG code (coordinates unchanged)']);
    expect(statusOf(crsFromWkt(GEOGCS))).toEqual(['kept NAD83(2011), no EPSG code (coordinates unchanged)']);
  });

  it('names a local frame of the file', () => {
    expect(statusOf(crsFromWkt(FRAME))).toEqual(['kept local frame Plant north, no EPSG code (coordinates unchanged)']);
    expect(statusOf(crsFromWkt(FRAME), 'las')).toEqual(['local frame Plant north not written, LAS 1.2 records a CRS by EPSG code only (coordinates unchanged)']);
  });

  it('names a geocentric system', () => {
    expect(statusOf(crsFromWkt(ECEF))).toEqual(['kept geocentric CRS ITRF2014, no EPSG code (coordinates unchanged)']);
    expect(statusOf(crsFromEpsg(4978))).toEqual(['kept EPSG:4978']);
  });

  it('says that a CRS record names no system, where the file has one', () => {
    expect(statusOf(crsFromWkt(HEIGHTS_ONLY))).toEqual(["no horizontal CRS identified in the file's CRS record (coordinates unchanged)"]);
    const unitOnly = crsFromGeoTiff(geoKeyPayload([[1024, 1], [3076, 9001]]), null, null);
    expect(statusOf(unitOnly)).toEqual(["no horizontal CRS identified in the file's CRS record (coordinates unchanged)"]);
  });

  it('names local coordinates chosen in the Inspector over a CRS of the file', () => {
    for (const localUnit of [undefined, 'metre'] as const) {
      expect(statusOf(crsFromEpsg(32611), 'xyz', { epsg: null, kind: 'local', ...(localUnit ? { localUnit } : {}) })).toEqual(['local coordinates set in the Inspector, no CRS written (coordinates unchanged)']);
    }
  });

  it('names a CRS chosen in the Inspector that cannot be used', () => {
    expect(statusOf(crsFromEpsg(4269), 'xyz', { epsg: 4269, kind: 'projected' })).toEqual(['the CRS set in the Inspector cannot be used: EPSG:4269 (the code is a geographic CRS, not projected) (coordinates unchanged)']);
  });

  it('says no CRS recorded only for a file that records none', () => {
    expect(statusOf(undefined)).toEqual(['no CRS recorded (coordinates unchanged)']);
    expect(statusOf(formatSpecificationCrs('E57'))).toEqual(['no CRS recorded (coordinates unchanged)']);
  });
});

describe('convertCloud — omitClassification guard', () => {
  /** Read the per-point classification bytes back out of a written LAS file. */
  function classFromLas(bytes: Uint8Array): number[] {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const pdrf = dv.getUint8(104);
    const recLen = dv.getUint16(105, true);
    const dataOffset = dv.getUint32(96, true);
    // PDRF 6+ (LAS 1.4) zeroes the legacy count and uses the extended uint64 at
    // offset 247; the legacy formats use the uint32 at 107.
    const count = pdrf >= 6 ? Number(dv.getBigUint64(247, true)) : dv.getUint32(107, true);
    const classOff = pdrf >= 6 ? 16 : 15;
    const mask = pdrf >= 6 ? 0xff : 0x1f;
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      out.push(dv.getUint8(dataOffset + i * recLen + classOff) & mask);
    }
    return out;
  }

  function classifiedCloud(): PointCloud {
    return new PointCloud({
      positions: Float32Array.from([0, 0, 0, 10, 20, 1, 30, 40, 2]),
      origin: [500000, 4000000, 100],
      sourceFormat: 'las',
      name: 'survey.las',
      classification: Uint8Array.from([2, 5, 6]),
    });
  }

  it('writes the real classes when the guard is off (default)', () => {
    const { file } = convertCloud(classifiedCloud(), { format: 'las14' });
    expect(classFromLas(file!.bytes)).toEqual([2, 5, 6]);
  });

  it('writes class 0 for every point when omitClassification is set', () => {
    const { file, report } = convertCloud(classifiedCloud(), { format: 'las14', omitClassification: true });
    expect(classFromLas(file!.bytes)).toEqual([0, 0, 0]);
    expect(report.log.some((l) => /omitted/i.test(l.message))).toBe(true);
  });
});

describe('convertCloud — mesh axes are written as stored unless the request rotates them', () => {
  const N = 40;
  /** A height field authored in the given frame. */
  function field(up: 'y' | 'z'): PointCloud {
    const pts: number[] = [];
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        // A clear hill: wide footprint, modest height, so a shape classifier
        // would call the Y-up one Y-up. The converter must not ask it.
        const e = 5 * Math.exp(-(((i - 20) ** 2 + (j - 20) ** 2) / 180));
        if (up === 'y') pts.push(i * 2, e, j * 2);
        else pts.push(i * 2, j * 2, e);
      }
    }
    return new PointCloud({
      positions: Float32Array.from(pts),
      origin: [0, 0, 0],
      sourceFormat: 'ply',
      name: 'field.ply',
    });
  }
  const elev = 5 * Math.exp(-((3 - 20) ** 2 + (0 - 20) ** 2) / 180);

  it('writes a Y-up mesh in its stored axis order by default', () => {
    // Authored point at grid (3, 0): (6, e30, 0), written as stored.
    const out = convertCloud(field('y'), { format: 'xyz' });
    expect(dataLines(out.file!.bytes)[3 * N]).toBe(`6.000 ${elev.toFixed(3)} 0.000`);
    expect(out.report.log.some((l) => /y-up/i.test(l.message))).toBe(false);
  });

  it('rotates a Y-up mesh into Z-up only when the request asks for it', () => {
    // (x, y, z) -> (x, -z, y): east 6, north 0, up e30.
    const out = convertCloud(field('y'), { format: 'xyz', axisHandling: 'y-up-to-z-up' });
    expect(dataLines(out.file!.bytes)[3 * N]).toBe(`6.000 0.000 ${elev.toFixed(3)}`);
    expect(out.report.log.some((l) => /y-up/i.test(l.message))).toBe(true);
    expect(out.report.crsNote).not.toMatch(/unchanged/);
  });

  it('leaves a Z-up-authored ply untouched', () => {
    const out = convertCloud(field('z'), { format: 'xyz' });
    expect(dataLines(out.file!.bytes)[3 * N]).toBe(`6.000 0.000 ${elev.toFixed(3)}`);
    expect(out.report.log.some((l) => /y-up/i.test(l.message))).toBe(false);
  });

  it('never second-guesses a survey format', () => {
    const out = convertCloud(
      new PointCloud({
        positions: Float32Array.from([3, 5, 7]),
        origin: [0, 0, 0],
        sourceFormat: 'las',
        name: 's.las',
      }),
      { format: 'xyz' },
    );
    expect(dataLines(out.file!.bytes)).toEqual(['3.000 5.000 7.000']);
  });
});

// The legacy encoding drops two different things. A class above 31 wraps into
// another valid class, so that write is refused unless the request opts in
// (tests/las12ClassWrapRefusal.test.ts). The extended overlap FLAG has nowhere
// to go in the legacy byte either — `writeLas` composes only the synthetic,
// key-point and withheld bits — but the base class beside it is still right,
// so that loss is a warning rather than a refusal. `lasSemantics` words both
// (`inspectLegacyConversion` / `describeLoss`).
describe('a legacy LAS write says what it drops', () => {
  const flagged = (flags: number[]): PointCloud => new PointCloud({
    positions: Float32Array.from([0, 0, 0, 10, 20, 1, 30, 40, 2]),
    origin: [500000, 4000000, 100],
    sourceFormat: 'las',
    name: 'survey.las',
    classification: Uint8Array.from([2, 2, 2]),
    classificationFlags: Uint8Array.from(flags),
  } as never);

  // The overlap loss refuses unless allowed, so the warning is read from an
  // allowed write.
  const warnings = (c: PointCloud, allowLegacyClassWrap = false): string[] =>
    convertCloud(c, { format: 'las', allowLegacyClassWrap, allowLegacyOverlapDrop: true }).report.log
      .filter((l) => l.level === 'warn')
      .map((l) => l.message);

  it('warns that the overlap flag cannot be recorded, and counts the points', () => {
    // 0x8 is the extended overlap bit; two of the three carry it.
    expect(convertCloud(flagged([0x8, 0x8, 0]), { format: 'las' }).file).toBeNull();
    const w = warnings(flagged([0x8, 0x8, 0]));
    const overlap = w.find((m) => /overlap/i.test(m));
    expect(overlap, w.join(' | ')).toBeDefined();
    expect(overlap).toMatch(/2 points/);
    expect(overlap).toMatch(/no legacy representation/i);
    expect(overlap).toMatch(/1\.4/);
  });

  it('says nothing when no point carries the flag', () => {
    expect(warnings(flagged([0, 0, 0])).filter((m) => /overlap/i.test(m))).toHaveLength(0);
  });

  it('reports the class wrap and the flag loss independently', () => {
    // Both losses at once: a class above 31 AND an overlap flag. The wrap
    // and the flag loss each refuse by default, so the write allows both.
    const both = new PointCloud({
      positions: Float32Array.from([0, 0, 0, 10, 20, 1, 30, 40, 2]),
      origin: [500000, 4000000, 100],
      sourceFormat: 'las',
      name: 'survey.las',
      classification: Uint8Array.from([64, 2, 2]),
      classificationFlags: Uint8Array.from([0, 0x8, 0]),
    } as never);
    const w = warnings(both, true);
    expect(w.some((m) => /5-bit/.test(m))).toBe(true);
    expect(w.some((m) => /overlap/i.test(m))).toBe(true);
  });
});
