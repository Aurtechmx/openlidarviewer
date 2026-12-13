/**
 * Inspect marker position in orthographic view.
 *
 * The pick runs through the active camera (the orthographic follower when
 * ortho is on), so the marker and the exported card position must be
 * projected through that same camera. Projecting through the perspective
 * master instead placed an off-centre point that sits above or below the
 * orbit-target plane somewhere else on screen.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { InspectTool } from '../src/render/InspectTool';
import { makePointInfo } from '../src/render/pointInfo';

import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => {
  installFakeDom({ ns: true });
  (globalThis as unknown as { XMLSerializer: unknown }).XMLSerializer = class {
    serializeToString(): string { return ''; }
  };
});

function cameras(): { persp: THREE.PerspectiveCamera; ortho: THREE.OrthographicCamera } {
  const persp = new THREE.PerspectiveCamera(60, 2, 0.1, 1000);
  persp.position.set(0, 0, 100);
  persp.lookAt(0, 0, 0);
  persp.updateMatrixWorld(true);
  const halfH = 100 * Math.tan((60 * Math.PI) / 360);
  const ortho = new THREE.OrthographicCamera(-halfH * 2, halfH * 2, halfH, -halfH, 0.1, 1000);
  ortho.position.copy(persp.position);
  ortho.quaternion.copy(persp.quaternion);
  ortho.updateMatrixWorld(true);
  ortho.updateProjectionMatrix();
  return { persp, ortho };
}

function canvas(): HTMLCanvasElement {
  const c = new FakeEl('canvas');
  c.clientWidth = 800;
  c.clientHeight = 400;
  return c as unknown as HTMLCanvasElement;
}

describe('InspectTool projects through the active camera', () => {
  it('places the exported marker where the orthographic camera puts the point', () => {
    const { persp, ortho } = cameras();
    let active: THREE.Camera = ortho;
    const tool = new InspectTool(() => active, canvas(), { onExit: vi.fn() });
    tool.setActive(true);
    // Off centre and 50 units nearer the camera than the target plane.
    const world = new THREE.Vector3(30, 20, 50);
    const info = makePointInfo({
      layer: 'a.laz', index: 0, local: [30, 20, 50], origin: [0, 0, 0],
      distance: 50, intensity: null, classification: null, rgb: null,
    });
    tool.showPoint(info, world);

    const expectFor = (cam: THREE.Camera) => {
      const ndc = world.clone().project(cam);
      return { x: (ndc.x * 0.5 + 0.5) * 800, y: (-ndc.y * 0.5 + 0.5) * 400 };
    };
    const sel = tool.selectionForExport();
    expect(sel).not.toBeNull();
    const o = expectFor(ortho);
    expect(sel!.screen.x).toBeCloseTo(o.x, 3);
    expect(sel!.screen.y).toBeCloseTo(o.y, 3);
    // The two projections really differ for this point.
    expect(Math.abs(expectFor(persp).x - o.x)).toBeGreaterThan(10);

    // Switching back to perspective follows the getter.
    active = persp;
    const p = expectFor(persp);
    expect(tool.selectionForExport()!.screen.x).toBeCloseTo(p.x, 3);
  });

  it('still accepts a fixed camera', () => {
    const { persp } = cameras();
    const tool = new InspectTool(persp, canvas(), { onExit: vi.fn() });
    tool.setActive(true);
    const world = new THREE.Vector3(0, 0, 0);
    tool.showPoint(
      makePointInfo({
        layer: 'a.laz', index: 0, local: [0, 0, 0], origin: [0, 0, 0],
        distance: 100, intensity: null, classification: null, rgb: null,
      }),
      world,
    );
    expect(tool.selectionForExport()!.screen.x).toBeCloseTo(400, 3);
  });
});
