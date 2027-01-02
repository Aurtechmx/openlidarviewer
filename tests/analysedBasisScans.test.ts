/**
 * analysedBasisScans.test.ts: a run that read two loaded scans states its
 * analysed points against both scans' total and says two scans were read.
 *
 * Figures: a west scan (991,369 points) and an east scan (1,031,451 points)
 * shown together, east active. The gather reads every 7th point of both:
 * ceil(2,022,820 / 7) = 288,975, stated against both totals, not as
 * "288,975 of 1,031,451".
 */
import { describe, expect, it } from 'vitest';
import { analysedBasisLine, analysedBasisOf, readScansOf } from '../src/terrain/export/analysedBasis';
import { reportWords } from '../src/terrain/export/reportWords';

const WEST = { pointCount: 991_369, declaredPointCount: 991_369 };
const EAST = { pointCount: 1_031_451, declaredPointCount: 1_031_451 };
const FACTS = { coverage: 'full' as const, pointCount: EAST.pointCount };

describe('the analysed basis of a run over two scans', () => {
  it('sets the points read against the total of every scan read', () => {
    const scans = readScansOf([WEST, EAST], null);
    expect(scans).toEqual({ count: 2, declaredPointCount: 2_022_820, coverage: 'full', activeRead: true });
    const b = analysedBasisOf(FACTS, 288_975, EAST.declaredPointCount, null, 2_022_820, undefined, undefined, scans);
    expect(b.declaredPointCount).toBe(2_022_820);
    expect(b.scanCount).toBe(2);
    expect(analysedBasisLine(b)).toBe('288,975 of 2,022,820 points from 2 scans (analysis subsample of the fully loaded scans); whole-dataset support not claimed');
  });

  it('a run over one scan keeps that scan\'s own total', () => {
    expect(readScansOf([EAST], null)).toBeNull();
    const b = analysedBasisOf(FACTS, 257_863, EAST.declaredPointCount, null, EAST.pointCount, undefined, undefined, readScansOf([EAST], null));
    expect(analysedBasisLine(b)).toBe('257,863 of 1,031,451 points (analysis subsample of the fully loaded scan); whole-dataset support not claimed');
  });

  it('a stream beside a scan counts as a scan read; its total is unstated when the stream declares none', () => {
    expect(readScansOf([EAST], { declaredPointCount: 500 })).toEqual({ count: 2, declaredPointCount: 1_031_951, coverage: 'resident-only', activeRead: true });
    const unknown = readScansOf([EAST], { declaredPointCount: null });
    expect(unknown).toEqual({ count: 2, declaredPointCount: null, coverage: 'resident-only', activeRead: true });
    const b = analysedBasisOf({ coverage: 'resident-only', pointCount: 9 }, 100, 1_031_451, null, undefined, undefined, undefined, unknown);
    expect(analysedBasisLine(b)).toBe('100 points from 2 scans (resident streaming set); whole-dataset support not claimed');
  });

  it('a fully loaded active scan beside a stream is not called fully loaded', () => {
    const scans = readScansOf([EAST], { declaredPointCount: 4_000_000 });
    const b = analysedBasisOf(FACTS, 300_000, EAST.declaredPointCount, null, 1_200_000, undefined, undefined, scans);
    expect(b.coverage).toBe('resident-only');
    expect(analysedBasisLine(b)).not.toContain('fully loaded');
    expect(analysedBasisLine(b)).toBe('300,000 of 5,031,451 points from 2 scans (analysed subsample of the resident streaming set, 1,200,000 resident); whole-dataset support not claimed');
  });

  it('a fully loaded active scan beside a display-sample layer is not called fully loaded', () => {
    const sampledWest = { pointCount: 141_625, declaredPointCount: 991_369 };
    const scans = readScansOf([sampledWest, EAST], null);
    expect(scans?.coverage).toBe('sampled');
    const b = analysedBasisOf(FACTS, 1_173_076, EAST.declaredPointCount, null, 1_173_076, undefined, undefined, scans);
    expect(analysedBasisLine(b)).not.toContain('fully loaded');
    expect(analysedBasisLine(b)).toBe('1,173,076 of 2,022,820 points from 2 scans (display sample); whole-dataset support not claimed');
  });

  it('a truncated scan read beside another scan is a truncated file, not a display sample', () => {
    // SL east cut short: the header declares 1,031,451 records, the body holds 618,870.
    const cut = { pointCount: 618_870, declaredPointCount: 1_031_451, metadata: { truncation: { read: 618_870, declared: 1_031_451 } } };
    const scans = readScansOf([WEST, cut], null);
    expect(scans).toEqual({ count: 2, declaredPointCount: 2_022_820, coverage: 'partial', activeRead: true, readPointCount: 1_610_239 });
    const b = analysedBasisOf({ coverage: 'full', pointCount: WEST.pointCount }, 1_610_239, WEST.declaredPointCount, null, 1_610_239, undefined, undefined, scans);
    expect(analysedBasisLine(b)).toBe('1,610,239 of 2,022,820 points from 2 scans (truncated file); whole-dataset support not claimed');
    expect(analysedBasisLine(b)).not.toContain('display sample');
  });

  it('one scan read in place of the active scan is stated against its own total and coverage', () => {
    // A (200,000 points) active and hidden; B (1,000,000 points) the only scan shown.
    const A = { coverage: 'full' as const, pointCount: 200_000 };
    const B = { pointCount: 1_000_000, declaredPointCount: 1_000_000 };
    expect(readScansOf([B], null, false)).toEqual({ count: 1, declaredPointCount: 1_000_000, coverage: 'full', activeRead: false });
    const b = analysedBasisOf(A, 1_000_000, 200_000, null, 1_000_000, undefined, undefined, readScansOf([B], null, false));
    expect(b.declaredPointCount).toBe(1_000_000);
    expect(b.scanCount).toBeUndefined();
    expect(analysedBasisLine(b)).toBe('1,000,000 of 1,000,000 points (full read)');
    // A display sample of B read while a full A is active keeps B's coverage and stride.
    const sampledB = { pointCount: 100_000, declaredPointCount: 1_000_000 };
    const s = analysedBasisOf(A, 100_000, 200_000, null, 100_000, undefined, undefined, readScansOf([sampledB], null, false));
    expect(s.coverage).toBe('sampled');
    expect(analysedBasisLine(s)).toBe('100,000 of 1,000,000 points (display sample, stride 10); whole-dataset support not claimed');
    // A stream read alone while a static scan is active.
    expect(readScansOf([], { declaredPointCount: 5_000_000 }, false)).toEqual({ count: 1, declaredPointCount: 5_000_000, coverage: 'resident-only', activeRead: false });
    // Nothing read states nothing.
    expect(readScansOf([], null, false)).toBeNull();
  });

  it('two scans read in place of a hidden display-sample active scan are stated at their own coverage', () => {
    const scans = readScansOf([WEST, EAST], null, false);
    const b = analysedBasisOf({ coverage: 'sampled', pointCount: 9 }, 2_022_820, 9, null, 2_022_820, undefined, undefined, scans);
    expect(b.coverage).toBe('full');
    expect(analysedBasisLine(b)).not.toContain('display sample');
    const cut = analysedBasisOf({ coverage: 'partial', pointCount: 9 }, 2_022_820, 9, null, 2_022_820, undefined, undefined, scans);
    expect(cut.coverage).toBe('full');
  });

  it('states no stride for a sampled active scan read with another scan', () => {
    // East sampled at stride 7, west fully loaded: 147,350 + 991,369 = 1,138,719.
    // 2,022,820 / 1,138,719 is no stride of either scan.
    const sampledEast = { pointCount: 147_350, declaredPointCount: 1_031_451 };
    const scans = readScansOf([WEST, sampledEast], null);
    const b = analysedBasisOf({ coverage: 'sampled', pointCount: sampledEast.pointCount }, 1_011_410, sampledEast.declaredPointCount, null, 1_011_410, undefined, undefined, scans);
    expect(b.loadStride).toBeNull();
    expect(analysedBasisLine(b)).not.toContain('stride');
  });

  it('counts a file whose header declares too few points with the points it holds', () => {
    const low = { ...EAST, metadata: { truncation: { read: EAST.pointCount, declared: 1_500_000, lowCount: true } } };
    expect(readScansOf([WEST, low], null)).toMatchObject({ declaredPointCount: 2_491_369, coverage: 'partial', readPointCount: 2_022_820 });
    const unknown = { ...low, metadata: { truncation: { ...low.metadata.truncation, atLeast: true } } };
    expect(readScansOf([WEST, unknown], null)?.declaredPointCount).toBeNull();
  });

  it('is written in every export language', () => {
    const line = analysedBasisLine(analysedBasisOf(FACTS, 288_975, null, null, 2_022_820, undefined, undefined, readScansOf([WEST, EAST], null)));
    expect(reportWords({ lang: 'es', numberStyle: 'comma' }).translate(line))
      .toMatch(/^288\D975 de 2\D022\D820 puntos de 2 escaneos \(submuestra de análisis de los escaneos cargados por completo\); no se afirma respaldo de todo el conjunto de datos$/);
    for (const lang of ['pt', 'fr', 'de'] as const) {
      expect(reportWords({ lang, numberStyle: 'point' }).translate(line), lang).not.toBeNull();
    }
  });
});
