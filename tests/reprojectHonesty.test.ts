/**
 * reprojectHonesty.test.ts — datum-shift honesty for the converter.
 *
 * Two checks:
 *
 *   1. "Reprojected ✓" on transforms whose datum leg is missing/degenerate:
 *      GDA94→GDA2020 resolves to an IDENTITY shift (true difference ≈ 1.8 m),
 *      and NAD27 has no NADCON grids in proj4js. Neither may log a clean
 *      success: both carry an explicit caveat/warning, and the report's CRS
 *      status says "approximate".
 *
 *   2. The metre GeoKey (9001) is not stamped just because the MODE is
 *      'reproject': when the transform is SKIPPED (unresolvable CRS) the file
 *      stays in its source (possibly foot) CRS and keeps the source linear
 *      unit.
 */

import { describe, it, expect } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { datumShiftAccuracyMetres, datumShiftCaveat, epsgDatumFamily, epsgToProj4 } from '../src/convert/epsg';
import { GRID_SHIFTS } from '../src/geo/datumToWgs84';
import { reprojectGlobal } from '../src/convert/reproject';
import { convertCloud } from '../src/convert/convertCloud';
import type { ConvertOptions } from '../src/convert/types';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import { CrsService } from '../src/geo/CrsService';
import { crsFromEpsg, crsFromGeoTiff, crsFromWkt, type CrsInfo } from '../src/io/crs';
import { loadXyz } from '../src/io/loadXyz';
import { exportDigests } from '../src/science/exportDigestRecord';
import { geoKeyPayload, memoryPort } from './helpers/crsTestKit';

function cloudWith(crs: CrsInfo | null, origin: [number, number, number]): PointCloud {
  return new PointCloud({
    positions: Float32Array.from([0, 0, 0, 10, 20, 1, 30, 40, 2]),
    origin,
    sourceFormat: 'las',
    name: 'survey.las',
    metadata: crs !== undefined ? { crs } : undefined,
  });
}

/** Parse the GeoKeyDirectory of a LAS 1.2 file into keyId → value. */
function geoKeysOf(las: Uint8Array): Map<number, number> {
  const view = new DataView(las.buffer, las.byteOffset, las.byteLength);
  const keys = new Map<number, number>();
  if (view.getUint32(100, true) === 0) return keys; // no VLR
  const payload = 227 + 54; // header + VLR header
  const numKeys = view.getUint16(payload + 6, true);
  for (let k = 0; k < numKeys; k++) {
    const eo = payload + 8 + k * 8;
    keys.set(view.getUint16(eo, true), view.getUint16(eo + 6, true));
  }
  return keys;
}

describe('epsgDatumFamily / datumShiftCaveat', () => {
  it('classifies the registry codes into datum families', () => {
    expect(epsgDatumFamily(32611)).toBe('WGS84');
    expect(epsgDatumFamily(26915)).toBe('NAD83');
    expect(epsgDatumFamily(26715)).toBe('NAD27');
    expect(epsgDatumFamily(4267)).toBe('NAD27');
    expect(epsgDatumFamily(28355)).toBe('GDA94');
    expect(epsgDatumFamily(7855)).toBe('GDA2020');
    expect(epsgDatumFamily(25831)).toBe('ETRS89');
    expect(epsgDatumFamily(999999)).toBeNull();
  });

  it('caveats GDA94↔GDA2020 (identity shift vs the real ~1.8 m difference)', () => {
    expect(datumShiftCaveat(28355, 7855)).toMatch(/GDA94/);
    expect(datumShiftCaveat(7844, 4283)).toMatch(/1\.8 m/);
  });

  it('caveats every cross-datum NAD27 leg (no grids bundled)', () => {
    expect(datumShiftCaveat(26715, 26915)).toMatch(/NAD27/i); // NAD27→NAD83 UTM 15
    expect(datumShiftCaveat(4326, 4267)).toMatch(/grids/i); // WGS84→NAD27 geographic
  });

  it('caveats NAD83 ↔ the WGS84-coincident cluster (identity applied, ~1–2 m offset)', () => {
    expect(datumShiftCaveat(26915, 32615)).toMatch(/NAD83/); // NAD83 UTM 15 → WGS84 UTM 15
    expect(datumShiftCaveat(4269, 4326)).toMatch(/1 to 2 m/); // NAD83 geographic → WGS84
    expect(datumShiftCaveat(4269, 4258)).toMatch(/NAD83/); // NAD83 → ETRS89 (both identity-to-WGS84)
  });

  it('stays quiet within one datum and on conventionally-coincident pairs', () => {
    expect(datumShiftCaveat(26715, 4267)).toBeNull(); // NAD27 UTM → NAD27 geographic
    expect(datumShiftCaveat(32611, 4326)).toBeNull(); // WGS84 → WGS84
    expect(datumShiftCaveat(25831, 4326)).toBeNull(); // ETRS89 → WGS84 (sub-metre)
    expect(datumShiftCaveat(4258, 7844)).toBeNull(); // ETRS89 → GDA2020 (both in cluster)
    expect(datumShiftCaveat(999999, 4326)).toBeNull(); // unknown → no claim
  });
});

describe('reprojectGlobal datum caveat', () => {
  it('flags the GDA94→GDA2020 identity transform while still "succeeding"', () => {
    const g = {
      count: 1,
      x: Float64Array.from([500000]),
      y: Float64Array.from([6000000]),
      z: Float64Array.from([10]),
    };
    const r = reprojectGlobal(g, 28355, 7855); // GDA94 MGA55 → GDA2020 MGA55
    expect(r.transformed).toBe(true);
    expect(r.datumCaveat).toMatch(/GDA94/);
    // The "transform" is the identity our defs imply — that is exactly why
    // the caveat exists (the true shift is ≈ 1.8 m, not 0).
    expect(r.points.x[0]).toBeCloseTo(500000, 3);
    expect(r.points.y[0]).toBeCloseTo(6000000, 3);
  });

  it('rejects a transform that yields non-finite coordinates rather than ship NaN', () => {
    // Web Mercator forward of latitude 90° is +Infinity. proj4 returns that
    // without throwing; the converter must treat it as a failed transform and
    // leave the source coordinates untouched, not stamp "reprojected ✓".
    const g = {
      count: 2,
      x: Float64Array.from([0, 0]),
      y: Float64Array.from([45, 90]), // second point is the singularity
      z: Float64Array.from([0, 0]),
    };
    const r = reprojectGlobal(g, 4326, 3857); // WGS84 geographic → Web Mercator
    expect(r.transformed).toBe(false);
    expect(r.note).toMatch(/non-finite/i);
    expect(r.note).toMatch(/1 of 2 points/);
    // Source coordinates returned untouched (the known-good values).
    expect(r.points.y[1]).toBe(90);
    for (const v of [...r.points.x, ...r.points.y]) {
      expect(Number.isFinite(v)).toBe(true);
    }
  });

  it('rejects the transform when a carried-through elevation is non-finite', () => {
    // x/y are valid (transform succeeds) but the second point's z is Infinity.
    // Since reproject returns z in its output, it must not ship the non-finite
    // elevation as "reprojected ✓".
    const g = {
      count: 2,
      x: Float64Array.from([0, 0]),
      y: Float64Array.from([45, 46]),
      z: Float64Array.from([0, Number.POSITIVE_INFINITY]),
    };
    const r = reprojectGlobal(g, 4326, 3857); // WGS84 geographic → Web Mercator
    expect(r.transformed).toBe(false);
    expect(r.note).toMatch(/non-finite/i);
    expect(r.note).toMatch(/1 of 2 points/);
    expect(r.points.z[1]).toBe(Number.POSITIVE_INFINITY); // source returned untouched
  });

  it('keeps datumCaveat null on clean transforms and on failures', () => {
    const g = {
      count: 1,
      x: Float64Array.from([500000]),
      y: Float64Array.from([4000000]),
      z: Float64Array.from([0]),
    };
    expect(reprojectGlobal(g, 32611, 4326).datumCaveat).toBeNull(); // same datum
    expect(reprojectGlobal(g, 999999, 4326).datumCaveat).toBeNull(); // unresolved
    expect(reprojectGlobal(g, 32611, 32611).datumCaveat).toBeNull(); // no-op
  });
});

describe('convertCloud reproject honesty', () => {
  it('downgrades a degenerate-datum reproject to a warning + APPROXIMATE status', () => {
    const { report } = convertCloud(
      cloudWith(
        { source: 'wkt', name: 'GDA94 / MGA 55', epsg: 28355, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false },
        [500000, 6000000, 100],
      ),
      { format: 'las', crsMode: 'reproject', targetEpsg: 7855 },
    );
    expect(report.ok).toBe(true);
    expect(report.crsNote).toMatch(/APPROXIMATE/);
    const warn = report.log.find((l) => l.level === 'warn');
    expect(warn?.message).toMatch(/GDA94/);
    // Never the clean "reprojected ✓" info line alone.
    expect(report.log.some((l) => l.level === 'info' && /^reprojected/i.test(l.message))).toBe(false);
  });

  it('a clean same-datum reproject still reports plain success (no caveat noise)', () => {
    const { report } = convertCloud(
      cloudWith(
        { source: 'wkt', name: 'UTM 11N', epsg: 32611, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false },
        [500000, 4000000, 100],
      ),
      { format: 'xyz', crsMode: 'reproject', targetEpsg: 4326 },
    );
    expect(report.ok).toBe(true);
    expect(report.crsNote).toBe('reprojected EPSG:32611 → EPSG:4326');
    expect(report.log.some((l) => l.level === 'warn')).toBe(false);
  });

  const CA_ZONE_1 = { source: 'wkt', name: 'NAD83 / California zone 1 (ftUS)', epsg: 2225, linearUnit: 'us-survey-foot', linearUnitToMetres: 0.30480060960121924, isGeographic: false } as const;

  it('refuses a source or target code it has no definition for, and writes nothing', () => {
    for (const format of ['las', 'las14', 'xyz'] as const) {
      const from = convertCloud(cloudWith(CA_ZONE_1, [6500000, 2200000, 100]), { format, crsMode: 'reproject', targetEpsg: 4326 });
      expect(from.file).toBeNull();
      expect(from.report.ok).toBe(false);
      expect(from.report.log.find((l) => l.level === 'error')?.message).toMatch(/no projection definition for the source EPSG:2225/);
    }
    const to = convertCloud(
      cloudWith({ source: 'wkt', name: 'NAD83 / UTM 10N', epsg: 26910, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false }, [500000, 4000000, 100]),
      { format: 'las', crsMode: 'reproject', targetEpsg: 2225 },
    );
    expect(to.file).toBeNull();
    expect(to.report.log.find((l) => l.level === 'error')?.message).toMatch(/no projection definition for the target EPSG:2225/);
  });

  it('a SKIPPED reproject keeps the source linear-unit GeoKey (not metre 9001)', () => {
    // Source and target are the same code, so nothing moves and the unit
    // GeoKey must say 9003 (US survey foot), whatever the mode.
    const { file, report } = convertCloud(
      cloudWith(CA_ZONE_1, [6500000, 2200000, 100]),
      { format: 'las', crsMode: 'reproject', targetEpsg: 2225 },
    );
    expect(report.ok).toBe(true);
    expect(report.crsNote).toMatch(/reproject skipped/i);
    expect(report.log.some((l) => l.level === 'warn')).toBe(true);
    const keys = geoKeysOf(file!.bytes);
    expect(keys.get(3072)).toBe(2225); // still the SOURCE CRS
    expect(keys.get(3076)).toBe(9003); // …and the SOURCE unit, not 9001
  });

  it('an APPLIED reproject to a metric CRS stamps metre (9001) as before', () => {
    const { file, report } = convertCloud(
      cloudWith(
        { source: 'wkt', name: 'NAD83 / UTM 15N', epsg: 26915, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false },
        [500000, 4000000, 100],
      ),
      { format: 'las', crsMode: 'reproject', targetEpsg: 32615 },
    );
    expect(report.ok).toBe(true);
    const keys = geoKeysOf(file!.bytes);
    expect(keys.get(3072)).toBe(32615);
    expect(keys.get(3076)).toBe(9001);
  });
});

describe('grids whose definition shifts them to WGS 84', () => {
  it.each([
    [27700, 'OSGB36 to WGS 84 (6) (EPSG:1314)', 2],
    [2056, 'CH1903+ to WGS 84 (1) (EPSG:1676)', 1],
    [5514, 'S-JTSK to WGS 84 (1) (EPSG:1623)', 1],
  ])('names the shift and its accuracy for EPSG:%i in both directions', (code, name, metres) => {
    for (const [from, to] of [[code, 32630], [4326, code]] as const) {
      expect(datumShiftCaveat(from, to)).toContain(name);
      expect(datumShiftCaveat(from, to)).toContain(`published accuracy of ${metres} m`);
      expect(datumShiftAccuracyMetres(from, to)).toBe(metres);
    }
    expect(datumShiftCaveat(code, code)).toBeNull();
    expect(datumShiftAccuracyMetres(code, code)).toBeNull();
  });

  it('states both shifts between two such grids', () => {
    expect(datumShiftCaveat(2056, 5514)).toMatch(/EPSG:1676.*EPSG:1623/);
    expect(datumShiftAccuracyMetres(2056, 5514)).toBe(2);
  });

  it('stays quiet for a transform with no such grid', () => {
    expect(datumShiftCaveat(32630, 4326)).toBeNull();
    expect(datumShiftCaveat(25831, 4326)).toBeNull();
  });

  it('covers every definition that carries a shift other than zero', () => {
    for (let code = 1024; code < 32768; code++) {
      const m = /\+towgs84=(\S+)/.exec(epsgToProj4(code) ?? '');
      if (m && m[1]!.split(',').some((v) => Number(v) !== 0)) expect(Object.hasOwn(GRID_SHIFTS, code), `EPSG:${code}`).toBe(true);
    }
  });

  it('writes the shift into the log and the converted file, and leaves the coordinates as they were', () => {
    const { file, report } = convertCloud(
      cloudWith(
        { source: 'wkt', name: 'OSGB36 / British National Grid', epsg: 27700, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false },
        [530000, 180000, 10],
      ),
      { format: 'xyz', crsMode: 'reproject', targetEpsg: 32630 },
    );
    expect(report.crsNote).toMatch(/APPROXIMATE/);
    expect(report.log.find((l) => l.level === 'warn')?.message).toContain('OSGB36 to WGS 84 (6) (EPSG:1314)');
    const text = new TextDecoder().decode(file!.bytes);
    expect(text).toContain('OSGB36 to WGS 84 (6) (EPSG:1314)');
    const [x, y] = text.split('\n').find((l) => /^\d/.test(l))!.trim().split(/[ ,\t]+/).map(Number);
    // PROJ 9.8.1 with EPSG:1314 gives these for the first point.
    expect(x).toBeCloseTo(699292.682, 2);
    expect(y).toBeCloseTo(5709783.210, 2);
  });
});

/** The whole file as single-byte text: the records of a LAS file and the lines of a text file. */
const textOf = (file: { bytes: Uint8Array } | null): string => new TextDecoder('latin1').decode(file!.bytes);
/** The first point of a text file. */
const firstPoint = (file: { bytes: Uint8Array } | null): number[] =>
  textOf(file).split('\n').find((l) => /^-?\d/.test(l))!.trim().split(/\s+/).map(Number);
const errorOf = (r: ReturnType<typeof convertCloud>): string | undefined => r.report.log.find((l) => l.level === 'error')?.message;

describe('convertCloud: a source code typed over the code of the scan', () => {
  /** GeoTIFF keys for a metre grid with NAVD88 heights in metres. */
  const scanOf = (epsg: number): CrsInfo => crsFromGeoTiff(geoKeyPayload([[1024, 1], [3072, epsg], [3076, 9001], [4096, 5703], [4099, 9001]]), null, null);
  const at: [number, number, number] = [500000, 4000000, 100];
  const typed = (crs: CrsInfo, sourceEpsg: number, targetEpsg: number, extra: Partial<ConvertOptions> = {}): ReturnType<typeof convertCloud> =>
    convertCloud(cloudWith(crs, at), { format: 'xyz', crsMode: 'reproject', sourceEpsg, sourceEpsgReplaces: true, targetEpsg, ...extra });
  const REPLACED = "The source code typed for this export, EPSG:32611, takes the place of EPSG:32610, the code of this scan. The coordinates are read in WGS 84 / UTM zone 11N.";

  it('moves the points from the typed code', () => {
    // Easting 500000 is the central meridian: 123 W in zone 10 and 117 W in zone 11.
    // The latitude is that of a meridian arc of 4000000 / 0.9996 m on the WGS 84 ellipsoid.
    const [lon, lat, z] = firstPoint(typed(scanOf(32610), 32611, 4326).file);
    expect(lon).toBeCloseTo(-117, 6);
    expect(lat).toBeCloseTo(36.1447181, 6);
    expect(z).toBe(100);
  });

  it('says in the log, the status and the file that the code of the scan is replaced', () => {
    for (const format of ['xyz', 'asc', 'las', 'las14'] as const) {
      const { file, report } = typed(scanOf(32610), 32611, 4326, { format });
      expect(report.crsNote, format).toBe("reprojected EPSG:32611 \u2192 EPSG:4326 (source code typed in place of the scan's EPSG:32610)");
      expect(report.log, format).toContainEqual({ level: 'warn', message: REPLACED });
      expect(textOf(file), format).toContain(`Conversion event crs-source-replaced: ${REPLACED}`);
    }
  });

  it('is the origin of the CRS the file states, beside the heights of the scan', () => {
    const digests = exportDigests(null, resolvedFromCrsInfo(scanOf(32610), 'las-vlr'));
    const origin = (r: ReturnType<typeof convertCloud>): string | undefined => textOf(r.file).split('\n').find((l) => l.startsWith('# CRS origin: '));
    const heights = 'vertical datum NAVD88 (EPSG:5703) from the georeference record in the file (LAS VLR)';
    expect(origin(typed(scanOf(32610), 32611, 4326, { digests }))).toBe(`# CRS origin: WGS 84 / UTM zone 11N (EPSG:32611) from the CRS set in the app; ${heights}`);
    expect(origin(typed(scanOf(32610), 32610, 4326, { digests }))).toMatch(/^# CRS origin: .*\(EPSG:32610\) from the georeference record in the file \(LAS VLR\); vertical datum/);
  });

  it('writes the points, keys and heights of a scan that states the typed code itself', () => {
    for (const target of [4326, 32612]) {
      const over = typed(scanOf(32610), 32611, target, { format: 'las' });
      const own = convertCloud(cloudWith(scanOf(32611), at), { format: 'las', crsMode: 'reproject', targetEpsg: target });
      expect(geoKeysOf(over.file!.bytes), `${target}`).toEqual(geoKeysOf(own.file!.bytes));
      expect(geoKeysOf(over.file!.bytes).get(4096)).toBe(5703);
      const points = (r: typeof own): Uint8Array => r.file!.bytes.slice(new DataView(r.file!.bytes.buffer).getUint32(96, true));
      expect(points(over), `${target}`).toEqual(points(own));
    }
  });

  it('takes the realisation and the epoch from the typed code, not from the WKT of the scan', () => {
    const scan: CrsInfo = {
      ...scanOf(6339), source: 'wkt', name: 'NAD83(2011) / UTM zone 10N', horizontalDatum: 'NAD83(2011)',
      wkt: 'COORDINATEMETADATA[PROJCRS["NAD83(2011) / UTM zone 10N",BASEGEOGCRS["NAD83(2011)",DATUM["NAD83 (National Spatial Reference System 2011)",ELLIPSOID["GRS 1980",6378137,298.257222101]]]],EPOCH[2010.0]]',
    };
    expect(convertCloud(cloudWith(scan, at), { format: 'xyz', crsMode: 'reproject', targetEpsg: 4326 }).report.provenance).toMatchObject({ sourceRealization: 'NAD83(2011)', coordinateEpoch: 2010 });
    const { report } = typed(scan, 32611, 4326);
    expect(report.provenance?.sourceRealization).not.toBe('NAD83(2011)');
    expect(report.provenance?.coordinateEpoch).toBeNull();
  });

  it('stands in the file when the target is the typed code and nothing moves', () => {
    const { file, report } = typed(scanOf(32610), 32611, 32611, { format: 'las' });
    expect(geoKeysOf(file!.bytes).get(3072)).toBe(32611);
    expect(report.crsNote).toMatch(/^reproject skipped: .*\(source code typed in place of the scan's EPSG:32610\)$/);
    expect(report.log).toContainEqual({ level: 'warn', message: REPLACED });
  });

  it('is the code a refusal names', () => {
    expect(errorOf(typed(scanOf(32610), 6609, 4326))).toMatch(/no projection definition for the source EPSG:6609/);
    expect(errorOf(typed(scanOf(32610), 4978, 4326))).toMatch(/geocentric/);
    expect(errorOf(typed(scanOf(32610), 26710, 4326))).toMatch(/NAD27/);
  });

  it('changes nothing when it is the code of the scan', () => {
    for (const format of ['xyz', 'las', 'las14'] as const) {
      const same = typed(scanOf(32610), 32610, 4326, { format });
      const none = convertCloud(cloudWith(scanOf(32610), at), { format, crsMode: 'reproject', targetEpsg: 4326 });
      expect(textOf(same.file), format).toBe(textOf(none.file));
      expect(same.report, format).toEqual(none.report);
    }
  });

  it('has no effect in Keep and Assign', () => {
    for (const mode of [{ crsMode: 'keep' }, { crsMode: 'assign', targetEpsg: 32612 }] as const) {
      const over = convertCloud(cloudWith(scanOf(32610), at), { format: 'xyz', ...mode, sourceEpsg: 32611, sourceEpsgReplaces: true });
      const none = convertCloud(cloudWith(scanOf(32610), at), { format: 'xyz', ...mode });
      expect(textOf(over.file)).toBe(textOf(none.file));
      expect(over.report).toEqual(none.report);
    }
  });

  it('is a fallback for a scan with no code when the request does not say that it replaces one', () => {
    const batch = (crs: CrsInfo | null): ReturnType<typeof convertCloud> => convertCloud(cloudWith(crs, at), { format: 'xyz', crsMode: 'reproject', sourceEpsg: 32611, targetEpsg: 4326 });
    expect(firstPoint(batch(scanOf(32610)).file)[0]).toBeCloseTo(-123, 6);
    expect(batch(scanOf(32610)).report.crsNote).toBe('reprojected EPSG:32610 \u2192 EPSG:4326');
    expect(firstPoint(batch(null).file)[0]).toBeCloseTo(-117, 6);
  });
});

describe('convertCloud: a source code typed for a scan whose record gives none for its coordinates', () => {
  const at: [number, number, number] = [500000, 4100000, 100];
  const HEIGHTS = [[4096, 5703], [4099, 9001]] as const;
  /** The base of a projection, and a grid the file names without a code. */
  const BASE = crsFromGeoTiff(geoKeyPayload([[1024, 1], [2048, 4269], [3076, 9001], ...HEIGHTS]), null, null);
  const NAMED: CrsInfo = { ...crsFromGeoTiff(geoKeyPayload([[1024, 1], [3076, 9001], ...HEIGHTS]), null, null), name: 'County grid' };
  const typed = (crs: CrsInfo | null, format: ConvertOptions['format'], replaces = true): ReturnType<typeof convertCloud> => convertCloud(cloudWith(crs, at), {
    format, crsMode: 'reproject', sourceEpsg: 26913, ...(replaces ? { sourceEpsgReplaces: true } : {}), targetEpsg: 4326,
    digests: exportDigests(null, crs && resolvedFromCrsInfo(crs, 'las-vlr')),
  });
  const line = (r: ReturnType<typeof convertCloud>): string | undefined => textOf(r.file).split('\n').find((l) => l.startsWith('# CRS origin: '));

  it('names the typed code as the origin of the CRS in the file', () => {
    const heights = 'vertical datum NAVD88 (EPSG:5703) from the georeference record in the file (LAS VLR)';
    // The last argument is that of the batch converter: a code given for the files that have none.
    for (const replaces of [true, false]) {
      for (const crs of [BASE, NAMED]) expect(line(typed(crs, 'xyz', replaces)), crs.name).toBe(`# CRS origin: NAD83 / UTM zone 13N (EPSG:26913) from the CRS set in the app; ${heights}`);
      expect(line(typed(null, 'xyz', replaces))).toBe('# CRS origin: NAD83 / UTM zone 13N (EPSG:26913) from the CRS set in the app; vertical datum not declared');
    }
  });

  it('records in the file, the log and the list what the typed code stands in for', () => {
    for (const [crs, what] of [
      [BASE, 'EPSG:4269, the geographic CRS the source gives as the base of its projection, is replaced by the source code given, NAD83 / UTM zone 13N.'],
      [NAMED, "The file's own coordinate system (County grid) is replaced by the source code given, NAD83 / UTM zone 13N."],
    ] as const) {
      for (const format of ['xyz', 'asc', 'las', 'las14'] as const) {
        const { file, report } = typed(crs, format);
        expect(report.log, format).toContainEqual({ level: 'warn', message: what });
        expect(textOf(file), format).toContain(`Conversion event crs-source-replaced: ${what}`);
      }
    }
    expect(typed(BASE, 'las').report.crsNote).toContain("(source code typed in place of the scan's EPSG:4269)");
    expect(textOf(typed(null, 'xyz').file)).not.toContain('crs-source-replaced');
  });
});

describe('convertCloud: a reprojection of coordinates in another unit than the source code', () => {
  /** EPSG:32615 is in metres; keys 3076 and 4099 state US survey feet. */
  const FEET = crsFromGeoTiff(geoKeyPayload([[1024, 1], [3072, 32615], [3076, 9003], [4099, 9003]]), null, null);
  const at: [number, number, number] = [1640000, 16400000, 500];
  /** The same place in metres, for a scan whose unit key is wrong. */
  const inMetres: [number, number, number] = [500000, 5000000, 500];
  const move = (crs: CrsInfo, targetEpsg: number, extra: Partial<ConvertOptions> = {}, place = at): ReturnType<typeof convertCloud> =>
    convertCloud(cloudWith(crs, place), { format: 'xyz', crsMode: 'reproject', targetEpsg, ...extra });
  const BOTH = 'EPSG:32615 is defined in metres, but the source gives its coordinates in US survey feet.';

  it('is refused with both units named, and nothing is written', () => {
    for (const format of ['xyz', 'las', 'las14'] as const) for (const target of [4326, 26915]) {
      const r = move(FEET, target, { format });
      expect(r.file, `${format} ${target}`).toBeNull();
      expect(errorOf(r), `${format} ${target}`).toContain(BOTH);
    }
    const resolved = move(FEET, 4326, { resolvedSourceCrs: resolvedFromCrsInfo(FEET, 'las-vlr') });
    expect(resolved.file).toBeNull();
    expect(errorOf(resolved)).toContain(BOTH);
  });

  it('is refused for a WKT that gives another unit than the code it names', () => {
    const wkt = (unit: string): string =>
      `PROJCS["WGS 84 / UTM zone 15N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],${unit},AUTHORITY["EPSG","32615"]]`;
    expect(errorOf(move(crsFromWkt(wkt('UNIT["US survey foot",0.304800609601219]')), 4326))).toContain(BOTH);
    expect(errorOf(move(crsFromWkt(wkt('UNIT["kilometre",1000]')), 4326))).toContain('EPSG:32615 is defined in metres, but the source gives its coordinates in a unit of 1000 m.');
  });

  it('is refused for a unit key that gives another length than metres or feet, and for one that cannot be read', () => {
    for (const [unit, why] of [[9095, 'EPSG:32615 is defined in metres, but the source gives its coordinates in a unit of 0.3048007491 m.'], [9999, 'the source does not confirm that unit']] as const) {
      const r = move(crsFromGeoTiff(geoKeyPayload([[1024, 1], [3072, 32615], [3076, unit], [4099, 9001]]), null, null), 4326);
      expect(r.file).toBeNull();
      expect(errorOf(r)).toContain(why);
    }
  });

  it('is refused for a typed code in another unit than the file states, and goes through for one in the same unit', () => {
    const local = crsFromGeoTiff(geoKeyPayload([[1024, 1], [3076, 9003], [4099, 9003]]), null, null);
    // The last request is the batch converter's: a code given for the files that have none.
    for (const [own, more] of [[FEET, { sourceEpsgReplaces: true }], [local, { sourceEpsgReplaces: true }], [local, {}]] as const) {
      const r = move(own, 4326, { sourceEpsg: 26915, ...more });
      expect(r.file).toBeNull();
      expect(errorOf(r)).toContain('EPSG:26915 is defined in metres, but the source gives its coordinates in US survey feet.');
    }
    // The key states metres and the code of the scan is in US survey feet, so a metre code agrees with the key.
    const metres = crsFromGeoTiff(geoKeyPayload([[1024, 1], [3072, 2225], [3076, 9001], [4099, 9001]]), null, null);
    const through = convertCloud(cloudWith(metres, [500000, 4000000, 100]), { format: 'xyz', crsMode: 'reproject', sourceEpsg: 26910, sourceEpsgReplaces: true, targetEpsg: 4326 });
    expect(through.report.ok, errorOf(through)).toBe(true);
    expect(firstPoint(through.file)[0]).toBeCloseTo(-123, 6);
  });

  it('is refused for a typed code in degrees over a stated length, and for one in metres over degrees', () => {
    const metres = crsFromGeoTiff(geoKeyPayload([[1024, 1], [3072, 32615], [3076, 9001], [4099, 9001]]), null, null);
    expect(errorOf(move(metres, 26915, { sourceEpsg: 4326, sourceEpsgReplaces: true }))).toContain('EPSG:4326 is defined in degrees, but the source gives its coordinates in metres.');
    const degrees = crsFromGeoTiff(geoKeyPayload([[1024, 2], [2048, 4326], [4099, 9001]]), null, null);
    expect(errorOf(move(degrees, 26915, { sourceEpsg: 32615, sourceEpsgReplaces: true }))).toContain('EPSG:32615 is defined in metres, but the source gives its coordinates in degrees.');
  });

  it('is refused for a grid in metres whose only code names the base of its projection', () => {
    // 2048 holds the geographic base, no key holds the projection, and 3076 gives metres.
    const grid = crsFromGeoTiff(geoKeyPayload([[1024, 1], [2048, 4326], [3076, 9001], [4099, 9001]]), null, null);
    const r = convertCloud(cloudWith(grid, [500000, 4000000, 100]), { format: 'xyz', crsMode: 'reproject', targetEpsg: 26915 });
    expect(r.file, r.report.crsNote).toBeNull();
    expect(errorOf(r)).toContain('EPSG:4326 is defined in degrees, but the source gives its coordinates in metres.');
  });

  it('is refused for a source code in metres given for a point list in longitude and latitude', async () => {
    const cloud = await loadXyz(new TextEncoder().encode('lon,lat,z\n-93.1234567,36.7654321,100\n-93.1234,36.7654,101\n').buffer as ArrayBuffer, 'points.csv');
    const from = (sourceEpsg: number): ReturnType<typeof convertCloud> => convertCloud(cloud, { format: 'xyz', crsMode: 'reproject', sourceEpsg, targetEpsg: 26915 });
    expect(from(32615).file).toBeNull();
    expect(errorOf(from(32615))).toContain('EPSG:32615 is defined in metres, but the source gives its coordinates in degrees.');
    expect(from(4326).report.ok, errorOf(from(4326))).toBe(true);
  });

  it('goes through for a code set in the Inspector, which the keys of the file do not describe', () => {
    const svc = new CrsService(memoryPort());
    svc.resolveForScan({ name: 'survey.las', detected: FEET, source: 'las-vlr' });
    svc.setOverride({ override: { epsg: 26915, kind: 'projected' }, detected: FEET, source: 'las-vlr' });
    expect(svc.current()).toMatchObject({ epsg: 26915, linearUnit: 'metre' });
    const r = move(FEET, 4326, { resolvedSourceCrs: svc.current() }, inMetres);
    expect(r.report.ok, errorOf(r)).toBe(true);
    // The Inspector confirms the code of the file, and the two units still disagree.
    svc.setOverride({ override: { epsg: 32615, kind: 'projected' }, detected: FEET, source: 'las-vlr' });
    expect(svc.current()).toMatchObject({ epsg: 32615, linearUnit: 'unknown' });
    expect(errorOf(move(FEET, 4326, { resolvedSourceCrs: svc.current() }))).toContain(BOTH);
  });

  it('names a way that works for a file that gives no height unit', () => {
    const noHeights = crsFromGeoTiff(geoKeyPayload([[1024, 1], [3072, 32615], [3076, 9003]]), null, null);
    const refused = errorOf(move(noHeights, 4326, {}, inMetres))!;
    expect(refused).toContain(`${BOTH} If the code is right, export with Keep as LAS 1.2 and reproject that file.`);
    const kept = convertCloud(cloudWith(noHeights, inMetres), { format: 'las', crsMode: 'keep' });
    const reopened = crsFromGeoTiff(geoKeyPayload([...geoKeysOf(kept.file!.bytes)]), null, null);
    expect(move(reopened, 4326, {}, inMetres).report.ok).toBe(true);
    // Assign has no unit to write for the heights, so it is not named.
    expect(convertCloud(cloudWith(noHeights, inMetres), { format: 'las', crsMode: 'assign', targetEpsg: 32615 }).file).toBeNull();
    expect(refused).not.toContain('Assign');
    expect(errorOf(move(FEET, 4326))).toContain('export with Assign EPSG:32615 and reproject that file.');
  });

  it('says in Keep and Reproject that a code set in the Inspector has another unit than the file states', () => {
    const inspector = (detected: CrsInfo, epsg: number, kind: 'projected' | 'geographic' = 'projected') => {
      const svc = new CrsService(memoryPort());
      svc.resolveForScan({ name: 'survey.las', detected, source: 'las-vlr' });
      svc.setOverride({ override: { epsg, kind }, detected, source: 'las-vlr' });
      return svc.current();
    };
    const messages = (detected: CrsInfo, epsg: number, more: Partial<ConvertOptions>): string[] =>
      convertCloud(cloudWith(detected, inMetres), { format: 'las', resolvedSourceCrs: inspector(detected, epsg), ...more }).report.log.map((l) => `${l.level}: ${l.message}`);
    const said = 'warn: EPSG:26915 is defined in metres, but the source gives its coordinates in US survey feet. The code was set in the Inspector, and the coordinates are read in its unit.';
    const baseInFeet = crsFromGeoTiff(geoKeyPayload([[1024, 1], [2048, 4269], [3076, 9003], [4099, 9003]]), null, null);
    for (const detected of [FEET, baseInFeet]) for (const more of [{ crsMode: 'keep' }, { crsMode: 'reproject', targetEpsg: 4326 }] as const) {
      expect(messages(detected, 26915, more), more.crsMode).toContain(said);
    }
    // A file in the same unit, and one that states no unit of its own, have nothing to disagree with.
    const metres = crsFromGeoTiff(geoKeyPayload([[1024, 1], [3072, 32614], [3076, 9001], [4099, 9001]]), null, null);
    const silent = crsFromGeoTiff(geoKeyPayload([[1024, 1], [3072, 2229], [4099, 9003]]), null, null);
    for (const detected of [metres, silent]) expect(messages(detected, 26915, { crsMode: 'keep' }).join('\n')).not.toContain('set in the Inspector, and');
  });

  it('has no objection to a code with no unit beside it, or to a target that is the source code', () => {
    const keys = (...list: [number, number][]): CrsInfo => crsFromGeoTiff(geoKeyPayload(list), null, null);
    for (const [crs, origin] of [
      [crsFromEpsg(32615), [500000, 4000000, 100]], [keys([1024, 1], [3072, 32615]), [500000, 4000000, 100]],
      [keys([1024, 2], [2048, 4326], [4099, 9001]), [-93, 36, 100]], [keys([1024, 2], [2048, 4326], [3076, 9001], [4099, 9001]), [-93, 36, 100]],
    ] as [CrsInfo, [number, number, number]][]) {
      const r = convertCloud(cloudWith(crs, origin), { format: 'xyz', crsMode: 'reproject', targetEpsg: 26915 });
      expect(r.report.ok, `${crs.name} ${errorOf(r)}`).toBe(true);
    }
    expect(move(FEET, 32615).report).toMatchObject({ ok: true, crsNote: expect.stringContaining('reproject skipped') });
  });

  it('is open to a file written by Assign with the same code, which states the unit of the code', () => {
    const { file, report } = convertCloud(cloudWith(FEET, inMetres), { format: 'las', crsMode: 'assign', targetEpsg: 32615 });
    expect(report.ok).toBe(true);
    const keys = geoKeysOf(file!.bytes);
    const reopened = crsFromGeoTiff(geoKeyPayload([...keys]), null, null);
    expect(move(reopened, 4326, {}, inMetres).report.ok).toBe(true);
  });

  it('has no source code in feet to move, since every projected definition held is in metres', () => {
    for (let code = 1024; code < 32768; code++) {
      const def = epsgToProj4(code);
      if (def && !/\+proj=(longlat|geocent)/.test(def)) expect(def, `EPSG:${code}`).not.toMatch(/\+units=(?!m\b)|\+to_meter/);
    }
  });
});

describe('convertCloud: a reprojection of points that cannot be where the source code puts them', () => {
  /** A record with the code and heights in metres. */
  const recordOf = (epsg: number): CrsInfo => crsFromGeoTiff(geoKeyPayload([[1024, epsg < 5000 ? 2 : 1], [epsg < 5000 ? 2048 : 3072, epsg], [4099, 9001]]), null, null);
  const move = (epsg: number, at: [number, number, number], targetEpsg: number, extra: Partial<ConvertOptions> = {}): ReturnType<typeof convertCloud> =>
    convertCloud(cloudWith(recordOf(epsg), at), { format: 'xyz', crsMode: 'reproject', targetEpsg, ...extra });

  it.each([
    ['WGS 84', 32612], ['NAD83', 26912], ['NAD83(2011)', 6341], ['ETRS89', 25833], ['GDA94, in the south', 28355],
  ] as const)('is refused for a site grid under a UTM code on %s, and nothing is written', (_datum, epsg) => {
    for (const format of ['xyz', 'las', 'las14'] as const) for (const target of [4326, 3857]) {
      const r = move(epsg, [1000, 2000, 100], target, { format });
      expect(r.file, `${format} ${target}`).toBeNull();
      expect(errorOf(r), `${format} ${target}`).toMatch(
        /^Reproject refused: Easting 1000, northing 2000 is outside the UTM grid range: both are within 20 km of 0, as in a site grid or in degrees, so these coordinates don't match the declared UTM zone\. Set the coordinate system the points are in, in the Inspector, and reproject in the Export tab\.$/,
      );
    }
  });

  it('is refused for a grid in feet under a UTM code', () => {
    expect(errorOf(move(32612, [1_443_566, 12_775_565, 0], 4326))).toMatch(/^Reproject refused: Northing 12775565 is outside the UTM grid range/);
  });

  it('is refused for metres under a longitude and latitude code', () => {
    const r = move(4326, [500_000, 4_000_000, 0], 32611);
    expect(r.file).toBeNull();
    expect(errorOf(r)).toMatch(/^Reproject refused: x 500000 to 500030 and y 4000000 to 4000040 are not longitude and latitude, and EPSG:4326 is in degrees\. Set the coordinate system the points are in, in the Inspector/);
    const svc = new CrsService(memoryPort());
    svc.resolveForScan({ name: 'survey.las', detected: recordOf(4326), source: 'las-vlr' });
    svc.setOverride({ override: { epsg: 32611, kind: 'projected' }, detected: recordOf(4326), source: 'las-vlr' });
    const [lon, lat] = firstPoint(move(4326, [500_000, 4_000_000, 0], 4326, { resolvedSourceCrs: svc.current() }).file);
    expect(lon).toBeCloseTo(-117, 6);
    expect(lat).toBeCloseTo(36.1447181, 6);
  });

  it('is refused for a typed code the points cannot be in, and goes through for one they can', () => {
    const typed = (at: [number, number, number]): ReturnType<typeof convertCloud> =>
      convertCloud(cloudWith(null, at), { format: 'xyz', crsMode: 'reproject', sourceEpsg: 32611, targetEpsg: 4326 });
    expect(errorOf(typed([1000, 2000, 0]))).toMatch(/^Reproject refused: Easting 1000, .* Give the EPSG code of the system the points are in\.$/);
    expect(typed([500_000, 4_000_000, 0]).file).not.toBeNull();
  });

  it('goes through for a scan with a row of zeros beside points in the zone', () => {
    const cloud = new PointCloud({
      positions: Float32Array.from([440_830, 3_895_416, 10, 0, 0, 0]), origin: [0, 0, 0], sourceFormat: 'xyz', name: 'site.xyz', metadata: { crs: crsFromEpsg(32612) },
    });
    const [lon, lat] = firstPoint(convertCloud(cloud, { format: 'xyz', crsMode: 'reproject', targetEpsg: 4326 }).file);
    expect(lon).toBeCloseTo(-111.65, 4);
    expect(lat).toBeCloseTo(35.2, 4);
  });

  it('is refused when most points cannot be there, whatever a stray row holds', () => {
    const rows = (epsg: number, xyz: number[], targetEpsg: number): ReturnType<typeof convertCloud> => convertCloud(new PointCloud({
      positions: Float32Array.from(xyz), origin: [0, 0, 0], sourceFormat: 'xyz', name: 'site.xyz', metadata: { crs: recordOf(epsg) },
    }), { format: 'xyz', crsMode: 'reproject', targetEpsg });
    // A grid in feet under a UTM code, and a row of zeros.
    const feet = rows(32612, [2_500_000, 700_000, 10, 2_500_100, 700_100, 11, 2_500_200, 700_050, 12, 0, 0, 0], 4326);
    expect(feet.file).toBeNull();
    expect(errorOf(feet)).toMatch(/^Reproject refused: Easting 2500000 is outside the UTM grid range/);
    // Metres under a code in degrees, and a row of zeros.
    const metres = rows(4326, [500_000, 4_100_000, 10, 500_010, 4_100_010, 11, 0, 0, 0], 32612);
    expect(metres.file).toBeNull();
    expect(errorOf(metres)).toMatch(/^Reproject refused: x 0 to 500010 and y 0 to 4100010 are not longitude and latitude, and EPSG:4326 is in degrees\./);
    // A site grid with one corner near 0, under a code in degrees.
    const site = rows(4326, [0.5, 0.25, 10, 410, 0.25, 11, 410, 280, 12, 0.5, 280, 13], 32612);
    expect(site.file).toBeNull();
    expect(errorOf(site)).toMatch(/^Reproject refused: x 0\.5 to 410 and y 0\.25 to 280 are not longitude and latitude/);
  });

  it('goes through for longitudes from 0 to 360, and for national data in one zone', () => {
    const [x] = firstPoint(move(4326, [249, 36, 0], 32612).file);
    expect(x).toBeCloseTo(500_000, 3);
    expect(move(25833, [-80_000, 7_000_000, 0], 4326).file).not.toBeNull();
  });

  it('does not concern Keep, Assign or a target that is the source code', () => {
    const cloud = cloudWith(crsFromEpsg(32612), [1000, 2000, 100]);
    expect(convertCloud(cloud, { format: 'xyz', crsMode: 'keep' }).file).not.toBeNull();
    expect(convertCloud(cloud, { format: 'xyz', crsMode: 'assign', targetEpsg: 32613 }).file).not.toBeNull();
    expect(convertCloud(cloud, { format: 'xyz', crsMode: 'reproject', targetEpsg: 32612 }).file).not.toBeNull();
  });
});
