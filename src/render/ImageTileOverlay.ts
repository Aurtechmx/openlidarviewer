/**
 * ImageTileOverlay.ts: a large georeferenced image drawn as separate windows.
 *
 * Draws like `ImageLayerOverlay`: on the plane just below the scan, writing no
 * depth and taking no pick. Each window is a textured quad cut from the image's
 * footprint, so a rotated or sheared image keeps its shape. Neighbouring quads
 * take their shared corners from the same fractions of the footprint, so the
 * vertices are equal and no gap opens; textures clamp at their edges.
 *
 * Windows still loading show as a flat grey, and windows that could not be read
 * as hatching. A pixel the image hides stays fully transparent.
 *
 * An invisible quad over the whole footprint records the camera each time the
 * layer is drawn.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Camera,
  DataTexture,
  DoubleSide,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three/webgpu';
import type { SceneOverlayHost } from './sceneLineOverlay';
import { drawOrderOf } from './ImageLayerOverlay';

type Corners = readonly (readonly [number, number])[];
interface Span {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
}
interface Mark {
  readonly key: string;
  readonly span: Span;
  readonly state: 'pending' | 'failed';
}

/** Strength of the loading and failed marks, as a share of the layer's opacity. */
const MARK_OPACITY = 0.35;
const WHOLE: Span = { u0: 0, v0: 0, u1: 1, v1: 1 };

interface TileMesh {
  readonly mesh: Mesh<BufferGeometry, MeshBasicMaterial>;
  readonly span: Span;
}

export class ImageTileOverlay {
  private readonly host: SceneOverlayHost;
  /** Device pixels per CSS pixel the scene is drawn at when the camera is still. */
  private readonly pixelRatio: () => number;
  private readonly group = new Object3D();
  private readonly anchor: Mesh<BufferGeometry, MeshBasicMaterial>;
  private readonly tiles = new Map<string, TileMesh>();
  private readonly marks = new Map<string, TileMesh & { readonly state: Mark['state'] }>();
  private readonly pending = new MeshBasicMaterial({ color: 0x808080, transparent: true, opacity: MARK_OPACITY, side: DoubleSide, depthWrite: false });
  private readonly hatch = hatchTexture();
  private readonly failed = new MeshBasicMaterial({ map: this.hatch, transparent: true, opacity: 1, side: DoubleSide, depthWrite: false });
  private corners: Corners = [[0, 0], [0, 0], [0, 0], [0, 0]];
  private seen: { viewProjection: number[]; width: number; height: number } | null = null;
  private order = 0;
  private opacity = 1;
  private disposed = false;

  constructor(host: SceneOverlayHost, pixelRatio: () => number) {
    this.host = host;
    this.pixelRatio = pixelRatio;
    this.group.name = 'olv-image-tiles';
    this.group.visible = false;
    this.anchor = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false, transparent: true, side: DoubleSide }));
    this.anchor.name = 'olv-image-tiles-extent';
    this.anchor.frustumCulled = false;
    this.anchor.raycast = () => undefined;
    const viewProjection = new Matrix4();
    this.anchor.onBeforeRender = (renderer: { domElement: HTMLCanvasElement }, _scene: unknown, camera: Camera) => {
      const ratio = this.pixelRatio();
      viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      this.seen = {
        viewProjection: viewProjection.toArray(),
        width: renderer.domElement.clientWidth * ratio,
        height: renderer.domElement.clientHeight * ratio,
      };
    };
    this.group.add(this.anchor);
    host.add(this.group);
  }

  get shown(): boolean {
    return this.group.visible;
  }

  /** The camera of the last render of this layer. */
  camera(): { readonly viewProjection: readonly number[]; readonly width: number; readonly height: number } | null {
    return this.seen;
  }

  place(corners: Corners, z: number): void {
    if (this.disposed) return;
    this.corners = corners;
    // Vertices are kept relative to the middle of the footprint so their float32 values stay small.
    this.group.position.set((corners[0]![0] + corners[2]![0]) / 2, (corners[0]![1] + corners[2]![1]) / 2, z);
    this.shape(this.anchor.geometry, WHOLE);
    for (const t of [...this.tiles.values(), ...this.marks.values()]) this.shape(t.mesh.geometry, t.span);
    this.host.requestFrame();
  }

  put(key: string, span: Span, width: number, height: number, rgba: Uint8ClampedArray): void {
    if (this.disposed) return;
    this.drop(key);
    const texture = new DataTexture(new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength), width, height, RGBAFormat, UnsignedByteType);
    texture.colorSpace = SRGBColorSpace;
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    const material = new MeshBasicMaterial({ map: texture, transparent: true, opacity: this.opacity, side: DoubleSide, depthWrite: false });
    const mesh = this.quad(span, material, 'olv-image-tile');
    mesh.visible = false;
    this.tiles.set(key, { mesh, span });
    this.host.requestFrame();
  }

  drop(key: string): void {
    const t = this.tiles.get(key);
    if (!t) return;
    this.tiles.delete(key);
    this.group.remove(t.mesh);
    t.mesh.geometry.dispose();
    t.mesh.material.map?.dispose();
    t.mesh.material.dispose();
    this.host.requestFrame();
  }

  /** Asks for a frame only when something on screen changes: this runs after a drawn frame too. */
  present(keys: ReadonlySet<string>, marks: readonly Mark[]): void {
    if (this.disposed) return;
    let changed = false;
    for (const [key, t] of this.tiles) {
      if (t.mesh.visible === keys.has(key)) continue;
      t.mesh.visible = !t.mesh.visible;
      changed = true;
    }
    const wanted = new Map(marks.map((m) => [m.key, m]));
    for (const [key, m] of [...this.marks]) {
      if (wanted.get(key)?.state === m.state) continue;
      this.unmark(key);
      changed = true;
    }
    for (const { key, span, state } of marks) {
      if (this.marks.has(key)) continue;
      this.marks.set(key, { mesh: this.quad(span, state === 'failed' ? this.failed : this.pending, `olv-image-tile-${state}`), span, state });
      changed = true;
    }
    if (changed) this.host.requestFrame();
  }

  setVisible(visible: boolean): void {
    if (this.disposed || this.group.visible === visible) return;
    this.group.visible = visible;
    this.host.requestFrame();
  }

  /** Position among the image layers, 0 at the bottom; a higher one draws over it. */
  setDrawOrder(index: number): void {
    this.order = index;
    for (const mesh of [this.anchor, ...[...this.tiles.values(), ...this.marks.values()].map((t) => t.mesh)]) mesh.renderOrder = drawOrderOf(index);
    this.host.requestFrame();
  }

  setOpacity(opacity: number): void {
    this.opacity = Math.min(1, Math.max(0, opacity));
    for (const t of this.tiles.values()) t.mesh.material.opacity = this.opacity;
    this.pending.opacity = this.opacity * MARK_OPACITY;
    this.failed.opacity = this.opacity;
    this.host.requestFrame();
  }

  /** Detach and release the GPU resources. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    for (const key of [...this.tiles.keys()]) this.drop(key);
    for (const key of [...this.marks.keys()]) this.unmark(key);
    this.disposed = true;
    this.anchor.geometry.dispose();
    this.anchor.material.dispose();
    this.pending.dispose();
    this.failed.dispose();
    this.hatch.dispose();
    this.seen = null;
    this.host.remove(this.group);
    this.host.requestFrame();
  }

  private unmark(key: string): void {
    const m = this.marks.get(key);
    if (!m) return;
    this.marks.delete(key);
    this.group.remove(m.mesh);
    m.mesh.geometry.dispose();
  }

  private quad(span: Span, material: MeshBasicMaterial, name: string): Mesh<BufferGeometry, MeshBasicMaterial> {
    const mesh = new Mesh(new BufferGeometry(), material);
    this.shape(mesh.geometry, span);
    mesh.name = name;
    mesh.renderOrder = drawOrderOf(this.order);
    mesh.frustumCulled = false;
    mesh.raycast = () => undefined;
    this.group.add(mesh);
    return mesh;
  }

  /** The part `span` of the footprint, relative to its middle. */
  private shape(geometry: BufferGeometry, { u0, v0, u1, v1 }: Span): void {
    const [tl, tr, , bl] = this.corners as [Corners[number], Corners[number], Corners[number], Corners[number]];
    const at = (u: number, v: number): [number, number, number] => [
      (u - 0.5) * (tr[0] - tl[0]) + (v - 0.5) * (bl[0] - tl[0]),
      (u - 0.5) * (tr[1] - tl[1]) + (v - 0.5) * (bl[1] - tl[1]),
      0,
    ];
    const corners = new Float32Array([...at(u0, v0), ...at(u1, v0), ...at(u1, v1), ...at(u0, v1)]);
    const position = geometry.getAttribute('position') as BufferAttribute | undefined;
    if (position) {
      position.array.set(corners);
      position.needsUpdate = true;
      return;
    }
    geometry.setAttribute('position', new BufferAttribute(corners, 3));
    // Texture row 0 is the top of the window, sampled at v = 0.
    geometry.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    geometry.setIndex([0, 3, 1, 1, 3, 2]);
  }
}

/** Diagonal grey lines, eight to a window side. */
function hatchTexture(): DataTexture {
  const side = 16;
  const rgba = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) rgba.set([128, 128, 128, (x + y) % side < 3 ? 200 : 50], (y * side + x) * 4);
  }
  const texture = new DataTexture(rgba, side, side, RGBAFormat, UnsignedByteType);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.repeat.set(8, 8);
  texture.magFilter = texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
