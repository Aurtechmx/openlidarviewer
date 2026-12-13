/**
 * Which whole-scan classify action a scan is offered, read from its coverage
 * and provenance: one rule for the Classes panel's button and for the run's
 * own gate, so the button never offers what the run then refuses.
 */

import { describe, it, expect } from 'vitest';
import { classifyOfferFor, producerClassesLive } from '../src/render/class/classifyOffer';

const cloud = (codes: number[] | null, prov = 'source', filled = false) => ({
  pointCount: codes?.length ?? 4,
  ...(codes ? { classification: Uint8Array.from(codes) } : {}),
  classificationProvenance: codes ? prov : 'none',
  classMark: { filled },
});

describe('classify offer', () => {
  it('offers Auto-classify on a scan with no class channel or only codes 0 and 1', () => {
    expect(classifyOfferFor(cloud(null)).kind).toBe('auto');
    expect(classifyOfferFor(cloud([0, 1, 1, 0])).kind).toBe('auto');
  });

  it('offers Auto-classify again on derived or cleared classes', () => {
    expect(classifyOfferFor(cloud([2, 3, 6, 1], 'derived')).kind).toBe('auto');
    expect(classifyOfferFor(cloud([1, 1, 1, 1], 'cleared')).kind).toBe('auto');
  });

  it('offers Fill unclassified when the file has its own classes and some gaps', () => {
    const offer = classifyOfferFor(cloud([2, 2, 6, 1, 0]));
    expect(offer).toEqual({ kind: 'fill', unclassified: 2 });
  });

  it('offers nothing when every point already has a class from the file, and says why', () => {
    const offer = classifyOfferFor(cloud([2, 2, 6, 5]));
    expect(offer.kind).toBe('none');
    expect(offer.reason).toBe('Every point already has a class from the file. To replace them, press Clear classes first.');
  });

  it('treats filled gaps as the producer\'s classes, so neither action reruns on them', () => {
    expect(producerClassesLive(cloud([2, 2, 6, 3], 'derived', true))).toBe(4);
    expect(producerClassesLive(cloud([2, 2, 6, 3], 'derived'))).toBe(0);
    const offer = classifyOfferFor({ ...cloud([2, 2, 6, 3], 'derived', true), originalClassification: Uint8Array.from([2, 2, 6, 1]) });
    expect(offer.kind).toBe('none');
    expect(offer.reason).toBe("The gaps are already filled and the file's own classes kept. Undo or Restore earlier classes to fill them again.");
  });

  it('names Restore on filled gaps only where Restore brings the gaps back', () => {
    // No kept copy (a fill reopened from a session): Restore is not shown.
    expect(classifyOfferFor(cloud([2, 2, 6, 3], 'derived', true)).reason).toBe("The gaps are already filled and the file's own classes kept.");
  });

  it('does not call filled classes with hand edits the file\'s own', () => {
    const edited = { ...cloud([2, 2, 6, 3], 'derived', true), classHandEdits: true, originalClassification: Uint8Array.from([2, 2, 6, 1]) };
    expect(classifyOfferFor(edited).reason).toBe("The gaps are already filled and the file's classes kept, with hand edits made in the viewer. Undo or Restore earlier classes to fill them again.");
    const earlier = { ...cloud([2, 2, 6, 3], 'derived', true), classMark: { filled: true, edited: true } };
    expect(classifyOfferFor(earlier).reason).toMatch(/with hand edits made in the viewer/);
  });

  it('offers nothing without a scan', () => {
    expect(classifyOfferFor(undefined).kind).toBe('none');
  });
});
