/**
 * storedLensRestore.test.ts: a stored camera brings back its lens in both
 * projections, so the orthographic follower spans the height it had when the
 * camera was saved.
 */
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { Viewer } from '../src/render/Viewer';
import { followPerspective, makeOrthoCamera } from '../src/render/camera/orthoCamera';
import type { SavedCameraState } from '../src/render/annotate/types';

const POSE: SavedCameraState = { position: [0, 0, 100], target: [0, 0, 0] };
const TARGET = new THREE.Vector3(0, 0, 0);

/** A viewer over the real cameras, with `fov` as the lens in use. */
function scene(fov: number) {
  const lens = new THREE.PerspectiveCamera(fov, 2, 0.1, 1000);
  const ortho = makeOrthoCamera(0.1, 1000);
  const v = {
    _camera: lens,
    _orthographic: false,
    _nav: {
      mode: 'orbit',
      applyPose: (p: SavedCameraState) => { lens.position.set(...p.position); lens.lookAt(TARGET); lens.updateMatrixWorld(true); },
      getPose: () => ({ position: lens.position.toArray(), target: TARGET.toArray() }),
    },
    _setLensShift: vi.fn(),
    setOrthographic(on: boolean) { v._orthographic = on; },
  };
  return {
    lens,
    orthographic: () => v._orthographic,
    capture: () => Viewer.prototype.getCameraState.call(v as unknown as Viewer),
    restore: (s: SavedCameraState) => Viewer.prototype.applyCameraState.call(v as unknown as Viewer, s),
    /** The height the orthographic view spans, through the follower the renderer uses. */
    height: () => {
      followPerspective(ortho, lens, TARGET, lens.fov, lens.aspect, lens.near, lens.far);
      return ortho.top - ortho.bottom;
    },
  };
}

describe('the lens of a stored camera', () => {
  it('spans the saved height again in an orthographic view, over another lens', () => {
    for (const [saved, open] of [[30, 60], [60, 30]] as const) {
      const a = scene(saved);
      a.restore({ ...POSE, projection: 'orthographic', fov: saved });
      const state = a.capture();
      const b = scene(open);
      b.restore(state);
      expect(b.orthographic()).toBe(true);
      expect(b.height()).toBeCloseTo(a.height(), 9);
      expect(b.height()).toBeCloseTo(200 * Math.tan((saved * Math.PI) / 360), 9);
    }
  });

  it('is the default one for a captured view that records none', () => {
    const b = scene(30);
    b.restore({ ...POSE, mode: 'orbit' });
    expect(b.lens.fov).toBe(60);
    expect(b.orthographic()).toBe(false);
  });

  it('is kept within 10 to 120 degrees, and is the default one when it is not a number', () => {
    const b = scene(30);
    b.restore({ ...POSE, projection: 'orthographic', fov: 500 });
    expect(b.lens.fov).toBe(120);
    b.restore({ ...POSE, projection: 'orthographic', fov: 1 });
    expect(b.lens.fov).toBe(10);
    b.restore({ ...POSE, projection: 'orthographic', fov: Number.NaN });
    expect(b.lens.fov).toBe(60);
  });

  it('stays the one in use when a camera command states a mode and that lens', () => {
    for (const fov of [30, 60]) {
      const b = scene(fov);
      b.restore({ ...POSE, mode: 'orbit', fov: b.capture().fov });
      expect(b.lens.fov).toBe(fov);
    }
  });

  it('is left as it is by a stored position and target alone, and by the old near-orthographic lens', () => {
    const b = scene(30);
    b.restore(POSE);
    expect(b.lens.fov).toBe(30);
    b.restore({ ...POSE, mode: 'orbit', fov: 2 });
    expect(b.lens.fov).toBe(30);
    expect(b.orthographic()).toBe(true);
  });

  it('does not make a view orthographic when the view states the perspective projection', () => {
    const b = scene(30);
    b.restore({ ...POSE, projection: 'orthographic', fov: 30 });
    b.restore({ ...POSE, projection: 'perspective', fov: 2 });
    expect(b.orthographic()).toBe(false);
    expect(b.lens.fov).toBe(10);
  });
});
