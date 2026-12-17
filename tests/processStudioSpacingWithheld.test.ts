/**
 * processStudioSpacingWithheld.test.ts
 *
 * The Process Studio spacing probe leaves Withheld points out of its sample
 * and out of the point count its √(P/N) density correction divides by, so the
 * figure describes the points the analysis tools read. Known answer: a 1 m
 * grid whose odd rows and odd columns are Withheld keeps a 2 m grid, and the
 * probe must report 2 m.
 */
import { describe, expect, it } from 'vitest';

import { signalsFromLive } from '../src/app/processStudioMount';
import type { LiveScanAccessors } from '../src/app/processStudioMount';
import type { CrsInfo } from '../src/io/crs';
import { encodeExtendedClassificationFlags } from '../src/lasSemantics';
import { deriveScanFacts } from '../src/process/scanFacts';
import { runQaChecks } from '../src/qa/qaChecks';

const W = encodeExtendedClassificationFlags({ withheld: true });
const O = encodeExtendedClassificationFlags({ overlap: true });

const metreCrs = {
  source: 'epsg',
  name: 'WGS 84 / UTM zone 12N',
  epsg: 32612,
  linearUnit: 'metre',
  linearUnitToMetres: 1,
  isGeographic: false,
  verticalUnitToMetres: 1,
} as CrsInfo;

/** A flat side x side grid at `step` spacing, row-major. */
function grid(side: number, step: number): Float32Array {
  const out = new Float32Array(side * side * 3);
  let k = 0;
  for (let r = 0; r < side; r++) {
    for (let c = 0; c < side; c++) {
      out[k++] = c * step;
      out[k++] = r * step;
      out[k++] = 0;
    }
  }
  return out;
}

/** Withheld on every point in an odd row or an odd column: a quarter is kept. */
function oddRowsAndColumnsWithheld(side: number, mark = W): Uint8Array {
  const f = new Uint8Array(side * side);
  for (let r = 0; r < side; r++) {
    for (let c = 0; c < side; c++) if (r % 2 === 1 || c % 2 === 1) f[r * side + c] = mark;
  }
  return f;
}

type CloudData = ReturnType<NonNullable<LiveScanAccessors['getActiveCloudData']>>;

function scan(data: () => CloudData, crs: CrsInfo = metreCrs): LiveScanAccessors {
  return {
    hasStreamingSource: () => false,
    getStreamingPointCount: () => null,
    getActivePointCount: () => 6400,
    getResolvedCrs: () => crs,
    getPresentClassCodes: () => [],
    getClassificationDerived: () => false,
    getActiveCloudData: data,
  };
}

describe('the spacing probe leaves Withheld points out', () => {
  it('reports the kept-grid spacing on a fully loaded grid', () => {
    const positions = grid(80, 1);
    const sig = signalsFromLive(scan(() => ({ positions, declaredPointCount: 6400, classificationFlags: oddRowsAndColumnsWithheld(80) })))!;
    expect(sig.medianSpacing).toBeCloseTo(2, 6);
  });

  it('scales the declared total by the kept share when only a sample is loaded', () => {
    // 80 x 80 loaded at 2 m, a uniform 1-in-4 sample of a declared 160 x 160
    // grid at 1 m. A quarter of the loaded points are kept (4 m apart), so the
    // file's kept total is estimated as 25,600 x 1/4 = 6,400 over the same
    // area, a 2 m grid: 4 m x √(1,600 / 6,400) = 2 m.
    const positions = grid(80, 2);
    const sig = signalsFromLive(scan(() => ({ positions, declaredPointCount: 25_600, classificationFlags: oddRowsAndColumnsWithheld(80) })))!;
    expect(sig.medianSpacing).toBeCloseTo(2, 6);
  });

  it('scales a truncated file\'s records read the same way', () => {
    const positions = grid(80, 2);
    const sig = signalsFromLive(scan(() => ({
      positions, declaredPointCount: 40_000, truncated: true, readPointCount: 25_600,
      classificationFlags: oddRowsAndColumnsWithheld(80),
    })))!;
    expect(sig.medianSpacing).toBeCloseTo(2, 6);
  });

  it('applies on the path that rescales heights in another unit', () => {
    const footHeights = { ...metreCrs, verticalUnitToMetres: 0.3048 } as CrsInfo;
    const positions = grid(80, 1);
    const sig = signalsFromLive(scan(() => ({ positions, upAxis: 'z', classificationFlags: oddRowsAndColumnsWithheld(80) }), footHeights))!;
    expect(sig.medianSpacing).toBeCloseTo(2, 6);
  });

  it('keeps Overlap points, and a cloud with nothing Withheld reads as before', () => {
    const positions = grid(80, 1);
    const plain = signalsFromLive(scan(() => ({ positions })))!.medianSpacing;
    const overlap = signalsFromLive(scan(() => ({ positions, classificationFlags: oddRowsAndColumnsWithheld(80, O) })))!.medianSpacing;
    expect(plain).toBeDefined();
    expect(overlap).toBe(plain);
    expect(plain).not.toBeCloseTo(2, 1);
  });

  it('does not return a memoised value from before the flags were read', () => {
    // One positions buffer, probed without flags, then with them, then
    // without again: each answer matches its own flags.
    const positions = grid(80, 1);
    let flags: Uint8Array | undefined;
    const live = scan(() => ({ positions, ...(flags ? { classificationFlags: flags } : {}) }));
    const before = signalsFromLive(live)!.medianSpacing!;
    flags = oddRowsAndColumnsWithheld(80);
    expect(signalsFromLive(live)!.medianSpacing).toBeCloseTo(2, 6);
    flags = undefined;
    expect(signalsFromLive(live)!.medianSpacing).toBe(before);
  });

  it('ignores a flags channel that does not line up with the points', () => {
    const positions = grid(80, 1);
    const plain = signalsFromLive(scan(() => ({ positions })))!.medianSpacing;
    const short = signalsFromLive(scan(() => ({ positions, classificationFlags: new Uint8Array(10).fill(W) })))!.medianSpacing;
    expect(short).toBe(plain);
  });

  it('states the Withheld count in the cloud-quality text', () => {
    const positions = grid(80, 2);
    const sig = signalsFromLive(scan(() => ({ positions, declaredPointCount: 25_600, classificationFlags: oddRowsAndColumnsWithheld(80) })))!;
    const quality = runQaChecks(deriveScanFacts(sig)).find((c) => c.id === 'CLOUD_QUALITY')!;
    expect(quality.status).toBe('pass');
    expect(quality.reason).toContain('2.00 m');
    expect(quality.reason).toContain('4,800 of the 6,400 loaded points are Withheld');
    expect(quality.reason).toContain('by the share kept');
  });

  it('says nothing about Withheld points when none were left out', () => {
    const positions = grid(80, 1);
    const sig = signalsFromLive(scan(() => ({ positions, classificationFlags: new Uint8Array(6400) })))!;
    const quality = runQaChecks(deriveScanFacts(sig)).find((c) => c.id === 'CLOUD_QUALITY')!;
    expect(quality.reason).not.toContain('Withheld');
  });
});
