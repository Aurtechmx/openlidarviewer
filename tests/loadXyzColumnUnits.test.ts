/**
 * loadXyzColumnUnits.test.ts
 *
 * A point list whose x, y and z columns all name one unit, metres or US survey
 * feet, opens in that unit with the column names recorded as its source. No
 * value is converted. Bare feet, mixed units, degrees, a unit on only some
 * axes, and a unit that disagrees with the file's crs line are refused.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import { validateCrsForMeasurement } from '../src/geo/CrsValidation';
import { crsOriginOf, crsSourceSentence } from '../src/science/crsOrigin';
import { crsText } from '../src/app/sessionLog/sessionLogRecorder';
import { parseResolvedCrs } from '../src/io/sessionCrs';

function buf(text: string): ArrayBuffer {
  const u = new TextEncoder().encode(text);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
}

async function refusal(text: string): Promise<string> {
  const err = await loadXyz(buf(text)).then(
    (c) => { throw new Error(`loaded ${c.pointCount} points`); },
    (e: Error) => e,
  );
  return err.message;
}

const ROWS = '500000,3200000,125\n500004,3200003,131\n';
const USFT = 1200 / 3937;

describe('a unit named on all three coordinate columns', () => {
  it('opens easting_m,northing_m,elevation_m in metres, the column names as the source', async () => {
    const cloud = await loadXyz(buf(`point_id,easting_m,northing_m,elevation_m\n1,${ROWS.split('\n')[0]}\n2,${ROWS.split('\n')[1]}\n`));
    expect(cloud.pointCount).toBe(2);
    expect(cloud.origin[0]! + cloud.positions[0]!).toBeCloseTo(500000, 3);
    expect(cloud.origin[2]! + cloud.positions[2]!).toBeCloseTo(125, 3);
    const crs = cloud.metadata?.crs;
    expect(crs?.source).toBe('column-names');
    expect(crs?.unitColumns).toEqual(['easting_m', 'northing_m', 'elevation_m']);
    expect(crs?.linearUnit).toBe('metre');
    expect(crs?.linearUnitToMetres).toBe(1);
    expect(crs?.verticalLinearUnit).toBe('metre');
    expect(crs?.verticalUnitToMetres).toBe(1);
    expect(crs?.epsg).toBeUndefined();
    expect(cloud.metadata?.loadWarnings ?? []).toEqual([]);

    const resolved = resolvedFromCrsInfo(crs ?? undefined, 'las-vlr')!;
    expect(resolved.source).toBe('column-names');
    expect(resolved.kind).toBe('local');
    expect(resolved.localFrameName).toBeUndefined();
    expect(resolved.unitColumns).toEqual(['easting_m', 'northing_m', 'elevation_m']);
    expect(validateCrsForMeasurement(resolved).reason).toBe('Local coordinates in metres, as the column names easting_m, northing_m and elevation_m state.');
    expect(crsText(resolved)).toBe('Local coordinates in metres (no CRS), from the column names easting_m, northing_m and elevation_m');
    expect(crsSourceSentence(crsOriginOf(resolved))).toContain('from the coordinate column names in the file');
    expect(parseResolvedCrs(JSON.parse(JSON.stringify(resolved)))).toEqual(resolved);
  });

  it('opens x_usft,y_usft,z_usft in US survey feet with no value converted', async () => {
    const cloud = await loadXyz(buf(`x_usft,y_usft,z_usft\n${ROWS}`));
    expect(cloud.origin[0]! + cloud.positions[0]!).toBeCloseTo(500000, 3);
    expect(cloud.origin[2]! + cloud.positions[2]!).toBeCloseTo(125, 3);
    const crs = cloud.metadata?.crs;
    expect(crs?.source).toBe('column-names');
    expect(crs?.linearUnit).toBe('us-survey-foot');
    expect(crs?.linearUnitToMetres).toBe(USFT);
    expect(crs?.verticalLinearUnit).toBe('us-survey-foot');
    expect(crs?.verticalUnitToMetres).toBe(USFT);
    expect(crs?.unitColumns).toEqual(['x_usft', 'y_usft', 'z_usft']);
  });

  it('reads the bracketed forms: X (m) Y (m) Z (m), and a # columns: line', async () => {
    expect((await loadXyz(buf(`X (m),Y (m),Z (m)\n${ROWS}`))).metadata?.crs?.linearUnit).toBe('metre');
    expect((await loadXyz(buf(`x [m] y [m] z [m]\n${ROWS.replace(/,/g, ' ')}`))).metadata?.crs?.unitColumns).toEqual(['x [m]', 'y [m]', 'z [m]']);
    expect((await loadXyz(buf(`# columns: easting_usft northing_usft elevation_usft\n${ROWS.replace(/,/g, ' ')}`))).metadata?.crs?.linearUnit).toBe('us-survey-foot');
  });

  it('refuses bare feet: international and US survey feet cannot be told apart', async () => {
    const msg = await refusal(`x_ft,y_ft,z_ft\n${ROWS}`);
    expect(msg).toBe(
      'The header names x_ft, y_ft and z_ft with a unit (ft) (found: x_ft, y_ft, z_ft). ft can be the international foot or the US survey foot, so the unit is not read. Name US survey feet usft (x_usft), or convert the values to metres and name them with m.',
    );
  });

  it('refuses metres and US survey feet mixed across the axes', async () => {
    expect(await refusal(`easting_m,northing_m,elevation_usft\n${ROWS}`)).toBe(
      'The header names easting_m, northing_m and elevation_usft with different units (m, usft) (found: easting_m, northing_m, elevation_usft). A unit in a column name is read only when x, y and z all name the same unit, metres (m) or US survey feet (usft). No value is converted. Convert the values to one unit, then name x, y and z with it.',
    );
  });

  it('refuses a unit on two of the three axes', async () => {
    expect(await refusal(`x_m,y_m,z\n${ROWS}`)).toBe(
      'The header names z but no x or y column (found: x_m, y_m, z). x_m and y_m have a unit and z does not. A unit in a column name is read only when x, y and z all name the same unit, metres (m) or US survey feet (usft). Name all three with one unit, or none.',
    );
    expect(await refusal(`x,y,z_usft\n${ROWS}`)).toContain('z_usft has a unit and x and y do not.');
  });

  it('warns when values under lon and lat cannot be degrees, and reads them as given', async () => {
    const cloud = await loadXyz(buf(`lon,lat,z\n${ROWS}`));
    expect(cloud.metadata?.horizontalUnit).toBeUndefined();
    expect(cloud.metadata?.crs ?? null).toBeNull();
    expect(cloud.metadata?.loadWarnings).toContain('The lon and lat columns hold values outside -180 to 360 and -90 to 90, so they are not read as degrees. They are read as given, with no unit.');
  });

  it('gives no such warning for degree values under lon and lat', async () => {
    const cloud = await loadXyz(buf('lon,lat,z\n-99.1,19.4,2240\n-99.2,19.5,2241\n'));
    expect(cloud.metadata?.horizontalUnit?.unit).toBe('degree');
    expect((cloud.metadata?.loadWarnings ?? []).join(' ')).not.toContain('not read as degrees');
  });

  it('refuses degrees and a length unit on longitude and latitude', async () => {
    expect(await refusal(`lon_deg,lat_deg,z_deg\n${ROWS}`)).toContain('Degrees in a column name are not read.');
    expect(await refusal(`lon_m,lat_m,z_m\n${ROWS}`)).toContain('Longitude and latitude are angles, so a length unit on them is not read.');
  });

  it('keeps refusing other units: no value is converted', async () => {
    expect(await refusal(`x_km,y_km,z_km\n${ROWS}`)).toContain('A unit in a column name is read only when x, y and z all name the same unit, metres (m) or US survey feet (usft).');
  });

  const OLV = '# OpenLiDARViewer XYZ export\n# crs: EPSG:32613\n';
  const WS_ROWS = ROWS.replace(/,/g, ' ');

  it('refuses a unit that disagrees with the crs line', async () => {
    expect(await refusal(`${OLV}# columns: x_usft y_usft z_usft\n${WS_ROWS}`)).toBe(
      'The column names x_usft, y_usft and z_usft give US survey feet, but the crs line declares EPSG:32613 in metres. Correct the column names or the crs line.',
    );
    expect(await refusal(`# OpenLiDARViewer XYZ export\n# crs: EPSG:4326\n# columns: x_m y_m z_m\n${WS_ROWS}`)).toContain('the crs line declares EPSG:4326 in degrees');
  });

  it('refuses a height unit that disagrees with the vertical-unit line', async () => {
    expect(await refusal(`${OLV}# vertical-unit: EPSG:9003 US survey foot (1200/3937 m)\n# columns: x_m y_m z_m\n${WS_ROWS}`)).toBe(
      'The column names x_m, y_m and z_m give metres, but the vertical-unit line declares US survey feet. Correct the column names or the vertical-unit line.',
    );
  });

  it('keeps the crs line when its unit agrees with the column names', async () => {
    const cloud = await loadXyz(buf(`${OLV}# columns: x_m y_m z_m\n${WS_ROWS}`));
    expect(cloud.metadata?.crs?.epsg).toBe(32613);
    expect(cloud.metadata?.crs?.linearUnit).toBe('metre');
  });
});
