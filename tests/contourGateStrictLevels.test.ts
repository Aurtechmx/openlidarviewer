/**
 * contourGateStrictLevels.test.ts
 *
 * The interval gate and the contour tracer must agree on which intervals draw
 * lines. `contoursAt` traces nothing at a level equal to the lowest or highest
 * cell, so the gate may not count such a level. Otherwise a flat site whose
 * lowest point sits on a round number (100.00 to 100.08) would pass every
 * candidate, get the coarsest (10) and draw nothing.
 *
 * The gate's RMSE reason also carries the source vertical unit, and the map
 * sheet dialog writes its interval options in that unit.
 */

import { describe, it, expect } from 'vitest';
import { gateIntervals, namedVerticalUnit } from '../src/terrain/contour/intervalGate';
import { computeTerrainCore, contoursFromCore } from '../src/terrain/contour/analyseContours';
import { describeIntervalOption, intervalOptionUnit } from '../src/terrain/contour/contourCopy';
import {
  contourStudioLaunchStateFromResult,
  type LaunchFrameContext,
} from '../src/terrain/contourStudio/contourStudioLaunchStateFromResult';
import { buildContourReviewSummary } from '../src/terrain/contourStudio/contourReviewSummary';
import { baseContourStudioState } from '../src/terrain/contourStudio/contourStudioState';
import { knownUnit } from '../src/units/units';

/** A 30 by 30 plane rising from exactly 100.00 to 100.08 along x. */
function lowReliefPlane(): Float32Array {
  const pts: number[] = [];
  for (let y = 0; y < 30; y++) {
    for (let x = 0; x < 30; x++) pts.push(x, y, 100 + (0.08 * x) / 29);
  }
  return new Float32Array(pts);
}

describe('interval gate: a level on the bounds draws no line', () => {
  it('does not support an interval whose only level equals minZ', () => {
    const g = gateIntervals({ cellSizeM: 1, elevationRangeM: 0.08, minZ: 100, maxZ: 100.08, rmseM: 0 });
    for (const o of g.options) {
      expect(o.supported, `${o.intervalM} has no level strictly inside 100..100.08`).toBe(false);
      expect(o.reason).toMatch(/yields no contours/);
    }
    expect(g.recommendedM).toBeNull();
  });

  it('does not support an interval whose only level equals maxZ', () => {
    const g = gateIntervals({ cellSizeM: 1, elevationRangeM: 0.5, minZ: 99.5, maxZ: 100, candidates: [1] });
    expect(g.options[0].supported).toBe(false);
  });

  it('supports an interval with a level strictly inside the range', () => {
    const g = gateIntervals({ cellSizeM: 1, elevationRangeM: 0.16, minZ: 100, maxZ: 100.16, rmseM: 0, candidates: [0.1, 0.5, 10] });
    expect(g.options.map((o) => [o.intervalM, o.supported])).toEqual([[0.1, true], [0.5, false], [10, false]]);
    expect(g.recommendedM).toBe(0.1);
    // A level inside an off-grid span still counts.
    const h = gateIntervals({ cellSizeM: 1, elevationRangeM: 0.8, minZ: 0.4, maxZ: 1.2, candidates: [1] });
    expect(h.options[0].supported).toBe(true);
  });
});

describe('interval gate and contour tracer agree', { timeout: 60_000 }, () => {
  const core = computeTerrainCore(lowReliefPlane(), { cellSizeM: 1, crs: 'EPSG:32610', verticalUnitToMetres: 1 });

  it('every interval the gate supports draws lines, and every one it refuses as too coarse draws none', () => {
    const gate = contoursFromCore(core).gate;
    expect(gate.options.length).toBeGreaterThan(0);
    for (const o of gate.options) {
      const drawn = contoursFromCore(core, { intervalM: o.intervalM }).model.features.length;
      if (o.supported) expect(drawn, `${o.intervalM} supported`).toBeGreaterThan(0);
      if (/yields no contours/.test(o.reason)) expect(drawn, `${o.intervalM} refused`).toBe(0);
    }
  });

  it('picks no interval when none draws a line, instead of the coarsest one', () => {
    const r = contoursFromCore(core);
    expect(r.gate.recommendedM).toBeNull();
    expect(r.intervalM).toBeNull();
    expect(r.model.features).toHaveLength(0);
  });

  it('names the relief as the cause and does not block the surface', () => {
    const r = contoursFromCore(core);
    expect(r.gate.reliefTooSmall).toBe(
      'The relief (0.08 m) is too small for the finest contour interval offered (0.1 m), so no contours are drawn.',
    );
    // The hold-out error is tiny and every cell is measured: the old reason
    // blamed sparseness or vertical error and blocked the whole surface.
    expect(r.quality.reasons.join(' ')).not.toMatch(/too sparse or vertical error too high/);
    expect(r.quality.reasons).toContain(r.gate.reliefTooSmall);
    expect(r.quality.readiness).not.toBe('blocked');
    const launch = contourStudioLaunchStateFromResult(r, {
      streaming: false, verticalUnitsKnown: true, crsProjected: true,
    } as LaunchFrameContext);
    expect(launch.status).not.toBe('unavailable');
  });

  it('the Studio review names no interval and says why', () => {
    // With a resolved metre frame the grid recommender still advises 0.1 from
    // its own metre ladder.
    const r = contoursFromCore(computeTerrainCore(lowReliefPlane(), {
      cellSizeM: 1, crs: 'EPSG:32610', verticalUnitToMetres: 1, horizontalUnitToMetres: 1,
    }));
    expect(r.gridRecommendation?.contourIntervalM).toBe(0.1);
    const row = buildContourReviewSummary(r, {
      launch: { status: 'exploratory', title: 't', message: 'm', reasons: [], visible: true, actionEnabled: true, actionLabel: 'a' },
      state: baseContourStudioState(),
      verticalUnit: knownUnit(1),
      sourceUnitLabel: 'm',
      crsProjected: true,
    }).rows.find((x) => x.key === 'interval')!;
    expect(row.value).toBe('none supportable');
    expect(row.value).not.toMatch(/0\.1/);
    expect(row.rationale[0]).toBe(r.gate.reliefTooSmall);
  });

  it('the relief sentence has a row in every report language', async () => {
    const { reportWords } = await import('../src/terrain/export/reportWords');
    const text = contoursFromCore(core).gate.reliefTooSmall!;
    const de = reportWords({ lang: 'de', numberStyle: 'comma' } as Parameters<typeof reportWords>[0]).translate(text);
    expect(de).toBe('Das Relief (0,08 m) ist zu gering für die feinste angebotene Äquidistanz (0,1 m), daher werden keine Höhenlinien gezeichnet.');
    const bare = gateIntervals({ cellSizeM: 1, elevationRangeM: 0.08, minZ: 100, maxZ: 100.08, rmseM: 0 }).reliefTooSmall!;
    expect(bare).toBe('The relief (0.08) is too small for the finest contour interval offered (0.1), so no contours are drawn.');
    expect(reportWords({ lang: 'es', numberStyle: 'point' } as Parameters<typeof reportWords>[0]).translate(bare)).not.toBeNull();
  });

  it('keeps the error refusal apart from the relief one', () => {
    // A finer interval refused for error and a coarser one for no lines: the
    // relief is not the only cause, so no relief sentence.
    const g = gateIntervals({ cellSizeM: 1, elevationRangeM: 0.4, minZ: 100.05, maxZ: 100.45, rmseM: 0.3, candidates: [0.5, 1] });
    expect(g.recommendedM).toBeNull();
    expect(g.reliefTooSmall).toBeUndefined();
  });
});

describe('the interval unit', () => {
  it('names the metre and the foot, and nothing else', () => {
    expect(namedVerticalUnit(1)).toBe('m');
    expect(namedVerticalUnit(0.3048)).toBe('ft');
    expect(namedVerticalUnit(1200 / 3937)).toBe('ft');
    expect(namedVerticalUnit(0.01)).toBeNull();
    expect(namedVerticalUnit(null)).toBeNull();
  });

  it('prints the RMSE in the reason with the source unit when known', () => {
    const ft = gateIntervals({ cellSizeM: 1, elevationRangeM: 40, minZ: 0, maxZ: 40, rmseM: 0.63, unitLabel: 'ft' });
    expect(ft.options.find((o) => o.intervalM === 0.5)!.reason).toBe('finer than 2× surface error (RMSE 0.63 ft)');
    const none = gateIntervals({ cellSizeM: 1, elevationRangeM: 40, minZ: 0, maxZ: 40, rmseM: 0.63 });
    expect(none.options.find((o) => o.intervalM === 0.5)!.reason).toBe('finer than 2× surface error (RMSE 0.63)');
  });

  it('the terrain run passes the foot to the gate on a foot frame', () => {
    const pts = lowReliefPlane().map((v, i) => (i % 3 === 2 ? (v - 100) * 300 : v));
    const r = contoursFromCore(computeTerrainCore(pts, {
      cellSizeM: 1, crs: 'EPSG:2992', verticalUnitToMetres: 0.3048, verticalScaleKnown: true,
    }));
    const reasons = r.gate.options.map((o) => o.reason).filter((t) => t.includes('RMSE'));
    for (const t of reasons) expect(t).toMatch(/RMSE [\d.]+ ft\)$/);
  });

  it('writes the dialog options in the scan unit, never a guessed metre', () => {
    const opt = { intervalM: 2, supported: true, reason: '' };
    expect(describeIntervalOption(opt, intervalOptionUnit(0.3048))).toBe('2 ft contours');
    expect(describeIntervalOption(opt, intervalOptionUnit(1))).toBe('2 m contours');
    expect(describeIntervalOption(opt, intervalOptionUnit(undefined))).toBe('2 (vertical unit unverified) contours');
    expect(describeIntervalOption({ intervalM: 0.5, supported: false, reason: 'r' }, intervalOptionUnit(null)))
      .toBe('0.5 (vertical unit unverified): unavailable (r)');
  });
});
