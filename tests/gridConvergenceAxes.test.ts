/**
 * gridConvergenceAxes.test.ts: true north is given only on a grid whose axes
 * point east and north, or both away from the pole of a polar equal-area grid.
 *
 * EPSG:8044 and 8045 (Cassini-Soldner grids of Upper Austria, Lower Austria
 * and Czechia) have a southing and a westing axis. Their WKT1 states no axes.
 *
 * Reference: PROJ 9.8.1 `proj -V`, whose convergence is the angle of grid
 * north east of true north, the negative of the angle here:
 *
 *   echo "15 49"  | proj -V +proj=cass +lat_0=48.0384638888889 +lon_0=14.1375138888889 +a=6376045 +rf=310
 *   echo "-90 60" | proj -V EPSG:3573
 *   echo "30 -70" | proj -V EPSG:6932
 */
import { describe, it, expect } from 'vitest';
import { hasProjectionFor, trueNorthFromGridDeg } from '../src/export/sheetKit/trueNorth';
import { convergenceSentence, gridConvergenceAt } from '../src/geo/gridConvergence';
import { sheetTrueNorth } from '../src/export/sheetKit/sheetInputs';
import { projectedWktCodes, wktForEpsg } from '../src/io/epsgWkt';
import { WKT2_3573, WKT2_6932, WKT_8044, WKT_8045 } from './helpers/southWestWkt';

const FORMS = [
  [8044, 'WKT1 GDAL', WKT_8044.gdal], [8044, 'WKT1 ESRI', WKT_8044.esri], [8044, 'WKT2', WKT_8044.wkt2],
  [8045, 'WKT1 GDAL', WKT_8045.gdal], [8045, 'WKT1 ESRI', WKT_8045.esri], [8045, 'WKT2', WKT_8045.wkt2],
] as const;
/** Codes of the bundled table whose method OLV reads no projection from: south-orientated, modified azimuthal and other methods. */
const BUNDLED_WITHOUT_PROJECTION = [
  2046, 2047, 2048, 2049, 2050, 2051, 2052, 2053, 2054, 2055, 3295, 3388, 3410, 3994, 4087, 5530, 5641, 5880, 6933, 8441, 10622,
  22275, 22277, 22279, 22281, 22283, 22285, 22287, 22289, 22291, 22293, 27200, 27701, 27702, 27703, 27704, 27705, 27706, 27707,
  29101, 29701, 31300,
];
const X = 63083.03;
const Y = 107250.87;
const AXES_SENTENCE = 'No grid convergence figure: the axes of the coordinate system do not point east and north.';

/** The WKT2 of EPSG:8044 with the two axis directions replaced. */
const withAxes = (first: string, second: string): string => {
  expect(WKT_8044.wkt2).toContain('AXIS["southing (X)",south');
  return WKT_8044.wkt2.replace('AXIS["southing (X)",south', `AXIS["x",${first}`).replace('AXIS["westing (Y)",west', `AXIS["y",${second}`);
};

describe('a grid whose axes point south and west', () => {
  it.each(FORMS)('EPSG:%i, %s: no angle, with the code and from the WKT alone', (epsg, _form, wkt) => {
    for (const code of [epsg, null]) {
      expect(trueNorthFromGridDeg(code, X, Y, wkt)).toBeNull();
      expect(hasProjectionFor(code, wkt)).toBe(false);
      const c = gridConvergenceAt({ kind: 'projected', epsg: code, wkt, upIsZ: true, centre: { x: X, y: Y } });
      expect(convergenceSentence(c)).toBe(AXES_SENTENCE);
    }
  });

  it('the map sheet draws no true north for it', () => {
    const bbox = { minX: -10, minY: -10, maxX: 10, maxY: 10 };
    expect(sheetTrueNorth({ horizontalEpsg: 8044 }, bbox, { x: X, y: Y }, 'z', WKT_8044.gdal)).toBeNull();
  });

  it('control: the same projection on east and north axes gives the angle PROJ gives, in either order', () => {
    for (const code of [8044, null]) {
      for (const wkt of [withAxes('east', 'north'), withAxes('north', 'east')]) {
        expect(Math.abs(trueNorthFromGridDeg(code, X, Y, wkt)! + 0.65091592)).toBeLessThan(1e-5);
      }
    }
  });

  it.each([['west', 'north'], ['north', 'west'], ['east', 'south'], ['west', 'south'], ['south', 'south'], ['north', 'north']])(
    'axes %s and %s give no angle on a grid that is not polar', (a, b) => {
      expect(trueNorthFromGridDeg(null, X, Y, withAxes(a, b))).toBeNull();
    });

  it('a WKT with south and west axes is refused beside a code OLV has a definition for', () => {
    expect(trueNorthFromGridDeg(27700, 530000, 180000, withAxes('south', 'west'))).toBeNull();
    expect(hasProjectionFor(27700, withAxes('south', 'west'))).toBe(false);
    // The control: the same code with a WKT on east and north axes, and with none.
    const angle = trueNorthFromGridDeg(27700, 530000, 180000);
    expect(angle).not.toBeNull();
    expect(trueNorthFromGridDeg(27700, 530000, 180000, withAxes('east', 'north'))).toBe(angle);
  });

  it('a height axis beside east and north keeps the angle, and beside south and west does not', () => {
    const up = ',AXIS["ellipsoidal height (h)",up,ORDER[3],LENGTHUNIT["metre",1]],USAGE[';
    const with3 = (wkt: string): string => wkt.replace('CS[Cartesian,2]', 'CS[Cartesian,3]').replace(',USAGE[', up);
    const eastNorth = withAxes('east', 'north');
    expect(with3(eastNorth)).toContain('height (h)",up');
    expect(trueNorthFromGridDeg(null, X, Y, with3(eastNorth))).toBe(trueNorthFromGridDeg(null, X, Y, eastNorth));
    expect(trueNorthFromGridDeg(27700, 530000, 180000, with3(eastNorth))).toBe(trueNorthFromGridDeg(27700, 530000, 180000));
    expect(trueNorthFromGridDeg(3573, 574744.13, -3259535.95, with3(WKT2_3573))).not.toBeNull();
    expect(trueNorthFromGridDeg(null, X, Y, with3(WKT_8044.wkt2))).toBeNull();
  });

  it('two axes in one direction are refused beside a code OLV has a definition for, none of which is polar', () => {
    expect(trueNorthFromGridDeg(27700, 530000, 180000, withAxes('south', 'south'))).toBeNull();
    expect(trueNorthFromGridDeg(27700, 530000, 180000, withAxes('north', 'north'))).toBeNull();
  });

  it('the refusal for EPSG:8044 does not carry over to the same WKT held under another code', () => {
    // Without a code or a name of its own, a WKT that states no axes is read as east and north.
    const plain = WKT_8044.gdal.replace('Gusterberg Grid (Ferro)', 'Site grid').replace(',AUTHORITY["EPSG","8044"]]', ']');
    expect(trueNorthFromGridDeg(8044, X, Y, plain)).toBeNull();
    expect(Math.abs(trueNorthFromGridDeg(null, X, Y, plain)! + 0.65091592)).toBeLessThan(1e-5);
    expect(trueNorthFromGridDeg(8044, X, Y, plain)).toBeNull();
  });
});

describe('grids that keep their angle', () => {
  it('polar equal-area grids, whose axes both point away from the pole', () => {
    expect(Math.abs(trueNorthFromGridDeg(3573, 574744.13, -3259535.95, WKT2_3573)! + 10)).toBeLessThan(1e-4);
    expect(Math.abs(trueNorthFromGridDeg(6932, 1110835.44, 1924023.43, WKT2_6932)! - 30)).toBeLessThan(1e-4);
  });

  it('every code of the bundled WKT table that OLV can project', () => {
    const none = projectedWktCodes().filter((c) => !hasProjectionFor(null, wktForEpsg(c)));
    expect(none).toEqual(BUNDLED_WITHOUT_PROJECTION);
  });
});
