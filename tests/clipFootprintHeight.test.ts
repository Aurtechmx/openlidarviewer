/**
 * tests/clipFootprintHeight.test.ts
 *
 * A clipping box drawn as a footprint takes the scan's full height. With the
 * active scan hidden, the box is drawn on another scan, but the clip is for
 * the active one, so its height range counts too.
 */
import { describe, it, expect } from 'vitest';
import { Viewer } from '../src/render/Viewer';

const layer = (visible: boolean, minZ: number, maxZ: number) => ({
  mesh: { visible },
  placement: null,
  cloud: { bounds: () => ({ min: [0, 0, minZ], max: [10, 10, maxZ] }) },
});

function viewer(clouds: Record<string, ReturnType<typeof layer>>): Viewer {
  return Object.assign(Object.create(Viewer.prototype) as object, {
    _clouds: new Map(Object.entries(clouds)),
    _streaming: null,
    _worldUp: { z: 1 },
  }) as unknown as Viewer;
}

describe('the footprint height', () => {
  it('reaches the top and bottom of a hidden active scan', () => {
    const v = viewer({ building: layer(false, 0, 30), ground: layer(true, 0, 2) });
    expect(v.clipVerticalExtent('building')).toEqual({ axis: 2, min: 0, max: 30 });
  });

  it('is the visible scans alone when the active scan is drawn', () => {
    const v = viewer({ building: layer(true, 5, 30), ground: layer(true, 0, 2) });
    expect(v.clipVerticalExtent('ground')).toEqual({ axis: 2, min: 0, max: 30 });
    expect(v.clipVerticalExtent()).toEqual({ axis: 2, min: 0, max: 30 });
  });
});
