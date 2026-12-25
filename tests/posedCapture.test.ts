/**
 * posedCapture.test.ts: a stored camera state is drawn with a camera of its
 * own, and the shared point-size values are put back.
 */
import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3, type Camera, type OrthographicCamera } from 'three';
import { isParallel } from '../src/render/camera/orthoProjection';
import { posedCapture } from '../src/render/export/posedCapture';
import { serialJobs } from '../src/render/export/serialJobs';
import { DEFAULT_FOV } from '../src/render/viewerRenderBootstrap';
import type { SavedCameraState } from '../src/render/annotate/types';

const UP = new Vector3(0, 0, 1);
const DEPTH = { near: 0.01, far: 1000 };
const state = (over: Partial<SavedCameraState> = {}): SavedCameraState => ({ position: [0, -10, 0], target: [0, 0, 0], ...over });
const drawn = (s: SavedCameraState, aspect = 2) => {
  const seen: { camera?: Camera; flag?: number; distance?: number } = {};
  const flag = { value: 7 }, distance = { value: 9 };
  posedCapture(s, aspect, DEPTH, UP).draw({ render: (_scene, camera) => { Object.assign(seen, { camera, flag: flag.value, distance: distance.value }); } }, {} as never, flag, distance);
  expect([flag.value, distance.value]).toEqual([7, 9]);
  return seen;
};

describe('a stored camera state', () => {
  it('is drawn from its own position, with the default lens when it names none', () => {
    const { camera, flag, distance } = drawn(state());
    const c = camera as PerspectiveCamera;
    expect(c.position.toArray()).toEqual([0, -10, 0]);
    expect([c.fov, c.aspect, c.near, c.far]).toEqual([DEFAULT_FOV, 2, 0.01, 1000]);
    expect([flag, distance]).toEqual([0, 10]);
    expect((drawn(state({ fov: 1e9 })).camera as PerspectiveCamera).fov).toBe(120);
  });

  it('keeps the height a parallel view showed, an old 2 degree view included', () => {
    for (const [s, fov] of [[state({ projection: 'orthographic' }), DEFAULT_FOV], [state({ fov: 2 }), 2]] as const) {
      expect(isParallel(s)).toBe(true);
      const { camera, flag } = drawn(s);
      const c = camera as OrthographicCamera;
      expect(flag).toBe(1);
      expect(c.top).toBeCloseTo(10 * Math.tan((fov * Math.PI) / 360), 9);
      expect(c.right).toBeCloseTo(2 * c.top, 9);
    }
    expect(isParallel(state({ fov: 45 }))).toBe(false);
    // A view that states the perspective projection keeps it, whatever its lens.
    expect(isParallel(state({ fov: 2, projection: 'perspective' }))).toBe(false);
    expect(drawn(state({ fov: 2, projection: 'perspective' })).flag).toBe(0);
  });

  it('says where a point falls on the picture, or that it is outside', () => {
    const at = (p: [number, number, number], s = state()) => posedCapture(s, 1, DEPTH, UP, p).mark;
    const middle = at([0, 0, 0])!;
    expect(middle[0]).toBeCloseTo(0.5, 9);
    expect(middle[1]).toBeCloseTo(0.5, 9);
    const right = at([1, 0, 2])!;
    expect(right[0]).toBeGreaterThan(0.5);
    expect(right[1]).toBeGreaterThan(right[0]);
    expect(at([500, 0, 0])).toBeNull();
    expect(at([0, -20, 0])).toBeNull();
    expect(at([Number.NaN, 0, 0])).toBeNull();
    expect(posedCapture(state(), 1, DEPTH, UP).mark).toBeNull();
  });

  it('puts the shared values back when drawing fails', () => {
    const flag = { value: 1 }, distance = { value: 42 };
    expect(() => posedCapture(state(), 1, DEPTH, UP).draw({ render: () => { throw new Error('lost'); } }, {} as never, flag, distance)).toThrow('lost');
    expect([flag.value, distance.value]).toEqual([1, 42]);
  });

  it('shows the streamed nodes its own camera sees, and puts the live camera\'s choice back, also when drawing fails', () => {
    const live = new PerspectiveCamera();
    const flag = { value: 0 }, distance = { value: 1 };
    const calls: string[] = [];
    const stream = { cullToFrustum: (camera: Camera) => { calls.push(camera === live ? 'cull live' : 'cull own'); } };
    const shot = posedCapture(state(), 1, DEPTH, UP);
    shot.draw({ render: () => { calls.push('render'); } }, {} as never, flag, distance, { stream, live });
    expect(calls).toEqual(['cull own', 'render', 'cull live']);
    calls.length = 0;
    expect(() => shot.draw({ render: () => { throw new Error('lost'); } }, {} as never, flag, distance, { stream, live })).toThrow('lost');
    expect(calls).toEqual(['cull own', 'cull live']);
  });
});

describe('captures asked for together', () => {
  it('run one after another, each from the state the one before it left, and go on after one fails', async () => {
    const run = serialJobs();
    let size = 720;
    const seen: number[] = [];
    const shot = (own: number, fails = false) => run(async () => {
      const was = size;
      seen.push(was);
      size = own;
      try { await new Promise((r) => { setTimeout(r, 5); }); if (fails) throw new Error('lost'); return own; } finally { size = was; }
    });
    const all = await Promise.allSettled([shot(100), shot(200, true), shot(300)]);
    expect(all.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(seen).toEqual([720, 720, 720]);
    expect(size).toBe(720);
  });
});
