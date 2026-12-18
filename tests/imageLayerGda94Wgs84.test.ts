/**
 * imageLayerGda94Wgs84.test.ts: an image is not reprojected between GDA94 and
 * WGS 84. GDA94 is defined here as a null shift to WGS 84, and the two are
 * about 1.8 m apart in Australia. GDA2020 against WGS 84 stays planned: in
 * PROJ 9.8.1 `projinfo -s EPSG:7844 -t EPSG:4326 --spatial-test intersects`
 * lists EPSG:8450, a null transformation, first.
 */
import { describe, it, expect } from 'vitest';
import { planImageReprojection } from '../src/app/imageLayerPlacement';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import type { CrsInfo } from '../src/io/crs';

const info = (epsg: number, isGeographic = false): CrsInfo =>
  ({ source: 'geotiff', name: `EPSG:${epsg}`, epsg, linearUnit: isGeographic ? 'degree' : 'metre', linearUnitToMetres: 1, isGeographic }) as unknown as CrsInfo;
const resolved = (epsg: number) => resolvedFromCrsInfo(info(epsg), 'las-vlr');
const reason = (p: ReturnType<typeof planImageReprojection>) => (p.ok ? null : p.reason);

describe('image reprojection between GDA94 and WGS 84', () => {
  it('refuses a GDA94 image on a WGS 84 UTM scan, and the reverse', () => {
    expect(reason(planImageReprojection(info(28356), resolved(32756)))).toBe('This needs a datum transformation between GDA94 and WGS84 that OLV does not carry, so the image is not reprojected.');
    expect(reason(planImageReprojection(info(4283, true), resolved(32755)))).toBe('This needs a datum transformation between GDA94 and WGS84 that OLV does not carry, so the image is not reprojected.');
    expect(reason(planImageReprojection(info(32756), resolved(28356)))).toBe('This needs a datum transformation between WGS84 and GDA94 that OLV does not carry, so the image is not reprojected.');
    expect(reason(planImageReprojection(info(4326, true), resolved(28350)))).toBe('This needs a datum transformation between WGS84 and GDA94 that OLV does not carry, so the image is not reprojected.');
  });

  it('plans GDA94 within GDA94, and GDA2020 against WGS 84', () => {
    expect(planImageReprojection(info(4283, true), resolved(28356))).toEqual({ ok: true, from: 4283, to: 28356 });
    expect(planImageReprojection(info(28355), resolved(28356))).toEqual({ ok: true, from: 28355, to: 28356 });
    expect(planImageReprojection(info(7856), resolved(32756))).toEqual({ ok: true, from: 7856, to: 32756 });
  });
});
