/**
 * lonLatGridShift.test.ts: the note a longitude/latitude export carries for a
 * projected grid whose definition holds a real datum shift to WGS 84: British
 * National Grid (EPSG:27700), CH1903+ / LV95 (EPSG:2056) and S-JTSK / Krovak
 * East North (EPSG:5514).
 *
 * Reference: PROJ 9.8.1 with the EPSG dataset v12.029. The shift parameters,
 * accuracy and area of use are from `projinfo -k operation EPSG:<op>` for
 * EPSG:1314, 1676 and 1623. Each position is the grid point taken to its own
 * datum (EPSG:<grid> to its base CRS) and then through that one operation.
 */
import { describe, it, expect } from 'vitest';
import { resolveLocalToLonLat, lonLatMapContext } from '../src/export/lonLatMapper';
import { epsgToProj4, isGeographicProj4 } from '../src/convert/epsg';
import { GRID_SHIFTS } from '../src/geo/datumToWgs84';
import { geoJsonLonLat } from '../src/app/measurementExportActions';
import { measurementsToGeoJSON } from '../src/export/measurementExport';
import { buildKml } from '../src/export/kmlExport';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { Measurement } from '../src/render/measure/types';

const crs = (epsg: number, extra: Partial<ResolvedCrs> = {}): ResolvedCrs => ({
  kind: 'projected', name: `EPSG:${epsg}`, epsg, linearUnit: 'metre', linearUnitToMetres: 1,
  source: 'las-vlr', confidence: 'high', userConfirmed: false, ...extra,
});

/** Grid, easting, northing, PROJ longitude, PROJ latitude. */
const POINTS: readonly [number, number, number, number, number][] = [
  [27700, 530000, 180000, -0.12835394, 51.503990828],
  [27700, 258000, 665000, -4.270183241, 55.857213927],
  [27700, 170000, 40000, -5.225257038, 50.215196797],
  [5514, -740000, -1040000, 14.454432276, 50.117740502],
  [5514, -600000, -1160000, 16.581809407, 49.20006216],
  [5514, -350000, -1220000, 20.058278939, 48.853543726],
  [2056, 2600000, 1200000, 7.438632421, 46.951082772],
  [2056, 2760000, 1190000, 9.536398402, 46.841893152],
];

const NOTES: readonly [number, number, number, string][] = [
  [27700, 530000, 180000,
    'Approximate positions (about 2 m): the source CRS is on OSGB36. Datum transformation applied: OSGB36 to WGS 84 (6) (EPSG:1314), a 7-parameter Helmert shift with a published accuracy of 2 m in Great Britain and the Isle of Man.'],
  [5514, -740000, -1040000,
    'Approximate positions (about 1 m): the source CRS is on S-JTSK. Datum transformation applied: S-JTSK to WGS 84 (1) (EPSG:1623), a 7-parameter Helmert shift with a published accuracy of 1 m in Czechia.'],
  [2056, 2600000, 1200000,
    'Approximate positions (about 1 m): the source CRS is on CH1903+. Datum transformation applied: CH1903+ to WGS 84 (1) (EPSG:1676), a geocentric translation with a published accuracy of 1 m in Switzerland and Liechtenstein.'],
  // Zilina is in Slovakia and Zlin in Czechia: the boxes of the two countries' transformations both hold them.
  ...([[5514, -443000, -1174000], [5514, -522000, -1165000]] as const).map(([c, e, n]) => [c, e, n,
    'Approximate positions: the source CRS is on S-JTSK. Datum transformation applied: S-JTSK to WGS 84 (1) (EPSG:1623), a 7-parameter Helmert shift with a published accuracy of 1 m in Czechia. In Slovakia the accuracy of this shift is not known.'] as [number, number, number, string]),
  // Kosice: the grid is used in Slovakia, the EPSG transformation is for Czechia.
  [5514, -262000, -1240000,
    'Approximate positions: the source CRS is on S-JTSK. Datum transformation applied: S-JTSK to WGS 84 (1) (EPSG:1623), a 7-parameter Helmert shift with a published accuracy of 1 m in Czechia. The scan origin is outside that area, so the accuracy of its positions is not known.'],
];

describe('a grid with a datum shift in its definition', () => {
  it.each(POINTS)('EPSG:%i at (%d, %d) agrees with the EPSG transformation in PROJ', (epsg, e, n, lon, lat) => {
    const r = resolveLocalToLonLat(crs(epsg), [e, n, 0]);
    if (!r.ok) throw new Error(r.reason);
    const [x, y] = r.map([0, 0, 0]);
    // 1e-7 degrees is about 1 cm.
    expect(Math.abs(x - lon)).toBeLessThan(1e-7);
    expect(Math.abs(y - lat)).toBeLessThan(1e-7);
  });

  it.each(NOTES)('EPSG:%i at (%d, %d) names the shift and its accuracy', (epsg, e, n, note) => {
    const r = resolveLocalToLonLat(crs(epsg), [e, n, 0]);
    expect(r.ok && r.datumCaveat).toBe(note);
    expect(r.ok && r.map.datumCaveat).toBe(note);
    expect(lonLatMapContext(crs(epsg), [e, n, 0]).worldToLonLat?.datumCaveat).toBe(note);
  });

  it('control: a WGS 84 grid has no note, and an ETRS89 grid keeps its own', () => {
    const utm = resolveLocalToLonLat(crs(32633), [500000, 5500000, 0]);
    expect(utm.ok && utm.datumCaveat).toBeNull();
    const laea = resolveLocalToLonLat(crs(3035), [4321000, 3210000, 0]);
    expect(laea.ok && laea.datumCaveat).toMatch(/ETRS89 to WGS 84 \(1\) \(EPSG:1149\), a null transformation/);
  });

  it('every projected definition with a shift has an entry with the same parameters', () => {
    const shifted: number[] = [];
    for (let code = 1024; code <= 32767; code++) {
      const def = epsgToProj4(code);
      const m = def && !isGeographicProj4(def) ? /\+towgs84=(\S+)/.exec(def) : null;
      if (!m || !m[1]!.split(',').some((v) => Number(v) !== 0)) continue;
      shifted.push(code);
      const seven = m[1]!.split(',').map(Number);
      while (seven.length < 7) seven.push(0);
      expect(GRID_SHIFTS[code]?.parameters).toEqual(seven);
    }
    expect(shifted).toEqual([2056, 5514, 27700]);
    expect(Object.keys(GRID_SHIFTS).map(Number).sort((a, b) => a - b)).toEqual(shifted);
  });
});

describe('the note in the files', () => {
  const line = { id: 'm1', kind: 'distance', name: 'Line', points: [[0, 0, 5], [10, 0, 6]] } as unknown as Measurement;
  const NOTE = NOTES[0]![3];

  it('measurement GeoJSON carries it, and heights already above the WGS 84 ellipsoid are still written', () => {
    const geo = { name: 's', origin: [530000, 180000, 40] as [number, number, number], crs: crs(27700, { verticalEpsg: 4979, verticalUnitToMetres: 1 }) };
    const placed = geoJsonLonLat(geo as never, 'z');
    if (!('lonLat' in placed)) throw new Error(placed.refused);
    const fc = JSON.parse(measurementsToGeoJSON([line], {
      up: [0, 0, 1], unitToMetres: 1, crsName: 'BNG', lonLat: placed.lonLat,
      toOutput: (p: readonly number[]) => [p[0]! + 530000, p[1]! + 180000, p[2]! + 40],
    } as never));
    expect(fc.coordinate_note).toContain(NOTE);
    expect(fc.features[0].geometry.coordinates[0]).toHaveLength(3);
    expect(fc.features[0].geometry.coordinates[0][2]).toBe(45);
    // The control: heights beside a NAD83 position are left out.
    const nad = geoJsonLonLat({ ...geo, origin: [500000, 4400000, 40], crs: crs(26912, { verticalEpsg: 4979, verticalUnitToMetres: 1 }) } as never, 'z');
    expect('lonLat' in nad && nad.lonLat.withAltitude).toBe(false);
  });

  it('site KML carries it', () => {
    const r = resolveLocalToLonLat(crs(27700), [530000, 180000, 0]);
    if (!r.ok) throw new Error(r.reason);
    const kml = buildKml({
      annotations: [], measurements: [line], viewpoints: [], toLonLat: r.map, crsName: 'BNG', unitLabel: 'm',
      up: [0, 0, 1], unitToMetres: 1, notSurveyGradeNote: '',
    } as never);
    expect(kml).toContain(NOTE);
  });
});
