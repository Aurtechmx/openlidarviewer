/**
 * reasonStringsNameTheFact.test.ts
 *
 * Three reason strings named a condition other than the one that fired.
 *
 *  - the capability model called every partial coverage "the resident streaming
 *    set", including a strided read of a static file;
 *  - the preflight offered "wait for full coverage" against a sample, where
 *    waiting completes nothing — the read already returned everything it will;
 *  - the Contour Studio launcher called every non-projected frame "geographic",
 *    including a local frame and no CRS at all.
 *
 * Each test pins the fact the string must name, never its phrasing.
 */

import { describe, it, expect } from 'vitest';
import type { CrsInfo } from '../src/io/crs';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import type { ScanFacts, ProductId } from '../src/process/ProcessPlan';
import { evaluateCapabilities, capabilityFor } from '../src/process/processCapabilities';
import { preflightFor, type PreflightInput, type ToolPreflight } from '../src/process/toolPreflight';
import {
  evaluateContourStudioLaunchState,
  type ContourStudioPrerequisites,
} from '../src/terrain/contourStudio/contourStudioLaunchState';

function crs(overrides: Partial<CrsInfo> = {}): CrsInfo {
  return {
    source: 'epsg',
    name: 'WGS 84 / UTM zone 12N',
    epsg: 32612,
    linearUnit: 'metre',
    linearUnitToMetres: 1,
    isGeographic: false,
    verticalEpsg: 5703,
    verticalDatum: 'NAVD88',
    verticalUnitToMetres: 1,
    ...overrides,
  } as CrsInfo;
}

function scan(overrides: Partial<ScanFacts> = {}): ScanFacts {
  return {
    kind: 'static',
    coverage: 'full',
    crs: crs(),
    pointCount: 1_000_000,
    hasRgb: true,
    hasIntensity: true,
    hasGpsTime: true,
    hasReturnNumber: true,
    hasPointSourceId: false,
    classification: 'full',
    classificationProvenance: 'producer',
    groundClassified: true,
    hasBuildingClass: true,
    medianSpacing: 0.2,
    ...overrides,
  };
}

function verdict(s: ScanFacts, product: ProductId) {
  return capabilityFor(evaluateCapabilities({ scans: [s] }), product)!;
}

function input(scans: readonly ScanFacts[]): PreflightInput {
  return {
    scans,
    spatial: spatialContextFrom(crs()),
    layerCompatibility: ['verified'],
    datumResolved: true,
  };
}

const actions = (p: ToolPreflight): readonly string[] => p.remediations.map((r) => r.action);

function launch(overrides: Partial<ContourStudioPrerequisites> = {}): ContourStudioPrerequisites {
  return {
    scanLoaded: true,
    analysisComplete: true,
    streaming: false,
    terrainSurfaceAvailable: true,
    groundSourceAvailable: true,
    intervalRecommended: true,
    verticalUnitsKnown: true,
    crsProjected: true,
    unsupportedFraction: 0.03,
    supportSufficient: true,
    ...overrides,
  };
}

/** The exploratory reasons, or an empty list when the launcher did not cap. */
function reasonsOf(p: ContourStudioPrerequisites): readonly string[] {
  const s = evaluateContourStudioLaunchState(p);
  return 'reasons' in s ? s.reasons : [];
}

describe('a partial-coverage verdict names the coverage that fired', () => {
  it('does not call a strided static read a resident streaming set', () => {
    const v = verdict(scan({ kind: 'static', coverage: 'sampled' }), 'dtm');
    expect(v.readiness).toBe('review');
    expect(v.reasonCode).toBe('SAMPLED');
    expect(v.reason).not.toMatch(/streaming|resident/i);
    expect(v.reason).toMatch(/sample/i);
  });

  it('still names the resident streaming set when that is the coverage', () => {
    const v = verdict(scan({ kind: 'streaming', coverage: 'resident-only' }), 'dtm');
    expect(v.reasonCode).toBe('RESIDENT_ONLY');
    expect(v.reason).toMatch(/resident streaming set/i);
  });

  it('splits the same way for the upper surface', () => {
    expect(verdict(scan({ coverage: 'sampled' }), 'dsm').reasonCode).toBe('SAMPLED');
    expect(verdict(scan({ kind: 'streaming', coverage: 'resident-only' }), 'dsm').reasonCode)
      .toBe('RESIDENT_ONLY');
  });

  it('does not describe a sampled scan as a streaming view when footprints are blocked', () => {
    const v = verdict(scan({ coverage: 'sampled' }), 'building-footprints');
    expect(v.readiness).toBe('blocked');
    expect(v.reasonCode).toBe('SAMPLED');
    expect(v.reason).not.toMatch(/streaming/i);
  });

  it('keys on coverage, not on the scan kind', () => {
    // A streaming source can be sampled too: a budget stride over resident
    // nodes. The verdict follows the coverage, which is the fact that fired.
    expect(verdict(scan({ kind: 'streaming', coverage: 'sampled' }), 'dtm').reasonCode)
      .toBe('SAMPLED');
  });
});

describe('a sample is not offered an action that waiting cannot complete', () => {
  it('withholds "wait for full coverage" from a sampled derived surface', () => {
    const a = actions(preflightFor('terrain-dtm', input([scan({ coverage: 'sampled' })])));
    expect(a).not.toContain('await-full-coverage');
    expect(a).toContain('continue-resident-only');
  });

  it('withholds it from a sampled measurement too', () => {
    expect(actions(preflightFor('measure-area', input([scan({ coverage: 'sampled' })]))))
      .not.toContain('await-full-coverage');
  });

  it('keeps it for a resident-only streaming scan, where waiting does complete', () => {
    const streaming = input([scan({ kind: 'streaming', coverage: 'resident-only' })]);
    expect(actions(preflightFor('terrain-dtm', streaming))).toContain('await-full-coverage');
    expect(actions(preflightFor('measure-distance', streaming))).toContain('await-full-coverage');
  });
});

describe('the remaining partial-coverage codes split the same way', () => {
  it('classify-gaps names a sample as a sample and offers no wait', () => {
    const v = verdict(scan({ coverage: 'sampled', classification: 'partial' }), 'classify-gaps');
    expect(v.readiness).toBe('review');
    expect(v.reasonCode).toBe('SAMPLED');
    expect(v.reason).not.toMatch(/resident/i);
    const a = actions(preflightFor('classify', input([scan({ coverage: 'sampled', classification: 'partial' })])));
    expect(a).not.toContain('await-full-coverage');
    expect(a).toContain('continue-resident-only');
  });

  it('classify-gaps on a streaming scan names the refusal the fill gives, and offers no wait', () => {
    const v = verdict(scan({ kind: 'streaming', coverage: 'resident-only', classification: 'partial' }), 'classify-gaps');
    expect(v.reasonCode).toBe('STREAMING_SCAN');
    expect(v.reason).toMatch(/streaming/);
    expect(actions(preflightFor('classify', input([scan({ kind: 'streaming', coverage: 'resident-only', classification: 'partial' })]))))
      .not.toContain('await-full-coverage');
  });

  it('a two-scan product over two samples offers no wait', () => {
    const scans = [scan({ coverage: 'sampled' }), scan({ coverage: 'sampled' })];
    const plan = evaluateCapabilities({ scans, projectFrameCompatible: true });
    const v = capabilityFor(plan, 'cross-epoch-change')!;
    expect(v.readiness).toBe('review');
    expect(v.reasonCode).toBe('SAMPLED_OVERLAP_ONLY');
    expect(v.reason).not.toMatch(/resident/i);
  });

  it('a two-scan product keeps the wait while either scan is still streaming', () => {
    const scans = [scan({ coverage: 'sampled' }), scan({ kind: 'streaming', coverage: 'resident-only' })];
    const plan = evaluateCapabilities({ scans, projectFrameCompatible: true });
    expect(capabilityFor(plan, 'volume-cut-fill')!.reasonCode).toBe('RESIDENT_OVERLAP_ONLY');
  });
});

describe('the contour launcher names the frame it actually has', () => {
  it('does not call a local frame geographic', () => {
    const r = reasonsOf(launch({ crsProjected: false, crsKind: 'local' }));
    expect(r.some((s) => /geographic/i.test(s))).toBe(false);
    expect(r.some((s) => /local/i.test(s))).toBe(true);
  });

  it('does not call an unidentified frame geographic', () => {
    const r = reasonsOf(launch({ crsProjected: false, crsKind: 'unknown' }));
    expect(r.some((s) => /geographic/i.test(s))).toBe(false);
    expect(r.some((s) => /projected frame/i.test(s))).toBe(true);
  });

  it('says geographic when the frame is geographic', () => {
    const r = reasonsOf(launch({ crsProjected: false, crsKind: 'geographic' }));
    expect(r.some((s) => /geographic/i.test(s))).toBe(true);
  });

  it('asserts no particular frame when the kind was not supplied', () => {
    const r = reasonsOf(launch({ crsProjected: false }));
    expect(r.some((s) => /geographic/i.test(s))).toBe(false);
    expect(r.some((s) => /projected frame/i.test(s))).toBe(true);
  });

  it('raises nothing about the frame once it is projected', () => {
    expect(reasonsOf(launch({ crsKind: 'projected' }))).toHaveLength(0);
  });
});

describe('a streamed scan\'s coverage reasons hold when every record is resident', () => {
  // The resident set can be the whole file (the Export panel then reads the
  // point basis as "full file"), so no reason may say only part is loaded, or
  // promise a product once the full cloud is graded: nothing unlocks it.
  const partialClaim = /\bOnly the resident\b|until the full cloud is graded/i;

  it('the surface and classification verdicts', () => {
    const s = scan({ kind: 'streaming', coverage: 'resident-only', classification: 'partial' });
    for (const product of ['dtm', 'dsm'] as const) {
      const v = verdict(s, product);
      expect(v.reason, product).toMatch(/resident streaming set/i);
      expect(v.reason, product).not.toMatch(partialClaim);
    }
    expect(verdict(s, 'classify-gaps').reason).not.toMatch(partialClaim);
  });

  it('the QA coverage check', async () => {
    const { runQaChecks } = await import('../src/qa/qaChecks');
    const c = runQaChecks(scan({ kind: 'streaming', coverage: 'resident-only' })).find((x) => x.id === 'COVERAGE')!;
    expect(c.status).toBe('review');
    expect(c.reason).not.toMatch(partialClaim);
  });

  it('the Contour Studio launcher', () => {
    const reasons = reasonsOf(launch({ coverage: 'resident-only' }));
    const r = reasons.find((x) => /resident streaming set/i.test(x));
    expect(r).toBeDefined();
    expect(r).not.toMatch(partialClaim);
  });
});
