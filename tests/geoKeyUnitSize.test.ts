/**
 * geoKeyUnitSize.test.ts: a scan whose GeoKeys give a unit that is neither
 * metres nor feet, by an EPSG unit code or by its own size in
 * ProjLinearUnitSizeGeoKey (3077). The unit is held to the EPSG code of the
 * scan, so no longitude and latitude is given for yards read as metres, and
 * Reproject refuses the same scan in the same words. A key that gives no size
 * leaves the unit to the code. The scans are read from LAS bytes and resolved
 * by the CRS service.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import type { ConvertOptions } from '../src/convert/types';
import { reprojectUnitProblem, sourceInEffect } from '../src/convert/sourceInEffect';
import { lonLatCrsRefusal, resolveLocalToLonLat } from '../src/export/lonLatMapper';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { opened, SF_2227, SF_FT, SF_M, SF_YARD, type CrsRecord, type Scan } from './support/unitConflictScans';

/** Every code for a length that is not metres or feet, and its metres (PROJ 9.8.1, `unit_of_measure` in proj.db, deprecated codes left out). */
const LENGTHS: readonly (readonly [number, number])[] = [
  [1025, 0.001], [1033, 0.01], [9005, 0.3047972654], [9014, 1.8288], [9030, 1852], [9031, 1.0000135965],
  [9033, 20.11684023368047], [9034, 0.2011684023368047], [9035, 1609.347218694438], [9036, 1000],
  [9037, 0.9143917962], [9038, 20.1166195164], [9039, 0.201166195164],
  [9040, 0.9143984146160287], [9041, 0.3047994715386762], [9042, 20.11676512155263], [9043, 0.2011676512155263],
  [9050, 0.9143992], [9051, 0.3047997333333333], [9052, 20.1167824], [9053, 0.201167824],
  [9060, 0.9143992042898124], [9061, 0.3047997347632708], [9062, 20.11678249437587], [9063, 0.2011678249437587],
  [9070, 0.3048008333333334], [9080, 0.3047995102481469], [9081, 0.30479841], [9082, 0.3047996], [9083, 0.3047995],
  [9084, 0.9143985307444408], [9085, 0.91439523], [9086, 0.9143988], [9087, 0.9143985],
  [9093, 1609.344], [9094, 0.3047997101815088], [9095, 0.3048007491], [9096, 0.9144], [9097, 20.1168], [9098, 0.201168],
  [9099, 0.914398], [9300, 0.3047993333333334], [9301, 20.116756], [9302, 0.20116756],
];

const keyed = (unit: number, doubles?: CrsRecord['doubles'], epsg = 26910): CrsRecord =>
  ({ keys: [[1024, 1], [3072, epsg], [3076, unit]], ...(doubles ? { doubles } : {}) });
/** A unit of the file's own, whose metres stand in 3077. */
const own = (metres: number, epsg?: number): CrsRecord => keyed(32767, [[3077, metres]], epsg);

const reproject = (scan: Scan, typed: number | null = null): string | null =>
  reprojectUnitProblem(sourceInEffect(scan.service.current(), typed, typed !== null, () => false), 4326);
/** Longitude and latitude of the scan origin, or why there is none. */
function placed(scan: Scan): readonly number[] | string {
  const m = resolveLocalToLonLat(scan.service.current()!, scan.cloud.origin);
  return m.ok ? m.map([0, 0, 0]).slice(0, 2) : m.reason;
}

describe('a unit key that gives another length than metres or feet', () => {
  it.each(LENGTHS)('3076=%i is a unit of %d m', async (code, metres) => {
    const scan = await opened(keyed(code), SF_YARD);
    for (const text of [lonLatCrsRefusal(scan.service.current()!), reproject(scan)]) {
      const size = /EPSG:26910 is defined in metres, but the source gives its coordinates in a unit of ([\d.]+) m\./.exec(text ?? '')?.[1];
      expect(Math.abs(Number(size) / metres - 1), String(text)).toBeLessThan(1e-9);
    }
  });

  it.each([['the code of the yard', keyed(9096)], ['a size of its own', own(0.9144)]])('yards by %s are not placed as metres, whoever gives the code', async (_name, record) => {
    const scan = await opened(record, SF_YARD);
    const refusal = 'EPSG:26910 is defined in metres, but the source gives its coordinates in a unit of 0.9144 m. If the code is right, export with Keep as LAS 1.2 and open that file. '
      + 'If the unit is right, reproject the scan to WGS 84 with PROJ, GDAL or PDAL, then open the result.';
    expect(placed(scan)).toBe(refusal);
    scan.service.setOverride({ override: { epsg: 26910, kind: 'projected' }, detected: scan.detected, source: 'las-vlr' });
    expect(placed(scan)).toBe(refusal);
    expect(reproject(scan, 26911)).toContain('Reproject refused: EPSG:26911 is defined in metres, but the source gives its coordinates in a unit of 0.9144 m.');
    // The measurements of the scan stay without a unit, as for any key that the code contradicts.
    expect(spatialContextFrom(scan.service.current()!)).toMatchObject({ linearUnit: 'unknown', metricClaimsPermitted: false });
  });

  it.each([['1 m under a code in metres', own(1), SF_M], ['0.3048006 m under a code in US survey feet', own(0.3048006, 2227), SF_2227]] as const)('a size of %s is no conflict', async (_name, record, at) => {
    const scan = await opened(record, at);
    expect(reproject(scan)).toBeNull();
    expect(String(placed(scan))).not.toContain('is defined in');
  });

  it.each([
    ['1 m', own(1, 2227), SF_M, 'EPSG:2227 is defined in US survey feet, but the source gives its coordinates in metres.', 'If the unit is right, set the coordinate system the points are in, in the Inspector.'],
    ['a US survey foot', own(1200 / 3937), SF_2227, 'EPSG:26910 is defined in metres, but the source gives its coordinates in US survey feet.', 'If the unit is right, reproject the scan'],
  ] as const)('a size of %s is that unit by name', async (_name, record, at, conflict, way) => {
    const text = String(placed(await opened(record, at)));
    expect(text).toContain(conflict);
    expect(text).toContain(way);
  });

  it('a scan in a unit of 1 m by its own size is placed and reprojected', async () => {
    const scan = await opened(own(1), SF_M);
    const [lon, lat] = placed(scan) as readonly number[];
    expect(Math.hypot(lon! + 122.4, lat! - 37.77)).toBeLessThan(1e-4);
    const { file, report } = convertCloud(scan.cloud, { format: 'xyz', crsMode: 'reproject', targetEpsg: 4326, resolvedSourceCrs: scan.service.current()!, allowSpectralLoss: true });
    expect(file, report.log.map((l) => l.message).join(' ')).not.toBeNull();
  });
});

describe('the converter', () => {
  const converted = (scan: Scan, opts: Partial<ConvertOptions>) => {
    const { file, report } = convertCloud(scan.cloud, { format: 'las', crsMode: 'keep', resolvedSourceCrs: scan.service.current()!, allowSpectralLoss: true, lossPolicy: { strict: false }, ...opts });
    return { file, log: report.log.map((l) => l.message), losses: (report.losses ?? []).map((l) => l.fieldCode) };
  };

  it.each([
    ['US survey feet', keyed(9003), SF_FT, 'US survey feet'], ['yards', keyed(9096), SF_YARD, 'a unit of 0.9144 m'], ['a unit of its own', own(0.9144), SF_YARD, 'a unit of 0.9144 m'],
  ] as const)('says that Keep as LAS 1.2 leaves out a unit key of %s', async (_name, record, at, named) => {
    const { file, log, losses } = converted(await opened(record, at), {});
    expect(file).not.toBeNull();
    expect(log).toContain(`No horizontal unit is written. EPSG:26910 is defined in metres, but the source gives its coordinates in ${named}.`);
    expect(losses).toContain('crs.unit.omitted');
  });

  it.each([['1 m', own(1)], ['1.0000001 m', own(1.0000001)]])('says nothing of a unit of %s, which the code states', async (_name, record) => {
    const { file, log, losses } = converted(await opened(record, SF_M), {});
    expect(file).not.toBeNull();
    expect(log.join(' ')).not.toContain('No horizontal unit is written');
    expect(losses).not.toContain('crs.unit.omitted');
  });

  it.each([['US survey feet', 9003], ['yards', 9096]])('says that an assigned code replaces a unit key of %s beside no code', async (_name, unit) => {
    const { file, log } = converted(await opened({ keys: [[1024, 1], [3076, unit], [4099, 9001]] }, SF_M), { crsMode: 'assign', targetEpsg: 26910 });
    expect(file).not.toBeNull();
    expect(log.filter((l) => l.startsWith('The horizontal unit the source states is replaced by that of NAD83 / UTM zone 10N'))).toHaveLength(1);
  });
});

describe('a unit key that gives no size leaves the unit to the code', () => {
  it.each([
    ['no unit', keyed(0)], ['a unit of angle', keyed(9102)], ['a code that is no unit', keyed(9999)], ['a unit of its own without a size', keyed(32767)],
    ['a size of 0', own(0)], ['a size below 0', own(-1)], ['a size that is no number', own(Number.NaN)],
    ['a size in a place the file does not have', { keys: [[1024, 1], [3072, 26910], [3076, 32767], [3077, 1]] }],
    ['no key at all', { keys: [[1024, 1], [3072, 26910]] }],
  ] as readonly (readonly [string, CrsRecord])[])('%s', async (_name, record) => {
    const [lon, lat] = placed(await opened(record, SF_M)) as readonly number[];
    expect(Math.hypot(lon! + 122.4, lat! - 37.77)).toBeLessThan(1e-4);
  });
});
