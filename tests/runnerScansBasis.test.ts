/**
 * runnerScansBasis.test.ts: the runner sets the analysed basis against the
 * scans the gather read, not only the active scan.
 *
 * Two loaded scans read together are stated against their combined total. A
 * run that read one scan other than the active one (the active scan hidden)
 * is stated against that scan's own total. A stream that joined the read
 * counts as a scan.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { clearTerrainCoreCache } from '../src/terrain/contour/terrainCoreCache';
import { recordAnalysisInputs } from '../src/io/streamedClouds';
import { installRecordingDom } from './helpers/recordingDom';
import { gentlePlane, scanFacts, terrainRunnerHarness } from './helpers/terrainRunnerHarness';
import { analysedBasisLine, type AnalysedBasis } from '../src/terrain/export/analysedBasis';
import type { Truncation } from '../src/io/truncation';

beforeAll(installRecordingDom);

const A = { pointCount: 200_000, declaredPointCount: 200_000 };
const B = { pointCount: 1_000_000, declaredPointCount: 1_000_000 };

/** Run once with the gather reading `read` and return the frame's basis. */
async function basisFor(read: readonly string[], opts: { streamed?: boolean; stream?: number | null; layers?: Record<string, object>; activeCoverage?: 'full' | 'sampled' | 'partial' } = {}): Promise<AnalysedBasis | undefined> {
  const n = gentlePlane().length / 3;
  const h = terrainRunnerHarness({
    getScanFacts: () => ({ ...scanFacts(opts.activeCoverage ?? 'full'), pointCount: A.pointCount }),
    class2Ground: true,
    layers: opts.layers ?? { 'scan-1': A, 'scan-2': B },
    ...(opts.stream !== undefined ? { streamingCloud: { sourcePointCount: opts.stream } } : {}),
    gather: () => {
      const positions = gentlePlane();
      if (opts.streamed) recordAnalysisInputs(positions, { files: [], streamed: true });
      return {
        positions, classification: new Uint8Array(n).fill(2), groundIsDerived: false,
        residentOnly: false, sampled: false, totalPoints: n, sourceUpAxis: 'z' as const, withheldExcluded: true, withheldExcludedCount: 0,
        sourceEpochs: Object.fromEntries(read.map((id) => [id, 0])),
      };
    },
  });
  await h.runner.run();
  return h.frames[0]?.analysedBasis;
}

describe('the runner states the basis against the scans read', { timeout: 120_000 }, () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    clearTerrainCoreCache();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warnSpy.mockRestore());

  it('two scans read: their combined total and a count of two', async () => {
    const b = await basisFor(['scan-1', 'scan-2']);
    expect(b?.declaredPointCount).toBe(1_200_000);
    expect(b?.scanCount).toBe(2);
  });

  it('the active scan alone: its own total, no scan count', async () => {
    const b = await basisFor(['scan-1']);
    expect(b?.declaredPointCount).toBe(200_000);
    expect(b?.scanCount).toBeUndefined();
  });

  it('one other scan read while the active scan is hidden: that scan\'s total and coverage', async () => {
    const sampledB = { pointCount: 100_000, declaredPointCount: 1_000_000 };
    const b = await basisFor(['scan-2'], { layers: { 'scan-1': A, 'scan-2': sampledB } });
    expect(b?.declaredPointCount).toBe(1_000_000);
    expect(b?.coverage).toBe('sampled');
    expect(b?.scanCount).toBeUndefined();
  });

  it('a stream beside the active scan: counted, with the stream\'s total and resident-only coverage', async () => {
    const b = await basisFor(['scan-1'], { streamed: true, stream: 5_000_000 });
    expect(b?.declaredPointCount).toBe(5_200_000);
    expect(b?.scanCount).toBe(2);
    expect(b?.coverage).toBe('resident-only');
  });

  it('a stream of a truncated file is set against the points the file declares or holds, whichever is more', async () => {
    let basis: AnalysedBasis | undefined;
    const lineFor = async (sourcePointCount: number, truncation: Truncation | null): Promise<string> => {
      const h = terrainRunnerHarness({
        getScanFacts: () => ({ ...scanFacts('resident-only', 'streaming'), pointCount: sourcePointCount }),
        class2Ground: true, layers: {}, streamingCloud: { sourcePointCount, truncation, renderOrigin: [500_000, 4_500_000, 0], dataBounds: () => [0, 0, 0, 2_000, 2_000, 100] },
      });
      await h.runner.run();
      basis = h.frames[0]?.analysedBasis;
      return analysedBasisLine(basis);
    };
    // The run reads 400 points. All of the points read from the file, as a loaded file states it.
    expect(await lineFor(400, { read: 400, declared: 1000, lowCount: true })).toBe('400 of 1,000 points (truncated file); whole-dataset support not claimed');
    expect(basis?.readPointCount).toBe(400);
    // No total is stated when only the fewest points the file can hold are known.
    expect(await lineFor(400, { read: 400, declared: 1000, lowCount: true, atLeast: true })).toBe('400 points (truncated file); whole-dataset support not claimed');
    // A part of them.
    expect(await lineFor(900, { read: 900, declared: 1000 })).toBe('400 of 1,000 points (resident streaming set); whole-dataset support not claimed');
    // A whole file.
    expect(await lineFor(900, null)).toBe('400 of 900 points (resident streaming set); whole-dataset support not claimed');
  });

  it('a loaded file whose header declares too few points is set against the points it holds', async () => {
    const lineFor = async (truncation: Truncation): Promise<string> => {
      const n = gentlePlane().length / 3;
      const scan = { pointCount: n, declaredPointCount: n, metadata: { truncation } };
      const h = terrainRunnerHarness({ getScanFacts: () => ({ ...scanFacts('partial'), pointCount: n }), class2Ground: true, layers: { 'scan-1': scan } });
      await h.runner.run();
      return analysedBasisLine(h.frames[0]?.analysedBasis);
    };
    const n = gentlePlane().length / 3;
    expect(await lineFor({ read: n, declared: 1000, lowCount: true })).toBe(`${n} of 1,000 points (truncated file); whole-dataset support not claimed`);
    expect(await lineFor({ read: n, declared: 1000, lowCount: true, atLeast: true })).toBe(`${n} points (truncated file); whole-dataset support not claimed`);
  });

  it('a truncated stream beside the active scan counts with the points its file holds', async () => {
    const n = gentlePlane().length / 3;
    const h = terrainRunnerHarness({
      getScanFacts: () => ({ ...scanFacts('full'), pointCount: A.pointCount }), class2Ground: true, layers: { 'scan-1': A },
      streamingCloud: { sourcePointCount: 1_000_000, truncation: { read: 1_000_000, declared: 5_000_000, lowCount: true } },
      gather: () => {
        const positions = gentlePlane();
        recordAnalysisInputs(positions, { files: [], streamed: true });
        return {
          positions, classification: new Uint8Array(n).fill(2), groundIsDerived: false, residentOnly: false, sampled: false, totalPoints: n,
          sourceUpAxis: 'z' as const, withheldExcluded: true, withheldExcludedCount: 0, sourceEpochs: { 'scan-1': 0 },
        };
      },
    });
    await h.runner.run();
    expect(h.frames[0]?.analysedBasis?.declaredPointCount).toBe(5_200_000);
  });

  it('a part of a truncated stream read with a loaded scan stays a part, however many points the two give', async () => {
    const n = gentlePlane().length / 3;
    const h = terrainRunnerHarness({
      getScanFacts: () => ({ ...scanFacts('resident-only', 'streaming'), pointCount: n - 100 }), class2Ground: true, layers: { 'scan-2': B },
      streamingCloud: { sourcePointCount: n - 100, truncation: { read: n - 100, declared: 1_000 }, renderOrigin: [500_000, 4_500_000, 0], dataBounds: () => [0, 0, 0, 2_000, 2_000, 100] },
      gather: () => {
        const positions = gentlePlane();
        recordAnalysisInputs(positions, { files: [], streamed: true });
        return {
          positions, classification: new Uint8Array(n).fill(2), groundIsDerived: false, residentOnly: true, sampled: false, totalPoints: n,
          sourceUpAxis: 'z' as const, withheldExcluded: true, withheldExcludedCount: 0, sourceEpochs: { 'scan-2': 0 },
        };
      },
    });
    await h.runner.run();
    const basis = h.frames[0]?.analysedBasis;
    expect(basis).toMatchObject({ coverage: 'resident-only', declaredPointCount: 1_001_000, scanCount: 2 });
  });

  it('a stream read alone while a static scan is active and hidden: the stream\'s total', async () => {
    const b = await basisFor([], { streamed: true, stream: 5_000_000 });
    expect(b?.declaredPointCount).toBe(5_000_000);
    expect(b?.coverage).toBe('resident-only');
    expect(b?.scanCount).toBeUndefined();
  });

  it('two other scans read while a display-sample active scan is hidden: their coverage, not the hidden scan\'s', async () => {
    const C = { pointCount: 300_000, declaredPointCount: 300_000 };
    const b = await basisFor(['scan-2', 'scan-3'], { activeCoverage: 'sampled', layers: { 'scan-1': A, 'scan-2': B, 'scan-3': C } });
    expect(b?.declaredPointCount).toBe(1_300_000);
    expect(b?.scanCount).toBe(2);
    expect(b?.coverage).toBe('full');
  });

  it('the source interpretation names the scan read, not the hidden active scan', async () => {
    const meta = (level: string) => ({ metadata: { interpretationLevel: level } });
    const one = await basisFor(['scan-2'], { layers: { 'scan-1': { ...A, ...meta('heuristic') }, 'scan-2': { ...B, ...meta('validated') } } });
    expect(one?.interpretationLevel).toBe('validated');
    const C = { pointCount: 300_000, declaredPointCount: 300_000, ...meta('validated') };
    const two = await basisFor(['scan-2', 'scan-3'], { layers: { 'scan-1': { ...A, ...meta('heuristic') }, 'scan-2': { ...B, ...meta('validated') }, 'scan-3': C } });
    expect(two?.interpretationLevel).toBeNull();
    const active = await basisFor(['scan-1'], { layers: { 'scan-1': { ...A, ...meta('heuristic') }, 'scan-2': B } });
    expect(active?.interpretationLevel).toBe('heuristic');
  });
});
