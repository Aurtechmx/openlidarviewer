/**
 * sheetReliefUnits.test.ts: the styled sheet's relief takes slopes with the
 * cell size in the unit of z, so a geographic (degree) grid or a foot grid
 * shades the same terrain the way a metre grid does.
 */
import { describe, it, expect } from 'vitest';
import { contourSheetRaster, contourSheetRelief, stripSheetRaster, type SheetReliefInput } from '../src/export/sheetKit/contourSheetModel';
import { reliefFromDtm, type SheetDtm } from '../src/export/sheetKit/sheetInputs';
import { sheetTokens } from '../src/export/sheetKit/tokens';
import { metresPerDegreeLatitude, metresPerDegreeLongitude } from '../src/terrain/ground/horizontalScale';
import { computeTerrainCore } from '../src/terrain/contour/analyseContours';

const N = 40;

/** A 1 % east slope with a small ripple, cell size `cell` in the grid's horizontal unit, run `runM` metres per cell. */
function terrain(cell: number, runM: number, extra: Partial<SheetDtm> = {}): SheetDtm {
  const z = new Float32Array(N * N);
  const coverage = new Uint8Array(N * N).fill(2);
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) z[r * N + c] = 0.01 * c * runM + 0.05 * Math.sin(c / 3) * Math.cos(r / 4);
  }
  return { cols: N, rows: N, cellSizeM: cell, originH1: 0, originH2: 0, z, coverage, ...extra };
}

function raster(g: SheetReliefInput): Uint8Array {
  const rel = contourSheetRelief(g);
  return contourSheetRaster(g, sheetTokens('light'), rel.extent!, 120, 120).rgba;
}

describe('styled sheet relief units', () => {
  it('a projected metre grid gives the same raster with or without the stated cell metres', () => {
    const plain = terrain(1.1, 1.1);
    const stated = terrain(1.1, 1.1, { cellMetresXY: { x: 1.1, y: 1.1 }, verticalUnitToMetres: 1 });
    const a = reliefFromDtm(plain), b = reliefFromDtm(stated);
    expect(Buffer.from(raster(b)).equals(Buffer.from(raster(a)))).toBe(true);
    const strip = (g: SheetReliefInput) => stripSheetRaster(g, sheetTokens('dark'), [0, 22], [1, 0], [0, 44], [-10, 10], 90, 30).rgba;
    expect(Buffer.from(strip(b)).equals(Buffer.from(strip(a)))).toBe(true);
  });

  it('a geographic grid shades like the same terrain on a metre grid', () => {
    // An isotropic run keeps the two grids comparable cell for cell.
    const deg = 1e-5;
    const runM = 1.1;
    const metric = reliefFromDtm(terrain(runM, runM));
    const geographic = reliefFromDtm(terrain(deg, runM, { cellMetresXY: { x: runM, y: runM }, verticalUnitToMetres: 1 }));
    expect(Buffer.from(raster(geographic)).equals(Buffer.from(raster(metric)))).toBe(true);
  });

  it('a foot grid with metre heights shades like the metre grid', () => {
    const ft = 0.3048;
    const cellFt = 5;
    const metric = reliefFromDtm(terrain(cellFt * ft, cellFt * ft));
    const feet = reliefFromDtm(terrain(cellFt, cellFt * ft, { cellMetresXY: { x: cellFt * ft, y: cellFt * ft }, verticalUnitToMetres: 1 }));
    expect(Buffer.from(raster(feet)).equals(Buffer.from(raster(metric)))).toBe(true);
  });

  it('heights in feet divide the run by the vertical unit', () => {
    const g = reliefFromDtm(terrain(2, 2, { cellMetresXY: { x: 2, y: 3 }, verticalUnitToMetres: 0.3048 }));
    expect(g.shadeCellX).toBeCloseTo(2 / 0.3048, 9);
    expect(g.shadeCellY).toBeCloseTo(3 / 0.3048, 9);
  });

  it('a geographic grid at 45 degrees takes each axis at its own degree length', () => {
    const lat = 45, deg = 1e-5;
    const g = reliefFromDtm(terrain(deg, 1, {
      cellMetresXY: { x: deg * metresPerDegreeLongitude(lat), y: deg * metresPerDegreeLatitude(lat) }, verticalUnitToMetres: 1,
    }));
    expect(g.shadeCellX).toBeCloseTo(deg * metresPerDegreeLongitude(lat), 9);
    expect(g.shadeCellY).toBeCloseTo(deg * metresPerDegreeLatitude(lat), 9);
    // Without the stated metres the slope reads near vertical and the shade collapses.
    const wrong = reliefFromDtm(terrain(deg, 1));
    expect(Buffer.from(raster(wrong)).equals(Buffer.from(raster(g)))).toBe(false);
  });

  it('the terrain core states the cell in metres per axis', () => {
    const points = Array.from({ length: 400 }, (_, i) => ({ x: (i % 20) * 0.0001, y: Math.floor(i / 20) * 0.0001, z: (i % 20) * 0.1 }));
    const geo = computeTerrainCore(points as never, { cellSizeM: 0.0002, isGeographic: true, latitudeDeg: 45, verticalUnitToMetres: 1 } as never);
    expect(geo.dtm.cellMetresXY!.x).toBeCloseTo(geo.dtm.cellSizeM * metresPerDegreeLongitude(45), 6);
    expect(geo.dtm.cellMetresXY!.y).toBeCloseTo(geo.dtm.cellSizeM * metresPerDegreeLatitude(45), 6);
    const feetPts = points.map((p) => ({ x: p.x * 1e4, y: p.y * 1e4, z: p.z }));
    const feet = computeTerrainCore(feetPts as never, { cellSizeM: 2, horizontalUnitToMetres: 0.3048, verticalUnitToMetres: 1 } as never);
    expect(feet.dtm.cellMetresXY).toEqual({ x: feet.dtm.cellSizeM * 0.3048, y: feet.dtm.cellSizeM * 0.3048 });
  });
});
