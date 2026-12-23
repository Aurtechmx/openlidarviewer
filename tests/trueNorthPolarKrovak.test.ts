/**
 * trueNorthPolarKrovak.test.ts: true north on polar stereographic and Krovak
 * East North systems given by WKT with no EPSG code, against PROJ 9.8.1.
 *
 * helpers/polarKrovakWkt.ts holds the WKT strings, PROJ's figures and the
 * commands they come from.
 */
import { describe, it, expect } from 'vitest';
import proj4 from 'proj4';
import { trueNorthFromGridDeg, hasProjectionFor } from '../src/export/sheetKit/trueNorth';
import { polarOrKrovakDefinition } from '../src/export/sheetKit/polarKrovakWkt';
import { convergenceSentence, gridConvergenceAt } from '../src/geo/gridConvergence';
import { scanConvergence, northFrameOf } from '../src/app/scanConvergence';
import { sheetTrueNorth } from '../src/export/sheetKit/sheetInputs';
import { reliefNorthNote } from '../src/ui/analyseSurfaceTiles';
import { CrsService } from '../src/geo/CrsService';
import { crsFromWkt } from '../src/io/crs';
import { POLAR_KROVAK } from './helpers/polarKrovakWkt';

const byId = (id: string) => POLAR_KROVAK.find((r) => r.id === id)!;
/** The difference of two directions in degrees, across the ±180 seam. */
const turn = (a: number, b: number): number => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
/** `from` replaced once by `to`; the text must hold it. */
const swap = (wkt: string, from: string, to: string): string => {
  expect(wkt).toContain(from);
  return wkt.replace(from, to);
};

const CASES = POLAR_KROVAK.flatMap((r) => [
  [`${r.id}, WKT1 GDAL`, r.gdal, r] as const,
  [`${r.id}, WKT1 ESRI`, r.esri, r] as const,
  [`${r.id}, WKT2:2019`, r.wkt2, r] as const,
]);

describe('polar stereographic and Krovak East North from WKT agree with PROJ', () => {
  it('the WKTs hold no authority code', () => {
    for (const [, wkt] of CASES) expect(wkt).not.toMatch(/AUTHORITY\[|[,[]ID\[/);
  });

  it.each(CASES)('%s: true north within 1e-6°', (_id, wkt, ref) => {
    expect(hasProjectionFor(null, wkt)).toBe(true);
    for (const [, , e, n, projConvergence] of ref.rows) {
      const deg = trueNorthFromGridDeg(null, e, n, wkt);
      expect(deg).not.toBeNull();
      expect(turn(deg!, -projConvergence)).toBeLessThan(1e-6);
    }
  });

  it.each(CASES)('%s: position within 0.2 mm forward and 1e-7° inverse', (_id, wkt, ref) => {
    const own = polarOrKrovakDefinition(wkt)!;
    const ellipsoid = own.def.match(/\+(?:a|b|rf)=\S+/g)!.join(' ');
    const conv = proj4(`+proj=longlat ${ellipsoid} +no_defs`, own.def);
    for (const [lon, lat, e, n] of ref.rows) {
      const fromPm = lon + (ref.fromPrimeMeridian ?? 0);
      const [x, y] = conv.forward([fromPm, lat]);
      expect(Math.abs(x - e * own.toMetre)).toBeLessThan(2e-4);
      expect(Math.abs(y - n * own.toMetre)).toBeLessThan(2e-4);
      const [bLon, bLat] = conv.inverse([e * own.toMetre, n * own.toMetre]);
      expect(turn(bLon, fromPm)).toBeLessThan(1e-7);
      expect(Math.abs(bLat - lat)).toBeLessThan(1e-8);
    }
  });

  it('Krovak with a false origin: PROJ gives E -639379.5244, N -1124196.6431 at (16, 49.5)', () => {
    let wkt = swap(byId('EPSG:5514').wkt2, 'PARAMETER["False easting",0', 'PARAMETER["False easting",1000');
    wkt = swap(wkt, 'PARAMETER["False northing",0', 'PARAMETER["False northing",2000');
    expect(Math.abs(trueNorthFromGridDeg(null, -639379.5244, -1124196.6431, wkt)! - 6.62990108)).toBeLessThan(1e-6);
  });

  it('gives true north on the side of the meridian: the pole lies up the grid on lon 0 of EPSG:3995 and right of it on lon -90', () => {
    const { wkt2 } = byId('EPSG:3995');
    expect(trueNorthFromGridDeg(null, 0, -1000000, wkt2)).toBeCloseTo(0, 6);
    expect(trueNorthFromGridDeg(null, -1000000, 0, wkt2)).toBeCloseTo(90, 6);
    // In the south, true north points away from the pole.
    expect(trueNorthFromGridDeg(null, 1000000, 0, byId('EPSG:3031').wkt2)).toBeCloseTo(90, 6);
  });
});

describe('axes and spellings read as the same grid', () => {
  const south = byId('EPSG:3031');
  const [, , e, n] = south.rows[0]!;
  const axes = (a: string): string => `${south.gdal.slice(0, -1)},${a}]`;

  it.each([
    'AXIS["Easting",UNKNOWN],AXIS["Northing",UNKNOWN]',
    'AXIS["Easting",NORTH],AXIS["Northing",NORTH]',
    'AXIS["Easting",EAST],AXIS["Northing",NORTH]',
    'AXIS["Northing",NORTH],AXIS["Easting",EAST]',
  ])('WKT1 with %s', (a) => {
    expect(trueNorthFromGridDeg(null, e, n, axes(a))).toBeCloseTo(30, 6);
  });

  it('WKT1 with a scale factor of 1 beside a standard parallel', () => {
    const wkt = swap(south.gdal, 'PARAMETER["false_easting"', 'PARAMETER["scale_factor",1],PARAMETER["false_easting"');
    expect(trueNorthFromGridDeg(null, e, n, wkt)).toBeCloseTo(30, 6);
  });

  // `proj -V` on the two WKTs with the scale factor gives convergence -30 at (30, -75) and (-75, 72).
  it('the ESRI pole names with a scale factor of 1 beside the standard parallel', () => {
    for (const { esri, rows } of [south, byId('EPSG:3413')]) {
      const wkt = swap(esri, 'PARAMETER["Standard_Parallel_1"', 'PARAMETER["Scale_Factor",1.0],PARAMETER["Standard_Parallel_1"');
      expect(polarOrKrovakDefinition(wkt)).toEqual(polarOrKrovakDefinition(esri));
      expect(trueNorthFromGridDeg(null, rows[0]![2], rows[0]![3], wkt)).toBeCloseTo(30, 6);
    }
  });

  it('WKT2 polar axes along the meridians of the central meridian, or both along those of central meridian 0', () => {
    const { wkt2, rows } = byId('EPSG:3413');
    const [, , x, y] = rows[0]!;
    const zero = swap(swap(wkt2, 'south,MERIDIAN[45,', 'south,MERIDIAN[90,'), 'south,MERIDIAN[135,', 'south,MERIDIAN[180,');
    for (const wkt of [wkt2, zero]) expect(trueNorthFromGridDeg(null, x, y, wkt)).toBeCloseTo(30, 6);
  });

  it('a degree written with fewer digits', () => {
    const wkt = swap(south.gdal, 'UNIT["degree",0.0174532925199433]', 'UNIT["degree",0.0174532925]');
    expect(trueNorthFromGridDeg(null, e, n, wkt)).toBeCloseTo(30, 6);
  });

  it('a compound CRS', () => {
    const wkt = `COMPD_CS["x",${south.gdal},VERT_CS["h",VERT_DATUM["d",2005],UNIT["metre",1],AXIS["Up",UP]]]`;
    expect(trueNorthFromGridDeg(null, e, n, wkt)).toBeCloseTo(30, 6);
  });
});

describe('a polar stereographic or Krovak WKT that is not certain gets no figure', () => {
  const north = byId('EPSG:3413');
  const ups = byId('EPSG:5041');
  const krovak = byId('EPSG:5514');
  const refused = (wkt: string): void => {
    expect(polarOrKrovakDefinition(wkt)).toBeNull();
    expect(hasProjectionFor(null, wkt)).toBe(false);
  };

  it('no latitude of origin, standard parallel or central meridian', () => {
    refused(swap(north.gdal, 'PARAMETER["latitude_of_origin",70],', ''));
    refused(swap(north.esri, ',PARAMETER["Standard_Parallel_1",70.0]', ''));
    refused(swap(north.gdal, 'PARAMETER["central_meridian",-45],', ''));
  });

  it('an unknown, repeated or non-numeric parameter', () => {
    const at = 'PARAMETER["false_easting",0]';
    refused(swap(north.gdal, at, `${at},PARAMETER["rotation_angle",10]`));
    refused(swap(north.gdal, at, `${at},PARAMETER["standard_parallel_1",70]`));
    refused(swap(north.gdal, at, `${at},PARAMETER["central_meridian",0]`));
    refused(swap(north.gdal, '"latitude_of_origin",70', '"latitude_of_origin","70"'));
  });

  it('a pole that does not match its latitude, or a latitude with no pole', () => {
    refused(swap(north.esri, '"Standard_Parallel_1",70.0', '"Standard_Parallel_1",-70.0'));
    refused(swap(byId('EPSG:3031').esri, '"Standard_Parallel_1",-71.0', '"Standard_Parallel_1",71.0'));
    refused(swap(north.gdal, '"latitude_of_origin",70', '"latitude_of_origin",0'));
    refused(swap(north.gdal, '"latitude_of_origin",70', '"latitude_of_origin",91'));
    refused(swap(ups.wkt2, '"Latitude of natural origin",90', '"Latitude of natural origin",80'));
    refused(swap(byId('EPSG:32661').esri, '"Latitude_Of_Origin",90.0', '"Latitude_Of_Origin",70.0'));
  });

  it('a standard parallel with a scale factor other than 1', () => {
    refused(swap(north.gdal, 'PARAMETER["false_easting"', 'PARAMETER["scale_factor",0.97],PARAMETER["false_easting"'));
    for (const { esri } of [north, byId('EPSG:3031')]) {
      refused(swap(esri, 'PARAMETER["Standard_Parallel_1"', 'PARAMETER["Scale_Factor",0.994],PARAMETER["Standard_Parallel_1"'));
    }
  });

  it('polar axes in another orientation', () => {
    const { gdal } = north;
    refused(`${gdal.slice(0, -1)},AXIS["Easting",WEST],AXIS["Northing",NORTH]]`);
    refused(`${gdal.slice(0, -1)},AXIS["Easting",EAST],AXIS["Easting",EAST]]`);
    refused(`${gdal.slice(0, -1)},AXIS["Easting",EAST],AXIS["Northing",UP]]`);
    refused(swap(north.wkt2, 'AXIS["easting (X)",south,MERIDIAN[45,', 'AXIS["easting (X)",south,MERIDIAN[-135,'));
    refused(swap(north.wkt2, 'AXIS["easting (X)",south', 'AXIS["easting (X)",north'));
  });

  it('polar axes that follow two different central meridians', () => {
    refused(swap(north.wkt2, 'south,MERIDIAN[135,', 'south,MERIDIAN[180,'));
    refused(swap(north.wkt2, 'south,MERIDIAN[45,', 'south,MERIDIAN[90,'));
    // Central meridian 180 with easting along 90 and northing along 0: a left-handed pair.
    const at180 = swap(north.wkt2, 'PARAMETER["Longitude of origin",-45', 'PARAMETER["Longitude of origin",180');
    refused(swap(swap(at180, 'south,MERIDIAN[45,', 'south,MERIDIAN[90,'), 'south,MERIDIAN[135,', 'south,MERIDIAN[0,'));
  });

  it('axes in two units, a base CRS in grads, a definition in an extension, cut-off text', () => {
    refused(swap(north.wkt2, 'ORDER[2],LENGTHUNIT["metre",1]', 'ORDER[2],LENGTHUNIT["foot",0.3048]'));
    refused(swap(north.gdal, 'UNIT["degree",0.0174532925199433]', 'UNIT["grad",0.015707963267949]'));
    refused(`${north.gdal.slice(0, -1)},EXTENSION["PROJ4","+proj=stere +lat_0=90"]]`);
    refused(north.gdal.slice(0, -1));
  });

  it('Krovak in the south and west orientated form, by axes, by the ESRI parameters, or with neither stated', () => {
    refused(swap(krovak.gdal, ',AXIS["Easting",EAST],AXIS["Northing",NORTH]', ''));
    refused(swap(krovak.gdal, 'AXIS["Easting",EAST],AXIS["Northing",NORTH]', 'AXIS["X",SOUTH],AXIS["Y",WEST]'));
    refused(swap(swap(krovak.esri, '"X_Scale",-1.0', '"X_Scale",1.0'), '"XY_Plane_Rotation",90.0', '"XY_Plane_Rotation",0.0'));
    refused(swap(krovak.esri, ',PARAMETER["XY_Plane_Rotation",90.0]', ''));
    refused(swap(krovak.wkt2, 'METHOD["Krovak (North Orientated)"]', 'METHOD["Krovak"]'));
  });

  it('Krovak on another ellipsoid or cone', () => {
    refused(swap(krovak.gdal, '6377397.155,299.1528128', '6378137,298.257222101'));
    refused(swap(krovak.gdal, '"azimuth",30.2881397527778', '"azimuth",31'));
    refused(swap(krovak.gdal, '"pseudo_standard_parallel_1",78.5', '"pseudo_standard_parallel_1",77'));
  });

  it('polar stereographic variant C and modified Krovak are left to the general reader, which refuses them', () => {
    for (const wkt of [
      swap(north.wkt2, 'Polar Stereographic (variant B)', 'Polar Stereographic (variant C)'),
      swap(krovak.wkt2, 'Krovak (North Orientated)', 'Krovak Modified (North Orientated)'),
    ]) {
      expect(polarOrKrovakDefinition(wkt)).toBeUndefined();
      expect(hasProjectionFor(null, wkt)).toBe(false);
    }
  });
});

describe('at and near the pole', () => {
  it('gives no angle at the pole or within 0.1° of it, and says why', () => {
    const { wkt2 } = byId('EPSG:3031');
    expect(trueNorthFromGridDeg(null, 0, 0, wkt2)).toBeNull();
    expect(trueNorthFromGridDeg(null, 5000, 0, wkt2)).toBeNull();
    // 0.1° of latitude is about 10.9 km on this grid.
    expect(trueNorthFromGridDeg(null, 12000, 0, wkt2)).toBeCloseTo(90, 6);
    expect(convergenceSentence(gridConvergenceAt({ kind: 'projected', epsg: 3031, wkt: wkt2, upIsZ: true, centre: { x: 0, y: 0 } })))
      .toBe('No grid convergence figure: the scan centre does not convert in this projection or is within 0.1° of a pole.');
  });
});

describe('the readouts state the angle of a polar or Krovak scan', () => {
  it.each([
    ['EPSG:3031', 0, 'True north is 30.00° east of grid north at the scan centre.'],
    ['EPSG:3413', 2, 'True north is 145.00° west of grid north at the scan centre.'],
    ['EPSG:5514', 0, 'True north is 6.63° east of grid north at the scan centre.'],
  ] as const)('%s with no code, from the WKT of the file to the view cube, sheet and relief tile', (id, row, sentence) => {
    const { gdal, wkt2, rows } = byId(id);
    const [, , e, n, projConvergence] = rows[row]!;
    for (const wkt of [gdal, wkt2]) {
      const svc = new CrsService({ get: () => undefined, set: () => {}, clear: () => {} });
      svc.resolveForScan({ name: 's.las', detected: crsFromWkt(wkt), source: 'las-vlr' });
      const frame = northFrameOf(svc);
      expect(frame.kind).toBe('projected');
      expect(frame.epsg).toBeNull();
      const c = scanConvergence({ crs: () => frame, sceneOrigin: () => [e, n, 0], sceneBounds: () => [-1, -1, 0, 1, 1, 0], upIsZ: () => true });
      expect(convergenceSentence(c)).toBe(sentence);
      const bbox = { minX: -10, minY: -10, maxX: 10, maxY: 10 };
      expect(turn(sheetTrueNorth({}, bbox, { x: e, y: n }, 'z', wkt)!.convergenceDeg, -projConvergence)).toBeLessThan(1e-6);
      const dtm = { cols: 100, rows: 50, cellSizeM: 2, originH1: -100, originH2: -50 };
      expect(reliefNorthNote(dtm, { worldOrigin: { x: e, y: n }, sceneUpAxis: 'z', crs: { kind: frame.kind }, wkt })).toBe(sentence);
    }
  });
});
