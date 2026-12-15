/**
 * tourCardPlacement.test.ts: the tour card is placed from its measured
 * height, so Next and Skip stay on screen on a short phone viewport.
 */
import { describe, it, expect } from 'vitest';
import { placeTourCard } from '../src/ui/onboarding/TourOverlay';

const onScreen = (top: number, cardH: number, vh: number): boolean => top >= 8 && top + cardH <= vh - 8;

describe('placeTourCard', () => {
  it('flips above a low target when the card does not fit below (320x568)', () => {
    const spot = { x: 16, y: 300, w: 288, h: 40 };
    const { top } = placeTourCard({ vw: 320, vh: 568, cardW: 288, cardH: 274, spot, placement: 'bottom' });
    expect(onScreen(top, 274, 568)).toBe(true);
    expect(top + 274).toBeLessThanOrEqual(spot.y);
  });

  it('clamps into a landscape phone when neither side fits (568x320)', () => {
    const spot = { x: 100, y: 90, w: 360, h: 60 };
    const { top, left } = placeTourCard({ vw: 568, vh: 320, cardW: 360, cardH: 252, spot, placement: 'bottom' });
    expect(onScreen(top, 252, 320)).toBe(true);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left + 360).toBeLessThanOrEqual(568 - 8);
  });

  it('keeps the requested side when it fits (390x844)', () => {
    const spot = { x: 16, y: 300, w: 358, h: 40 };
    const { top } = placeTourCard({ vw: 390, vh: 844, cardW: 358, cardH: 252, spot, placement: 'bottom' });
    expect(top).toBe(300 + 40 + 16);
  });

  it('flips a top card below when there is no room above', () => {
    const spot = { x: 16, y: 20, w: 100, h: 30 };
    const { top } = placeTourCard({ vw: 390, vh: 844, cardW: 358, cardH: 252, spot, placement: 'top' });
    expect(top).toBe(20 + 30 + 16);
  });

  it('pins a card as tall as the viewport to the top margin', () => {
    const { top } = placeTourCard({ vw: 568, vh: 320, cardW: 360, cardH: 304, spot: { x: 0, y: 200, w: 10, h: 10 }, placement: 'bottom' });
    expect(top).toBe(8);
  });
});
