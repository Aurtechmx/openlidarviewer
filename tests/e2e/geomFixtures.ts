import { waitForLoadIdle } from './helpers';
import type { Page } from '@playwright/test';
import type { GlobalPoints } from '../../src/convert/globalPoints';

/**
 * Synthetic LAS scans with known geometry, built by the app's own LAS writer.
 *
 * - `geom-a`: a 40 x 30 m grid at E 500000, N 4000000, ground at Z 100, with a
 *   0.5 m pit, so its floor(min) origin is (500000, 4000000, 99).
 * - `geom-b`: a 10 x 10 m plane 100 m east of A at Z 50 (2,601 points).
 * - `geom-gap`: geom-a with no points from x 12 to 28 m, too wide a gap to interpolate.
 * - `geom-nocrs`: geom-a written with no CRS records.
 * - `geom-plane`: a flat 40 x 30 m plane with no CRS records, whose surface leaves
 *   a horizontal shift unconstrained (two epochs of it cannot be registered).
 * - `broken`: geom-b cut to its first 400 bytes, so the header declares 2,601
 *   points and the body holds 4.
 *
 * The writer reads the Vite-defined `__BUILD_IDENTITY__` at module load, so it
 * is imported after the global is stubbed.
 */
async function writer(): Promise<typeof import('../../src/convert/writeLas').writeLas> {
  (globalThis as Record<string, unknown>).__BUILD_IDENTITY__ ??= {
    version: '0.0.0-test',
    commit: 'unknown',
    dirty: false,
    builtAt: '1970-01-01T00:00:00.000Z',
  };
  return (await import('../../src/convert/writeLas')).writeLas;
}

const E0 = 500000;
const N0 = 4000000;
const Z0 = 100;
const S = 0.2;

function grid(nx: number, ny: number, dx: number, z: (x: number, y: number) => number): GlobalPoints {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      const x = +(i * S).toFixed(3);
      const y = +(j * S).toFixed(3);
      xs.push(E0 + dx + x);
      ys.push(N0 + y);
      zs.push(Z0 + z(x, y));
    }
  }
  return { count: xs.length, x: Float64Array.from(xs), y: Float64Array.from(ys), z: Float64Array.from(zs) };
}

/** The points of `g` whose offset from E0 does not pass `drop`. */
function without(g: GlobalPoints, drop: (x: number) => boolean): GlobalPoints {
  const keep = (_: number, i: number): boolean => !drop(g.x[i]! - E0);
  const [x, y, z] = [g.x, g.y, g.z].map((a) => Float64Array.from(a).filter(keep));
  return { count: x!.length, x: x!, y: y!, z: z! };
}

const pit = (x: number, y: number): number => (x >= 32 && x <= 35 && y >= 4 && y <= 7 ? -0.5 : 0);
const UTM13N = { epsg: 32613, isGeographic: false, linearUnitCode: 9001 } as const;

type Fixtures = Record<'geomA' | 'geomB' | 'geomGap' | 'geomAVert' | 'geomBVert' | 'geomNoCrs' | 'geomPlane' | 'broken', Uint8Array>;
let built: Promise<Fixtures> | null = null;

/** The fixtures, written once per worker. */
export function geomFixtures(): Promise<Fixtures> {
  built ??= buildFixtures();
  return built;
}

async function buildFixtures(): Promise<Fixtures> {
  const writeLas = await writer();
  const a = grid(200, 150, 0, pit);
  const b = grid(50, 50, 100, () => -50);
  return {
    geomA: writeLas(a, UTM13N),
    geomB: writeLas(b, UTM13N),
    geomGap: writeLas(without(a, (x) => x > 12 && x < 28), UTM13N),
    // The same scans with a declared vertical datum (NAVD88, metres), so they
    // mount in height as well as in plan.
    geomAVert: writeLas(a, { ...UTM13N, verticalEpsg: 5703, verticalUnitCode: 9001 }),
    geomBVert: writeLas(b, { ...UTM13N, verticalEpsg: 5703, verticalUnitCode: 9001 }),
    geomNoCrs: writeLas(a, {}),
    geomPlane: writeLas(grid(200, 150, 0, () => 0), {}),
    broken: writeLas(b, { epsg: 32613 }).slice(0, 400),
  };
}

/**
 * Drop bytes on the page as a file named `name`. The bytes cross as one base64
 * string: a 600 KB scan sent as a number array is a JSON array of 600,000
 * elements, slow enough to use most of a test's budget on a loaded machine.
 */
export async function dropBytes(page: Page, bytes: Uint8Array, name: string): Promise<void> {
  const dt = await page.evaluateHandle(
    ({ b64, n }) => {
      const bin = atob(b64);
      const b = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
      const d = new DataTransfer();
      d.items.add(new File([b], n));
      return d;
    },
    { b64: Buffer.from(bytes).toString('base64'), n: name },
  );
  await waitForLoadIdle(page);
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
}

/**
 * `tower`: a non-planar scan with vertical structure, for the clip specs. A
 * 40 x 30 m ground at height 0 with 2 cm of deterministic noise (as a real
 * ground return has), and an 8 m tall 5 x 5 m tower (four walls and a roof) at
 * x 15..20, y 10..15. No CRS, so its local frame is the file's own: the origin
 * is floor(min), which puts the ground near local height 1.
 */
export function towerPoints(): GlobalPoints {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const add = (x: number, y: number, z: number): void => { xs.push(x); ys.push(y); zs.push(z); };
  let k = 0;
  const noise = (): number => { k = (k * 1103515245 + 12345) & 0x7fffffff; return (k / 0x7fffffff - 0.5) * 0.04; };
  for (let i = 0; i <= 200; i++) for (let j = 0; j <= 150; j++) add(i * 0.2, j * 0.2, noise());
  for (let h = 0; h <= 40; h++) {
    for (let t = 0; t <= 25; t++) {
      const z = h * 0.2;
      const u = t * 0.2;
      add(15 + u, 10, z); add(15 + u, 15, z); add(15, 10 + u, z); add(20, 10 + u, z);
    }
  }
  for (let i = 0; i <= 25; i++) for (let j = 0; j <= 25; j++) add(15 + i * 0.2, 10 + j * 0.2, 8);
  return { count: xs.length, x: Float64Array.from(xs), y: Float64Array.from(ys), z: Float64Array.from(zs) };
}

/** The tower scan as LAS bytes. */
export async function towerLas(): Promise<Uint8Array> {
  return (await writer())(towerPoints(), {});
}
