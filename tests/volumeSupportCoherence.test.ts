/**
 * A stored Volume record keeps its cut, fill and net only when the support it
 * claims is possible under the live calculation's own definitions: the
 * observed, interpolated and excluded shares partition the footprint, some of
 * the footprint is observed, no more than half of it is interpolated, a lasso
 * grid figure has at least 60% of its footprint inside the scan, and the saved
 * footprint area is the area of the ring it is stored with. A record that
 * passes but that the live calculation would have marked down (over 25%
 * interpolated, under 90% inside the scan) is marked down the same way.
 */
import { describe, it, expect } from 'vitest';
import {
  checkedVolumeRecord,
  volumeFiguresProblem,
  volumeFootprintAreaProblem,
  withLiveSupportTier,
  VOLUME_SHARE_SUM_TOLERANCE,
} from '../src/render/measure/volumeRecordCheck';
import { NO_USABLE_COVERAGE_REASON } from '../src/render/measure/volumeSupportRules';
import { volumeCutFill } from '../src/render/measure/volume';
import { deriveVolumeRecord } from '../src/render/measure/measureDerivations';
import type { Vec3, VolumeRecord } from '../src/render/measure/types';

const UP: Vec3 = [0, 0, 1];
/** The 36 m² trapezoid of the saved-session fixture. */
const RING: Vec3[] = [[0, 0, 0], [4, 0, 0], [8, 6, 0], [0, 6, 0]];
const REVERSED: Vec3[] = [...RING].reverse();

const rec = (extra: Partial<VolumeRecord> = {}): VolumeRecord => ({
  fill: 40, cut: 10, net: 30, referenceZ: 0, footprintArea: 36, pointsInPolygon: 500, densityNative: 14,
  confidence: 'medium', method: 'olv.volume.stockpile-area-grid@4', gridAuthority: 'measured', ...extra,
});

describe('support rows of the saved-session table', () => {
  it('observed 0%, interpolated 0%, excluded 100%: withheld, no usable coverage', () => {
    const r = rec({ coverageFraction: 0, interpolatedFraction: 0, excludedFraction: 1 });
    expect(volumeFiguresProblem(r)).toBe(NO_USABLE_COVERAGE_REASON);
    const c = checkedVolumeRecord(r, RING, UP);
    expect(c.gridAuthority).toBe('withheld');
    expect(c.gridAuthorityReason).toBe(NO_USABLE_COVERAGE_REASON);
    expect(c.fill).toBeUndefined();
    expect(c.withheldFigures).toMatchObject({ fill: 40, cut: 10, net: 30, gridAuthority: 'measured', excludedFraction: 1 });
  });

  it('zero points, observed 0%, excluded 100%, interpolation unspecified: withheld', () => {
    const r = rec({ pointsInPolygon: 0, densityNative: 0, coverageFraction: 0, excludedFraction: 1 });
    expect(checkedVolumeRecord(r, RING, UP).gridAuthorityReason).toBe(NO_USABLE_COVERAGE_REASON);
  });

  it('zero points alone is no support, whatever shares are claimed', () => {
    const r = rec({ pointsInPolygon: 0, coverageFraction: 1, interpolatedFraction: 0, excludedFraction: 0 });
    expect(volumeFiguresProblem(r)).toBe(NO_USABLE_COVERAGE_REASON);
  });

  it('observed 20%, interpolated 80%, excluded 0%: withheld under the live 50% rule', () => {
    const r = rec({ coverageFraction: 0.2, interpolatedFraction: 0.8, excludedFraction: 0 });
    const c = checkedVolumeRecord(r, RING, UP);
    expect(c.gridAuthority).toBe('withheld');
    expect(c.gridAuthorityReason).toBe('80% of the footprint interpolated, above the 50% limit');
    expect(c.net).toBeUndefined();
  });

  it('observed 90%, interpolated 70%, excluded 60%: shares that cannot partition the footprint are withheld', () => {
    const r = rec({ coverageFraction: 0.9, interpolatedFraction: 0.7, excludedFraction: 0.6 });
    const c = checkedVolumeRecord(r, RING, UP);
    expect(c.gridAuthority).toBe('withheld');
    expect(c.gridAuthorityReason).toMatch(/shares add up to 220% of the footprint, not 100%/);
  });

  it('two shares over 100% are withheld; two that fit are not', () => {
    expect(volumeFiguresProblem(rec({ coverageFraction: 0.8, interpolatedFraction: 0.4 }))).toMatch(/add up to 120%/);
    expect(volumeFiguresProblem(rec({ coverageFraction: 0.8, excludedFraction: 0.1 }))).toBeUndefined();
  });

  it('three shares a little under 100% are withheld beyond the tolerance, kept within it', () => {
    expect(volumeFiguresProblem(rec({ coverageFraction: 0.5, interpolatedFraction: 0.2, excludedFraction: 0.2 }))).toMatch(/90%/);
    const within = 1 - VOLUME_SHARE_SUM_TOLERANCE / 2;
    expect(volumeFiguresProblem(rec({ coverageFraction: within - 0.1, interpolatedFraction: 0, excludedFraction: 0.1 }))).toBeUndefined();
  });

  it('a lasso grid record with under 60% inside the scan is withheld as the live grid refuses it', () => {
    const r = rec({ coverageFraction: 0.45, interpolatedFraction: 0.05, excludedFraction: 0.5 });
    expect(checkedVolumeRecord(r, RING, UP).gridAuthorityReason).toBe('insufficient observations');
  });
});

describe('cached footprint area', () => {
  it('3,600 saved on a 36 m² ring: withheld, the ring area reported, the saved one kept for recovery only', () => {
    const r = rec({ footprintArea: 3600, coverageFraction: 1 });
    expect(volumeFootprintAreaProblem(r, RING, UP)).toMatch(/saved footprint area 3600 does not match the ring area 36/);
    expect(checkedVolumeRecord(r, RING, UP)).toBe(r); // display and export paths take the area as restored
    const c = checkedVolumeRecord(r, RING, UP, { checkArea: true });
    expect(c.gridAuthority).toBe('withheld');
    expect(c.gridAuthorityReason).toMatch(/needs recomputing/);
    expect(c.footprintArea).toBe(36);
    expect(c.withheldFigures).toMatchObject({ footprintArea: 3600, fill: 40, net: 30, gridAuthority: 'measured' });
    expect(checkedVolumeRecord(c, RING, UP, { checkArea: true })).toBe(c);
  });

  it('is compared along the up axis the ring was cut along', () => {
    const yUp: Vec3[] = RING.map(([x, y]) => [x, 0, y]);
    expect(volumeFootprintAreaProblem(rec(), yUp, [0, 1, 0])).toBeUndefined();
    expect(volumeFootprintAreaProblem(rec(), yUp, UP)).toBeUndefined(); // zero plan area: the ring check refuses it first
  });

  it('a reversed valid ring has the same area', () => {
    expect(checkedVolumeRecord(rec({ coverageFraction: 1 }), REVERSED, UP, { checkArea: true })).toEqual(rec({ coverageFraction: 1 }));
  });
});

describe('controls that stand unchanged', () => {
  it('consistent positive and negative records with full coverage', () => {
    const pos = rec({ coverageFraction: 1 });
    const neg = rec({ fill: 10, cut: 40, net: -30, coverageFraction: 1 });
    expect(checkedVolumeRecord(pos, RING, UP, { checkArea: true })).toBe(pos);
    expect(checkedVolumeRecord(neg, RING, UP, { checkArea: true })).toBe(neg);
  });

  it('a coherent record 70/20/10', () => {
    const r = rec({ coverageFraction: 0.7, interpolatedFraction: 0.2, excludedFraction: 0.1 });
    expect(checkedVolumeRecord(r, RING, UP)).toBe(r);
  });

  it('a legacy point-sample record with no shares and no grid authority', () => {
    const { gridAuthority: _g, ...legacy } = rec({ method: 'olv.volume.stockpile@3' });
    expect(checkedVolumeRecord(legacy, RING, UP)).toBe(legacy);
  });

  it('an explicitly withheld record keeps its own reason', () => {
    const { fill: _f, cut: _c, net: _n, ...noFig } = rec();
    const w: VolumeRecord = { ...noFig, pointsInPolygon: 0, footprintArea: 3600, gridAuthority: 'withheld', gridAuthorityReason: 'outside observation support', coverageFraction: 1 };
    expect(checkedVolumeRecord(w, RING, UP)).toBe(w);
  });
});

describe('exactly 50% against just above 50% interpolated', () => {
  it('50% stands, at the live low-confidence tier: preview, low confidence', () => {
    const r = rec({ coverageFraction: 0.5, interpolatedFraction: 0.5, excludedFraction: 0 });
    expect(volumeFiguresProblem(r)).toBeUndefined();
    const c = checkedVolumeRecord(r, RING, UP);
    expect([c.fill, c.cut, c.net]).toEqual([40, 10, 30]);
    expect(c.gridAuthority).toBe('preview');
    expect(c.gridAuthorityReason).toBe('50% interpolated, low confidence');
    expect(c.confidence).toBe('low');
  });

  it('50.1% is withheld', () => {
    const c = checkedVolumeRecord(rec({ coverageFraction: 0.499, interpolatedFraction: 0.501, excludedFraction: 0 }), RING, UP);
    expect(c.gridAuthority).toBe('withheld');
    expect(c.gridAuthorityReason).toMatch(/above the 50% limit/);
  });

  it('a polygon-tool record (no grid authority) at 50% keeps its figures at low confidence', () => {
    const { gridAuthority: _g, ...poly } = rec({ method: 'olv.volume.stockpile@3', coverageFraction: 0.5, interpolatedFraction: 0.5, excludedFraction: 0 });
    const c = checkedVolumeRecord(poly, RING, UP);
    expect(c.net).toBe(30);
    expect(c.gridAuthority).toBeUndefined();
    expect(c.confidence).toBe('low');
  });
});

describe('live tiers', () => {
  it('a measured lasso record with 15% outside the scan is a preview for footprint gaps', () => {
    const c = withLiveSupportTier(rec({ coverageFraction: 0.85, interpolatedFraction: 0, excludedFraction: 0.15 }));
    expect(c.gridAuthority).toBe('preview');
    expect(c.gridAuthorityReason).toBe('footprint gaps');
  });

  it('never raises a preview or replaces its reason', () => {
    const p = rec({ gridAuthority: 'preview', gridAuthorityReason: 'display sample', coverageFraction: 0.7, interpolatedFraction: 0.3, excludedFraction: 0, confidence: 'low' });
    expect(withLiveSupportTier(p)).toBe(p);
  });
});

describe('the live calculation passes its own check', () => {
  /** A sampled bump over a footprint, with an empty band and a stripe outside the scan. */
  function cloud(seed: number): Float32Array {
    let s = seed >>> 0;
    const rnd = (): number => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
    const out: number[] = [];
    for (let i = 0; i < 4000; i++) {
      const x = rnd() * 7, y = rnd() * 6;
      if (x > 3 && x < 3.6) continue; // a gap inside the covered extent
      out.push(x, y, Math.sin(x) + 0.3 * y - 0.5);
    }
    return new Float32Array(out);
  }

  it.each([1, 2, 3, 4, 5])('seed %i: shares partition the footprint and the record stands as derived', (seed) => {
    const result = volumeCutFill({ polygon: RING, referenceZ: 0, up: UP, positions: cloud(seed) });
    const sum = result.coverageFraction! + result.interpolatedFraction! + result.excludedFraction!;
    expect(Math.abs(sum - 1)).toBeLessThan(VOLUME_SHARE_SUM_TOLERANCE / 10);
    const record = deriveVolumeRecord(result, 0, 'olv.volume.stockpile@3');
    expect(checkedVolumeRecord(record, RING, UP, { checkArea: true })).toBe(record);
    expect(checkedVolumeRecord(record, REVERSED, UP, { checkArea: true })).toBe(record);
  });
});

describe('a saved observed share near the 10% limit is never printed at the limit', () => {
  const problemAt = (coverageFraction: number): string | undefined =>
    volumeFiguresProblem({ fill: 1, cut: 0, net: 1, method: 'olv.volume.stockpile-area-grid@4', gridAuthority: 'preview', coverageFraction });

  it('just under 10% observed: under 10% observed, over 90% unaccounted for', () => {
    for (const c of [0.0999, 0.0996]) {
      const p = problemAt(c);
      expect(p).toBe('saved coverage shares incomplete: <10% observed leaves >90% of the footprint unaccounted for, more than the 50% interpolated and 40% outside the scan a figure may have');
    }
  });

  it('a share one decimal off the limit is printed with that decimal', () => {
    expect(problemAt(0.0991)).toMatch(/: 9\.9% observed leaves 90\.1% of the footprint unaccounted for/);
  });

  it('away from the limit the whole percent is printed, and at the limit the record stands', () => {
    expect(problemAt(0.05)).toMatch(/: 5% observed leaves 95% of the footprint unaccounted for/);
    expect(problemAt(0.1)).toBeUndefined();
  });
});
