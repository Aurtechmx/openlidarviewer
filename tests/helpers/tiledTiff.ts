/**
 * tiledTiff.ts: a small writer of tiled GeoTIFFs for tests, uncompressed or Deflate: one
 * grey band, an optional alpha band, an optional 1-bit internal mask with the
 * same tiles, and optional overviews.
 */
import { deflateSync } from 'node:zlib';

type Field = readonly [tag: number, type: 2 | 3 | 4 | 12 | 34, values: readonly number[]];

export interface TiledTiffSpec {
  readonly width: number;
  readonly height: number;
  readonly tile: number;
  readonly bits?: 8 | 16;
  /** Sample at a full-resolution pixel. */
  readonly value: (x: number, y: number) => number;
  /** Visible at a full-resolution pixel; writes an internal mask when given. */
  readonly visible?: (x: number, y: number) => boolean;
  /** Tile side of the masks; the image's by default. */
  readonly maskTile?: number;
  /** False to write the full-resolution mask only. */
  readonly maskOverviews?: boolean;
  /** Bytes left free after each stored tile. */
  readonly gap?: number;
  /** Alpha at a full-resolution pixel; writes a second band when given. */
  readonly alpha?: (x: number, y: number) => number;
  readonly noData?: number;
  /** Store the tiles as Deflate. */
  readonly deflate?: boolean;
  /** Reductions stored after the full image: 2 for half size and so on. */
  readonly overviews?: readonly number[];
  /** Pixel corner to map: a, b, c, d, e, f. */
  readonly transform?: readonly [number, number, number, number, number, number];
  readonly epsg?: number;
}

export interface TiledTiff {
  readonly bytes: Uint8Array<ArrayBuffer>;
  /** File position of tile `k` of the full image, and of its mask. */
  readonly imageTiles: readonly number[];
  readonly maskTiles: readonly number[];
  /** Bytes of a decoded tile, and of a decoded mask tile. */
  readonly tileBytes: number;
  readonly maskTileBytes: number;
}

const SIZE = { 2: 1, 3: 2, 4: 4, 12: 8, 34: 2 } as const;

export function tiledTiff(s: TiledTiffSpec): TiledTiff {
  const { tile: imageTile, maskTile = s.tile, gap = 0 } = s;
  const bps = (s.bits ?? 8) / 8;
  const spp = s.alpha ? 2 : 1;
  const [a, b, c, d, e, f] = s.transform ?? [1, 0, 0, 0, -1, 0];
  interface Image { width: number; height: number; step: number; mask: boolean }
  const images: Image[] = [];
  for (const step of [1, ...(s.overviews ?? [])]) {
    const size = { width: Math.ceil(s.width / step), height: Math.ceil(s.height / step), step };
    images.push({ ...size, mask: false });
    if (s.visible && (step === 1 || s.maskOverviews !== false)) images.push({ ...size, mask: true });
  }
  const sideOf = (i: Image): number => (i.mask ? maskTile : imageTile);
  const tilesOf = (i: Image): number => Math.ceil(i.width / sideOf(i)) * Math.ceil(i.height / sideOf(i));
  const bytesOf = (i: Image): number => (i.mask ? Math.ceil(maskTile / 8) * maskTile : imageTile * imageTile * bps * spp);
  const bands = [s.value, ...(s.alpha ? [s.alpha] : [])];
  const tileData = (img: Image, k: number): Uint8Array => {
    const data = new Uint8Array(bytesOf(img));
    const v = new DataView(data.buffer);
    const tile = sideOf(img);
    const across = Math.ceil(img.width / tile);
    const [left, top] = [(k % across) * tile, Math.floor(k / across) * tile];
    for (let y = 0; y < Math.min(tile, img.height - top); y++) {
      for (let x = 0; x < Math.min(tile, img.width - left); x++) {
        const [fx, fy] = [(left + x) * img.step, (top + y) * img.step];
        if (img.mask) {
          if (s.visible!(fx, fy)) data[y * Math.ceil(tile / 8) + (x >> 3)]! |= 0x80 >> (x & 7);
          continue;
        }
        for (let b = 0; b < spp; b++) {
          const at = ((y * tile + x) * spp + b) * bps;
          if (bps === 2) v.setUint16(at, bands[b]!(fx, fy), true);
          else data[at] = bands[b]!(fx, fy);
        }
      }
    }
    return s.deflate ? deflateSync(data) : data;
  };
  const stored = images.map((i) => Array.from({ length: tilesOf(i) }, (_, k) => tileData(i, k)));
  const fieldsOf = (i: Image, offsets: readonly number[]): Field[] => [
    [254, 4, [(i.step > 1 ? 1 : 0) | (i.mask ? 4 : 0)]],
    [256, 4, [i.width]],
    [257, 4, [i.height]],
    [258, 3, i.mask ? [1] : new Array<number>(spp).fill(bps * 8)],
    [259, 3, [s.deflate ? 8 : 1]],
    [262, 3, [i.mask ? 4 : 1]],
    [277, 3, [i.mask ? 1 : spp]],
    [322, 4, [sideOf(i)]],
    [323, 4, [sideOf(i)]],
    [324, 4, offsets],
    [325, 4, stored[images.indexOf(i)]!.map((t) => t.length)],
    ...(s.alpha && !i.mask ? ([[338, 3, [2]]] as Field[]) : []),
    ...(i.step === 1 && !i.mask
      ? ([
          [34264, 12, [a, b, 0, c, d, e, 0, f, 0, 0, 0, 0, 0, 0, 0, 1]],
          ...(s.epsg ? [[34735, 3, [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, s.epsg]] as Field] : []),
          ...(s.noData !== undefined ? [[42113, 2, [...`${s.noData}\0`].map((c) => c.charCodeAt(0))]] as Field[] : []),
        ] as Field[])
      : []),
  ];
  // Directories first, then the tiles, so a tile read is told from a directory read by its position.
  const directoryBytes = (fields: readonly Field[]): number =>
    2 + fields.length * 12 + 4 + fields.reduce((n, [, type, v]) => n + (SIZE[type] * v.length > 4 ? SIZE[type] * v.length : 0), 0);
  let at = 8;
  const starts = images.map((i) => {
    const start = at;
    at += directoryBytes(fieldsOf(i, new Array(tilesOf(i)).fill(0)));
    return start;
  });
  const offsets = stored.map((tiles) => tiles.map((t) => {
    const o = at;
    at += t.length + gap;
    return o;
  }));
  const bytes = new Uint8Array(at);
  const v = new DataView(bytes.buffer);
  v.setUint16(0, 0x4949, true);
  v.setUint16(2, 42, true);
  v.setUint32(4, 8, true);
  images.forEach((img, i) => {
    const fields = fieldsOf(img, offsets[i]!);
    let p = starts[i]!;
    let extra = p + 2 + fields.length * 12 + 4;
    v.setUint16(p, fields.length, true);
    p += 2;
    for (const [tag, type, values] of fields) {
      v.setUint16(p, tag, true);
      v.setUint16(p + 2, type, true);
      v.setUint32(p + 4, values.length, true);
      let q = p + 8;
      if (SIZE[type] * values.length > 4) {
        v.setUint32(q, extra, true);
        q = extra;
        extra += SIZE[type] * values.length;
      }
      values.forEach((x, k) => {
        if (type === 2) bytes[q + k] = x;
        else if (type === 3) v.setUint16(q + k * 2, x, true);
        else if (type === 4) v.setUint32(q + k * 4, x, true);
        else v.setFloat64(q + k * 8, x, true);
      });
      p += 12;
    }
    v.setUint32(p, starts[i + 1] ?? 0, true);
    offsets[i]!.forEach((o, k) => bytes.set(stored[i]![k]!, o));
  });
  return { bytes, imageTiles: offsets[0]!, maskTiles: s.visible ? offsets[1]! : [], tileBytes: imageTile * imageTile * bps * spp, maskTileBytes: Math.ceil(maskTile / 8) * maskTile };
}

/** A `fetch` that serves `bytes` by range, as an object store does. `reads` lists the ranges served. */
export function rangeServer(bytes: () => Uint8Array<ArrayBuffer>, o: { etag?: () => string | null; status?: () => number; exposeRange?: boolean; reads?: Array<[number, number]>; urls?: string[]; inits?: RequestInit[] } = {}): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    o.urls?.push(String(url));
    o.inits?.push(init ?? {});
    init?.signal?.throwIfAborted();
    const body = bytes();
    const etag = o.etag?.();
    const headers: Record<string, string> = { ...(etag ? { etag } : {}) };
    const status = o.status?.() ?? 206;
    if (status >= 400) return new Response(null, { status });
    if (init?.method === 'HEAD') return new Response(null, { status: 200, headers: { ...headers, 'accept-ranges': 'bytes', 'content-length': String(body.length) } });
    const range = /bytes=(\d+)-(\d+)/.exec(new Headers(init?.headers).get('range') ?? '');
    if (!range || status === 200) return new Response(body, { status: 200, headers });
    const [from, to] = [Number(range[1]), Math.min(Number(range[2]), body.length - 1)];
    o.reads?.push([from, to - from + 1]);
    if (o.exposeRange !== false) headers['content-range'] = `bytes ${from}-${to}/${body.length}`;
    return new Response(body.slice(from, to + 1), { status: 206, headers });
  }) as typeof fetch;
}
