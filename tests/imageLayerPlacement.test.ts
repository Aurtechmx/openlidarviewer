/**
 * imageLayerPlacement.test.ts: an image lands where its georeferencing says,
 * in the scan's own scene frame, and is refused with a reason when it cannot.
 */
import { describe, it, expect } from 'vitest';
import { placeImage, scenePointToPixel, type ScanFrame } from '../src/app/imageLayerPlacement';
import type { CrsInfo } from '../src/io/crs';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';

const utm12 = (epsg = 32612): CrsInfo =>
  ({ source: 'geotiff', name: `EPSG:${epsg}`, epsg, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false }) as unknown as CrsInfo;

const scan = (over: Partial<ScanFrame> = {}): ScanFrame => ({
  crs: resolvedFromCrsInfo(utm12(), 'las-vlr'),
  sourceOrigin: [500100, 4100050, 1200],
  layerOffset: [0, 0, 0],
  upAxis: 'z',
  sceneMinZ: 10,
  sceneMaxZ: 60,
  ...over,
});

// 0.5 m pixels, top-left corner at (500000, 4100101.5).
const T = { a: 0.5, b: 0, c: 500000, d: 0, e: -0.5, f: 4100101.5 };

describe('placeImage', () => {
  it('puts the corners at survey minus the scan origin, just below the scan', () => {
    const p = placeImage(T, 301, 203, utm12(), scan());
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.corners[0]).toEqual([-100, 51.5]);
    expect(p.corners[2]).toEqual([-100 + 150.5, 51.5 - 101.5]);
    expect(p.z).toBeLessThan(10);
    expect(p.z).toBeGreaterThan(9);
  });

  it('follows the scan placement offset', () => {
    const p = placeImage(T, 301, 203, utm12(), scan({ layerOffset: [25, -40, 3] }));
    expect(p.ok && p.corners[0]).toEqual([-75, 11.5]);
  });

  it('maps known points both ways at several positions, including a rotated image', () => {
    const c = Math.cos(0.4);
    const s = Math.sin(0.4);
    const R = { a: 0.25 * c, b: 0.25 * s, c: 500020, d: 0.25 * s, e: -0.25 * c, f: 4100080 };
    for (const t of [T, R]) {
      const p = placeImage(t, 400, 300, utm12(), scan());
      expect(p.ok).toBe(true);
      for (const [col, row] of [[0, 0], [123.5, 77.25], [399, 299], [200, 0]] as const) {
        const sx = t.a * col + t.b * row + t.c - 500100;
        const sy = t.d * col + t.e * row + t.f - 4100050;
        const back = scenePointToPixel(t, scan(), sx, sy, 400, 300)!;
        expect(back[0]).toBeCloseTo(col, 6);
        expect(back[1]).toBeCloseTo(row, 6);
      }
      expect(scenePointToPixel(t, scan(), 1e6, 1e6, 400, 300)).toBeNull();
    }
  });

  it('keeps sub-millimetre precision at large projected coordinates', () => {
    const big = { ...T, c: 4_999_999.123, f: 9_999_999.877 };
    const p = placeImage(big, 10, 10, utm12(), scan({ sourceOrigin: [5_000_000, 10_000_000, 0] }));
    expect(p.ok && p.corners[0]![0]).toBeCloseTo(-0.877, 9);
    expect(p.ok && p.corners[0]![1]).toBeCloseTo(-0.123, 9);
  });

  it('refuses with a reason when it cannot place the image', () => {
    const reason = (p: ReturnType<typeof placeImage>) => (p.ok ? null : p.reason);
    expect(reason(placeImage(null, 10, 10, utm12(), scan()))).toMatch(/no georeferencing/);
    expect(reason(placeImage(T, 10, 10, utm12(), null))).toMatch(/No scan/);
    expect(reason(placeImage(T, 10, 10, null, scan()))).toMatch(/declares no coordinate/);
    expect(reason(placeImage(T, 10, 10, utm12(32613), scan()))).toMatch(/image is in EPSG:32613 and the scan in EPSG:32612/);
    expect(reason(placeImage(T, 10, 10, { ...utm12(), isGeographic: true } as CrsInfo, scan()))).toMatch(/geographic/);
    expect(reason(placeImage(T, 10, 10, utm12(), scan({ crs: null })))).toMatch(/scan has no identified/);
    expect(reason(placeImage(T, 10, 10, utm12(), scan({ upAxis: 'y' })))).toMatch(/not Z-up/);
  });
});

describe('scenePointToPixel at large coordinates', () => {
  it('keeps a point on the edge of a millimetre pixel in that pixel', () => {
    const t = { a: 0.001, b: 0, c: 500000, d: 0, e: -0.001, f: 4100000 };
    const at = scenePointToPixel(t, { sourceOrigin: [500000, 4100000, 0], layerOffset: [0, 0, 0] }, 0.001, -0.0015, 4, 3)!;
    expect(at.map(Math.floor)).toEqual([1, 1]);
  });
});
