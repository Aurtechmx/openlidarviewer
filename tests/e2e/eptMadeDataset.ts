/**
 * A binary EPT dataset made in memory and served to the page, with the bytes
 * and requests counted: a root tile and four children under it, or sixteen more
 * below those, each of the same point count with the 31-byte record of
 * `benchmarks/fixtures/eptBinaryTile.ts`. The tiles under the root can be held
 * back and let through in step with a script.
 */
import type { Page, Request } from '@playwright/test';
import { BENCH_SCHEMA, BENCH_STRIDE } from '../../benchmarks/fixtures/eptBinaryTile';

const ORIGIN = 'https://fixtures.olv.example';
const BASE = '/ept-made/';
const SPAN = 128;
const EAST = 500_000;
const NORTH = 4_000_000;

export interface MadeEpt {
  readonly url: string;
  readonly nodes: readonly string[];
  readonly points: number;
  /** Bytes, requests and names of tile data served since the last `reset`. */
  readonly served: { bytes: number; tiles: number; names: string[] };
  /** Forget what was served and let every tile through. */
  reset(): void;
  /** Answer no request for a tile under the root until `release`. */
  hold(): void;
  /** Let `count` tiles through in the order they were asked for; all of them, and later ones, by default. */
  release(count?: number): void;
}

/** One tile: a wavy surface inside the node's square, the same for every run. */
function makeTile(key: string, points: number): Buffer {
  const [d, x, y] = key.split('-').map(Number);
  const size = SPAN / 2 ** d;
  const body = Buffer.alloc(points * BENCH_STRIDE);
  let seed = 1 + d * 97 + x * 31 + y * 7;
  const random = (): number => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
    return seed / 0x80000000;
  };
  for (let i = 0, at = 0; i < points; i++, at += BENCH_STRIDE) {
    const px = (x + random()) * size;
    const py = (y + random()) * size;
    const pz = 4 + 3 * Math.sin(px / 9) * Math.cos(py / 11);
    body.writeInt32LE(Math.floor(px * 100), at);
    body.writeInt32LE(Math.floor(py * 100), at + 4);
    body.writeInt32LE(Math.floor(pz * 100), at + 8);
    body.writeUInt16LE(Math.floor(px * 500), at + 12);
    body.writeUInt16LE(Math.floor(py * 500), at + 14);
    body.writeUInt16LE(Math.floor(pz * 8_000), at + 16);
    body.writeUInt16LE(i & 0xffff, at + 18);
    body.writeUInt8(2, at + 20);
    body.writeUInt8(1, at + 21);
    body.writeUInt8(1, at + 22);
    body.writeDoubleLE(12_345 + i, at + 23);
  }
  return body;
}

/** Make the dataset once; serve it to any number of pages with {@link serveMadeEpt}. */
export function makeEpt(pointsPerTile: number, depth: 1 | 2): MadeEpt & {
  readonly files: ReadonlyMap<string, Buffer>;
  /** Resolves when the tile file `name` may be answered. A request that `gone` reports as given up takes no turn. */
  turn(name: string, gone?: () => boolean): Promise<void>;
} {
  const nodes: string[] = [];
  for (let d = 0; d <= depth; d++) {
    for (let x = 0; x < 2 ** d; x++) for (let y = 0; y < 2 ** d; y++) nodes.push(`${d}-${x}-${y}-0`);
  }
  const points = nodes.length * pointsPerTile;
  const bounds = [EAST, NORTH, 0, EAST + SPAN, NORTH + SPAN, SPAN];
  const offsets: Record<string, number> = { X: EAST, Y: NORTH, Z: 0 };
  const files = new Map<string, Buffer>([
    ['ept.json', Buffer.from(JSON.stringify({
      version: '1.1.0', dataType: 'binary', hierarchyType: 'json', points, span: SPAN,
      schema: BENCH_SCHEMA.map((f) => (f.name in offsets ? { ...f, offset: offsets[f.name] } : f)),
      bounds, boundsConforming: [EAST, NORTH, 0, EAST + SPAN, NORTH + SPAN, 8],
      srs: { authority: 'EPSG', horizontal: '32612' },
    }))],
    ['ept-hierarchy/0-0-0-0.json', Buffer.from(JSON.stringify(Object.fromEntries(nodes.map((k) => [k, pointsPerTile]))))],
    ...nodes.map((k): [string, Buffer] => [`ept-data/${k}.bin`, makeTile(k, pointsPerTile)]),
  ]);
  const served = { bytes: 0, tiles: 0, names: [] as string[] };
  let free = Infinity;
  const waiting: { go: () => void; gone: () => boolean }[] = [];
  const release = (count = Infinity): void => {
    free += count;
    while (free > 0 && waiting.length > 0) {
      const { go, gone } = waiting.shift()!;
      if (!gone()) free--;
      go();
    }
  };
  return {
    url: `${ORIGIN}${BASE}ept.json`, nodes, points, served, files, release,
    reset: () => { served.bytes = 0; served.tiles = 0; served.names = []; waiting.length = 0; free = Infinity; },
    hold: () => { free = 0; },
    turn: (name, gone = () => false) => {
      if (name === `ept-data/${nodes[0]}.bin`) return Promise.resolve();
      if (free > 0) { free--; return Promise.resolve(); }
      return new Promise((go) => { waiting.push({ go, gone }); });
    },
  };
}

export async function serveMadeEpt(page: Page, ept: ReturnType<typeof makeEpt>): Promise<void> {
  const failed = new Set<Request>();
  page.on('requestfailed', (r) => failed.add(r));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const name = path.startsWith(BASE) ? path.slice(BASE.length) : '';
    const body = ept.files.get(name);
    if (!body) return route.fulfill({ status: 404 });
    if (name.endsWith('.bin')) {
      const gone = (): boolean => failed.has(route.request());
      await ept.turn(name, gone);
      if (gone()) return;
      ept.served.bytes += body.length;
      ept.served.tiles++;
      ept.served.names.push(name);
    }
    return route.fulfill({
      status: 200, body,
      headers: { 'access-control-allow-origin': '*', 'content-type': name.endsWith('.json') ? 'application/json' : 'application/octet-stream' },
    });
  });
}

/** Open the dataset through the empty state's URL form. */
export async function openMadeEpt(page: Page, ept: MadeEpt): Promise<void> {
  await page.locator('.olv-url-input').fill(ept.url);
  await page.locator('.olv-url-btn').click();
}
