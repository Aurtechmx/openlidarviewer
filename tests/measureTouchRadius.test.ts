/**
 * measureTouchRadius.test.ts
 *
 * A fingertip covers far more of the screen than a mouse tip, so on a touch
 * screen the snap search and the close-on-first-vertex target are wider. The
 * close target stays wider than the snap, so a tap near the start point closes
 * the ring rather than placing a vertex beside it.
 */
import { describe, it, expect } from 'vitest';
import { closeRadiusPx, snapRadiusPx } from '../src/render/touchTapGate';

describe('touch radii for measuring', () => {
  it('keeps the mouse radii', () => {
    expect(snapRadiusPx(false)).toBe(14);
    expect(closeRadiusPx(false)).toBe(16);
  });

  it('widens both on a coarse pointer, with the close target the wider', () => {
    expect(snapRadiusPx(true)).toBe(24);
    expect(closeRadiusPx(true)).toBe(28);
    expect(closeRadiusPx(true)).toBeGreaterThan(snapRadiusPx(true));
  });
});
