/**
 * TerrainInspectionOverlay.ts: draws the buffers of `terrainInspectionGeometry.ts`
 * in the scene: a translucent fill and a line set.
 */
import { BufferAttribute } from 'three/webgpu';
import { QuadLayer } from './QuadLayer';
import { SceneLineOverlay, type SceneOverlayHost } from './sceneLineOverlay';
import type { InspectionBuffers } from './terrainInspectionGeometry';

const FILL_OPACITY = 0.6;

class Outline extends SceneLineOverlay {
  constructor(host: SceneOverlayHost) {
    super(host, { color: 0xffffff, transparent: true, opacity: 0.95, depthTest: false }, { name: 'olv-terrain-inspection', renderOrder: 3 });
  }

  draw(verts: Float32Array): void {
    if (this.isDisposed) return;
    this.geometry.setAttribute('position', new BufferAttribute(verts, 3));
    this.present();
  }

  hide(): void {
    if (!this.isDisposed) this.clear();
  }
}

export class TerrainInspectionOverlay {
  private readonly _fill: QuadLayer;
  private readonly _outline: Outline;

  constructor(host: SceneOverlayHost) {
    this._fill = new QuadLayer(host, FILL_OPACITY, 2);
    this._outline = new Outline(host);
  }

  /** Draw these buffers in place of the ones before. */
  show(buffers: InspectionBuffers): void {
    if (buffers.fill.verts.length > 0) this._fill.set(buffers.fill);
    else this._fill.clear();
    this._outline.draw(buffers.lines);
  }

  clear(): void {
    this._fill.clear();
    this._outline.hide();
  }

  /** Remove both objects and release their buffers. Idempotent. */
  dispose(): void {
    this._fill.clear();
    this._outline.dispose();
  }
}
