/**
 * textHeightUnitReopen.test.ts: an XYZ that states only its height unit, as
 * written from a scan whose horizontal system has no EPSG code, keeps that
 * unit when it is opened, and its horizontal system stays unknown.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import { toXyzBytes } from '../src/io/exporters';
import { xyzCrsOf } from '../src/convert/writeAscii';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

const FT = '# vertical-unit: EPSG:9003 US survey foot (1200/3937 m)';
const file = (...head: string[]): ArrayBuffer =>
  new TextEncoder().encode(['# OpenLiDARViewer XYZ export', ...head, '500000.125 4400000.25 132.5', '500001.125 4400001.25 133.5', ''].join('\n')).buffer as ArrayBuffer;

describe('a height unit with no EPSG code beside it', () => {
  it('is read back and written again, with the horizontal system unknown', async () => {
    const cloud = await loadXyz(file('# crs: Site_Grid_Metres', FT), 'site.xyz');
    const crs = cloud.metadata!.crs!;
    expect(crs.verticalUnitToMetres).toBeCloseTo(1200 / 3937, 12);
    expect(crs).toMatchObject({ name: 'Unknown CRS', linearUnit: 'unknown', horizontalUnresolved: true, textHeader: true });
    expect(crs.epsg).toBeUndefined();
    expect(new TextDecoder().decode(toXyzBytes(cloud, ' ', undefined, undefined, undefined, undefined, xyzCrsOf({ ...crs, kind: 'unknown', confidence: 'low', userConfirmed: false } as ResolvedCrs)))).toContain(FT);
  });
  it('gives way to column names that state a unit', async () => {
    const cloud = await loadXyz(file(FT, '# columns: x_usft y_usft z_usft'), 'site.xyz');
    expect(cloud.metadata!.crs).toMatchObject({ localFrame: true, linearUnit: 'us-survey-foot' });
  });
  it('is absent when no line states it', async () => {
    expect((await loadXyz(file('# crs: Site_Grid_Metres'), 'site.xyz')).metadata?.crs).toBeUndefined();
  });
});
