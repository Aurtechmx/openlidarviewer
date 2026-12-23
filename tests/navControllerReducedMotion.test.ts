/**
 * navControllerReducedMotion.test.ts
 *
 * `tweenTo` runs the 0.8 s cinematic sweep behind frame-all and every camera
 * preset. A user who asked the OS for less motion gets the same sweep, since
 * the tween reads no preference. This pins the contract: under
 * `prefers-reduced-motion: reduce` the camera lands on the first advance;
 * without it the tween is still in flight after the same step.
 */

import { describe, it, expect, afterEach } from 'vitest';
import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { NavController } from '../src/render/NavController';
import { stubCanvas, stubTarget } from './helpers/navCanvasStubs';

function stubControls(): OrbitControls {
  return {
    enabled: true,
    enableZoom: true,
    minDistance: 0,
    maxDistance: Infinity,
    target: new THREE.Vector3(),
    mouseButtons: { LEFT: 0, MIDDLE: 1, RIGHT: 2 },
    touches: { ONE: 0, TWO: 1 },
    update: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as OrbitControls;
}

function makeNav(reduce: boolean): { nav: NavController; camera: THREE.PerspectiveCamera } {
  const win = {
    ...stubTarget(),
    matchMedia: (q: string) => ({ matches: reduce && q.includes('prefers-reduced-motion'), media: q }),
  };
  globalThis.window = win as unknown as Window & typeof globalThis;
  globalThis.document = stubTarget() as unknown as Document;
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 0, 0);
  const nav = new NavController(camera, stubCanvas(), stubControls());
  return { nav, camera };
}

describe('NavController camera tween under prefers-reduced-motion', () => {
  const saved = { window: globalThis.window, document: globalThis.document };
  afterEach(() => {
    globalThis.window = saved.window;
    globalThis.document = saved.document;
  });

  it('lands the camera on the first advance when the user asked for less motion', () => {
    const { nav, camera } = makeNav(true);
    nav.tweenTo(new THREE.Vector3(100, 0, 0), new THREE.Vector3(0, 0, 0));
    nav.update(1 / 60);
    expect(nav.isTweening).toBe(false);
    expect(camera.position.x).toBeCloseTo(100, 6);
  });

  it('keeps the sweep when no preference is set', () => {
    const { nav, camera } = makeNav(false);
    nav.tweenTo(new THREE.Vector3(100, 0, 0), new THREE.Vector3(0, 0, 0));
    nav.update(1 / 60);
    expect(nav.isTweening).toBe(true);
    expect(camera.position.x).toBeLessThan(100);
  });

  it('survives a host with no matchMedia', () => {
    globalThis.window = stubTarget() as unknown as Window & typeof globalThis;
    globalThis.document = stubTarget() as unknown as Document;
    const nav = new NavController(new THREE.PerspectiveCamera(), stubCanvas(), stubControls());
    expect(() => nav.tweenTo(new THREE.Vector3(1, 0, 0), new THREE.Vector3())).not.toThrow();
  });
});

describe('NavController tween outcome', () => {
  const saved = { window: globalThis.window, document: globalThis.document };
  afterEach(() => {
    globalThis.window = saved.window;
    globalThis.document = saved.document;
  });

  it('reports running, then completed when the tween lands', () => {
    const { nav } = makeNav(false);
    expect(nav.tweenOutcome).toBe('none');
    nav.tweenTo(new THREE.Vector3(100, 0, 0), new THREE.Vector3(0, 0, 0));
    expect(nav.tweenOutcome).toBe('running');
    for (let i = 0; i < 120; i += 1) nav.update(1 / 60);
    expect(nav.tweenOutcome).toBe('completed');
  });

  it('reports cancelled when a mode change stops the tween short', () => {
    const { nav } = makeNav(false);
    nav.tweenTo(new THREE.Vector3(100, 0, 0), new THREE.Vector3(0, 0, 0));
    nav.update(1 / 60);
    nav.setMode('walk');
    expect(nav.isTweening).toBe(false);
    expect(nav.tweenOutcome).toBe('cancelled');
  });
});

describe('NavController.moveBy', () => {
  const saved = { window: globalThis.window, document: globalThis.document };
  afterEach(() => {
    globalThis.window = saved.window;
    globalThis.document = saved.document;
  });

  it('moves the camera at rest, and the end of a running glide', () => {
    const { nav, camera } = makeNav(false);
    nav.moveBy([10, 20, 30]);
    expect(camera.position.toArray()).toEqual([10, 20, 30]);
    nav.tweenTo(new THREE.Vector3(100, 0, 0), new THREE.Vector3(0, 0, 0));
    nav.update(1 / 60);
    nav.moveBy([1, 2, 3]);
    for (let i = 0; i < 120; i += 1) nav.update(1 / 60);
    const { position, target } = nav.getPose();
    position.forEach((c, i) => expect(c).toBeCloseTo([101, 2, 3][i]!, 4));
    target.forEach((c, i) => expect(c).toBeCloseTo([1, 2, 3][i]!, 4));
  });

  it('counts a glide to another target, and no turn about the same one', () => {
    const { nav } = makeNav(false);
    nav.moveBy([10, 20, 30]);
    const { target } = nav.getPose();
    nav.tweenTo(new THREE.Vector3(1, 2, 3), new THREE.Vector3(...target));
    expect(nav.placed).toBe(0);
    nav.focusOn(new THREE.Vector3(50, 60, 2));
    expect(nav.placed).toBe(1);
    nav.applyPose({ position: [0, 0, 9], target: [5, 5, 5] });
    expect(nav.placed).toBe(2);
  });

  it('gives the end of a running glide as its goal, and the camera at rest without one', () => {
    const { nav } = makeNav(false);
    nav.moveBy([10, 20, 30]);
    expect(nav.getGoal()).toEqual(nav.getPose());
    nav.tweenTo(new THREE.Vector3(100, 0, 0), new THREE.Vector3(1, 2, 3));
    nav.update(1 / 60);
    expect(nav.getGoal()).toEqual({ position: [100, 0, 0], target: [1, 2, 3] });
  });

  it.each(['orbit', 'walk', 'fly'] as const)('gives the same goal in %s mode while a glide runs and at its end', (mode) => {
    const { nav } = makeNav(false);
    nav.setMode(mode);
    nav.focusOn(new THREE.Vector3(50, 60, 2));
    const goal = nav.getGoal();
    nav.update(1 / 60);
    expect(nav.isTweening).toBe(true);
    expect(nav.getGoal()).toEqual(goal);
    for (let i = 0; i < 120 && nav.isTweening; i += 1) nav.update(1 / 60);
    expect(nav.isTweening).toBe(false);
    const rest = nav.getGoal();
    rest.position.forEach((c, i) => expect(c).toBeCloseTo(goal.position[i]!, 7));
    rest.target.forEach((c, i) => expect(c).toBeCloseTo(goal.target[i]!, 7));
  });
});
