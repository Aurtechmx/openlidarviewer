/**
 * A streamed scan whose source has no classification channel (a 3D Tiles
 * pnts tileset, an EPT schema with no Classification dimension) never
 * delivers class codes, so the Quality checks say no classification is
 * present, as for a loaded scan. The "wait for class codes" sentence is kept
 * for a stream whose source declares the channel.
 */
import { describe, it, expect } from 'vitest';
import { deriveScanFacts } from '../src/process/scanFacts';
import { signalsFromLive, type LiveScanAccessors } from '../src/app/processStudioMount';
import { runQaChecks, STREAM_CLASSES_PENDING } from '../src/qa/qaChecks';
import type { ScanFacts } from '../src/process/ProcessPlan';

const metreCrs: ScanFacts['crs'] = { source: 'epsg', name: 'X', linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false } as ScanFacts['crs'];

const stream = (hasChannel: boolean | undefined): LiveScanAccessors => ({
  hasStreamingSource: () => true,
  getStreamingPointCount: () => null,
  getActivePointCount: () => null,
  getResolvedCrs: () => metreCrs,
  getPresentClassCodes: () => [],
  getClassificationDerived: () => false,
  ...(hasChannel === undefined ? {} : { getStreamingHasClassChannel: () => hasChannel }),
});

function reasons(a: LiveScanAccessors): Record<string, string> {
  const checks = runQaChecks(deriveScanFacts(signalsFromLive(a)!));
  return Object.fromEntries(checks.map((c) => [c.id, c.reason]));
}

describe('Quality checks on a stream with no classification channel', () => {
  it('say no classification is present, not that class codes are still to come', () => {
    const r = reasons(stream(false));
    expect(r.CLASSIFICATION).toBe('No classification is present; classify before class-dependent products.');
    expect(r.TERRAIN_READINESS).toBe('No trusted ground; a DTM would need ground to be derived first.');
    expect(Object.values(r)).not.toContain(STREAM_CLASSES_PENDING);
  });

  it('keep the pending sentence for a stream whose source declares the channel', () => {
    const r = reasons(stream(true));
    expect(r.CLASSIFICATION).toBe(STREAM_CLASSES_PENDING);
    expect(r.TERRAIN_READINESS).toBe(STREAM_CLASSES_PENDING);
  });

  it('keep the pending sentence when the channel is not reported', () => {
    expect(reasons(stream(undefined)).CLASSIFICATION).toBe(STREAM_CLASSES_PENDING);
  });

  it('the app reads the channel from the streaming source colour modes', async () => {
    const { readFileSync } = await import('node:fs');
    expect(readFileSync('src/app/processStudioMount.ts', 'utf8')).toContain("getStreamingHasClassChannel: () => shell.getViewer().streamingCloud?.availableColorModes?.().includes('classification'),");
  });
});
