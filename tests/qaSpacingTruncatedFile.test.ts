/**
 * On a truncated file the Quality checks spacing estimate is scaled to the
 * points the file holds, not to the header's declared total, and its text
 * says so. 120,000 points in a 100 m x 100 m square; the header declares
 * 180,000. The complete control file holds the same 120,000 points.
 */
import { describe, it, expect } from 'vitest';
import { signalsFromLive, type LiveScanAccessors } from '../src/app/processStudioMount';
import { deriveScanFacts } from '../src/process/scanFacts';
import { runQaChecks } from '../src/qa/qaChecks';
import type { CrsInfo } from '../src/io/crs';

const metreCrs = {
  source: 'epsg', name: 'WGS 84 / UTM zone 13N', epsg: 32613, linearUnit: 'metre', linearUnitToMetres: 1,
  isGeographic: false,
} as CrsInfo;

const READ = 120_000;

function scatter(): Float32Array {
  let s = 12345;
  const rnd = (): number => { s = (s * 1103515245 + 12345) >>> 0; return s / 4294967296; };
  const out = new Float32Array(READ * 3);
  for (let i = 0; i < READ; i++) { out[i * 3] = rnd() * 100; out[i * 3 + 1] = rnd() * 100; out[i * 3 + 2] = 50; }
  return out;
}
const positions = scatter();

function scan(data: ReturnType<NonNullable<LiveScanAccessors['getActiveCloudData']>>): LiveScanAccessors {
  return {
    hasStreamingSource: () => false,
    getStreamingPointCount: () => null,
    getActivePointCount: () => READ,
    getResolvedCrs: () => metreCrs,
    getPresentClassCodes: () => [],
    getClassificationDerived: () => false,
    getActiveCloudData: () => data,
  };
}

function quality(a: LiveScanAccessors) {
  const sig = signalsFromLive(a)!;
  return { spacing: sig.medianSpacing!, check: runQaChecks(deriveScanFacts(sig)).find((c) => c.id === 'CLOUD_QUALITY')! };
}

describe('Quality checks point spacing on a truncated file', () => {
  const complete = quality(scan({ positions: positions.slice(), declaredPointCount: READ }));
  const truncated = quality(scan({ positions: positions.slice(), declaredPointCount: 180_000, truncated: true, readPointCount: READ }));

  it('scales to the points read, so it matches the same points in a complete file', () => {
    expect(truncated.spacing).toBeCloseTo(complete.spacing, 10);
  });

  it('says it is scaled to the points read', () => {
    expect(truncated.check.reason).toContain('scaled to the 120,000 points read.');
    expect(truncated.check.reason).not.toContain('full point count');
  });

  it('keeps the full point count wording on a complete file', () => {
    expect(complete.check.reason).toContain('scaled to the full point count.');
  });
});
