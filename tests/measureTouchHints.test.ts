/**
 * measureTouchHints.test.ts
 *
 * The step hint of an open polygon draft names what the user can press. With a
 * mouse it says click and Enter, as before. On a touch screen it says tap and
 * names the Finish button, never a key the phone does not have, and it uses one
 * verb per sentence.
 */
import { describe, it, expect } from 'vitest';
import { finishStepText, tooFewPointsText } from '../src/render/measure/MeasureController';

describe('the finish step of a polygon draft', () => {
  it('keeps the mouse wording', () => {
    expect(finishStepText('polyline', 2, false)).toBe('Click more, or press Enter to finish');
    expect(finishStepText('polyline', 3, false)).toBe('Click more, click the first vertex to close the loop, or press Enter to finish');
    expect(finishStepText('area', 3, false)).toBe('Click more, click the first vertex or press Enter to close');
    expect(finishStepText('volume', 3, false)).toBe('click the first vertex or press Enter to compute cut/fill');
    expect(finishStepText('volume-refused', 3, false)).toBe('Click the first vertex or press Enter to finish');
  });

  it('says tap and names Finish on touch, with no key in it', () => {
    for (const kind of ['polyline', 'area', 'volume', 'volume-refused'] as const) {
      for (const n of [2, 3, 5]) {
        const text = finishStepText(kind, n, true);
        expect(text).not.toMatch(/click|Click|Enter|Esc/);
        expect(text).toMatch(/Finish/);
      }
    }
    expect(finishStepText('polyline', 2, true)).toBe('Tap more, or tap Finish');
    expect(finishStepText('polyline', 3, true)).toBe('Tap more, tap the first vertex to close the loop, or tap Finish');
    expect(finishStepText('area', 3, true)).toBe('Tap more, then tap the first vertex or Finish to close');
    expect(finishStepText('volume', 3, true)).toBe('tap the first vertex or Finish to compute cut/fill');
  });
});

describe('finishing with too few points', () => {
  it('keeps the mouse wording and counts what is missing on touch', () => {
    expect(tooFewPointsText(3, 2, false)).toBe('Needs at least 3 points: 2 placed. Click more, or press Esc to cancel.');
    expect(tooFewPointsText(3, 2, true)).toBe('Needs at least 3 points: 2 placed. Tap 1 more.');
    expect(tooFewPointsText(3, 1, true)).toBe('Needs at least 3 points: 1 placed. Tap 2 more.');
  });
});
