/**
 * The contour SVG (and the PNG drawn from it) states the angle of true north
 * from grid north under its north arrow when the map sits in a projected CRS
 * OLV has a projection for. 2 degrees east of a UTM central meridian at 40 N
 * the convergence is about 1.29 degrees, true north west of grid north.
 */
import { describe, it, expect } from 'vitest';
import proj4 from 'proj4';
import { epsgToProj4 } from '../src/convert/epsg';
import { serializeContours } from '../src/terrain/contour/contourDownload';
import { sheetTrueNorth } from '../src/export/sheetKit/sheetInputs';
import { sheetTokens } from '../src/export/sheetKit/tokens';
import type { ContourFeatureModel } from '../src/terrain/contour/contourFeatureModel';

const [X, Y] = proj4(epsgToProj4(32612)!).forward([-109, 40]) as [number, number];
const ORIGIN = { x: X, y: Y, z: 0 };

function model(): ContourFeatureModel {
  return {
    features: [{ value: 10, isIndex: true, grade: 'solid', meanConfidence: 90, closed: false, coordinates: [[-50, -50], [50, 50]] }],
    crs: 'EPSG:32612',
    verticalDatum: null,
    verticalUnitToMetres: 1,
    intervalM: 1,
    contourStyle: 'smooth',
    bbox: { minX: -50, minY: -50, maxX: 50, maxY: 50 },
    interpolatedFraction: 0,
    coverageMode: 'full',
    warnings: [],
  };
}

describe('the interval on the contour SVG', () => {
  it('names the unit of the heights, the US survey foot too', () => {
    const at = (verticalUnitToMetres: number): string => serializeContours({ ...model(), intervalM: 2, verticalUnitToMetres }, 'svg', { worldOrigin: ORIGIN }).content;
    expect(at(1200 / 3937)).toMatch(/Contour interval 2(\.0+)? US ft</);
    expect(at(0.3048)).toMatch(/Contour interval 2(\.0+)? ft</);
    expect(at(1)).toMatch(/Contour interval 2(\.0+)? m</);
  });
});

describe('true north on the contour SVG', () => {
  it('works the angle at the map centre, and none without a placed projected map', () => {
    const tn = sheetTrueNorth({ horizontalEpsg: 32612 }, model().bbox!, ORIGIN);
    expect(tn!.convergenceDeg).toBeLessThan(0);
    expect(Math.abs(tn!.convergenceDeg)).toBeCloseTo(1.29, 2);
    expect(sheetTrueNorth({ horizontalEpsg: 32612 }, model().bbox!, null)).toBeNull();
    expect(sheetTrueNorth({ horizontalEpsg: 32612 }, model().bbox!, ORIGIN, 'y')).toBeNull();
    expect(sheetTrueNorth({ horizontalEpsg: null }, model().bbox!, ORIGIN)).toBeNull();
  });

  it('prints the angle under the arrow on the Classic and styled SVG', () => {
    const trueNorth = sheetTrueNorth({ horizontalEpsg: 32612 }, model().bbox!, ORIGIN);
    const classic = serializeContours(model(), 'svg', { worldOrigin: ORIGIN, trueNorth }).content;
    expect(classic).toContain('>true N 1.29° W of grid</text>');
    const styled = serializeContours(model(), 'svg', { worldOrigin: ORIGIN, trueNorth, svgSheet: { tokens: sheetTokens('light'), relief: null } }).content;
    expect(styled).toContain('>true N 1.29° W of grid</text>');
    expect(styled).toContain('>Grid N</text>');
  });

  it('prints no angle on a map with no world origin', () => {
    const trueNorth = { convergenceDeg: -1.29 };
    expect(serializeContours(model(), 'svg', { trueNorth }).content).not.toContain('true N');
    expect(serializeContours(model(), 'svg', { trueNorth, svgSheet: { tokens: sheetTokens('dark'), relief: null } }).content).not.toContain('true N');
  });
});
