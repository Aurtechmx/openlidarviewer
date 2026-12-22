/**
 * exportLas14WktGdalReadBack.test.ts: a scan that carries only GeoTIFF keys, written
 * as LAS 1.4, read by GDAL and pyproj from the WKT record in the file.
 *
 * One code for each projection method the WKT table holds. The WKT must read
 * back as the same EPSG code, unit and projection as the code itself gives in
 * the same library, and the coordinates must be those of the source and of the
 * LAS 1.2 file of the same scan. Then every projected code held: a position in
 * its area of use must land on the same x and y through the WKT as through the
 * code.
 */

import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { convertCloud } from '../src/convert/convertCloud';
import { writeLas } from '../src/convert/writeLas';
import { epsgCrsKind } from '../src/convert/epsg';
import { metresPerLinearUnit } from '../src/io/crs';
import { projectedWktCodes, wktForEpsg } from '../src/io/epsgWkt';
import { parseLasHeader } from '../src/io/lasHeader';
import { PointCloud } from '../src/model/PointCloud';
import { GDAL_PYTHON, gdalPythonEnv, requireGdalTools } from './helpers/requireGdal';

/** Code and the PROJECTION its WKT1 names. */
const CASES: ReadonlyArray<readonly [number, string]> = [
  [26945, 'Lambert_Conformal_Conic_2SP'],
  [2229, 'Lambert_Conformal_Conic_2SP'],
  [2256, 'Lambert_Conformal_Conic_2SP'],
  [2222, 'Transverse_Mercator'],
  [2236, 'Transverse_Mercator'],
  [6677, 'Transverse_Mercator'],
  [2048, 'Transverse_Mercator_South_Orientated'],
  [28992, 'Oblique_Stereographic'],
  [2056, 'Hotine_Oblique_Mercator_Azimuth_Center'],
  [3078, 'Hotine_Oblique_Mercator'],
  [26731, 'Hotine_Oblique_Mercator'],
  [27572, 'Lambert_Conformal_Conic_1SP'],
  [3068, 'Cassini_Soldner'],
  [3005, 'Albers_Conic_Equal_Area'],
  [3395, 'Mercator_1SP'],
  [3388, 'Mercator_2SP'],
  [3031, 'Polar_Stereographic'],
  [3035, 'Lambert_Azimuthal_Equal_Area'],
  [3295, 'Azimuthal_Equidistant'],
  [6933, 'Cylindrical_Equal_Area'],
  [4087, 'Equirectangular'],
  [5514, 'Krovak'],
  [5880, 'Polyconic'],
  [29701, 'Laborde_Oblique_Mercator'],
  [27200, 'New_Zealand_Map_Grid'],
  [31300, 'Lambert_Conformal_Conic_2SP_Belgium'],
];

const UNIT_KEY = { metre: 9001, foot: 9002, 'us-survey-foot': 9003 } as const;
const XYZ = { x: [600000.123, 600010.456, 600030.789], y: [200000.001, 200020.002, 200005.003], z: [100.25, 101.5, 102.75] };

/** The scan as opened from a LAS 1.2 file that holds only GeoKeys. */
function geoKeyScan(code: number): PointCloud {
  const unit = epsgCrsKind(code).unit as keyof typeof UNIT_KEY;
  const source = writeLas(
    { count: 3, x: Float64Array.from(XYZ.x), y: Float64Array.from(XYZ.y), z: Float64Array.from(XYZ.z) },
    { epsg: code, linearUnitCode: UNIT_KEY[unit] },
  );
  const crs = parseLasHeader(source.slice().buffer as ArrayBuffer).crs!;
  expect(crs.wkt).toBeUndefined();
  return new PointCloud({
    positions: Float32Array.from(XYZ.x.flatMap((x, i) => [x - 600000, XYZ.y[i] - 200000, XYZ.z[i]])),
    origin: [600000, 200000, 0],
    sourceFormat: 'las',
    name: `${code}.las`,
    metadata: { crs },
  });
}

/** The coordinates a reader reconstructs from the records. */
function coordinates(bytes: Uint8Array): number[][] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = v.getUint32(96, true);
  const step = v.getUint16(105, true);
  return [0, 1, 2].map((i) => [0, 1, 2].map((a) =>
    v.getInt32(start + i * step + a * 4, true) * v.getFloat64(131 + a * 8, true) + v.getFloat64(155 + a * 8, true)));
}

/** The OGC WKT record of a LAS 1.4 file. */
function wktRecord(bytes: Uint8Array): string {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = v.getUint16(94, true);
  for (let i = 0; i < v.getUint32(100, true); i++) {
    const len = v.getUint16(p + 20, true);
    if (v.getUint16(p + 18, true) === 2112) return new TextDecoder().decode(bytes.subarray(p + 54, p + 53 + len));
    p += 54 + len;
  }
  throw new Error('no WKT record');
}

const READER = `
import json, sys, warnings
warnings.filterwarnings('ignore')
from osgeo import osr
import pyproj
osr.UseExceptions()
out = {}
def proj4(c):
    d = c.to_dict()
    d.pop('towgs84', None)
    return d
for code, wkt in json.load(sys.stdin).items():
    s = osr.SpatialReference(); s.ImportFromWkt(wkt)
    ref = osr.SpatialReference(); ref.ImportFromEPSG(int(code))
    c = pyproj.CRS.from_wkt(wkt)
    out[code] = {
        'gdalCode': s.GetAuthorityName(None) + ':' + s.GetAuthorityCode(None),
        'gdalUnit': s.GetLinearUnits(),
        'gdalRefUnit': ref.GetLinearUnits(),
        'pyprojCode': ':'.join(c.to_authority(min_confidence=0) or ()) if not c.to_json_dict().get('id') else '%(authority)s:%(code)s' % c.to_json_dict()['id'],
        'sameProjection': proj4(c) == proj4(pyproj.CRS.from_epsg(int(code))),
    }
json.dump(out, sys.stdout)
`;

/**
 * Projects one position per code through the code and through the WKT, each
 * from its own base CRS, and lists the codes that differ by a millimetre or
 * more. Codes this PROJ release does not know are counted apart.
 */
const PLACE = `
import json, sys, warnings
warnings.filterwarnings('ignore')
from pyproj import CRS, Transformer
from pyproj.exceptions import CRSError
compared, unknown, moved = 0, [], []
def place(crs, lon, lat):
    return Transformer.from_crs(crs.geodetic_crs, crs, always_xy=True).transform(lon, lat)
for code, wkt in json.load(sys.stdin).items():
    try:
        ref = CRS.from_epsg(int(code))
    except CRSError:
        unknown.append(int(code))
        continue
    a = ref.area_of_use
    east = a.east if a.east >= a.west else a.east + 360
    lon = ((a.west + east) / 2 + 180) % 360 - 180 + 0.1
    lat = max(-89, min(89, (a.south + a.north) / 2)) + 0.1
    compared += 1
    if not all(abs(p - q) < 1e-3 for p, q in zip(place(ref, lon, lat), place(CRS.from_wkt(wkt), lon, lat))):
        moved.append(int(code))
json.dump({'compared': compared, 'unknown': unknown, 'moved': moved}, sys.stdout)
`;

const HAS_GDAL = requireGdalTools(['python3 osgeo.gdal + numpy', 'python3 pyproj']);

describe('LAS 1.4 from a GeoKey-only scan', () => {
  const written = new Map(CASES.map(([code]) => {
    const scan = geoKeyScan(code);
    const las14 = convertCloud(scan, { format: 'las14', crsMode: 'keep' });
    const las12 = convertCloud(scan, { format: 'las', crsMode: 'keep' });
    return [code, { las14, las12 }] as const;
  }));

  it.each(CASES)('EPSG:%i (%s) is written with its WKT and unmoved coordinates', (code, projection) => {
    const { las14, las12 } = written.get(code)!;
    expect(las14.report.log.filter((l) => l.level === 'error')).toEqual([]);
    const bytes = las14.file!.bytes;
    const wkt = wktRecord(bytes);
    expect(wkt).toContain(`PROJECTION["${projection}"]`);
    expect(wkt.endsWith(`AUTHORITY["EPSG","${code}"]]`)).toBe(true);
    const got = coordinates(bytes);
    expect(got).toEqual(coordinates(las12.file!.bytes));
    got.forEach((p, i) => [XYZ.x[i], XYZ.y[i], XYZ.z[i]].forEach((want, a) => expect(Math.abs(p[a] - want)).toBeLessThan(0.0011)));
  });

  it.skipIf(!HAS_GDAL)('GDAL and pyproj read each WKT as the same code, unit and projection', () => {
    const input = Object.fromEntries([...written].map(([code, w]) => [code, wktRecord(w.las14.file!.bytes)]));
    const run = spawnSync(GDAL_PYTHON, ['-I', '-c', READER], { input: JSON.stringify(input), encoding: 'utf8', env: gdalPythonEnv(), maxBuffer: 16 * 1024 * 1024 });
    expect(run.stderr).toBe('');
    const read = JSON.parse(run.stdout) as Record<string, Record<string, unknown>>;
    for (const [code] of CASES) {
      const r = read[code];
      expect([r.gdalCode, r.pyprojCode, r.sameProjection], `EPSG:${code}`).toEqual([`EPSG:${code}`, `EPSG:${code}`, true]);
      const factor = metresPerLinearUnit(epsgCrsKind(code).unit as 'metre');
      expect(Math.abs((r.gdalUnit as number) - factor), `EPSG:${code}`).toBeLessThan(1e-12);
      expect(r.gdalRefUnit, `EPSG:${code}`).toBe(r.gdalUnit);
    }
  });

  it.skipIf(!HAS_GDAL)('every projected WKT places a position where its code does', () => {
    const input = JSON.stringify(Object.fromEntries(projectedWktCodes().map((c) => [c, wktForEpsg(c)])));
    const run = spawnSync(GDAL_PYTHON, ['-I', '-c', PLACE], { input, encoding: 'utf8', env: gdalPythonEnv(), maxBuffer: 16 * 1024 * 1024 });
    expect(run.stderr).toBe('');
    const read = JSON.parse(run.stdout) as { compared: number; unknown: number[]; moved: number[] };
    expect(read.moved).toEqual([]);
    expect(read.compared).toBeGreaterThan(5000);
  }, 120_000);

  // Both count south and west; their WKT1 has no AXIS clause and reads as east and north.
  it.each([8044, 8045])('EPSG:%i is refused, and XYZ gets no .prj', (code) => {
    const scan = geoKeyScan(code);
    const las14 = convertCloud(scan, { format: 'las14', crsMode: 'keep' });
    expect(las14.file).toBeNull();
    expect(las14.report.log.map((l) => l.message).join(' ')).toContain('Choose LAS 1.2');
    expect(convertCloud(scan, { format: 'las', crsMode: 'keep' }).file).not.toBeNull();
    const xyz = convertCloud(scan, { format: 'xyz', crsMode: 'keep' });
    expect(xyz.file).not.toBeNull();
    expect(xyz.file?.prj).toBeUndefined();
  });
});
