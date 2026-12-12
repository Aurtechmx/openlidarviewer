/**
 * The pre-run DTM check applies the run's AUTO ground-trust rule: class 2 is
 * trusted only when every ground candidate is class 2.
 */
import { describe, it, expect } from 'vitest';
import { signalsFromLive } from '../src/app/processStudioMount';
import { deriveScanFacts } from '../src/process/scanFacts';
import { capabilityFor, evaluateCapabilities } from '../src/process/processCapabilities';

const metric = { kind: 'projected', linearUnitToMetres: 1, linearUnit: 'metre' } as never;

function dtmFor(codes: number[]) {
  const signals = signalsFromLive({
    hasStreamingSource: () => false, getStreamingPointCount: () => null, getActivePointCount: () => 1000, getResolvedCrs: () => null,
    getPresentClassCodes: () => codes, getClassificationDerived: () => false,
  })!;
  return capabilityFor(evaluateCapabilities({ scans: [{ ...deriveScanFacts(signals), crs: metric }] }), 'dtm');
}

describe('pre-run DTM ground trust', () => {
  it('is not trusted when class 1 ground candidates sit beside class 2', () => {
    const dtm = dtmFor([1, 2, 5]);
    expect(dtm?.readiness).toBe('review');
    expect(dtm?.reasonCode).toBe('GROUND_DERIVED');
  });
  it('stays trusted when every ground candidate is class 2', () => {
    const dtm = dtmFor([2, 5, 6]);
    expect(dtm?.readiness).toBe('ready');
    expect(dtm?.reasonCode).toBe('GROUND_TRUSTED');
  });
});
