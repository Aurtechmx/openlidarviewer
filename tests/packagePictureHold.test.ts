/**
 * packagePictureHold.test.ts: marks and the flight path held back for a package
 * picture are drawn again on every way out of the hold.
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  ownFlightPath, flightPathHeldBack, withoutFlightPath,
  ownSceneMarks, marksHeldBack, withoutSceneMarks,
} from '../src/app/packagePictureHold';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const off of cleanup.splice(0)) off();
  ownFlightPath(() => {});
});

/** Marks that record whether they are drawn, and throw from `redraw` while `fails` says so. */
function marks(note: string, fails: () => boolean = () => false) {
  const state = { drawn: true, redraws: 0 };
  cleanup.push(ownSceneMarks({
    note,
    shown: () => true,
    redraw: () => {
      state.redraws++;
      if (fails()) throw new Error(`${note} redraw failed`);
      state.drawn = !marksHeldBack();
    },
  }));
  return state;
}

describe('withoutSceneMarks', () => {
  it('holds the marks back for the capture and draws them again after it', async () => {
    const a = marks('Checkpoint markers');
    const got = await withoutSceneMarks(async () => {
      expect(marksHeldBack()).toBe(true);
      expect(a.drawn).toBe(false);
      return 'picture';
    });
    expect(got).toEqual({ value: 'picture', leftOut: ['Checkpoint markers'] });
    expect(marksHeldBack()).toBe(false);
    expect(a.drawn).toBe(true);
  });

  it('releases the hold and skips the capture when the redraw that hides the marks throws', async () => {
    marks('Checkpoint markers', () => marksHeldBack());
    let captured = false;
    await expect(withoutSceneMarks(async () => { captured = true; })).rejects.toThrow('Checkpoint markers redraw failed');
    expect(captured).toBe(false);
    expect(marksHeldBack()).toBe(false);
  });

  it('draws the other marks again when one redraw throws on the way in and on the way out', async () => {
    const before = marks('Terrain cells');
    marks('Checkpoint markers', () => true);
    const after = marks('Zone marks');
    await expect(withoutSceneMarks(async () => 1)).rejects.toThrow('Checkpoint markers redraw failed');
    expect(marksHeldBack()).toBe(false);
    expect(before.drawn).toBe(true);
    expect(after.drawn).toBe(true);
    expect(after.redraws).toBe(2);
  });

  it('releases the hold and rethrows the error of a capture that fails', async () => {
    const a = marks('Checkpoint markers');
    await expect(withoutSceneMarks(async () => { throw new Error('capture failed'); })).rejects.toThrow('capture failed');
    expect(marksHeldBack()).toBe(false);
    expect(a.drawn).toBe(true);
  });

  it('rethrows the first error when the capture and the redraw after it both throw', async () => {
    let capturing = false;
    marks('Checkpoint markers', () => capturing && !marksHeldBack());
    await expect(withoutSceneMarks(async () => { capturing = true; throw new Error('capture failed'); })).rejects.toThrow('capture failed');
    expect(marksHeldBack()).toBe(false);
  });

  it('keeps the outer hold when an inner hold fails, and releases it once', async () => {
    let inner = false;
    const a = marks('Terrain cells');
    marks('Checkpoint markers', () => inner);
    await withoutSceneMarks(async () => {
      inner = true;
      await expect(withoutSceneMarks(async () => 1)).rejects.toThrow('Checkpoint markers redraw failed');
      inner = false;
      expect(marksHeldBack()).toBe(true);
    });
    expect(marksHeldBack()).toBe(false);
    expect(a.drawn).toBe(true);
  });

  it('holds the marks back again on the next request after a failed one', async () => {
    let fail = true;
    const a = marks('Checkpoint markers', () => fail && marksHeldBack());
    await expect(withoutSceneMarks(async () => 1)).rejects.toThrow();
    fail = false;
    await withoutSceneMarks(async () => { expect(a.drawn).toBe(false); });
    expect(a.drawn).toBe(true);
    expect(marksHeldBack()).toBe(false);
  });
});

describe('withoutFlightPath', () => {
  it('holds the path back for the capture and draws it again after it', async () => {
    let drawn = true;
    ownFlightPath(() => { drawn = !flightPathHeldBack(); });
    expect(await withoutFlightPath(async () => drawn)).toBe(false);
    expect(drawn).toBe(true);
    expect(flightPathHeldBack()).toBe(false);
  });

  it('releases the hold and skips the capture when the redraw that hides the path throws', async () => {
    let captured = false;
    ownFlightPath(() => { if (flightPathHeldBack()) throw new Error('path redraw failed'); });
    await expect(withoutFlightPath(async () => { captured = true; })).rejects.toThrow('path redraw failed');
    expect(captured).toBe(false);
    expect(flightPathHeldBack()).toBe(false);
  });

  it('releases the hold and rethrows the error of a capture that fails', async () => {
    let drawn = true;
    ownFlightPath(() => { drawn = !flightPathHeldBack(); });
    await expect(withoutFlightPath(async () => { throw new Error('capture failed'); })).rejects.toThrow('capture failed');
    expect(drawn).toBe(true);
    expect(flightPathHeldBack()).toBe(false);
  });

  it('keeps the outer hold when an inner hold fails, and releases it once', async () => {
    let inner = false;
    ownFlightPath(() => { if (inner) throw new Error('path redraw failed'); });
    await withoutFlightPath(async () => {
      inner = true;
      await expect(withoutFlightPath(async () => 1)).rejects.toThrow('path redraw failed');
      inner = false;
      expect(flightPathHeldBack()).toBe(true);
    });
    expect(flightPathHeldBack()).toBe(false);
  });
});
