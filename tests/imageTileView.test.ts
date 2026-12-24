/**
 * imageTileView.test.ts: which windows of an image a camera sees, and at which
 * resolution, checked against points projected one by one.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, OrthographicCamera, PerspectiveCamera, Vector3 } from 'three/webgpu';
import { levelFor, patchBounds, tilesIn, visiblePatch, type ImageCorners, type TileCamera } from '../src/app/imageTileView';
import type { TileLevel } from '../src/io/imageTileProtocol';
import { mapCamera } from './helpers/imageTileHarness';

const level = (ifd: number, width: number, height: number, tile = 256): TileLevel =>
  ({ ifd, width, height, tileWidth: tile, tileHeight: tile, groupWidth: tile, groupHeight: tile, groupBlocks: 1, storage: 'raw', blockBytes: tile * tile, largestStoredBlock: tile * tile, maskBlockBytes: 0 });
/** One scene unit per pixel, the image's top-left at (0, height). */
const north = (w: number, h: number): ImageCorners => [[0, h], [w, h], [w, 0], [0, 0]];

/** Corners of an image under a full affine: rotation, shear and unequal pixel sides. */
function sheared(w: number, h: number): ImageCorners {
  const [a, b, c, d, e, f] = [0.8, 0.5, 100, 0.6, -0.9, -40];
  const at = (col: number, row: number): [number, number] => [a * col + b * row + c, d * col + e * row + f];
  return [at(0, 0), at(w, 0), at(w, h), at(0, h)];
}

function viewOf(camera: PerspectiveCamera | OrthographicCamera, width: number, height: number): TileCamera {
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return { viewProjection: new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).toArray(), width, height };
}

function tilted(): TileCamera {
  const camera = new PerspectiveCamera(50, 1.5, 1, 1e5);
  camera.up.set(0, 0, 1);
  camera.position.set(700, -900, 500);
  camera.lookAt(new Vector3(900, 500, 0));
  return viewOf(camera, 1200, 800);
}

/** Device position of a pixel corner, or null when it is off screen. */
function project(corners: ImageCorners, w: number, h: number, col: number, row: number, c: TileCamera): [number, number] | null {
  const [tl, tr, , bl] = corners;
  const x = tl![0] + ((tr![0] - tl![0]) * col) / w + ((bl![0] - tl![0]) * row) / h;
  const y = tl![1] + ((tr![1] - tl![1]) * col) / w + ((bl![1] - tl![1]) * row) / h;
  const m = c.viewProjection;
  const [cx, cy, cw] = [m[0]! * x + m[4]! * y + m[12]!, m[1]! * x + m[5]! * y + m[13]!, m[3]! * x + m[7]! * y + m[15]!];
  if (cw <= 0 || Math.abs(cx) > cw || Math.abs(cy) > cw) return null;
  return [((cx / cw + 1) / 2) * c.width, ((cy / cw + 1) / 2) * c.height];
}

describe('visiblePatch', () => {
  it('gives the snapped rectangle of a view straight down', () => {
    const p = visiblePatch(north(2048, 1024), 0, 2048, 1024, mapCamera(512, 512, 512, 512))!;
    expect(patchBounds(p, level(0, 2048, 1024), 2048, 1024)).toMatchObject({ col0: 256, col1: 768, row0: 256, row1: 768 });
    expect(p.centre[0]).toBeCloseTo(512, 9);
    expect(p.centre[1]).toBeCloseTo(512, 9);
    expect(p.columnStep).toBeCloseTo(1, 12);
    expect(p.rowStep).toBeCloseTo(1, 12);
  });

  it('is null when the image is out of view, behind the camera or seen by a camera with no size', () => {
    expect(visiblePatch(north(100, 100), 0, 100, 100, mapCamera(500, 50, 100, 100))).toBeNull();
    const camera = new PerspectiveCamera(50, 1, 1, 1000);
    camera.position.set(0, 0, 10);
    camera.up.set(0, 1, 0);
    camera.lookAt(new Vector3(0, 0, 20));
    expect(visiblePatch(north(100, 100), 0, 100, 100, viewOf(camera, 100, 100))).toBeNull();
    expect(visiblePatch(north(100, 100), 0, 100, 100, { ...mapCamera(50, 50, 100, 100), width: 0 })).toBeNull();
  });

  it.each([
    ['rotated and sheared, straight down', sheared(2000, 1500), mapCamera(1500, -200, 900, 700)],
    ['north-up in a tilted perspective view', north(2000, 1500), tilted()],
    ['rotated and sheared in a tilted perspective view', sheared(2000, 1500), tilted()],
  ] as const)('holds every pixel on screen, and lists every window that has one: %s', (_name, corners, camera) => {
    const [w, h] = [2000, 1500];
    const l = level(0, w, h, 128);
    const patch = visiblePatch(corners, 0, w, h, camera)!;
    const b = patchBounds(patch, l, w, h);
    const tiles = tilesIn(patch, [l], 0, w, h, 1000)!;
    const listed = new Set(tiles.map((t) => `${t.tx},${t.ty}`));
    const seen = new Set<string>();
    let step = 0;
    for (let row = 1; row < h - 1; row += 5) {
      for (let col = 1; col < w - 1; col += 5) {
        const at = project(corners, w, h, col, row, camera);
        if (!at) continue;
        seen.add(`${Math.floor(col / 128)},${Math.floor(row / 128)}`);
        expect(col >= b.col0 && col <= b.col1 && row >= b.row0 && row <= b.row1).toBe(true);
        for (const [dc, dr] of [[1, 0], [0, 1]] as const) {
          const next = project(corners, w, h, col + dc, row + dr, camera);
          if (next) step = Math.max(step, Math.hypot(next[0] - at[0], next[1] - at[1]));
        }
      }
    }
    expect(seen.size).toBeGreaterThan(10);
    for (const s of seen) expect(listed.has(s), s).toBe(true);
    // The windows listed beyond those with a sampled pixel only touch the view's edge.
    expect(tiles.length).toBeLessThanOrEqual(seen.size + 6);
    // The largest step found by projecting pixels, at most the patch's own.
    const most = Math.max(patch.columnStep, patch.rowStep);
    expect(step).toBeLessThanOrEqual(most * 1.001);
    expect(step).toBeGreaterThan(most * 0.9);
  });
});

describe('the step of a pixel in tilted views', () => {
  it('is nowhere in view longer than the patch says', () => {
    const [w, h] = [1000, 600];
    const corners: ImageCorners = [[0, 60], [100, 70], [110, 10], [10, 0]];
    let seed = 1;
    const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let compared = 0;
    for (let i = 0; i < 400; i++) {
      const camera = new PerspectiveCamera(60, 1.6, 0.1, 1e5);
      const [turn, tilt, distance, x, y] = [random() * 2 * Math.PI, random() * 1.4, 20 + random() * 300, random() * 100, random() * 60];
      camera.up.set(0, 0, 1);
      camera.position.set(x + distance * Math.sin(tilt) * Math.cos(turn), y + distance * Math.sin(tilt) * Math.sin(turn), distance * Math.cos(tilt) + 0.01);
      camera.lookAt(x, y, 0);
      const view = viewOf(camera, 1600, 1000);
      const patch = visiblePatch(corners, 0, w, h, view);
      const [columns, rows] = [0, 0].map(() => [0]);
      for (let row = 0; row <= h; row += 15) {
        for (let col = 0; col <= w; col += 25) {
          const at = project(corners, w, h, col, row, view);
          if (!at) continue;
          compared++;
          const e = 1e-3;
          const right = project(corners, w, h, col + e, row, view);
          const down = project(corners, w, h, col, row + e, view);
          if (right) columns!.push(Math.hypot(right[0] - at[0], right[1] - at[1]) / e);
          if (down) rows!.push(Math.hypot(down[0] - at[0], down[1] - at[1]) / e);
        }
      }
      if (columns!.length === 1) continue;
      expect(Math.max(...columns!)).toBeLessThanOrEqual(patch!.columnStep * 1.002);
      expect(Math.max(...rows!)).toBeLessThanOrEqual(patch!.rowStep * 1.002);
    }
    expect(compared).toBeGreaterThan(20_000);
  });
});

describe('levelFor', () => {
  const levels = [level(0, 4001, 3000), level(1, 2001, 1500), level(2, 1001, 750), level(3, 501, 375)];
  const at = (scale: number): number => levelFor(levels, visiblePatch(north(4001, 3000), 0, 4001, 3000, mapCamera(2000, 1500, 800 / scale, 600 / scale, scale))!, 4001, 3000);

  it('takes the coarsest level whose pixels are at most one device pixel across', () => {
    expect([2, 1, 0.6].map(at)).toEqual([0, 0, 0]);
    expect(at(0.5)).toBe(1);
    expect(at(0.26)).toBe(1);
    expect(at(0.25)).toBe(2);
    expect(at(0.125)).toBe(3);
    expect(at(0.01)).toBe(3);
  });

  it('uses the ratio of each axis', () => {
    // Half the columns, a quarter of the rows.
    const uneven = [level(0, 4000, 4000), level(1, 2000, 1000)];
    const p = visiblePatch(north(4000, 4000), 0, 4000, 4000, mapCamera(2000, 2000, 1600, 1600, 0.4))!;
    expect(levelFor(uneven, p, 4000, 4000)).toBe(0);
    const far = visiblePatch(north(4000, 4000), 0, 4000, 4000, mapCamera(2000, 2000, 3200, 3200, 0.25))!;
    expect(levelFor(uneven, far, 4000, 4000)).toBe(1);
  });
});

describe('tilesIn', () => {
  it('lists the windows nearest the centre first, clips the last ones, and gives up above the limit', () => {
    const l = level(0, 1000, 700);
    const p = visiblePatch(north(1000, 700), 0, 1000, 700, mapCamera(500, 350, 1000, 700))!;
    const tiles = tilesIn(p, [l], 0, 1000, 700, 100)!;
    expect(tiles).toHaveLength(12);
    expect(tiles.find((t) => t.tx === 3 && t.ty === 2)).toMatchObject({ col: 768, row: 512, width: 232, height: 188 });
    expect([1, 2]).toContain(tiles[0]!.tx);
    expect(tiles[0]!.ty).toBe(1);
    expect(tilesIn(p, [l], 0, 1000, 700, 11)).toBeNull();
  });
});
