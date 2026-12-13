import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onWidthChange } from '../src/ui/fieldSimulation/labGridPaint';

// A one-pixel width change does not redraw the lab grid: a redraw resizes the
// canvas backing store, and reacting to the pixel that moves would redraw
// again on every frame.
describe('onWidthChange', () => {
  let fire: () => void = () => {};
  let frames: FrameRequestCallback[] = [];

  beforeEach(() => {
    frames = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) { fire = cb; }
      observe(): void {}
      disconnect(): void {}
    });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });
  afterEach(() => vi.unstubAllGlobals());

  function widthStep(canvas: { clientWidth: number }, w: number): void {
    canvas.clientWidth = w;
    fire();
    frames.splice(0).forEach((cb) => cb(0));
  }

  it('redraws on a real width change and ignores a one-pixel flicker', () => {
    const canvas = { clientWidth: 0 } as unknown as HTMLCanvasElement & { clientWidth: number };
    const redraw = vi.fn();
    onWidthChange(canvas, redraw);
    widthStep(canvas, 340);
    expect(redraw).toHaveBeenCalledTimes(1);
    widthStep(canvas, 341);
    widthStep(canvas, 340);
    widthStep(canvas, 341);
    expect(redraw).toHaveBeenCalledTimes(1);
    widthStep(canvas, 300);
    expect(redraw).toHaveBeenCalledTimes(2);
  });
});
