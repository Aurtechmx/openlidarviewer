/**
 * imageLayerGda94Wgs84.test.ts: an image is reprojected between GDA94 and
 * WGS 84 by GDA94 to WGS 84 (1), EPSG:1150, the null transformation PROJ 9.8.1
 * uses (`projinfo -s EPSG:4283 -t EPSG:4326 --spatial-test intersects`), and
 * the layer note names it. GDA2020 against WGS 84 stays planned: PROJ lists
 * EPSG:8450, a null transformation, first.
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
  it('plans a GDA94 image on a WGS 84 UTM scan, and the reverse', () => {
    expect(planImageReprojection(info(28356), resolved(32756))).toEqual({ ok: true, from: 28356, to: 32756 });
    expect(planImageReprojection(info(4283, true), resolved(32755))).toEqual({ ok: true, from: 4283, to: 32755 });
    expect(planImageReprojection(info(32756), resolved(28356))).toEqual({ ok: true, from: 32756, to: 28356 });
    expect(planImageReprojection(info(4326, true), resolved(28350))).toEqual({ ok: true, from: 4326, to: 28350 });
  });

  it('keeps GDA94 refused against a datum other than WGS 84 and GDA2020', () => {
    expect(reason(planImageReprojection(info(28356), resolved(2193)))).toBe('This needs a datum transformation between GDA94 and NZGD2000 that OLV does not carry, so the image is not reprojected.');
  });

  it('plans GDA94 within GDA94, and GDA2020 against WGS 84', () => {
    expect(planImageReprojection(info(4283, true), resolved(28356))).toEqual({ ok: true, from: 4283, to: 28356 });
    expect(planImageReprojection(info(28355), resolved(28356))).toEqual({ ok: true, from: 28355, to: 28356 });
    expect(planImageReprojection(info(7856), resolved(32756))).toEqual({ ok: true, from: 7856, to: 32756 });
  });
});
