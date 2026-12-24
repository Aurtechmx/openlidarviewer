/**
 * imageTileOverlay.test.ts: the scene side of an image drawn in windows: where
 * the quads lie, that neighbours share their edges, the draw order, and that
 * every texture, geometry and material is released.
 */
import { describe, it, expect, vi } from 'vitest';
import type { BufferGeometry, Mesh, MeshBasicMaterial, Object3D } from 'three/webgpu';
import { Matrix4, OrthographicCamera, Raycaster, Vector3 } from 'three/webgpu';
import { ImageTileOverlay } from '../src/render/ImageTileOverlay';
import { ImageLayerOverlay } from '../src/render/ImageLayerOverlay';

type Quad = Mesh<BufferGeometry, MeshBasicMaterial>;

function host() {
  const objects: Object3D[] = [];
  return { add: (o: Object3D) => objects.push(o), remove: (o: Object3D) => objects.splice(objects.indexOf(o), 1), requestFrame: vi.fn(), objects };
}

// A 1000 x 600 pixel image turned and sheared, far from the scene origin.
const [W, H] = [1000, 600];
const at = (col: number, row: number): [number, number] => [0.8 * col + 0.5 * row + 250000.25, 0.6 * col - 0.9 * row - 4000];
const corners = [at(0, 0), at(W, 0), at(W, H), at(0, H)] as const;
const span = (col: number, row: number, w: number, h: number) => ({ u0: col / W, v0: row / H, u1: (col + w) / W, v1: (row + h) / H });
const pixels = (n: number): Uint8ClampedArray => new Uint8ClampedArray(n * 4).fill(200);
const vertices = (m: Quad): number[][] => {
  const p = m.geometry.getAttribute('position');
  return [0, 1, 2, 3].map((i) => [p.getX(i), p.getY(i), p.getZ(i)]);
};

function layer() {
  const h = host();
  const overlay = new ImageTileOverlay(h as never, () => 2);
  overlay.place(corners, -1.5);
  const group = h.objects[0]!;
  const tile = (): Quad[] => group.children.filter((c) => c.name === 'olv-image-tile') as Quad[];
  return { h, overlay, group, tile };
}

describe('ImageTileOverlay', () => {
  it('puts each window at its place in a rotated and sheared image', () => {
    const { overlay, group, tile } = layer();
    overlay.put('a', span(256, 512, 256, 88), 256, 88, pixels(256 * 88));
    const got = vertices(tile()[0]!).map(([x, y]) => [x! + group.position.x, y! + group.position.y]);
    [at(256, 512), at(512, 512), at(512, 600), at(256, 600)].forEach(([x, y], i) => {
      expect(got[i]![0]).toBeCloseTo(x, 3);
      expect(got[i]![1]).toBeCloseTo(y, 3);
    });
    expect(group.position.z).toBe(-1.5);
  });

  it('gives neighbouring windows the same corner values', () => {
    const { overlay, tile } = layer();
    overlay.put('left', span(0, 0, 256, 256), 1, 1, pixels(1));
    overlay.put('right', span(256, 0, 256, 256), 1, 1, pixels(1));
    overlay.put('below', span(0, 256, 256, 256), 1, 1, pixels(1));
    const [left, right, below] = tile().map(vertices);
    expect(right![0]).toEqual(left![1]);
    expect(right![3]).toEqual(left![2]);
    expect(below![0]).toEqual(left![3]);
    expect(below![1]).toEqual(left![2]);
  });

  it('shows only the windows presented, and marks loading and failed ones apart', () => {
    const { overlay, group, tile } = layer();
    overlay.put('a', span(0, 0, 256, 256), 1, 1, pixels(1));
    overlay.put('b', span(256, 0, 256, 256), 1, 1, pixels(1));
    overlay.present(new Set(['b']), [
      { key: 'c', span: span(512, 0, 256, 256), state: 'pending' },
      { key: 'd', span: span(768, 0, 232, 256), state: 'failed' },
    ]);
    expect(tile().map((m) => m.visible)).toEqual([false, true]);
    const names = (): string[] => group.children.map((c) => c.name).filter((n) => n.startsWith('olv-image-tile-'));
    expect(names()).toEqual(['olv-image-tile-pending', 'olv-image-tile-failed']);
    overlay.present(new Set(['a', 'b']), [{ key: 'd', span: span(768, 0, 232, 256), state: 'pending' }]);
    expect(names()).toEqual(['olv-image-tile-pending']);
    overlay.present(new Set(['a', 'b']), []);
    expect(names()).toEqual([]);
  });

  it('draws under the scan in the order of the image layers, and takes no pick', () => {
    const { h, overlay, group, tile } = layer();
    overlay.setVisible(true);
    overlay.setDrawOrder(1);
    overlay.put('a', span(0, 0, W, H), 1, 1, pixels(1));
    overlay.present(new Set(['a']), []);
    const whole = new ImageLayerOverlay(h as never);
    whole.setDrawOrder(0);
    whole.show({ width: 1, height: 1, rgba: pixels(1), corners, z: 0 });
    expect(tile()[0]!.renderOrder).toBeGreaterThan(h.objects[1]!.renderOrder);
    expect(tile()[0]!.renderOrder).toBeLessThan(0);
    expect(tile()[0]!.material.depthWrite).toBe(false);
    group.updateMatrixWorld(true);
    const [x, y] = at(500, 300);
    expect(new Raycaster(new Vector3(x, y, 100), new Vector3(0, 0, -1)).intersectObject(group, true)).toEqual([]);
  });

  it('applies the opacity to windows put before and after it is set', () => {
    const { overlay, tile } = layer();
    overlay.put('a', span(0, 0, 256, 256), 1, 1, pixels(1));
    overlay.setOpacity(0.4);
    overlay.put('b', span(256, 0, 256, 256), 1, 1, pixels(1));
    expect(tile().map((m) => m.material.opacity)).toEqual([0.4, 0.4]);
  });

  it('records the camera and drawing size when it is drawn', () => {
    const { overlay, group } = layer();
    expect(overlay.camera()).toBeNull();
    const camera = new OrthographicCamera(-10, 10, 5, -5, 1, 100);
    camera.position.set(3, 4, 50);
    camera.updateMatrixWorld();
    const extent = group.children[0] as Quad;
    extent.onBeforeRender({ domElement: { clientWidth: 800, clientHeight: 400 } } as never, null as never, camera, null as never, null as never, null as never);
    expect(overlay.camera()).toEqual({ viewProjection: new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).toArray(), width: 1600, height: 800 });
  });

  it('moves its windows when it is placed again, without new textures', () => {
    const { overlay, group, tile } = layer();
    overlay.put('a', span(0, 0, W, H), 1, 1, pixels(1));
    const { map } = tile()[0]!.material;
    overlay.place([[0, 6], [10, 6], [10, 0], [0, 0]], 2);
    expect(vertices(tile()[0]!)).toEqual([[-5, 3, 0], [5, 3, 0], [5, -3, 0], [-5, -3, 0]]);
    expect(group.position.toArray()).toEqual([5, 3, 2]);
    expect(tile()[0]!.material.map).toBe(map);
  });

  it('releases every texture, geometry and material', () => {
    const { h, overlay, group, tile } = layer();
    overlay.put('a', span(0, 0, 256, 256), 1, 1, pixels(1));
    overlay.put('b', span(256, 0, 256, 256), 1, 1, pixels(1));
    overlay.present(new Set(['a']), [{ key: 'c', span: span(512, 0, 256, 256), state: 'pending' }, { key: 'd', span: span(768, 0, 232, 256), state: 'failed' }]);
    const resources = new Set<{ addEventListener(type: string, f: () => void): void }>();
    group.traverse((o) => {
      const m = o as Partial<Quad>;
      if (m.geometry) resources.add(m.geometry);
      if (m.material) {
        resources.add(m.material);
        if (m.material.map) resources.add(m.material.map);
      }
    });
    // Extent, two windows and two marks: 5 geometries, 5 materials, 3 textures.
    expect(resources.size).toBe(13);
    let released = 0;
    for (const r of resources) r.addEventListener('dispose', () => { released++; });
    overlay.drop('b');
    expect(tile()).toHaveLength(1);
    expect(released).toBe(3);
    overlay.dispose();
    overlay.dispose();
    expect(released).toBe(13);
    expect(h.objects).toEqual([]);
    overlay.put('late', span(0, 0, 1, 1), 1, 1, pixels(1));
    expect(group.children.filter((c) => c.name === 'olv-image-tile')).toEqual([]);
  });
});
