/**
 * Fill unclassified builds its ground surface from every point. A producer's
 * Low noise (7) or High noise (18), or a point it marked Withheld, is not
 * terrain: a clustered patch of multipath returns 2 m below grade over a pond
 * dropped the bare earth there and lifted the real ground points above it into
 * vegetation. Those points keep their codes and stay out of the surface.
 */

import { describe, it, expect } from 'vitest';
import { deriveClassification } from '../src/render/class/deriveClassification';
import { encodeExtendedClassificationFlags } from '../src/lasSemantics';

/**
 * A flat 30 x 30 m plane at z = 0, half a metre spacing, with an 8 x 8 m patch
 * of extra returns 2 m below grade (the noise), and every grade point inside
 * that patch left unclassified.
 */
function scene() {
  const pts: number[] = [];
  const cls: number[] = [];
  const inPatch = (x: number, y: number) => x >= 11 && x <= 19 && y >= 11 && y <= 19;
  for (let x = 0; x <= 30; x += 0.5) for (let y = 0; y <= 30; y += 0.5) {
    pts.push(x, y, 0);
    cls.push(inPatch(x, y) ? 1 : 2);
    if (inPatch(x, y)) { pts.push(x + 0.1, y + 0.1, -2); cls.push(7); }
  }
  return { positions: new Float32Array(pts), codes: Uint8Array.from(cls), n: cls.length };
}

/** Indices of the unclassified grade points inside the patch. */
function gapIndices(codes: Uint8Array): number[] {
  const out: number[] = [];
  codes.forEach((c, i) => { if (c === 1) out.push(i); });
  return out;
}

describe('Fill unclassified ground surface', () => {
  it('leaves producer noise out of the surface, so the gaps at grade come out as Ground', () => {
    const { positions, codes, n } = scene();
    const r = deriveClassification(positions, n, { existingClassification: codes, cellSizeM: 1 });
    const gaps = gapIndices(codes);
    const ground = gaps.filter((i) => r.codes[i] === 2).length;
    expect(ground / gaps.length).toBeGreaterThan(0.95);
    // The noise keeps its producer code.
    codes.forEach((c, i) => { if (c === 7) expect(r.codes[i]).toBe(7); });
    expect(r.classifier.cues).toContain('producer-noise-excluded');
  });

  it('leaves Withheld points out of the surface when the flags are passed', () => {
    const { positions, codes, n } = scene();
    // The same low patch, now coded 1 but marked Withheld by the producer.
    const flags = new Uint8Array(n);
    const withheld = encodeExtendedClassificationFlags({ withheld: true });
    const relabelled = codes.slice();
    codes.forEach((c, i) => { if (c === 7) { relabelled[i] = 2; flags[i] = withheld; } });
    const r = deriveClassification(positions, n, { existingClassification: relabelled, classificationFlags: flags, cellSizeM: 1 });
    const gaps = gapIndices(relabelled);
    const ground = gaps.filter((i) => r.codes[i] === 2).length;
    expect(ground / gaps.length).toBeGreaterThan(0.95);
  });

  it('a whole-scan derive is unchanged', () => {
    const { positions, n } = scene();
    const a = deriveClassification(positions, n, { cellSizeM: 1 });
    expect(a.classifier.cues).not.toContain('producer-noise-excluded');
  });
});
