import { describe, it, expect } from 'vitest';
import {
  analysisFreshnessBreach,
  classCodeStamp,
  frameMovedSince,
  FRESHNESS_REFUSALS,
  FRESHNESS_STANDING,
  type AnalysisFreshnessStamp,
} from '../src/science/analysisFreshness';

/** The real comparator's semantics: two nulls are NOT the same target. */
const sameTarget = (a: string | null, b: string | null): boolean => a !== null && a === b;

const stamp = (over: Partial<AnalysisFreshnessStamp> = {}): AnalysisFreshnessStamp => ({
  targetId: 'scan_1',
  classificationEpoch: 3,
  crsRevision: 7,
  coverageMode: 'full',
  ...over,
});

describe('analysisFreshnessBreach', () => {
  it('passes when every fact still matches', () => {
    expect(
      analysisFreshnessBreach(stamp(), { targetId: 'scan_1', classificationEpoch: 3, crsRevision: 7 }, sameTarget),
    ).toBeNull();
  });

  it('catches a classification edit the scan check cannot see', () => {
    // The defect: same scan, edited classes, exported anyway behind a caveat.
    expect(
      analysisFreshnessBreach(stamp(), { targetId: 'scan_1', classificationEpoch: 4, crsRevision: 7 }, sameTarget),
    ).toBe('classification');
  });

  it('catches a CRS override the scan check cannot see', () => {
    expect(
      analysisFreshnessBreach(stamp(), { targetId: 'scan_1', classificationEpoch: 3, crsRevision: 8 }, sameTarget),
    ).toBe('frame');
  });

  it('reports a scan swap as a swap, not as its side effects', () => {
    // A different scan usually carries a different epoch and frame too. Naming
    // the epoch would send the reader to re-classify when they must re-run.
    const breach = analysisFreshnessBreach(
      stamp(),
      { targetId: 'scan_2', classificationEpoch: 99, crsRevision: 99 },
      sameTarget,
    );
    expect(breach).toBe('scan');
  });

  it('treats two streaming nulls as a breach, never as a match', () => {
    // `activeId` is null for every streaming scan, which is why the stamp
    // carries the export-target id and the comparator refuses null === null.
    expect(
      analysisFreshnessBreach(
        stamp({ targetId: null }),
        { targetId: null, classificationEpoch: 3, crsRevision: 7 },
        sameTarget,
      ),
    ).toBe('scan');
  });

  it('is inert with no stamp, leaving the caller its own null checks', () => {
    expect(
      analysisFreshnessBreach(null, { targetId: 'scan_1', classificationEpoch: 0, crsRevision: 0 }, sameTarget),
    ).toBeNull();
  });

  it('names what changed and what to do in every refusal', () => {
    for (const [kind, text] of Object.entries(FRESHNESS_REFUSALS)) {
      expect(text, kind).toMatch(/nothing was written/);
      expect(text, kind).toMatch(/Re-run/);
    }
  });

  it('states each standing reason without reporting a refused write', () => {
    expect(Object.keys(FRESHNESS_STANDING).sort()).toEqual(Object.keys(FRESHNESS_REFUSALS).sort());
    for (const [kind, text] of Object.entries(FRESHNESS_STANDING)) {
      expect(text, kind).not.toMatch(/nothing was written/);
      expect(text, kind).toMatch(/unavailable until/);
    }
  });
});

describe('analysisFreshnessBreach with class code counts', () => {
  const same = (a: string | null, b: string | null) => a === b;
  const base = { targetId: 'a', classificationEpoch: 1, crsRevision: 0, coverageMode: 'full', classificationCodes: 1, sourceEpochs: { a: 1, b: 0 }, sourceCodes: { a: 1, b: 0 } };

  it('names the frame when the epochs moved only by frame bumps', () => {
    expect(analysisFreshnessBreach(base, {
      targetId: 'a', classificationEpoch: 2, crsRevision: 1, classificationCodes: 1,
      sourceEpoch: (id) => (id === 'a' ? 2 : 1), sourceCodes: (id) => (id === 'a' ? 1 : 0),
    }, same)).toBe('frame');
  });

  it('names the classes when a code edit was made on any scan the run read', () => {
    expect(analysisFreshnessBreach(base, {
      targetId: 'a', classificationEpoch: 3, crsRevision: 1, classificationCodes: 2,
      sourceEpoch: (id) => (id === 'a' ? 3 : 0), sourceCodes: (id) => (id === 'a' ? 2 : 0),
    }, same)).toBe('classification');
    expect(analysisFreshnessBreach(base, {
      targetId: 'a', classificationEpoch: 2, crsRevision: 1, classificationCodes: 1,
      sourceEpoch: (id) => (id === 'a' ? 2 : 1), sourceCodes: (id) => (id === 'a' ? 1 : 1),
    }, same)).toBe('classification');
  });

  it('names the classes when the counts are not known, or the frame did not move', () => {
    const { classificationCodes: _c, sourceCodes: _s, ...noCodes } = base;
    expect(analysisFreshnessBreach(noCodes, { targetId: 'a', classificationEpoch: 2, crsRevision: 1, classificationCodes: 1 }, same)).toBe('classification');
    expect(analysisFreshnessBreach(base, {
      targetId: 'a', classificationEpoch: 2, crsRevision: 1, classificationCodes: 1, sourceEpoch: (id) => (id === 'a' ? 2 : 0),
    }, same)).toBe('classification');
    expect(analysisFreshnessBreach(base, { targetId: 'a', classificationEpoch: 2, crsRevision: 0, classificationCodes: 1 }, same)).toBe('classification');
  });
});

describe('classCodeStamp and frameMovedSince', () => {
  it('stamps each source at its gathered epoch, less the frame bumps it carries', () => {
    // Scan a: gathered at epoch 3 with one frame bump; one edit landed after the gather (epoch 4 now, codes 3 now).
    const stamped = classCodeStamp({ a: 3, b: 0 }, {
      activeClassCodeChanges: () => 3,
      classificationEpochOf: (id) => (id === 'a' ? 4 : 0),
      classCodeChangesOf: (id) => (id === 'a' ? 3 : 0),
    });
    expect(stamped).toEqual({ classificationCodes: 3, sourceCodes: { a: 2, b: 0 } });
    expect(classCodeStamp({ a: 1 }, {})).toEqual({});
  });

  it('reads a frame move from the stamp alone', () => {
    const s: AnalysisFreshnessStamp = { targetId: 'a', classificationEpoch: 0, crsRevision: 2, coverageMode: 'full' };
    expect(frameMovedSince(s, 2)).toBe(false);
    expect(frameMovedSince(s, 3)).toBe(true);
    expect(frameMovedSince(null, 3)).toBe(false);
  });
});
