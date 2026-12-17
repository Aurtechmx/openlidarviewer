/**
 * The reference plane's "Use scan minimum" reads the lowest loaded point with
 * noise (class 7 or 18) and Withheld points left out, so one stray return below
 * the ground does not set the plane.
 */
import { describe, it, expect } from 'vitest';
import { lowestKeptHeight } from '../src/render/scanLowPoint';

const WITHHELD = 0b0100;
// Three points on z: a noise return at -9, a Withheld return at -7, ground at -2.5.
const pos = Float32Array.from([0, 0, -9, 1, 0, -7, 2, 0, -2.5, 3, 0, 4]);

describe('lowest kept height', () => {
  it('leaves out noise and Withheld points and counts them', () => {
    const cls = Uint8Array.from([7, 2, 2, 1]);
    const flags = Uint8Array.from([0, WITHHELD, 0, 0]);
    expect(lowestKeptHeight([{ pos, cls, flags }], 2)).toEqual({ height: -2.5, leftOut: 2 });
  });

  it('leaves out class 18 as noise', () => {
    const cls = Uint8Array.from([18, 18, 2, 1]);
    expect(lowestKeptHeight([{ pos, cls }], 2)).toEqual({ height: -2.5, leftOut: 2 });
  });

  it('reads a buffer whose channels do not line up with its points without them', () => {
    expect(lowestKeptHeight([{ pos, cls: Uint8Array.from([7]), flags: Uint8Array.from([WITHHELD]) }], 2)).toEqual({ height: -9, leftOut: 0 });
  });

  it('adds a placed layer offset and reads the Y axis on a Y-up scan', () => {
    const a = { pos: Float32Array.from([0, 5, 0]), offset: [0, -10, 0] as [number, number, number] };
    const b = { pos: Float32Array.from([0, -3, 0]) };
    expect(lowestKeptHeight([a, b], 1)).toEqual({ height: -5, leftOut: 0 });
  });

  it('returns null when every point is left out or nothing is loaded', () => {
    expect(lowestKeptHeight([{ pos: Float32Array.from([0, 0, 1]), cls: Uint8Array.from([7]) }], 2)).toBeNull();
    expect(lowestKeptHeight([], 2)).toBeNull();
  });
});
