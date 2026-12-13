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
import type { AnalysedBasis } from '../src/terrain/export/analysedBasis';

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
