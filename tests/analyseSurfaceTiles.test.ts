/**
 * analyseSurfaceTiles.test.ts
 *
 * The Node-testable decisions of the Analyse panel's raster previews: the
 * sample readout wording and the vertical-unit token the legends print. The
 * tiles themselves need a canvas, so they stay under the panel's own suites
 * and the e2e spec. A readout never dresses an unknown unit as metres. The
 * sample objects are the minimum shape the formatter reads. Nothing here
 * touches a canvas.
 */
import { describe, it, expect } from 'vitest';
import { drawSupportStrip, supportSharesText, supportAlong, cellSupport, cellsToMeasured, noTerrainText, supportOverlayPixel, supportText } from '../src/terrain/surface/groundSupport';
import { sampleReadoutText, verticalUnitTokenFor } from '../src/ui/analyseSurfaceTiles';

describe('analyse surface tiles', () => {
  it('formats a covered sample with the vertical suffix on both heights', () => {
    const text = sampleReadoutText({ covered: true, elevationM: 412.345, slopeDeg: 12.34, canopyM: 3.21 } as never, ' m');
    expect(text).toBe('Sample · 412.35 m · slope 12.3° · canopy 3.2 m');
  });

  it('names an uncovered cell and falls back to the hint with no sample', () => {
    expect(sampleReadoutText({ covered: false } as never, ' m')).toBe('Sample · No terrain estimate in this cell');
    expect(sampleReadoutText(null as never, ' m')).toMatch(/Click the map/);
  });

  it('keeps a non-finite figure as a dash instead of a number', () => {
    const text = sampleReadoutText({ covered: true, elevationM: Number.NaN, slopeDeg: 1, canopyM: 2 } as never, ' ft');
    expect(text).toMatch(/^Sample · — ft/);
  });

  it('prints units for an unknown vertical scale, never metres', () => {
    expect(verticalUnitTokenFor(undefined)).toBe('units');
    expect(verticalUnitTokenFor(0)).toBe('units');
    expect(verticalUnitTokenFor(1)).toBe('m');
    expect(verticalUnitTokenFor(0.3048)).toMatch(/ft/);
  });
});

describe('the height under the cursor', () => {
  const cell = { covered: true, elevationM: 0.4, slopeDeg: 1, canopyM: 0 } as never;
  it('is the height the terrain file holds', () => {
    expect(sampleReadoutText(cell, ' m', 182)).toContain('182.40 m');
    expect(sampleReadoutText({ covered: true, elevationM: 17.96, slopeDeg: 1, canopyM: 0 } as never, ' m', 400)).toContain('417.96 m');
  });
  it('tells a known zero origin from a missing one, and leaves canopy relative', () => {
    expect(sampleReadoutText(cell, ' m', 0)).not.toContain('local');
    expect(sampleReadoutText(cell, ' m', null)).toContain('0.40 m (local height)');
    expect(sampleReadoutText(cell, ' m', 182)).toContain('canopy 0.0 m');
  });
});

describe('ground support', () => {
  // A ring of measured ground, a filled cell, a gap inside it, and an empty corner.
  const grid = (coverageMode = 'full') => {
    const coverage = new Uint8Array(25).fill(2), counts = new Float32Array(25).fill(3);
    coverage[12] = 0; counts[12] = 0;
    coverage[0] = 0; counts[0] = 0;
    coverage[7] = 1; counts[7] = 0;
    return { cols: 5, rows: 5, cellSizeM: 0.5, coverage, counts, coverageMode };
  };
  it('tells measured, filled, an inside gap and the outside apart', () => {
    const g = grid();
    expect([6, 7, 12, 0].map((i) => cellSupport(g, i))).toEqual(['measured', 'filled', 'gap', 'outside']);
  });
  it('words each, and a partial stream speaks only for its sample', () => {
    const g = grid();
    expect(noTerrainText(g, 12)).toBe('No terrain estimate in this cell');
    expect(noTerrainText(g, 0)).toBe('Outside analysed footprint');
    expect(noTerrainText(grid('resident-only'), 0)).toBe('No terrain estimate in the loaded sample');
    expect(supportText(g, 6, 0.5)).toBe('3 ground returns in the cell');
    expect(supportText(g, 7, 0.5)).toBe('no ground returns in the cell, nearest measured cell 0.50 m away');
    expect(supportText(g, 7, null)).toContain('1.0 cells away');
    expect(supportText(grid('resident-only'), 7, 0.5)).toContain('in the loaded sample');
    expect(supportText(grid('sampled'), 6, 0.5)).toContain('in the analysed sample');
  });
  it('has no distance where nothing was measured', () => {
    const coverage = new Uint8Array(4).fill(1);
    expect(cellsToMeasured({ cols: 2, rows: 2, cellSizeM: 1, coverage, counts: [0, 0, 0, 0] }, 0)).toBeNull();
  });
  it('marks filled and gap cells with patterns that differ, and leaves measured relief alone', () => {
    const px = (s: 'measured' | 'filled' | 'gap' | 'outside') => Array.from({ length: 64 }, (_, k) => supportOverlayPixel(s, k % 8, k >> 3));
    expect(px('measured').every((p) => p === null) && px('outside').every((p) => p === null)).toBe(true);
    expect(px('filled').filter(Boolean).length).toBe(32);
    expect(new Set(px('gap').map(String)).size).toBe(2);
  });
});

describe('support along a line', () => {
  const coverage = new Uint8Array(30).fill(2), counts = new Float32Array(30).fill(2);
  for (const i of [13, 14]) { coverage[i] = 1; counts[i] = 0; }
  coverage[15] = 0; counts[15] = 0;
  const g = { cols: 10, rows: 3, cellSizeM: 1, coverage, counts, originH1: 100, originH2: 50 };
  it('changes exactly at the cell edges, the same cells the map marks', () => {
    const spans = supportAlong(g, [100, 51.5], [110, 51.5]);
    expect(spans.map((x) => [x.support, +(x.from * 10).toFixed(6), +(x.to * 10).toFixed(6)])).toEqual([['measured', 0, 3], ['filled', 3, 5], ['gap', 5, 6], ['measured', 6, 10]]);
  });
  it('is outside beyond the grid, reads both ways, and is empty for a point', () => {
    const spans = supportAlong(g, [110, 51.5], [95, 51.5]);
    expect(spans.map((x) => x.support)).toEqual(['measured', 'gap', 'filled', 'measured', 'outside']);
    expect(supportAlong(g, [101, 51], [101, 51])).toEqual([]);
  });
});

it('the profile plot draws the spans the map marks, and states their shares', () => {
  const spans = [{ from: 0, to: 0.5, support: 'measured' as const }, { from: 0.5, to: 0.75, support: 'filled' as const }, { from: 0.75, to: 1, support: 'gap' as const }];
  const rects: number[][] = [], moves: number[][] = [];
  drawSupportStrip({ fillStyle: '', strokeStyle: '', lineWidth: 0, globalAlpha: 1, fillRect: (...a: number[]) => void rects.push(a), beginPath() {}, moveTo: (...a: number[]) => void moves.push(a), lineTo() {}, stroke() {} } as never, spans, (t) => t * 100, 100, 50);
  expect(rects).toEqual([[0, 44, 50, 6]]);
  expect(moves.every(([x]) => x! >= 50)).toBe(true);
  expect(supportSharesText(spans)).toBe('50 % measured, 25 % filled, 25 % no estimate');
});

it('never states 0 % or 100 % for a share that is only close to it', () => {
  // 498 m measured and 2 m filled on a 500 m line.
  const spans = [{ from: 0, to: 0.996, support: 'measured' as const }, { from: 0.996, to: 1, support: 'filled' as const }];
  expect(supportSharesText(spans)).toBe('>99 % measured, <1 % filled');
  expect(supportSharesText([{ from: 0, to: 1, support: 'measured' as const }])).toBe('100 % measured');
  expect(supportSharesText([{ from: 0, to: 0.006, support: 'gap' as const }, { from: 0.006, to: 1, support: 'measured' as const }])).toBe('99 % measured, 1 % no estimate');
});
