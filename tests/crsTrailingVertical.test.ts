/**
 * crsTrailingVertical.test.ts: a scan whose WKT record holds a horizontal
 * system, a comma and a vertical one, `PROJCS[...],VERTCS[...]`, as Esri
 * software and PROJ's WKT1_ESRI output write a compound system.
 *
 * Reference: cs2cs (PROJ 9.8.1) takes height 100 from CALIFORNIA_3 with NAVD88
 * in metres to EPSG:26910+6360 as 328.0833 US survey feet, so 100 is metres.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { spatialContextFrom, verticalMetresPerUnit } from '../src/geo/SpatialContext';
import { crsFromWkt } from '../src/io/crs';
import { parseLasHeader } from '../src/io/lasHeader';
import { loadLas } from '../src/io/loadLas';
import { CALIFORNIA_3, NAVD88, UTM_13N, vertical } from './helpers/esriWkt';
import { buildLas } from './helpers/rawLas';

const US_FT = 1200 / 3937;
const FEET = '"Foot_US",0.3048006096012192';
const heightScale = (wkt: string): number | undefined => verticalMetresPerUnit(spatialContextFrom(crsFromWkt(wkt)), 'horizontal-when-known');
const lasFile = (wkt: string): ArrayBuffer => buildLas({
  version: '1.4', pdrf: 6, points: [{ cls: 2 }, { cls: 2 }], globalEncoding: 0x10,
  vlrs: [{ userId: 'LASF_Projection', recordId: 2112, data: new TextEncoder().encode(`${wkt}\0`) }],
}).buffer as ArrayBuffer;

describe('a WKT with a vertical system after the horizontal one', () => {
  it('gives a LAS file on a foot grid its heights in metres', async () => {
    const cloud = await loadLas(lasFile(`${CALIFORNIA_3},${NAVD88}`), 'las', 'esri.las');
    const crs = cloud.metadata!.crs!;
    expect(crs).toMatchObject({ linearUnit: 'us-survey-foot', verticalEpsg: 5703, verticalDatum: 'NAVD_1988', verticalUnitToMetres: 1 });
    expect(verticalMetresPerUnit(spatialContextFrom(crs), 'horizontal-when-known')).toBe(1);
  });

  it('reads the same as the two systems inside a compound one', () => {
    const { wkt: _a, ...trailing } = crsFromWkt(`${CALIFORNIA_3},${NAVD88}`);
    const { wkt: _b, ...compound } = crsFromWkt(`COMPD_CS["x",${CALIFORNIA_3},${NAVD88}]`);
    expect(trailing).toEqual(compound);
  });

  it('reads feet over a metre grid, and a depth axis', () => {
    expect(heightScale(`${UTM_13N},${vertical('NAVD_1988', { unit: FEET })}`)).toBeCloseTo(US_FT, 12);
    expect(crsFromWkt(`${UTM_13N},${vertical('NAVD_1988', { direction: -1 })}`).verticalAxisDown).toBe(true);
  });

  it('is written to LAS 1.4 as one compound system that reads back the same', async () => {
    const cloud = await loadLas(lasFile(`${CALIFORNIA_3},${NAVD88}`), 'las', 'esri.las');
    const { file, report } = convertCloud(cloud, { format: 'las14', crsMode: 'keep' });
    expect(report.log.filter((l) => l.level !== 'info' && /height|vertical|coordinate system|WKT|CRS/i.test(l.message))).toEqual([]);
    const back = parseLasHeader(file!.bytes.slice().buffer as ArrayBuffer).crs!;
    expect(back.wkt).toMatch(/^COMPD_CS\[/);
    expect(back).toMatchObject({ linearUnit: 'us-survey-foot', verticalEpsg: 5703, verticalUnitToMetres: 1 });
  });

  it('takes the unit alone from a vertical system with a height shift', () => {
    const crs = crsFromWkt(`${CALIFORNIA_3},${vertical('NAVD_1988', { shift: 1.5 })}`);
    expect(crs.verticalUnitToMetres).toBe(1);
    expect([crs.verticalEpsg, crs.verticalDatum]).toEqual([undefined, undefined]);
  });

  it.each([
    ['cut short', `${CALIFORNIA_3},${NAVD88.slice(0, -4)}`],
    ['given twice', `${CALIFORNIA_3},${NAVD88},${NAVD88}`],
    ['shifted and has no unit', `${CALIFORNIA_3},${vertical('NAVD_1988', { shift: 1.5 }).replace(',UNIT["Meter",1.0]', '')}`],
    ['after text that cannot be read', `${CALIFORNIA_3},OTHER["x"],${NAVD88}`],
  ])('gives no height unit when the vertical system is %s', (_what, wkt) => {
    expect(crsFromWkt(wkt)).toMatchObject({ linearUnit: 'us-survey-foot', verticalLinearUnit: 'unknown', verticalUnitToMetres: Number.NaN });
    expect(heightScale(wkt)).toBeUndefined();
  });

  it('leaves a WKT with no vertical system after it as it was', () => {
    for (const wkt of [CALIFORNIA_3, `${CALIFORNIA_3},METADATA["California",-124.0,36.0,-117.0,39.0,0.0,0.0174532925199433,0.0,1]`, `${CALIFORNIA_3} text`]) {
      const crs = crsFromWkt(wkt);
      expect(crs.wkt).toBe(wkt);
      expect(crs.verticalUnitToMetres).toBeUndefined();
      expect(heightScale(wkt)).toBeCloseTo(US_FT, 12);
    }
  });
});
