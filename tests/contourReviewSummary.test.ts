/**
 * contourReviewSummary.test.ts
 *
 * The review-bar model (spec §7.1/§22.5): recommendations surfaced from the
 * analysis result with rationale, the unit-safe interval row, and the evidence
 * row tied to the launch state.
 */

import { describe, it, expect } from 'vitest';
import {
  buildContourReviewSummary,
  type ContourReviewInput,
} from '../src/terrain/contourStudio/contourReviewSummary';
import { baseContourStudioState } from '../src/terrain/contourStudio/contourStudioState';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import type { ContourStudioLaunchState } from '../src/terrain/contourStudio/contourStudioLaunchState';
import { knownUnit, unknownUnit } from '../src/units/units';

function resultStub(over: {
  measured?: number; interpolated?: number; empty?: number; total?: number;
  lowConfidence?: number; edgeRisk?: number; groundIsDerived?: boolean;
  cellSizeM?: number; contourIntervalM?: number; recommendedM?: number | null;
  intervalM?: number | null; gateOptions?: { intervalM: number; supported: boolean; reason: string }[];
  reasons?: string[]; rmse?: number; gateWarnings?: string[];
  verticalScaleResolved?: boolean;
  dtmCellSize?: number; cellUnitToMetres?: number | null;
  cellMetresXY?: { x: number; y: number }; horizontalScaleResolved?: boolean;
}): AnalyseContoursResult {
  return {
    // The grid the deliverable is built on, in the scan's horizontal unit.
    dtm: {
      cellSizeM: over.dtmCellSize ?? 0.25, cols: 40, rows: 25,
      cellUnitToMetres: 'cellUnitToMetres' in over ? over.cellUnitToMetres : 1,
      ...(over.cellMetresXY ? { cellMetresXY: over.cellMetresXY } : {}),
    },
    horizontalScaleResolved: over.horizontalScaleResolved ?? true,
    cellStatusTally: {
      measured: over.measured ?? 800, interpolated: over.interpolated ?? 150,
      empty: over.empty ?? 50,
      lowConfidence: over.lowConfidence ?? 0, edgeRisk: over.edgeRisk ?? 0,
      total: over.total ?? 1000,
    },
    gridRecommendation: {
      cellSizeM: over.cellSizeM ?? 0.25,
      contourIntervalM: over.contourIntervalM ?? 0.5,
      cellOptionsM: [0.1, 0.25, 0.5],
      pointSpacingM: 0.2,
      reasons: over.reasons ?? ['Recommended from median ground spacing and memory budget.'],
    },
    intervalM: 'intervalM' in over ? over.intervalM : undefined,
    gate: { options: over.gateOptions ?? [], recommendedM: 'recommendedM' in over ? (over.recommendedM ?? null) : 0.5, warnings: over.gateWarnings ?? [] },
    validation: { rmse: over.rmse ?? 0.09 },
    // Default to a frame that resolved its vertical scale, which is what makes
    // the metre captions on the RMSE rows legitimate.
    verticalScaleResolved: over.verticalScaleResolved ?? true,
  } as unknown as AnalyseContoursResult;
}

const AVAILABLE: ContourStudioLaunchState = {
  status: 'available', title: 't', message: 'm', visible: true, actionEnabled: true, actionLabel: 'Create Contour Deliverable',
};
const EXPLORATORY: ContourStudioLaunchState = {
  status: 'exploratory', title: 't', message: 'm', reasons: ['Vertical units are unknown; metric-supported contour intervals cannot be claimed.'],
  visible: true, actionEnabled: true, actionLabel: 'Create Exploratory Contours',
};

const metreInput = (launch: ContourStudioLaunchState): ContourReviewInput => ({
  launch, state: baseContourStudioState(), verticalUnit: knownUnit(1), sourceUnitLabel: 'm', crsProjected: true,
});

describe('buildContourReviewSummary', () => {
  it('produces the seven review rows in order', () => {
    const s = buildContourReviewSummary(resultStub({}), metreInput(AVAILABLE));
    expect(s.rows.map((r) => r.key)).toEqual([
      'source', 'grid', 'interval', 'support', 'validation', 'output', 'evidence',
    ]);
  });

  it('surfaces the grid recommendation with its engine rationale', () => {
    const s = buildContourReviewSummary(resultStub({ cellSizeM: 0.25, reasons: ['spacing rationale'] }), metreInput(AVAILABLE));
    const grid = s.rows.find((r) => r.key === 'grid')!;
    // The recommender picks from METRE ladders and analyseContours now converts
    // the extent and relief before consulting it, withholding the whole
    // recommendation when no linear unit resolves. So a recommendation that
    // exists is in metres, whatever the source frame is.
    expect(grid.value).toContain('0.25 m');
    expect(grid.rationale).toContain('spacing rationale');
  });

  it('shows the grid the deliverable is built on, not the recommendation', () => {
    // The Studio has no grid control, so a recommended 5 m grid is never used.
    const s = buildContourReviewSummary(
      resultStub({ cellSizeM: 5, dtmCellSize: 1.55859375, reasons: ['Recommended grid 5 m: point spacing.'] }),
      metreInput(AVAILABLE),
    );
    const grid = s.rows.find((r) => r.key === 'grid')!;
    expect(grid.value).toBe('1.559 m · in use');
    expect(grid.rationale[0]).toBe('The deliverable is built on 40 × 25 cells of 1.559 m.');
    expect(grid.rationale).toContain('The recommendation is advice. Contour Studio does not change the grid.');
    expect(grid.rationale).toContain('Recommended grid 5 m: point spacing.');
  });

  it('writes a foot grid in feet with its metre size, and an unverified unit as such', () => {
    const ft = buildContourReviewSummary(
      resultStub({ cellSizeM: 10, dtmCellSize: 18.16141, cellUnitToMetres: 0.3048 }),
      metreInput(AVAILABLE),
    ).rows.find((r) => r.key === 'grid')!;
    expect(ft.value).toBe('18.161 ft (5.536 m) · in use');
    const unknown = buildContourReviewSummary(
      resultStub({ dtmCellSize: 2, cellUnitToMetres: null }),
      metreInput(AVAILABLE),
    ).rows.find((r) => r.key === 'grid')!;
    expect(unknown.value).toBe('2 (units unverified) · in use');
    expect(unknown.confidence).toBe('low');
  });

  it('writes a geographic grid in degrees with its ground size', () => {
    // A geographic grid has no metre factor, and its cell is a small number of
    // degrees that must not round to "0".
    const geo = buildContourReviewSummary(
      resultStub({ dtmCellSize: 0.00001, cellUnitToMetres: null, cellMetresXY: { x: 0.7802, y: 1.1116 } }),
      metreInput(AVAILABLE),
    ).rows.find((r) => r.key === 'grid')!;
    expect(geo.value).toBe('0.00001° (about 0.78 × 1.112 m) · in use');
    expect(geo.rationale[0]).toBe('The deliverable is built on 40 × 25 cells of 0.00001° (about 0.78 × 1.112 m).');
    expect(geo.confidence).toBe('high');
    // An unresolved frame keeps the unverified mark even with a nominal size.
    const unresolved = buildContourReviewSummary(
      resultStub({ dtmCellSize: 2, cellUnitToMetres: null, cellMetresXY: { x: 2, y: 2 }, horizontalScaleResolved: false }),
      metreInput(AVAILABLE),
    ).rows.find((r) => r.key === 'grid')!;
    expect(unresolved.value).toBe('2 (units unverified) · in use');
  });

  it('does not caption the validation RMSE metres on an unresolved vertical scale', () => {
    // `holdoutRmse` scales residuals by verticalUnitToMetres and falls back to
    // an inert 1, so on a frame that resolved no vertical scale this figure is
    // in the source Z unit. The row said "m" either way.
    const resolved = buildContourReviewSummary(resultStub({ rmse: 0.09 }), metreInput(AVAILABLE));
    expect(resolved.rows.find((r) => r.key === 'validation')!.value).toContain('0.09 m');

    const unresolved = buildContourReviewSummary(
      resultStub({ rmse: 0.09, verticalScaleResolved: false }), metreInput(AVAILABLE),
    );
    const row = unresolved.rows.find((r) => r.key === 'validation')!;
    expect(row.value, 'a source-unit residual was captioned m').not.toMatch(/[\d.] m\b/);
    expect(row.value).toContain('source Z units');
  });

  it('interval row is metric-supported on a projected metre CRS', () => {
    const s = buildContourReviewSummary(resultStub({ recommendedM: 0.5 }), metreInput(AVAILABLE));
    const interval = s.rows.find((r) => r.key === 'interval')!;
    expect(interval.value).toContain('0.5 m');
    expect(interval.value).toContain('supported (internal)');
  });

  it('interval row is cartographic-only when the vertical unit is unknown', () => {
    const input: ContourReviewInput = { ...metreInput(EXPLORATORY), verticalUnit: unknownUnit(), sourceUnitLabel: 'm' };
    const s = buildContourReviewSummary(resultStub({ recommendedM: 0.5 }), input);
    const interval = s.rows.find((r) => r.key === 'interval')!;
    expect(interval.value).toContain('cartographic-only');
    expect(interval.value).not.toMatch(/\bm\b/); // no fabricated metre unit
  });

  it('interval row does not name the grid suggestion when the gate refused every interval', () => {
    // gate.recommendedM null and no interval chosen: nothing was drawn, so the
    // grid recommender's 0.5 m is not an interval in use and is not reviewed
    // as one.
    const s = buildContourReviewSummary(
      resultStub({ recommendedM: null, contourIntervalM: 0.5 }),
      metreInput(AVAILABLE),
    );
    const interval = s.rows.find((r) => r.key === 'interval')!;
    expect(interval.value).toBe('none supportable');
    expect(interval.value).not.toContain('0.5');
    expect(interval.rationale.join(' ')).not.toContain('gate-evaluated');
    expect(interval.confidence).toBe('low');
  });

  it('interval row reports none when nothing is supportable', () => {
    const s = buildContourReviewSummary(resultStub({ recommendedM: null, contourIntervalM: 0, gateWarnings: ['relief too low'] }), metreInput(EXPLORATORY));
    const interval = s.rows.find((r) => r.key === 'interval')!;
    expect(interval.value).toBe('none supportable');
    expect(interval.rationale).toContain('relief too low');
  });

  it('support row reports every cell bucket', () => {
    const s = buildContourReviewSummary(resultStub({ measured: 700, interpolated: 200, empty: 100, total: 1000 }), metreInput(AVAILABLE));
    const support = s.rows.find((r) => r.key === 'support')!;
    expect(support.value).toBe('70% measured · 20% interpolated · 0% low confidence · 0% edge risk · 10% void');
  });

  it('evidence row reflects the launch state', () => {
    const avail = buildContourReviewSummary(resultStub({}), metreInput(AVAILABLE));
    expect(avail.rows.find((r) => r.key === 'evidence')!.value).toContain('Supported');
    const expl = buildContourReviewSummary(resultStub({}), metreInput(EXPLORATORY));
    const ev = expl.rows.find((r) => r.key === 'evidence')!;
    expect(ev.value).toBe('Exploratory');
    expect(ev.rationale.some((r) => /vertical units are unknown/i.test(r))).toBe(true);
  });
});

/**
 * The support row must account for the WHOLE grid.
 *
 * It printed only measured / interpolated / empty out of a five-bucket
 * tally, so a real vineyard scan read "34% measured · 2% interpolated · 0%
 * unsupported" — 36%, with the other 64% (lowConfidence + edgeRisk) shown
 * nowhere. The direction is what makes it a defect rather than a rounding
 * nit: "0% unsupported" reads as "nothing here is weak" precisely when
 * two-thirds of the surface is weakened. The stub used to hardcode both
 * weak buckets to zero, which is why no test could see it.
 */
describe('support row completeness', () => {
  const support = (r: Parameters<typeof resultStub>[0]) =>
    buildContourReviewSummary(resultStub(r), metreInput(AVAILABLE)).rows.find((x) => x.key === 'support')!;

  it('accounts for every bucket, not just the strong ones', () => {
    // The screenshot case: 34 measured, 2 interpolated, 64 weak, 0 void.
    const row = support({ measured: 340, interpolated: 20, lowConfidence: 600, edgeRisk: 40, empty: 0, total: 1000 });
    expect(row.value).toContain('34% measured');
    expect(row.value).toContain('2% interpolated');
    expect(row.value).toContain('60% low confidence');
    expect(row.value).toContain('4% edge risk');
    expect(row.value).toContain('0% void');
  });

  it('displayed percentages sum to exactly 100 even when rounding fights back', () => {
    // Three thirds each round to 33 and lose a point; the row must still
    // add up, or a reader checking the arithmetic loses trust in the panel.
    const row = support({ measured: 1, interpolated: 1, lowConfidence: 1, edgeRisk: 0, empty: 0, total: 3 });
    const sum = [...row.value.matchAll(/(\d+)%/g)].reduce((a, m) => a + Number(m[1]), 0);
    expect(sum).toBe(100);
  });

  it('does not call a mostly-weak surface high confidence', () => {
    // Confidence keyed off `empty` alone rated this 'high' because nothing
    // was strictly void — while 64% of it was weak.
    expect(support({ measured: 340, interpolated: 20, lowConfidence: 600, edgeRisk: 40, empty: 0, total: 1000 }).confidence)
      .not.toBe('high');
  });

  it('still reports a genuinely strong surface as high confidence', () => {
    expect(support({ measured: 950, interpolated: 50, lowConfidence: 0, edgeRisk: 0, empty: 0, total: 1000 }).confidence)
      .toBe('high');
  });
});

/**
 * The Source row must not claim a provenance the data lacks.
 *
 * It printed "Classified ground" whenever any measured cell existed. On a
 * scan whose classification is 0% covered, ground came from the viewer's
 * geometric filter — a derived estimate presented as a producer's survey
 * classification, which is the one direction the honesty contract forbids.
 */
describe('ground source provenance', () => {
  const sourceRow = (groundIsDerived: boolean) =>
    buildContourReviewSummary(resultStub({}), { ...metreInput(AVAILABLE), groundIsDerived }).rows.find((r) => r.key === 'source')!;

  it('says the ground is not confirmed when the run cannot vouch for it', () => {
    const row = sourceRow(true);
    expect(row.value).toBe('Ground not confirmed as the producer’s');
    expect(row.value).not.toMatch(/^Classified ground$/);
    expect(row.rationale.join(' ')).toContain('Ground is not confirmed as the producer’s class 2 as delivered.');
  });

  it('claims neither a classifier nor a source other than the file', () => {
    // The flag also holds for streamed, drawn-area or hand-edited class 2,
    // where no classifier ran and the ground did come from the file.
    const row = sourceRow(true);
    for (const text of [row.value, ...row.rationale]) {
      expect(text).not.toMatch(/classifier/i);
      expect(text).not.toMatch(/not from the source file|not read from the source file/i);
    }
  });

  it('says classified only when the source file carried the classification', () => {
    expect(sourceRow(false).value).toBe('Classified ground');
  });

  it('never rates derived ground as high confidence', () => {
    // Derived ground can be dense and still wrong; density is not provenance.
    expect(sourceRow(true).confidence).not.toBe('high');
  });
});

/**
 * The review row used to read `gate.recommendedM` alone, while the DXF, the
 * GeoJSON and ContourStudio.json all ship `result.intervalM` — which is the
 * user's explicit interval when they set one. A reviewer comparing the screen
 * to the file saw two different intervals, and the verdict on screen described
 * a number that was not in the deliverable.
 */
describe('interval row describes the interval that ships', () => {
  it('shows the user\'s explicit interval, not the gate recommendation', () => {
    const rows = buildContourReviewSummary(
      resultStub({ recommendedM: 5, intervalM: 2 }),
      metreInput(AVAILABLE),
    ).rows;
    const interval = rows.find((r) => r.key === 'interval')!;
    expect(interval.value).toContain('2');
    expect(interval.value).not.toContain('5 m ');
  });

  it('refuses internal support for an interval the gate never scored', () => {
    const rows = buildContourReviewSummary(
      resultStub({ recommendedM: 5, intervalM: 2 }),
      metreInput(AVAILABLE),
    ).rows;
    const interval = rows.find((r) => r.key === 'interval')!;
    expect(interval.value).toContain('cartographic-only');
    expect(interval.rationale.join(' ')).toMatch(/not among the gate-evaluated options/);
    expect(interval.rationale.join(' ')).toMatch(/Gate recommendation for this surface: 5/);
  });

  it('carries the gate\'s own refusal reason when it scored and declined it', () => {
    const rows = buildContourReviewSummary(
      resultStub({
        recommendedM: 5,
        intervalM: 2,
        gateOptions: [{ intervalM: 2, supported: false, reason: 'finer than 2x the measured error' }],
      }),
      metreInput(AVAILABLE),
    ).rows;
    const interval = rows.find((r) => r.key === 'interval')!;
    expect(interval.value).toContain('cartographic-only');
    expect(interval.rationale.join(' ')).toContain('finer than 2x the measured error');
  });

  it('claims support when the shipped interval IS the gate recommendation', () => {
    const rows = buildContourReviewSummary(resultStub({ recommendedM: 0.5, intervalM: 0.5 }), metreInput(AVAILABLE)).rows;
    expect(rows.find((r) => r.key === 'interval')!.value).toContain('supported (internal)');
  });
});


/**
 * The validation row reads BOTH frames.
 *
 * A contour sheet exported from a scan whose CRS never resolved printed "RMSEz
 * 0.71 m" while the same sheet's title block said the vertical unit was
 * unverified. The sheet's provenance now withholds that figure on the live
 * frame; the review bar was reading only the frame the surface was fitted
 * under, so the two would have disagreed on screen and on paper.
 */
describe('the validation row will not caption a residual "m" on an unverified frame', () => {
  it('says source Z units when the studio frame states no vertical scale', () => {
    const input: ContourReviewInput = { ...metreInput(EXPLORATORY), verticalUnit: unknownUnit() };
    const s = buildContourReviewSummary(resultStub({ rmse: 0.715 }), input);
    const validation = s.rows.find((r) => r.key === 'validation')!;
    expect(validation.value).toContain(`${(0.715).toFixed(2)} source Z units`);
    expect(validation.value).not.toMatch(/0\.7\d m\b/);
  });

  it('says metres when both the analysis and the studio frame resolved one', () => {
    const s = buildContourReviewSummary(resultStub({ rmse: 0.715 }), metreInput(AVAILABLE));
    expect(s.rows.find((r) => r.key === 'validation')!.value).toContain(`${(0.715).toFixed(2)} m`);
  });
});

describe('the validation row labels each RMSE by the test that produced it', () => {
  it('shows the blocked spatial-CV RMSE as the spatial figure and the hold-out as random', () => {
    const r = resultStub({ rmse: 0.0484 }) as unknown as Record<string, unknown>;
    r.blockedAccuracy = { rmse: 0.207, n: 400, ciStatus: 'computed', ciUnavailableReason: null, ciLow: 0.185, ciHigh: 0.234, ciLevel: 0.95 };
    const row = buildContourReviewSummary(r as unknown as AnalyseContoursResult, metreInput(AVAILABLE)).rows.find((x) => x.key === 'validation')!;
    expect(row.value).toBe('Blocked RMSE (spatial CV) 0.21 m (95% CI 0.18 m-0.23 m) · Random hold-out RMSEz 0.05 m');
    expect(row.value).not.toContain('Spatial internal');
  });

  it('never calls the hold-out figure spatial when no blocked pass ran', () => {
    const row = buildContourReviewSummary(resultStub({ rmse: 0.0484 }), metreInput(AVAILABLE)).rows.find((x) => x.key === 'validation')!;
    expect(row.value).toBe('Random hold-out RMSEz 0.05 m · Blocked spatial CV not run');
    expect(row.value.toLowerCase()).not.toContain('spatial internal');
  });
});
