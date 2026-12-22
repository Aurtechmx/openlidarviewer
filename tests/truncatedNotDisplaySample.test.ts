/**
 * A truncated file holds fewer records than its header declares. That is a
 * partial read, not a display sample: the coverage row, its caveat and the
 * export readiness reason all say the file is truncated.
 */
import { describe, it, expect, vi } from 'vitest';
import { createInspectorCardRefreshers } from '../src/app/inspectorCardRefreshers';
import { summariseDataset } from '../src/terrain/datasetIntelligence';
import { analysedBasisOf, analysedEveryPointRead, assessmentOnBasis, previewReasons, readinessOnBasis, type AnalysedBasis } from '../src/terrain/export/analysedBasis';
import { recommendedWorkflows } from '../src/terrain/contour/recommendedWorkflow';
import { TERRAIN_REPORT_TEXT } from '../src/i18n/deliverables/terrainReport';
import { buildScanFitness, type FitnessInputs } from '../src/terrain/quality/scanFitness';
import type { TerrainAssessment } from '../src/terrain/contour/terrainAssessment';
import { TRUNCATED_REASON } from '../src/io/truncation';

function lastSummary(cloud: Parameters<ReturnType<typeof createInspectorCardRefreshers>['refreshDatasetIntelligenceFromStaticCloud']>[0]) {
  const calls: unknown[] = [];
  const inspector = { setDatasetIntelligence: (s: unknown) => calls.push(s), clearDatasetIntelligence: vi.fn(), setProvenance: vi.fn() } as never;
  createInspectorCardRefreshers(inspector).refreshDatasetIntelligenceFromStaticCloud(cloud);
  return calls[calls.length - 1] as Parameters<typeof summariseDataset>[0];
}

const bounds = () => ({ min: [0, 0, 0] as [number, number, number], max: [100, 100, 10] as [number, number, number] });
const METRE = { source: 'wkt', name: 'Site grid', isGeographic: false, linearUnit: 'metre', linearUnitToMetres: 1 };

describe('a truncated scan on the Analyse page', () => {
  // A truncated copy: header 1,001,685 records, body 600,000.
  const truncated = {
    pointCount: 600_000, declaredPointCount: 1_001_685, decodedPointCount: 600_000,
    metadata: { crs: METRE, truncation: { read: 600_000, declared: 1_001_685 } }, bounds,
  };

  it('is not called a display sample', () => {
    const s = lastSummary(truncated as never);
    expect(s.coverageMeta?.coverage).not.toBe('display-sample');
    const intel = summariseDataset(s)!;
    expect(intel.coverage.label).not.toMatch(/display sample/i);
    expect(intel.coverage.streamingWarning ?? '').not.toMatch(/display sample/i);
    expect(intel.coverage.label).toBe('Truncated file');
    expect(intel.coverage.streamingWarning).toBe('The file is truncated: figures describe the points read, not the whole file.');
    expect(intel.details.coverageMode).toBe('Truncated file');
  });

  it('states both facts when a truncated file is also reduced for display', () => {
    // Header 2,000,000 records, body 1,600,000, reduced to 973,400 for display.
    const both = {
      pointCount: 973_400, declaredPointCount: 2_000_000, decodedPointCount: 1_600_000,
      metadata: { crs: METRE, truncation: { read: 1_600_000, declared: 2_000_000 } }, bounds,
    };
    const intel = summariseDataset(lastSummary(both as never))!;
    expect(intel.coverage.label).toBe('Truncated file · display sample');
    expect(intel.coverage.streamingWarning).toBe(
      'Display sample: 973 K of 1.6 M points read. The file is truncated, so figures describe a sample of the points read.',
    );
    expect(intel.details.coverageMode).toBe('Truncated file · display sample');
  });

  it('keeps the display sample wording for a strided complete file', () => {
    const strided = { pointCount: 600_000, declaredPointCount: 1_001_685, metadata: { crs: METRE }, bounds };
    const s = lastSummary(strided as never);
    expect(s.coverageMeta?.coverage).toBe('display-sample');
    expect(summariseDataset(s)!.coverage.label).toBe('Full extent · display sample');
  });
});

describe('export readiness on a truncated basis', () => {
  it('names the truncated file, not a sample', () => {
    const basis: AnalysedBasis = { analysedPointCount: 600_000, declaredPointCount: 1_001_685, coverage: 'partial', loadStride: null };
    expect(readinessOnBasis('Ready', '', basis, 'full')).toEqual({ tier: 'Preview', reason: TRUNCATED_REASON });
  });
});

describe('the Contour Studio claim line on a truncated basis', () => {
  // Bases built as the runner builds them: coverage 'partial', the loaded count
  // as the resident count, the truncation's points read. A static read's grid
  // coverage reads 'full' even when the run strided the points.
  const claim = (b: AnalysedBasis) => previewReasons('Preview', { exportReadiness: 'Preview', exportReason: '' }, 'full', b);
  const SAMPLE = 'Only a sample of the points read from the truncated file was analysed.';

  it('names the truncated file under the Claim when every point read was analysed', () => {
    // 120,000 records read of 180,000 declared, every one loaded and analysed.
    const basis = analysedBasisOf({ coverage: 'partial', pointCount: 120_000 }, 120_000, 180_000, null, 120_000, undefined, undefined, null, 120_000);
    expect(analysedEveryPointRead(basis)).toBe(true);
    const reasons = previewReasons('Preview', { exportReadiness: 'Preview', exportReason: 'Vertical datum unknown' }, 'full', basis);
    expect(reasons).toEqual(['Only the points read from the truncated file were analysed.', 'Vertical datum unknown.']);
    expect(reasons.join(' ')).not.toMatch(/sample/i);
  });

  it('counts Withheld points left out as analysed', () => {
    const basis = analysedBasisOf({ coverage: 'partial', pointCount: 120_000 }, 119_000, 180_000, null, 120_000, 1_000, undefined, null, 120_000);
    expect(claim(basis)).toEqual(['Only the points read from the truncated file were analysed.']);
  });

  it('says a sample of the points read when the gather cap strided them', () => {
    // 600,000 records read, all loaded; the gather took 300,000 of them.
    const basis = analysedBasisOf({ coverage: 'partial', pointCount: 600_000 }, 300_000, 1_001_685, null, 600_000, undefined, undefined, null, 600_000);
    expect(basis.residentPointCount).toBe(600_000);
    expect(claim(basis)).toEqual([SAMPLE]);
  });

  it('says a sample of the points read when the file was also reduced for display', () => {
    // 1,600,000 records read, 973,400 loaded for display, 300,000 analysed (the gather cap).
    const capped = analysedBasisOf({ coverage: 'partial', pointCount: 973_400 }, 300_000, 2_000_000, null, 973_400, undefined, undefined, null, 1_600_000);
    expect(claim(capped)).toEqual([SAMPLE]);
    // Every loaded point analysed is still a sample of the points read.
    const whole = analysedBasisOf({ coverage: 'partial', pointCount: 973_400 }, 973_400, 2_000_000, null, 973_400, undefined, undefined, null, 1_600_000);
    expect(whole.residentPointCount).toBeUndefined();
    expect(claim(whole)).toEqual([SAMPLE]);
  });

  it('says a sample when the points read are not known', () => {
    const basis = analysedBasisOf({ coverage: 'partial', pointCount: 973_400 }, 300_000, 2_000_000, null, 973_400);
    expect(claim(basis)).toEqual([SAMPLE]);
  });
});

describe('the workflow rows on a truncated basis', () => {
  const basis = analysedBasisOf({ coverage: 'partial', pointCount: 120_000 }, 120_000, 180_000, null, 120_000, undefined, undefined, null, 120_000);

  it('name the truncated file, not a sample', () => {
    const a = assessmentOnBasis({ status: 'Good', exportReadiness: 'Ready', exportReason: '', deliverableNote: 'x' } as unknown as TerrainAssessment, basis, 'full');
    expect(a.deliverableNote).toBe('truncated file, whole dataset not analysed');
    const notes = recommendedWorkflows(a).map((w) => w.note ?? '');
    expect(notes).toContain('truncated file, whole dataset not analysed');
    expect(notes.join(' ')).not.toMatch(/sample/i);
    expect(TERRAIN_REPORT_TEXT.noteTruncated[0]).toBe('truncated file, whole dataset not analysed');
  });
});

describe('the Ground detail row on a truncated basis', () => {
  const inp: FitnessInputs = {
    status: 'Preview', score: 60, crsKnown: true, datumKnown: true,
    crsName: 'WGS 84 / UTM zone 10N', datumName: 'NAVD88', measuredFraction: 0.9,
    groundDensityPerM2: 5.45, verticalRmse: 0.05, notSurveyGrade: true, unit: 'm', unitToMetres: 1,
    unclassifiedFraction: 0.1, hasGroundClass: true, coverageMode: 'full',
    densityOnSample: true, densityOnTruncated: true, densityReferenceFloor: null,
  };
  const row = (i: FitnessInputs) => buildScanFitness(i).dimensions.find((x) => x.key === 'density')!.summary;

  it('states the density from the points read when every point read was analysed', () => {
    expect(row(inp)).toBe('5.5 ground pts/m² from the points read; not compared with QL figures on a truncated file.');
    expect(buildScanFitness({ ...inp, status: 'Good', score: 90 }).verdict)
      .toBe('Ready for terrain products: coverage and hold-out residuals pass. Ground density is stated from the points read of a truncated file and is not graded.');
  });

  it('keeps the sample wording when the run took a sample of the points read', () => {
    expect(row({ ...inp, densityOnTruncated: false })).toBe('5.5 ground pts/m² from a sample of the points; not compared with QL figures on a sample.');
  });
});
