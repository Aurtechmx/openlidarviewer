import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { autoClassifyRefusal, classifyOfferFor, fillUnclassifiedRefusal, type ClassifyOfferCloud } from '../src/render/class/classifyOffer';

const filled = (handEdits: boolean): ClassifyOfferCloud => ({
  pointCount: 4,
  classification: new Uint8Array([2, 2, 6, 1]),
  classificationProvenance: 'derived',
  classMark: { state: 'derived', frame: 0, filled: true },
  classHandEdits: handEdits,
}) as unknown as ClassifyOfferCloud;

describe('Fill unclassified refusal on a filled scan', () => {
  it("calls the kept classes the file's own only when no hand edit is applied", () => {
    expect(fillUnclassifiedRefusal(filled(false))?.reason).toContain("the file's own classes kept");
    const edited = fillUnclassifiedRefusal(filled(true));
    expect(edited?.code).toBe('ALREADY_FILLED');
    expect(edited?.reason).toContain('with hand edits made in the viewer');
    expect(edited?.reason).not.toContain("file's own");
  });
});

describe('Offer and Auto-classify wording on hand-edited file classes', () => {
  const full = (handEdits: boolean): ClassifyOfferCloud => ({
    pointCount: 3,
    classification: new Uint8Array([2, 6, 5]),
    classificationProvenance: 'source',
    classMark: { state: 'source', frame: 0 },
    classHandEdits: handEdits,
  }) as unknown as ClassifyOfferCloud;
  it('says the hand edits beside "from the file"', () => {
    expect(classifyOfferFor(full(false)).reason).toBe('Every point already has a class from the file. To replace them, press Clear classes first.');
    expect(classifyOfferFor(full(true)).reason).toContain('from the file, with hand edits made in the viewer');
    expect(autoClassifyRefusal(full(false))?.reason).toContain('classes from the file, so they stay');
    expect(autoClassifyRefusal(full(true))?.reason).toContain('classes from the file, with hand edits made in the viewer, so they stay');
  });
});

describe('Classes page caption in a frame the classifier refuses', () => {
  const degrees = { isGeographic: true } as never;
  it('never advises Clear, Undo or Restore first when the run after it would refuse', () => {
    const full = { pointCount: 3, classification: new Uint8Array([2, 6, 5]), classificationProvenance: 'source', classMark: { state: 'source', frame: 0 } } as unknown as ClassifyOfferCloud;
    const projected = classifyOfferFor(full).reason!;
    expect(projected).toContain('press Clear classes first');
    const inDegrees = classifyOfferFor(full, { frame: degrees }).reason!;
    expect(inDegrees).toContain('Every point already has a class from the file.');
    expect(inDegrees).not.toContain('Clear classes first');
    expect(inDegrees).toMatch(/degrees/i);
  });

  it('ends each sentence once', () => {
    const full = { pointCount: 3, classification: new Uint8Array([2, 6, 5]), classificationProvenance: 'source', classMark: { state: 'source', frame: 0 } } as unknown as ClassifyOfferCloud;
    const filled = { pointCount: 3, classification: new Uint8Array([2, 6, 5]), classificationProvenance: 'derived', classMark: { state: 'derived', filled: true, frame: 0 } } as unknown as ClassifyOfferCloud;
    for (const c of [full, filled]) {
      const reason = classifyOfferFor(c, { frame: degrees }).reason!;
      expect(reason).not.toMatch(/\.\./);
      expect(reason).toMatch(/\.$/);
    }
  });

  it('marks Fill and Auto-classify as refused, with the reason, instead of offering them', () => {
    const gaps = { pointCount: 3, classification: new Uint8Array([2, 1, 5]), classificationProvenance: 'source', classMark: { state: 'source', frame: 0 } } as unknown as ClassifyOfferCloud;
    const none = { pointCount: 3, classification: new Uint8Array([0, 0, 0]), classificationProvenance: 'source', classMark: { state: 'source', frame: 0 } } as unknown as ClassifyOfferCloud;
    expect(classifyOfferFor(gaps).frameRefusal).toBeUndefined();
    expect(classifyOfferFor(none).frameRefusal).toBeUndefined();
    const fill = classifyOfferFor(gaps, { frame: degrees });
    expect(fill.kind).toBe('fill');
    expect(fill.frameRefusal).toMatch(/degrees/i);
    const auto = classifyOfferFor(none, { frame: degrees });
    expect(auto.kind).toBe('auto');
    expect(auto.frameRefusal).toMatch(/degrees/i);
  });

  it('the panel greys a refused button, and redraws when the frame changes', () => {
    const ui = readFileSync('src/ui/reclassifyUi.ts', 'utf8');
    expect(ui).toContain("offer.kind === 'auto' && !offer.frameRefusal");
    expect(ui).toContain("offer.kind === 'fill' && !offer.frameRefusal");
    expect(readFileSync('src/main.ts', 'utf8')).toContain('crsService.subscribe(() => ui.refresh());');
  });
});
