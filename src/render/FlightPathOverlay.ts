/**
 * FlightPathOverlay.ts: a flight path drawn as one line over the scan.
 *
 * Drawn with depth testing off so the path stays visible above and below the
 * points. It is a scene object only: it holds no points, takes no clicks and
 * enters no measurement, terrain run or count.
 */
import { BufferAttribute } from 'three/webgpu';
import { SceneLineOverlay, type SceneOverlayHost } from './sceneLineOverlay';

const PATH_COLOR = 0xff8c1a;

export class FlightPathOverlay extends SceneLineOverlay {
  constructor(host: SceneOverlayHost) {
    super(host, { color: PATH_COLOR, transparent: true, opacity: 0.9, depthTest: false }, { name: 'olv-flight-path', renderOrder: 4 });
  }

  /** Segments drawn now; 0 when hidden or empty. */
  get segmentCount(): number {
    return this.lines.visible ? (this.geometry.getAttribute('position')?.count ?? 0) / 2 : 0;
  }

  show(verts: Float32Array): void {
    if (this.isDisposed) return;
    this.geometry.setAttribute('position', new BufferAttribute(verts, 3));
    this.geometry.computeBoundingSphere();
    if (verts.length >= 6) this.present();
    else this.clear();
  }

  hide(): void {
    this.clear();
  }
}
