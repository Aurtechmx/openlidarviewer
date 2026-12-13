/** Coverage of a drawn area is judged on the cells its polygon reaches. */
import { describe, expect, it } from 'vitest';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { TERRAIN_RUN_TIMEOUT_MS } from './helpers/terrainRunTimeout';
import { AREA_MARGIN_CELLS } from '../src/terrain/ground/areaReport';
import { cellSupport, noTerrainText, supportAlong, supportLegend, supportSharesText } from '../src/terrain/surface/groundSupport';
import { terrainAssessment } from '../src/terrain/contour/terrainAssessment';
import { explainLimitations } from '../src/terrain/contour/whyNotReasons';
import { buildExportProvenance, provenanceJson, provenanceLines } from '../src/terrain/export/exportProvenance';
import { buildDemPackage } from '../src/terrain/export/demPackage';
import { contourStudioPrerequisitesFromResult } from '../src/terrain/contourStudio/contourStudioLaunchStateFromResult';
import { classifyCells, CELL_HOLE, CELL_OUTSIDE } from '../src/export/sheetKit/contourSheetModel';
import { reliefFromDtm } from '../src/export/sheetKit/sheetInputs';
import { decodeTerrainCore, encodeTerrainCore } from '../src/terrain/contour/terrainCorePayload';
import { computeTerrainCore } from '../src/terrain/contour/analyseContours';
import { ringSelects } from '../src/model/planRing';
import { textOf } from './helpers/zipReader';

type Pt = readonly [number, number];
const SQUARE: Pt[] = [[0, 0], [60, 0], [60, 60], [0, 60]];
/** A U open to the east: the notch is x > 20, 20 < y < 40. */
const CONCAVE: Pt[] = [[0, 0], [60, 0], [60, 20], [20, 20], [20, 40], [60, 40], [60, 60], [0, 60]];

/** One class-2 return per metre over the margin, where `has` is true. */
function area(polygon: Pt[], has: (x: number, y: number) => boolean, sampled = false) {
  const ring = Float64Array.from(polygon.flat());
  const positions: number[] = [];
  const inside: number[] = [];
  const size = Math.max(...ring);
  for (let y = -40; y < size + 40; y++) for (let x = -40; x < size + 40; x++) {
    if (!has(x, y)) continue;
    const px = x + 0.4, py = y + 0.4;
    positions.push(px, py, Math.fround(px * 0.04 + py * 0.01));
    inside.push(ringSelects(ring, px, py, 1e-6) ? 1 : 0);
  }
  const params = {
    cellSizeM: 1, verticalAxis: 'z' as const, horizontalUnitToMetres: 1, verticalUnitToMetres: 1, crs: 'EPSG:32613', verticalDatum: 'NAVD88',
    classification: new Uint8Array(inside.length).fill(2), gridExtent: { minH1: 0, minH2: 0, maxH1: size, maxH2: size }, sampled,
    areaReport: { ring, inside: Uint8Array.from(inside), marginCells: AREA_MARGIN_CELLS, edgeTolerance: 1e-6 },
  };
  return { xyz: Float32Array.from(positions), params, r: analyseContours(Float32Array.from(positions), { ...params, intervalM: 0.5 }) };
}
const at = (x: number, y: number): number => y * 61 + x;

describe('a square with returns on its west side only', () => {
  const { r, xyz, params } = area(SQUARE, (x, y) => x <= 23 && x >= -4 && y >= -4 && y < 66);
  const t = r.cellStatusTally;

  it('counts every missing selected cell, and the inferred survey apart', () => {
    expect(t).toMatchObject({ domain: 'selection', total: 3721, measured: 1464, empty: 2257, outsideCoverage: 0, missingOutsideSurvey: 2257 });
    expect(r.quality.emptySelectionRatio).toBeCloseTo(2257 / 3721, 12);
    expect(r.quality.emptySurveyRatio).toBe(0);
  });

  it('cannot be ready, and says so everywhere a verdict is read', () => {
    expect(r.quality.readiness).not.toBe('ready');
    expect(r.quality.exportReadiness).not.toBe('available');
    expect(r.quality.reasons.join(' ')).toContain('61% of the selected area has no data');
    expect(terrainAssessment(r).status).not.toBe('Good');
    expect(JSON.stringify(explainLimitations(r))).toContain('61% of the selected area has no data at all.');
    expect(contourStudioPrerequisitesFromResult(r, { streaming: false, verticalUnitsKnown: true, crsProjected: true, precision: 'ok' } as never).unsupportedFraction).toBeCloseTo(2257 / 3721, 12);
  });

  it('reads a missing selected cell as missing, on screen and along a profile', () => {
    expect(cellSupport(r.dtm, at(43, 30))).toBe('gap');
    expect(noTerrainText(r.dtm, at(43, 30))).toBe('No terrain estimate in this cell');
    expect(supportLegend(r.dtm).map((e) => e.text)).toContain('No terrain estimate inside the selected area');
    expect(supportSharesText(supportAlong(r.dtm, [0, 30.5], [60, 30.5]))).toBe('40 % measured, 60 % no estimate');
  });

  it('states the same figures in the exports', () => {
    const p = buildExportProvenance(r, { verticalUnitToMetres: 1 });
    const cells = { cells: 3721, measured: 1464, interpolated: 0, missing: 2257, missingOutsideInferredSurvey: 2257, readComplete: true };
    expect(p.selectedArea).toEqual(cells);
    expect(provenanceJson(p).selectedArea).toEqual(cells);
    expect(provenanceLines(p).join('\n')).toContain('3721 cells: 1464 measured, 0 interpolated, 2257 missing');
    const readme = textOf(buildDemPackage(r, { basename: 'a', worldOrigin: { x: 0, y: 0, z: 0 }, linearUnit: 'metre' }), 'a-README.txt');
    expect(readme).toContain('39% measured, 0% interpolated of the selected area');
    expect(readme).toContain('Selected area  3721 cells: 1464 measured, 0 interpolated, 2257 missing');
    expect(readme).toContain('Missing cells outside the survey inferred from the data: 2257');
    const state = classifyCells(reliefFromDtm(r.dtm));
    expect(state.filter((s) => s === CELL_HOLE)).toHaveLength(2257);
  });

  it('keeps the selection through a stored core', () => {
    const core = computeTerrainCore(xyz, params);
    const back = decodeTerrainCore(encodeTerrainCore(core)!);
    expect('core' in back && back.core.dtm.selection).toEqual(core.dtm.selection);
  });
});

describe('a concave area, fully read', () => {
  const { r } = area(CONCAVE, () => true);
  it('leaves the notch outside and judges the rest whole', () => {
    expect(r.cellStatusTally.empty).toBe(0);
    expect(r.cellStatusTally.total).toBe(r.dtm.selection!.reduce((a, b) => a + b, 0));
    expect(r.cellStatusTally.total).toBeLessThan(3721);
    expect(r.quality.emptySelectionRatio).toBe(0);
    expect(r.quality.reasons.join(' ')).not.toContain('no data');
    expect(cellSupport(r.dtm, at(43, 30))).toBe('outside');
    expect(noTerrainText(r.dtm, at(43, 30))).toBe('Outside the selected area');
    expect(supportSharesText(supportAlong(r.dtm, [0, 30.5], [60, 30.5]))).toBe('35 % measured, 65 % outside the footprint');
    expect(classifyCells(reliefFromDtm(r.dtm))[at(43, 30)]).toBe(CELL_OUTSIDE);
  });
});

describe('voids in a square', () => {
  it('an enclosed void counts as missing where it cannot be filled', () => {
    const { r } = area([[0, 0], [140, 0], [140, 140], [0, 140]], (x, y) => Math.hypot(x - 70, y - 70) > 60);
    const t = r.cellStatusTally;
    expect(t.empty).toBeGreaterThan(0);
    expect(t.missingOutsideSurvey).toBe(0);
    expect(cellSupport(r.dtm, 70 * 141 + 70)).toBe('gap');
    expect(r.quality.emptySelectionRatio).toBe(t.empty / t.total);
  }, TERRAIN_RUN_TIMEOUT_MS);
  it('an edge-connected void counts the same cells as missing', () => {
    const { r } = area(SQUARE, (x, y) => !(x >= 25 && y >= 20 && y < 40));
    const t = r.cellStatusTally;
    expect(t.empty).toBeGreaterThan(0);
    expect(t.missingOutsideSurvey).toBe(t.empty);
    expect(t.measured + t.interpolated + t.lowConfidence + t.edgeRisk + t.empty).toBe(3721);
    expect(cellSupport(r.dtm, at(55, 30))).toBe('gap');
    expect(r.quality.readiness).not.toBe('ready');
  });
});

it('an interrupted read describes the missing cells as missing from the sample', () => {
  const { r } = area(SQUARE, (x) => x <= 23, true);
  expect(noTerrainText(r.dtm, at(43, 30))).toBe('No terrain estimate in the analysed sample');
  expect(buildExportProvenance(r, { verticalUnitToMetres: 1 }).selectedArea!.readComplete).toBe(false);
  expect(supportAlong(r.dtm, [0, 30.5], [60, 30.5]).some((s) => s.support === 'outside')).toBe(false);
});
