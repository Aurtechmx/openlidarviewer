/**
 * ImageLayerOverlay.ts: one georeferenced image drawn on the scene's ground plane.
 *
 * The image is a textured quad through four scene corners (from
 * `app/imageLayerPlacement.ts`), so a rotated image keeps its true footprint.
 * Transparent pixels stay transparent. It sits just below the scan and writes
 * no depth, so points draw over it in 3D and in Plan view, and it never takes
 * a pick: measuring and selecting still land on points and markers. Several
 * image layers draw in the order `setDrawOrder` gives, all under the scan.
 */
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DoubleSide,
  LinearFilter,
  LinearMipmapLinearFilter,
  Material,
  Mesh,
  MeshBasicMaterial,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three/webgpu';
import type { SceneOverlayHost } from './sceneLineOverlay';

export interface ImageLayerContent {
  readonly width: number;
  readonly height: number;
  /** RGBA, row 0 at the top. */
  readonly rgba: Uint8ClampedArray;
  /** Scene XY: top-left, top-right, bottom-right, bottom-left. */
  readonly corners: readonly (readonly [number, number])[];
  readonly z: number;
}

/** Every image layer draws before the scan's overlays (renderOrder 0 and up), the lowest first. */
export const drawOrderOf = (index: number): number => -2 + Math.min(Math.max(index, 0), 7) / 8;

export class ImageLayerOverlay {
  private readonly host: SceneOverlayHost;
  private mesh: Mesh | null = null;
  private texture: DataTexture | null = null;
  private disposed = false;
  private order = 0;

  constructor(host: SceneOverlayHost) {
    this.host = host;
  }

  get shown(): boolean {
    return this.mesh?.visible ?? false;
  }

  show(content: ImageLayerContent, opacity = 1): void {
    if (this.disposed) return;
    this.release();
    const texture = new DataTexture(new Uint8Array(content.rgba.buffer, content.rgba.byteOffset, content.rgba.byteLength), content.width, content.height, RGBAFormat, UnsignedByteType);
    texture.colorSpace = SRGBColorSpace;
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    // Centre the vertices on the footprint so their float32 values stay small.
    const cx = content.corners.reduce((s, c) => s + c[0], 0) / 4;
    const cy = content.corners.reduce((s, c) => s + c[1], 0) / 4;
    const pos = new Float32Array(12);
    content.corners.forEach(([x, y], i) => pos.set([x - cx, y - cy, 0], i * 3));
    // Texture row 0 is the image top, sampled at v = 0.
    const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(pos, 3));
    geometry.setAttribute('uv', new BufferAttribute(uv, 2));
    geometry.setIndex([0, 3, 1, 1, 3, 2]);
    const material = new MeshBasicMaterial({ map: texture, transparent: true, opacity, side: DoubleSide, depthWrite: false });
    const mesh = new Mesh(geometry, material);
    mesh.name = 'olv-image-layer';
    mesh.renderOrder = drawOrderOf(this.order);
    mesh.frustumCulled = false;
    mesh.raycast = () => undefined;
    mesh.position.set(cx, cy, content.z);
    this.mesh = mesh;
    this.texture = texture;
    this.host.add(mesh);
    this.host.requestFrame();
  }

  setVisible(visible: boolean): void {
    if (!this.mesh || this.mesh.visible === visible) return;
    this.mesh.visible = visible;
    this.host.requestFrame();
  }

  /** Position among the image layers, 0 at the bottom; a higher one draws over it. */
  setDrawOrder(index: number): void {
    this.order = index;
    if (!this.mesh || this.mesh.renderOrder === drawOrderOf(index)) return;
    this.mesh.renderOrder = drawOrderOf(index);
    this.host.requestFrame();
  }

  setOpacity(opacity: number): void {
    if (!this.mesh) return;
    (this.mesh.material as MeshBasicMaterial).opacity = Math.min(1, Math.max(0, opacity));
    this.host.requestFrame();
  }

  /** Detach and release the GPU resources. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.release();
    this.disposed = true;
  }

  private release(): void {
    if (!this.mesh) return;
    this.host.remove(this.mesh);
    this.mesh.geometry.dispose();
    (this.mesh.material as Material).dispose();
    this.texture?.dispose();
    this.mesh = null;
    this.texture = null;
    this.host.requestFrame();
  }
}
