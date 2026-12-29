import type { Page } from '@playwright/test';

/**
 * LAS files made for the tests of large scans, and a page that opens a small
 * file the way it opens a large one.
 */

/** The system a file states: its EPSG code, and the GeoTIFF code of its unit (9001 metre, 9003 US survey foot). */
export interface StatedSystem {
  readonly epsg: number;
  readonly unit: 9001 | 9003;
}
const UTM_13N: StatedSystem = { epsg: 32613, unit: 9001 };

/** A LAS in the given system, WGS 84 / UTM zone 13N by default, with a point at `at(i)` for each of `n` points. */
async function lasOf(n: number, at: (i: number) => readonly [number, number, number], { epsg, unit } = UTM_13N, flags?: (i: number) => number): Promise<Uint8Array> {
  (globalThis as Record<string, unknown>).__BUILD_IDENTITY__ ??= {
    version: '0.0.0-test', commit: 'unknown', dirty: false, builtAt: '1970-01-01T00:00:00.000Z',
  };
  const { writeLas } = await import('../../src/convert/writeLas');
  const axis = (k: 0 | 1 | 2): Float64Array => Float64Array.from({ length: n }, (_, i) => at(i)[k]);
  const classificationFlags = flags && Uint8Array.from({ length: n }, (_, i) => flags(i));
  return writeLas({ count: n, x: axis(0), y: axis(1), z: axis(2), classificationFlags }, { epsg, isGeographic: false, linearUnitCode: unit });
}

/** A square grid of `side` by `side` points, 0.25 of its unit apart, that rises 3 from west to east, with the classification flags `flags` gives each. A preview needs a file of at least 50,000 points. */
export const lasGrid = (side: number, east = 500_000, north = 4_000_000, system = UTM_13N, flags?: (i: number) => number): Promise<Uint8Array> =>
  lasOf(side * side, (i) => [east + (i % side) * 0.25, north + Math.floor(i / side) * 0.25, 100 + ((i % side) / side) * 3], system, flags);

/** `n` points scattered over a square of 60 m, the same ones each time. A sample of them has other extents than the file. */
export function lasScatter(n: number): Promise<Uint8Array> {
  let seed = 7;
  const next = (): number => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const points = Array.from({ length: n }, () => [500_000 + next() * 60, 4_000_000 + next() * 60, 100 + next() * 3] as const);
  return lasOf(n, (i) => points[i]!);
}

/** Whether the page has the private file storage a stream index is kept in. */
export const hasFileStorage = (page: Page): Promise<boolean> =>
  page.evaluate(() => navigator.storage?.getDirectory?.().then(() => true, () => false) ?? false);

/** Almost no device memory, so a file of some thousand points takes the route of a large one. */
export async function littleMemory(page: Page): Promise<void> {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'deviceMemory', { value: 0.001, configurable: true }); });
}

/** WebGL leaves large sets of points undrawn. Drawn by the processor, a million points take 15 s or more a frame. For tests that do not read the picture. */
export async function skipPointDraws(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype;
    const arrays = gl.drawArraysInstanced;
    const elements = gl.drawElementsInstanced;
    gl.drawArraysInstanced = function (mode, first, count, instances) { if (instances < 1_000) arrays.call(this, mode, first, count, instances); };
    gl.drawElementsInstanced = function (mode, count, type, offset, instances) { if (instances < 1_000) elements.call(this, mode, count, type, offset, instances); };
  });
}

/** The first index build of the tab waits until its open is cancelled, so the preview stays on screen. */
export async function holdFirstIndexBuild(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const Base = window.Worker;
    let first = sessionStorage.getItem('olv-test-build-held') === null;
    window.Worker = class extends Base {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (!String(url).includes('localOocIndexerWorker')) return;
        const post = this.postMessage.bind(this) as (message: unknown) => void;
        let held: unknown = null;
        this.postMessage = ((message: { type?: string }) => {
          if (message.type === 'build' && first) {
            first = false;
            sessionStorage.setItem('olv-test-build-held', '1');
            held = message;
            return;
          }
          if (held !== null) {
            post(held);
            held = null;
          }
          post(message);
        }) as typeof this.postMessage;
      }
    };
  });
}
