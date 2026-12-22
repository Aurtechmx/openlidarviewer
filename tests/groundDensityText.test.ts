/**
 * groundDensityText.test.ts: a density printed beside a decision reads on the
 * same side of the threshold as the value the decision was made on.
 */
import { describe, expect, it } from 'vitest';

import { densityText, demAccuracyStandards, groundDensityText } from '../src/terrain/quality/demAccuracyStandards';
import { buildScanFitness } from '../src/terrain/quality/scanFitness';
import { densityReliabilityCaveat } from '../src/terrain/complexity/complexitySummary';
import { terrainAssessment } from '../src/terrain/contour/terrainAssessment';
import { buildExportProvenance, provenanceLines } from '../src/terrain/export/exportProvenance';
import { buildTerrainReportContent } from '../src/terrain/export/terrainReportContent';
import { reportWords } from '../src/terrain/export/reportWords';
import { AREAL_DENSITY_BANDS, VOLUMETRIC_DENSITY_BANDS } from '../src/terrain/datasetIntelligence';
import { gradeSampleDensity, summarizeSampleGrade, type SampleGrade } from '../src/render/streaming/sampleGrade';
import { EXPORT_LANGUAGES } from '../src/i18n/languages';
import { REPORT_OPTS, terrainState } from './helpers/terrainReportStates';

const THRESHOLDS = [0.5, 1, 2, 4, 8];

/** Values in [t - 0.05, t), where one decimal rounds up to t, and values at and just above t. */
const near = (t: number): number[] => [
  t - 0.05, t - 0.04, t - 0.005, t - 0.004, t - 0.0005, t - 0.0004, t - 1e-7, t - Number.EPSILON * t,
  t, t + 1e-7, t + 0.004, t + 0.05,
];
const NEAR = THRESHOLDS.flatMap(near);

const side = (v: number): boolean[] => THRESHOLDS.map((t) => v >= t);
/** The first figure in a text that is followed by the unit. */
const printed = (text: string): number => {
  const m = /(\d+(?:\.\d+)?) (?:ground )?(?:pts|returns)\/m²/.exec(text);
  if (!m) throw new Error(`no density in: ${text}`);
  return Number(m[1]);
};

describe('groundDensityText', () => {
  it.each([
    [0.04, '0.0'], [0.3, '0.3'], [0.5, '0.5'], [1.24, '1.2'], [2, '2.0'], [2.586, '2.6'], [4, '4.0'], [4.2, '4.2'],
    [5.45, '5.5'], [8, '8.0'], [10.76, '10.8'], [123.45, '123.5'],
  ])('keeps one decimal where that is on the right side: %d reads %s', (v, text) => {
    expect(groundDensityText(v)).toBe(text);
  });

  it.each([
    [0.46, '0.46'], [0.4999, '0.499'], [1.96, '1.96'], [1.996, '1.996'], [1.9999, '1.999'],
    [3.96, '3.96'], [3.9999999, '3.999'], [7.96, '7.96'], [7.9999, '7.999'],
  ])('takes more decimals just below a threshold: %d reads %s', (v, text) => {
    expect(groundDensityText(v)).toBe(text);
  });

  it('is a plain figure of at most three decimals on the side of the value, near every threshold and across the range', () => {
    const values = [...NEAR, ...Array.from({ length: 120_001 }, (_, i) => i / 10_000)];
    const wrong = values.filter((v) => {
      const text = groundDensityText(v);
      return !/^\d+\.\d{1,3}$/.test(text) || side(Number(text)).join() !== side(v).join();
    });
    expect(wrong).toEqual([]);
  });
});

describe('the figure beside each decision', () => {
  it.each(NEAR)('%d reads on its own side on every surface', (d) => {
    const { densityReferenceFloorsMet: floors, densityReferenceNote: note } = demAccuracyStandards(0.1, 0.2, d);
    const r = terrainState({
      accuracyStandards: { pointDensityPerM2: d, densityReferenceFloorsMet: floors }, cellMetrics: { meanDensity: d },
    });
    const fitness = buildScanFitness({
      status: 'Good', score: 88, crsKnown: true, datumKnown: true, crsName: null, datumName: null, measuredFraction: 0.9,
      groundDensityPerM2: d, verticalRmse: 0.07, notSurveyGrade: false, unit: 'm', unitToMetres: 1,
      unclassifiedFraction: 0, hasGroundClass: true, coverageMode: 'full',
    }).dimensions.find((x) => x.key === 'density')!;
    const texts = {
      tooltip: note,
      fitness: fitness.summary,
      assessment: terrainAssessment(r).supportingMetrics.find((m) => m.label === 'Ground density')!.value,
      provenance: provenanceLines(buildExportProvenance(r, REPORT_OPTS)).find((l) => l.startsWith('Ground density'))!,
      report: buildTerrainReportContent(r, REPORT_OPTS).sections.flatMap((s) => s.rows)
        .find((row) => row.label.startsWith('Ground density'))!.value,
    };
    const caveat = densityReliabilityCaveat(d);
    expect(caveat === null).toBe(d >= 4);
    for (const [where, text] of Object.entries(caveat ? { ...texts, caveat } : texts)) {
      expect(side(printed(text)), `${where}: ${text}`).toEqual(side(d));
    }
  });

  it('keeps the fitness row on whole figures where it has them', () => {
    const row = (d: number) => buildScanFitness({
      status: 'Good', score: 88, crsKnown: true, datumKnown: true, crsName: null, datumName: null, measuredFraction: 0.9,
      groundDensityPerM2: d, verticalRmse: 0.07, notSurveyGrade: false, unit: 'm', unitToMetres: 1,
      unclassifiedFraction: 0, hasGroundClass: true, coverageMode: 'full',
    }).dimensions.find((x) => x.key === 'density')!.summary;
    expect(row(2)).toMatch(/^2 ground pts\/m², above the 2 pts\/m² QL2 figure/);
    expect(row(1.996)).toMatch(/^1\.996 ground pts\/m², below the 2 pts\/m² QL2 figure/);
    expect(row(123.4)).toMatch(/^123 ground pts\/m²/);
  });

  it('the density caveat has a translation in every export language and number style', () => {
    for (const { id: lang } of EXPORT_LANGUAGES) {
      for (const numberStyle of ['point', 'comma'] as const) {
        const text = reportWords({ lang, numberStyle }).translate(densityReliabilityCaveat(3.9996)!);
        expect(text, `${lang} ${numberStyle}`).toContain(numberStyle === 'comma' ? ' 3,999 ' : ' 3.999 ');
      }
    }
  });
});

describe('the full-cloud grade', () => {
  const line = (over: Partial<SampleGrade>): string =>
    summarizeSampleGrade({ ...gradeSampleDensity(new Float32Array(0), 1), ...over } as SampleGrade)[0]!;

  it('prints a density on the side of the tier word beside it', () => {
    expect(line({ bucketBasis: 'areal', bucketLabel: 'Sparse', arealDensityPerM2: 1.996 })).toBe('Density: Sparse · ≈ 1.996 pts/m²');
    expect(line({ bucketBasis: 'areal', bucketLabel: 'Dense', arealDensityPerM2: 49.97 })).toBe('Density: Dense · ≈ 49.97 pts/m²');
    expect(line({ bucketBasis: 'volumetric', bucketLabel: 'Dense', volumetricDensityPerM3: 399.7 })).toBe('Density: Dense · ≈ 399.7 pts/m³');
  });

  it('keeps its usual precision elsewhere', () => {
    expect(line({ bucketBasis: 'areal', bucketLabel: 'Moderate', arealDensityPerM2: 2.5 })).toBe('Density: Moderate · ≈ 2.50 pts/m²');
    expect(line({ bucketBasis: 'areal', bucketLabel: 'Very Dense', arealDensityPerM2: 123.4 })).toBe('Density: Very Dense · ≈ 123 pts/m²');
    for (const bands of [AREAL_DENSITY_BANDS, VOLUMETRIC_DENSITY_BANDS]) {
      for (const t of bands) expect(Number(densityText(t, bands))).toBe(t);
    }
  });
});
