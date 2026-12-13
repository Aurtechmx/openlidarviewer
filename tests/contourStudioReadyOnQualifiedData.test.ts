/**
 * Contour Studio exports are not always previews. A dense scan on producer
 * ground, read in full, with a known CRS and vertical datum, grades Good and
 * Ready, and the line under the exports gives no preview reason. The same scan
 * with a gap in its georeferencing, or read as a sample, is a preview and the
 * line says why.
 */
import { describe, expect, it } from 'vitest';
import { computeTerrainCore, contoursFromCore, type TerrainCoreParams } from '../src/terrain/contour/analyseContours';
import { terrainAssessment } from '../src/terrain/contour/terrainAssessment';
import { terrainProducts } from '../src/terrain/contour/terrainProducts';
import { recommendedWorkflows } from '../src/terrain/contour/recommendedWorkflow';
import { assessmentOnBasis, previewReasons, readyStep, READY_STEPS, type AnalysedBasis } from '../src/terrain/export/analysedBasis';

/** A 60 m square sampled every 0.25 m (16 returns per square metre), a hill with 6 m of relief. */
const STEPS = 240;
const SPACING = 0.25;
function hill(): Float32Array {
  const pts: number[] = [];
  const side = STEPS * SPACING;
  for (let j = 0; j < STEPS; j++) {
    for (let i = 0; i < STEPS; i++) {
      const x = i * SPACING;
      const y = j * SPACING;
      pts.push(x, y, 100 + 6 * Math.sin((Math.PI * x) / side) * Math.sin((Math.PI * y) / side));
    }
  }
  return new Float32Array(pts);
}

const SIZE = STEPS;
const QUALIFIED: TerrainCoreParams = {
  cellSizeM: 1, crs: 'EPSG:32610', verticalDatum: 'EPSG:5703', verticalUnitToMetres: 1, horizontalUnitToMetres: 1,
  classification: new Uint8Array(SIZE * SIZE).fill(2),
};
const FULL = { coverage: 'full', analysedPointCount: SIZE * SIZE, declaredPointCount: SIZE * SIZE } as AnalysedBasis;
const SAMPLE = { coverage: 'full', analysedPointCount: SIZE * SIZE, declaredPointCount: SIZE * SIZE * 4 } as AnalysedBasis;

function exportsLine(params: TerrainCoreParams, basis: AnalysedBasis) {
  const result = contoursFromCore(computeTerrainCore(hill(), params));
  const raw = terrainAssessment(result);
  const shown = assessmentOnBasis(raw, basis, result.dtm.coverageMode);
  return { result, raw, shown, reasons: shown.exportReadiness === 'Ready' ? [] : previewReasons(raw.exportReadiness, shown, result.dtm.coverageMode, basis) };
}

describe('Contour Studio on well-qualified terrain', () => {
  it('grades the surface Good and the exports Ready, with no preview reason', () => {
    const { result, raw, shown, reasons } = exportsLine(QUALIFIED, FULL);
    expect(result.model.features.length).toBeGreaterThan(0);
    expect(raw.status).toBe('Good');
    expect(raw.exportReadiness).toBe('Ready');
    expect(shown.exportReadiness).toBe('Ready');
    expect(shown.exportReason).toBe('');
    expect(reasons).toEqual([]);
  });

  it('grades the deliverable products good', () => {
    const { result } = exportsLine(QUALIFIED, FULL);
    const a = terrainAssessment(result);
    const products = terrainProducts(a, recommendedWorkflows(a, result.quality, { linesDrawn: true }));
    const contours = products.filter((p) => /contour/i.test(p.label));
    expect(contours.length).toBeGreaterThan(0);
    for (const p of contours) expect(p.status, p.label).toBe('ready');
  });

  it('is a preview with the reason when the vertical datum is unknown', () => {
    const { shown, reasons } = exportsLine({ ...QUALIFIED, verticalDatum: null }, FULL);
    expect(shown.exportReadiness).toBe('Preview');
    expect(reasons).toEqual(['Vertical datum unknown.']);
  });

  it('is a preview with the reason when only a sample was analysed', () => {
    const { shown, reasons } = exportsLine(QUALIFIED, SAMPLE);
    expect(shown.exportReadiness).toBe('Preview');
    expect(reasons.join(' ')).toMatch(/sample/);
  });
});

describe('the step that makes preview exports Ready', () => {
  const AREA = { ...FULL, analysedPointCount: 100, area: { name: 'Area 1' } } as unknown as AnalysedBasis;
  const cases: Array<[string, string, { exportReadiness: string; exportReason: string }, string, AnalysedBasis, string]> = [
    ['vertical datum unknown', 'Preview', { exportReadiness: 'Preview', exportReason: 'vertical datum unknown' }, 'full', FULL, READY_STEPS.datum],
    ['CRS unknown', 'Preview', { exportReadiness: 'Preview', exportReason: 'CRS unknown' }, 'full', FULL, READY_STEPS.crs],
    ['surface below export grade', 'Preview', { exportReadiness: 'Preview', exportReason: 'surface quality is below export grade; validate before hand-off' }, 'full', FULL, READY_STEPS.surface],
    ['a sample of the scan', 'Ready', { exportReadiness: 'Preview', exportReason: 'Only a sample of the scan was analysed.' }, 'full', SAMPLE, READY_STEPS.sample],
    ['a drawn area', 'Ready', { exportReadiness: 'Preview', exportReason: 'Only the drawn area was analysed.' }, 'full', AREA, READY_STEPS.area],
    ['the loaded points only', 'Ready', { exportReadiness: 'Ready', exportReason: '' }, 'resident-only', FULL, READY_STEPS.loaded],
    ['a sampled grid', 'Ready', { exportReadiness: 'Ready', exportReason: '' }, 'sampled', FULL, READY_STEPS.sample],
  ];
  for (const [name, raw, shown, mode, basis, step] of cases) {
    it(`${name} gives one next-step sentence`, () => {
      const shownTier = mode === 'full' ? shown : { exportReadiness: 'Preview', exportReason: 'Only part of the scan was analysed.' };
      expect(previewReasons(raw, shownTier, mode, basis).length).toBeGreaterThan(0);
      const s = readyStep(raw, shownTier, mode, basis);
      expect(s).toBe(`To mark them Ready, ${step}.`);
      expect(s.split(/[.!?]\s/)).toHaveLength(1);
      expect(s).not.toMatch(/survey|accura/i);
    });
  }

  it('names every gap in one sentence when several apply', () => {
    const s = readyStep('Preview', { exportReadiness: 'Preview', exportReason: 'surface quality is below export grade; CRS unknown, vertical datum unknown; validate before hand-off' }, 'full', FULL);
    expect(s).toBe(`To mark them Ready, ${READY_STEPS.crs}, ${READY_STEPS.datum} and ${READY_STEPS.surface}.`);
  });

  it('gives no step when the exports are Ready or the surface is blocked', () => {
    expect(readyStep('Ready', { exportReadiness: 'Ready', exportReason: '' }, 'full', FULL)).toBe('');
    expect(readyStep('Blocked', { exportReadiness: 'Blocked', exportReason: 'no ground' }, 'full', FULL)).toBe('');
  });

  it('the well-qualified scan with no datum says to add one', () => {
    const { raw, shown, result } = exportsLine({ ...QUALIFIED, verticalDatum: null }, FULL);
    expect(readyStep(raw.exportReadiness, shown, result.dtm.coverageMode, FULL)).toBe('To mark them Ready, add a vertical datum.');
  });

  it('a scan in a declared local frame with no datum says to set the CRS and add a datum', () => {
    const { raw, shown, result } = exportsLine({ ...QUALIFIED, crs: null, verticalDatum: null, localFrameName: 'Site grid' }, FULL);
    expect(raw.exportReason).toMatch(/not georeferenced \(local frame Site grid\)/);
    expect(readyStep(raw.exportReadiness, shown, result.dtm.coverageMode, FULL)).toBe(`To mark them Ready, ${READY_STEPS.crs} and ${READY_STEPS.datum}.`);
  });

  it('a scan in a declared local frame with a datum says to set the CRS', () => {
    const { raw, shown, result } = exportsLine({ ...QUALIFIED, crs: null, localFrameName: 'Site grid' }, FULL);
    expect(raw.exportReason).toMatch(/not georeferenced/);
    expect(readyStep(raw.exportReadiness, shown, result.dtm.coverageMode, FULL)).toBe(`To mark them Ready, ${READY_STEPS.crs}.`);
  });

  it('reads the local-frame gap from the reason text when no gap codes are given', () => {
    const s = readyStep('Preview', { exportReadiness: 'Preview', exportReason: 'not georeferenced (local frame Site grid), vertical datum unknown' }, 'full', FULL);
    expect(s).toBe(`To mark them Ready, ${READY_STEPS.crs} and ${READY_STEPS.datum}.`);
  });
});
