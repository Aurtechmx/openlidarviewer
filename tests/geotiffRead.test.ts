/**
 * geotiffRead.test.ts: GeoTIFF images built here in every supported layout,
 * read back pixel for pixel, with their georeferencing and CRS.
 */
import { describe, it, expect } from 'vitest';
import { decodeGeoTiff, lzwDecode, packBitsDecode, pixelToMap, readGeoTiffInfo, GeoTiffError, type DecodeOptions, type TileImageDecoder } from '../src/io/geotiffRead';
import { probeReferenceGrid } from '../src/io/referenceGrid';
import { elevationTiff, fileOf } from './helpers/elevationTiff';
import { jpegOfSize, webpOfSize } from './helpers/plainTiff';

// ── A small TIFF writer for tests ───────────────────────────────────────────

type Field = { tag: number; type: number; values: number[] } | { tag: number; type: 2; text: string };

interface ImageSpec {
  width: number;
  height: number;
  /** Chunky samples, row-major. */
  pixels: Uint8Array;
  spp: number;
  photometric: number;
  compression?: 1 | 5 | 7 | 8 | 32773 | 50001;
  /** Packs one block for compression 7 or 50001. */
  encode?: (raw: Uint8Array) => Uint8Array;
  predictor?: 1 | 2 | 3;
  tile?: number;
  rowsPerStrip?: number;
  planar?: boolean;
  extraSamples?: number[];
  subfile?: number;
  bits?: number;
  /** Bytes per sample for 16- and 32-bit images; `pixels` then holds each sample's bytes in file order. */
  sampleBytes?: number;
  /** Byte order of `pixels`' multi-byte samples, for the predictor. */
  le?: boolean;
  fields?: Field[];
}

/** TIFF LZW encoder (MSB-first, early change), for test data only. */
function lzwEncode(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let acc = 0;
  let nbits = 0;
  let width = 9;
  const emit = (code: number) => {
    acc = (acc << width) | code;
    nbits += width;
    while (nbits >= 8) {
      out.push((acc >> (nbits - 8)) & 0xff);
      nbits -= 8;
    }
    acc &= (1 << nbits) - 1;
  };
  let dict = new Map<string, number>();
  let next = 258;
  emit(256);
  let w = '';
  for (const byte of data) {
    const wc = w + String.fromCharCode(byte);
    if (wc.length === 1 || dict.has(wc)) {
      w = wc;
      continue;
    }
    emit(w.length === 1 ? w.charCodeAt(0) : dict.get(w)!);
    dict.set(wc, next++);
    if (next + 1 > 1 << width) width++;
    if (next >= 4093) {
      emit(256);
      dict = new Map();
      next = 258;
      width = 9;
    }
    w = String.fromCharCode(byte);
  }
  if (w) emit(w.length === 1 ? w.charCodeAt(0) : dict.get(w)!);
  next++;
  if (next + 1 > 1 << width && width < 12) width++;
  emit(257);
  if (nbits > 0) out.push((acc << (8 - nbits)) & 0xff);
  return Uint8Array.from(out);
}

/** PackBits encoder: runs of 3 or more as repeats, the rest as literals, for test data only. */
function packBitsEncode(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < data.length) {
    let run = 1;
    while (i + run < data.length && run < 128 && data[i + run] === data[i]) run++;
    if (run >= 3) {
      out.push(257 - run, data[i]!);
      i += run;
      continue;
    }
    const start = i;
    while (i < data.length && i - start < 128) {
      if (i + 2 < data.length && data[i] === data[i + 1] && data[i] === data[i + 2]) break;
      i++;
    }
    out.push(i - start - 1, ...data.subarray(start, i));
  }
  return Uint8Array.from(out);
}

async function zlib(data: Uint8Array): Promise<Uint8Array> {
  const s = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** Blocks (strips or tiles) of an image, as raw bytes before compression. */
function blocks(img: ImageSpec): Uint8Array[] {
  const { width, height, spp } = img;
  const planes = img.planar ? spp : 1;
  const unit = img.planar ? 1 : spp;
  const bits = img.bits ?? 8;
  const sb = img.sampleBytes ?? 1;
  const out: Uint8Array[] = [];
  const bw = img.tile ?? width;
  const bh = img.tile ?? img.rowsPerStrip ?? height;
  const across = Math.ceil(width / bw);
  const down = Math.ceil(height / bh);
  for (let p = 0; p < planes; p++) {
    for (let ty = 0; ty < down; ty++) {
      for (let tx = 0; tx < across; tx++) {
        const rows = img.tile ? bh : Math.min(bh, height - ty * bh);
        const rowBytes = bits === 1 ? Math.ceil(bw / 8) : bw * unit * sb;
        const buf = new Uint8Array(rowBytes * rows);
        for (let y = 0; y < rows; y++) {
          for (let x = 0; x < bw; x++) {
            const gx = tx * bw + x;
            const gy = ty * bh + y;
            if (gx >= width || gy >= height) continue;
            if (bits === 1) {
              if (img.pixels[gy * width + gx]) buf[y * rowBytes + (x >> 3)]! |= 0x80 >> (x & 7);
              continue;
            }
            for (let s = 0; s < unit; s++) {
              for (let q = 0; q < sb; q++) buf[y * rowBytes + (x * unit + s) * sb + q] = img.pixels[((gy * width + gx) * spp + (img.planar ? p : s)) * sb + q]!;
            }
          }
          if (img.predictor === 2 && sb === 2) {
            const v = new DataView(buf.buffer);
            const le = img.le ?? true;
            for (let i = bw * unit - 1; i >= unit; i--) {
              const at = y * rowBytes + i * 2;
              v.setUint16(at, (v.getUint16(at, le) - v.getUint16(at - unit * 2, le)) & 0xffff, le);
            }
          } else if (img.predictor === 3) {
            // Floating-point predictor: byte planes, most significant first, then byte differencing.
            const row = buf.slice(y * rowBytes, (y + 1) * rowBytes);
            const count = bw * unit;
            const le = img.le ?? true;
            const planes = new Uint8Array(rowBytes);
            for (let k = 0; k < count; k++) for (let b = 0; b < sb; b++) planes[b * count + k] = row[k * sb + (le ? sb - 1 - b : b)]!;
            for (let i = rowBytes - 1; i >= unit; i--) planes[i] = (planes[i]! - planes[i - unit]!) & 0xff;
            buf.set(planes, y * rowBytes);
          } else if (img.predictor === 2) {
            for (let i = rowBytes - 1; i >= unit; i--) buf[y * rowBytes + i] = (buf[y * rowBytes + i]! - buf[y * rowBytes + i - unit]!) & 0xff;
          }
        }
        out.push(buf);
      }
    }
  }
  return out;
}

async function tiff(images: ImageSpec[], opts: { le?: boolean; big?: boolean } = {}): Promise<Blob> {
  const le = opts.le ?? true;
  const big = opts.big ?? false;
  const chunks: Uint8Array[] = [];
  let size = big ? 16 : 8;
  const place = (b: Uint8Array): number => {
    const at = size;
    chunks.push(b);
    size += b.length;
    if (size % 2) {
      chunks.push(new Uint8Array(1));
      size++;
    }
    return at;
  };
  const tsize: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 12: 8, 16: 8 };
  const enc = (type: number, values: number[]): Uint8Array => {
    const b = new Uint8Array(values.length * tsize[type]!);
    const v = new DataView(b.buffer);
    values.forEach((x, i) => {
      if (type === 1) v.setUint8(i, x);
      else if (type === 3) v.setUint16(i * 2, x, le);
      else if (type === 4) v.setUint32(i * 4, x, le);
      else if (type === 12) v.setFloat64(i * 8, x, le);
      else if (type === 16) v.setBigUint64(i * 8, BigInt(x), le);
    });
    return b;
  };
  const ifdOffsets: number[] = [];
  const ifdBlobs: Array<{ entries: Array<{ tag: number; type: number; count: number; data: Uint8Array }> }> = [];
  for (const img of images) {
    const raw = blocks(img);
    const comp = img.compression ?? 1;
    const packed = await Promise.all(raw.map((b) => (img.encode ? Promise.resolve(img.encode(b)) : comp === 5 ? lzwEncode(b) : comp === 8 ? zlib(b) : comp === 32773 ? packBitsEncode(b) : Promise.resolve(b))));
    const offsets = packed.map(place);
    const offType = big ? 16 : 4;
    const fields: Field[] = [
      ...(img.subfile ? [{ tag: 254, type: 4, values: [img.subfile] }] : []),
      { tag: 256, type: 4, values: [img.width] },
      { tag: 257, type: 4, values: [img.height] },
      { tag: 258, type: 3, values: Array(img.spp).fill(img.bits ?? 8) },
      { tag: 259, type: 3, values: [comp] },
      { tag: 262, type: 3, values: [img.photometric] },
      { tag: 277, type: 3, values: [img.spp] },
      ...(img.planar ? [{ tag: 284, type: 3, values: [2] }] : []),
      ...(img.predictor ? [{ tag: 317, type: 3, values: [img.predictor] }] : []),
      ...(img.extraSamples ? [{ tag: 338, type: 3, values: img.extraSamples }] : []),
      ...(img.tile
        ? [
            { tag: 322, type: 4, values: [img.tile] },
            { tag: 323, type: 4, values: [img.tile] },
            { tag: 324, type: offType, values: offsets },
            { tag: 325, type: 4, values: packed.map((b) => b.length) },
          ]
        : [
            { tag: 273, type: offType, values: offsets },
            { tag: 278, type: 4, values: [img.rowsPerStrip ?? img.height] },
            { tag: 279, type: 4, values: packed.map((b) => b.length) },
          ]),
      ...(img.fields ?? []),
    ];
    fields.sort((a, b) => a.tag - b.tag);
    ifdBlobs.push({
      entries: fields.map((f) => {
        if ('text' in f) {
          const data = new TextEncoder().encode(f.text + '\0');
          return { tag: f.tag, type: 2, count: data.length, data };
        }
        return { tag: f.tag, type: f.type, count: f.values.length, data: enc(f.type, f.values) };
      }),
    });
  }
  // Out-of-line values, then the IFDs.
  const inline = big ? 8 : 4;
  for (const ifd of ifdBlobs) for (const e of ifd.entries) if (e.data.length > inline) (e as { off?: number }).off = place(e.data);
  const entrySize = big ? 20 : 12;
  for (const ifd of ifdBlobs) {
    const len = (big ? 8 : 2) + ifd.entries.length * entrySize + (big ? 8 : 4);
    ifdOffsets.push(place(new Uint8Array(len)));
  }
  const file = new Uint8Array(size);
  let p = big ? 16 : 8;
  for (const c of chunks) {
    file.set(c, p);
    p += c.length;
  }
  const v = new DataView(file.buffer);
  file[0] = file[1] = le ? 0x49 : 0x4d;
  v.setUint16(2, big ? 43 : 42, le);
  if (big) {
    v.setUint16(4, 8, le);
    v.setBigUint64(8, BigInt(ifdOffsets[0]!), le);
  } else v.setUint32(4, ifdOffsets[0]!, le);
  ifdBlobs.forEach((ifd, k) => {
    let q = ifdOffsets[k]!;
    if (big) v.setBigUint64(q, BigInt(ifd.entries.length), le);
    else v.setUint16(q, ifd.entries.length, le);
    q += big ? 8 : 2;
    for (const e of ifd.entries) {
      v.setUint16(q, e.tag, le);
      v.setUint16(q + 2, e.type, le);
      if (big) v.setBigUint64(q + 4, BigInt(e.count), le);
      else v.setUint32(q + 4, e.count, le);
      const at = q + (big ? 12 : 8);
      const off = (e as { off?: number }).off;
      if (off === undefined) file.set(e.data, at);
      else if (big) v.setBigUint64(at, BigInt(off), le);
      else v.setUint32(at, off, le);
      q += entrySize;
    }
    const next = ifdOffsets[k + 1] ?? 0;
    if (big) v.setBigUint64(q, BigInt(next), le);
    else v.setUint32(q, next, le);
  });
  return new Blob([file]);
}

const geo = (epsg = 32612): Field[] => [
  { tag: 33550, type: 12, values: [0.5, 0.5, 0] },
  { tag: 33922, type: 12, values: [0, 0, 0, 500000, 4100000, 0] },
  { tag: 34735, type: 3, values: [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg] },
];

/** A gradient RGB image. */
function rgb(width: number, height: number): Uint8Array {
  const p = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) p.set([(x * 7) & 255, (y * 11) & 255, (x * y) & 255], (y * width + x) * 3);
  return p;
}

function expectRgb(rgba: Uint8ClampedArray, src: Uint8Array, n: number) {
  for (let i = 0; i < n; i++) {
    if (rgba[i * 4] !== src[i * 3] || rgba[i * 4 + 1] !== src[i * 3 + 1] || rgba[i * 4 + 2] !== src[i * 3 + 2]) {
      throw new Error(`pixel ${i} differs`);
    }
  }
}

/** Rewrite every entry of IFD `k` (classic little-endian TIFF) whose tag passes `match`: its count and its value or offset. */
function patchEntries(bytes: Uint8Array, k: number, match: (tag: number) => boolean, set: { count?: number; value: number }): void {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let ifd = v.getUint32(4, true);
  for (let i = 0; i < k; i++) ifd = v.getUint32(ifd + 2 + v.getUint16(ifd, true) * 12, true);
  const n = v.getUint16(ifd, true);
  for (let i = 0; i < n; i++) {
    const at = ifd + 2 + i * 12;
    if (!match(v.getUint16(at, true))) continue;
    if (set.count !== undefined) v.setUint32(at + 4, set.count, true);
    if (set.count === undefined && v.getUint16(at + 2, true) === 3) v.setUint16(at + 8, set.value, true);
    else v.setUint32(at + 8, set.value, true);
  }
}

/** A Blob stand-in of `size` bytes: `real` then zeros. Counts the bytes requested; zero ranges share one buffer per length. */
function virtualBlob(real: Uint8Array, size: number): { blob: Blob; requested: () => number } {
  const zeros = new Map<number, ArrayBuffer>();
  let requested = 0;
  const blob = {
    size,
    slice(a: number, b: number) {
      requested += b - a;
      return {
        arrayBuffer: async (): Promise<ArrayBuffer> => {
          if (b <= real.length) return real.slice(a, b).buffer;
          if (a >= real.length) {
            let z = zeros.get(b - a);
            if (!z) zeros.set(b - a, (z = new ArrayBuffer(b - a)));
            return z;
          }
          const out = new Uint8Array(b - a);
          out.set(real.subarray(a));
          return out.buffer;
        },
      };
    },
  };
  return { blob: blob as unknown as Blob, requested: () => requested };
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('lzwDecode', () => {
  it('round-trips the test encoder, including table resets', () => {
    const data = new Uint8Array(20000).map((_, i) => (i * 31 + (i >> 7)) & 255);
    expect(lzwDecode(lzwEncode(data), data.length)).toEqual(data);
    const runs = new Uint8Array(5000).fill(9);
    expect(lzwDecode(lzwEncode(runs), runs.length)).toEqual(runs);
  });
});

describe('readGeoTiffInfo and decodeGeoTiff', () => {
  const W = 37;
  const H = 23;
  const src = rgb(W, H);
  const layouts: Array<[string, Partial<ImageSpec>, { le?: boolean; big?: boolean }]> = [
    ['strips, none, little-endian', { rowsPerStrip: 5 }, {}],
    ['strips, none, big-endian', { rowsPerStrip: 5 }, { le: false }],
    ['strips, LZW', { compression: 5, rowsPerStrip: 4 }, {}],
    ['strips, LZW, predictor', { compression: 5, predictor: 2, rowsPerStrip: 7 }, {}],
    ['strips, Deflate, predictor', { compression: 8, predictor: 2, rowsPerStrip: 6 }, {}],
    ['tiles, Deflate', { compression: 8, tile: 16 }, {}],
    ['tiles, LZW, big-endian', { compression: 5, tile: 16 }, { le: false }],
    ['tiles, planar, Deflate', { compression: 8, tile: 16, planar: true }, {}],
    ['strips, BigTIFF', { rowsPerStrip: 9 }, { big: true }],
    ['tiles, BigTIFF, big-endian, LZW', { compression: 5, tile: 16 }, { big: true, le: false }],
    ['strips, PackBits', { compression: 32773, rowsPerStrip: 5 }, {}],
    ['tiles, PackBits, predictor, big-endian', { compression: 32773, predictor: 2, tile: 16 }, { le: false }],
  ];
  it.each(layouts)('reads %s pixel for pixel', async (_name, spec, opts) => {
    const blob = await tiff([{ width: W, height: H, pixels: src, spp: 3, photometric: 2, fields: geo(), ...spec }], opts);
    const info = await readGeoTiffInfo(blob);
    expect(info).toMatchObject({ width: W, height: H, samplesPerPixel: 3, bigTiff: opts.big ?? false, rotated: false });
    const img = await decodeGeoTiff(blob, info);
    expectRgb(img.rgba, src, W * H);
    expect(img.rgba[3]).toBe(255);
  });

  it('reads the pixel-corner transform and the CRS from the GeoKeys', async () => {
    const info = await readGeoTiffInfo(await tiff([{ width: W, height: H, pixels: src, spp: 3, photometric: 2, fields: geo() }]));
    expect(info.transform).toEqual({ a: 0.5, b: 0, c: 500000, d: 0, e: -0.5, f: 4100000 });
    expect(pixelToMap(info.transform!, W, H)).toEqual([500000 + W * 0.5, 4100000 - H * 0.5]);
    expect(info.crs?.epsg).toBe(32612);
    expect(info.crs?.isGeographic).toBe(false);
  });

  it('shifts a PixelIsPoint tie point by half a pixel', async () => {
    const f = geo();
    (f[2] as { values: number[] }).values[11] = 2;
    const info = await readGeoTiffInfo(await tiff([{ width: W, height: H, pixels: src, spp: 3, photometric: 2, fields: f }]));
    expect(info.transform).toMatchObject({ c: 499999.75, f: 4100000.25 });
  });

  it('reads a rotated ModelTransformation and reports the rotation', async () => {
    const c = Math.cos(0.3);
    const s = Math.sin(0.3);
    const info = await readGeoTiffInfo(
      await tiff([{ width: W, height: H, pixels: src, spp: 3, photometric: 2, fields: [{ tag: 34264, type: 12, values: [c, -s, 0, 1000, s, c, 0, 2000, 0, 0, 0, 0, 0, 0, 0, 1] }] }]),
    );
    expect(info.rotated).toBe(true);
    expect(pixelToMap(info.transform!, 10, 0)).toEqual([1000 + 10 * c, 2000 + 10 * s]);
  });

  it('makes no-data pixels transparent', async () => {
    const p = src.slice();
    p.set([0, 0, 0], 0);
    const blob = await tiff([{ width: W, height: H, pixels: p, spp: 3, photometric: 2, fields: [...geo(), { tag: 42113, type: 2, text: '0' }] }]);
    const img = await decodeGeoTiff(blob, await readGeoTiffInfo(blob));
    expect(img.rgba[3]).toBe(0);
    expect(img.rgba[7]).toBe(255);
  });

  it('keeps the first entry of a repeated tag even when its field type cannot be read', async () => {
    const p = src.slice();
    p.set([0, 0, 0], 0);
    const blob = await tiff([{ width: W, height: H, pixels: p, spp: 3, photometric: 2, fields: [...geo(), { tag: 42113, type: 2, text: '1' }, { tag: 42113, type: 2, text: '0' }] }]);
    // Give the first no-data entry a field type the reader does not know.
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const v = new DataView(bytes.buffer);
    const ifd = v.getUint32(4, true);
    for (let i = 0, n = v.getUint16(ifd, true); i < n; i++) {
      const at = ifd + 2 + i * 12;
      if (v.getUint16(at, true) === 42113) {
        v.setUint16(at + 2, 99, true);
        break;
      }
    }
    const patched = new Blob([bytes]);
    const img = await decodeGeoTiff(patched, await readGeoTiffInfo(patched));
    expect(img.rgba[3]).toBe(255);
  });

  it('says whether the image is stored in tiles, and refuses a source that ends early', async () => {
    const px = Uint8Array.from({ length: 32 * 32 }, (_, i) => i % 200);
    const image = { width: 32, height: 32, pixels: px, spp: 1, photometric: 1 };
    const tiled = await tiff([{ ...image, tile: 16 }]);
    expect((await readGeoTiffInfo(tiled)).tiled).toBe(true);
    const strips = await tiff([image]);
    expect((await readGeoTiffInfo(strips)).tiled).toBe(false);
    const slice = tiled.slice.bind(tiled);
    const info = await readGeoTiffInfo(tiled);
    tiled.slice = (a = 0, b = 0) => slice(a, b - a === 256 ? b - 1 : b);
    await expect(decodeGeoTiff(tiled, info)).rejects.toThrow('ended before all the data');
  });

  it('uses an alpha sample', async () => {
    const p = new Uint8Array(W * H * 4).map((_, i) => (i % 4 === 3 ? (i >> 2) & 255 : 100));
    const blob = await tiff([{ width: W, height: H, pixels: p, spp: 4, photometric: 2, extraSamples: [2], compression: 8 }]);
    const info = await readGeoTiffInfo(blob);
    expect(info.hasAlpha).toBe(true);
    const img = await decodeGeoTiff(blob, info);
    expect(img.rgba[4 * 5 + 3]).toBe(5);
  });

  it('applies an internal 1-bit mask', async () => {
    const mask = new Uint8Array(W * H).map((_, i) => (i % 3 === 0 ? 0 : 1));
    const blob = await tiff([
      { width: W, height: H, pixels: src, spp: 3, photometric: 2, fields: geo(), tile: 16 },
      { width: W, height: H, pixels: mask, spp: 1, photometric: 4, bits: 1, subfile: 4, compression: 8, tile: 16 },
    ]);
    const info = await readGeoTiffInfo(blob);
    expect(info.hasMask).toBe(true);
    const img = await decodeGeoTiff(blob, info);
    for (let i = 0; i < W * H; i++) expect(img.rgba[i * 4 + 3]).toBe(i % 3 === 0 ? 0 : 255);
  });

  it('reads grey, inverted grey and palette images', async () => {
    const g = new Uint8Array(W * H).map((_, i) => i & 255);
    const grey = await tiff([{ width: W, height: H, pixels: g, spp: 1, photometric: 1 }]);
    const gi = await decodeGeoTiff(grey, await readGeoTiffInfo(grey));
    expect([gi.rgba[40], gi.rgba[41], gi.rgba[42]]).toEqual([10, 10, 10]);
    const inv = await tiff([{ width: W, height: H, pixels: g, spp: 1, photometric: 0 }]);
    const ii = await decodeGeoTiff(inv, await readGeoTiffInfo(inv));
    expect(ii.rgba[40]).toBe(245);
    const map = [...Array(256).keys()].map((i) => i * 256).concat([...Array(256).keys()].map(() => 0), [...Array(256).keys()].map(() => 65535));
    const pal = await tiff([{ width: W, height: H, pixels: g, spp: 1, photometric: 3, fields: [{ tag: 320, type: 3, values: map }] }]);
    const pi = await decodeGeoTiff(pal, await readGeoTiffInfo(pal));
    expect([pi.rgba[40], pi.rgba[41], pi.rgba[42]]).toEqual([10, 0, 255]);
  });

  it('decodes the largest overview within the pixel budget, with its own transform', async () => {
    const small = rgb(19, 12);
    const blob = await tiff([
      { width: W, height: H, pixels: src, spp: 3, photometric: 2, fields: geo() },
      { width: 19, height: 12, pixels: small, spp: 3, photometric: 2, subfile: 1 },
    ]);
    const info = await readGeoTiffInfo(blob);
    expect(info.images.map((i) => [i.width, i.height])).toEqual([
      [W, H],
      [19, 12],
    ]);
    const img = await decodeGeoTiff(blob, info, { maxPixels: 300 });
    expect([img.width, img.height]).toEqual([19, 12]);
    expectRgb(img.rgba, small, 19 * 12);
    expect(img.transform!.a).toBeCloseTo((0.5 * W) / 19, 12);
    await expect(decodeGeoTiff(blob, info, { maxPixels: 100 })).rejects.toThrow(/overview/);
  });

  // Stand-in tile codec: after the headers a block is [bw, bh, spp] then its chunky samples.
  const pack = (bw: number, bh: number, spp: number) => (raw: Uint8Array) => Uint8Array.of(bw, bh, spp, ...raw);
  const jpeg = (bw: number, bh: number, spp: number) => (raw: Uint8Array) => jpegOfSize(bw, bh, pack(bw, bh, spp)(raw));
  const webp = (bw: number, bh: number, spp: number) => (raw: Uint8Array) => webpOfSize('VP8L', bw, bh, pack(bw, bh, spp)(raw));
  const fakeDecoder = (seen: Array<{ mime: string; bytes: Uint8Array }>): TileImageDecoder => async (bytes, mime) => {
    seen.push({ mime, bytes });
    // After the empty scan header of a JPEG, or the five header bytes of a lossless WebP.
    const scan = bytes.findIndex((x, i) => x === 0xff && bytes[i + 1] === 0xda);
    const body = mime === 'image/jpeg' ? bytes.subarray(scan + 4, bytes.length - 2) : bytes.subarray(25);
    const [bw, bh, spp] = [body[0]!, body[1]!, body[2]!];
    const data = new Uint8ClampedArray(bw * bh * 4);
    for (let i = 0; i < bw * bh; i++) {
      for (let k = 0; k < 3; k++) data[i * 4 + k] = body[3 + i * spp + (spp === 1 ? 0 : k)]!;
      data[i * 4 + 3] = spp === 4 ? body[3 + i * spp + 3]! : 255;
    }
    return { width: bw, height: bh, data };
  };

  it('decodes JPEG YCbCr tiles with shared tables through the tile decoder', async () => {
    const px = rgb(6, 5);
    const blob = await tiff([{
      width: 6, height: 5, pixels: px, spp: 3, photometric: 6, compression: 7, tile: 4,
      encode: jpeg(4, 4, 3),
      fields: [...geo(), { tag: 347, type: 1, values: [0xff, 0xd8, 0xab, 0xff, 0xd9] }],
    }]);
    const info = await readGeoTiffInfo(blob);
    const seen: Array<{ mime: string; bytes: Uint8Array }> = [];
    const out = await decodeGeoTiff(blob, info, { tileDecoder: fakeDecoder(seen) });
    expect(seen).toHaveLength(4);
    expect(seen.every((s) => s.mime === 'image/jpeg' && s.bytes[0] === 0xff && s.bytes[1] === 0xd8 && s.bytes[2] === 0xab)).toBe(true);
    expectRgb(out.rgba, px, 30);
  });

  it('decodes grey JPEG strips and RGBA WebP tiles', async () => {
    const grey = Uint8Array.from({ length: 12 }, (_, i) => i * 20);
    const g = await tiff([{ width: 4, height: 3, pixels: grey, spp: 1, photometric: 1, compression: 7, rowsPerStrip: 3, encode: jpeg(4, 3, 1), fields: geo() }]);
    const go = await decodeGeoTiff(g, await readGeoTiffInfo(g), { tileDecoder: fakeDecoder([]) });
    for (let i = 0; i < 12; i++) expect([go.rgba[i * 4], go.rgba[i * 4 + 3]]).toEqual([grey[i], 255]);
    const rgba = Uint8Array.from({ length: 4 * 4 * 4 }, (_, i) => (i * 7) & 0xff);
    const w = await tiff([{ width: 4, height: 4, pixels: rgba, spp: 4, photometric: 2, extraSamples: [2], compression: 50001, tile: 4, encode: webp(4, 4, 4), fields: geo() }]);
    const wo = await decodeGeoTiff(w, await readGeoTiffInfo(w), { tileDecoder: fakeDecoder([]) });
    expect(Array.from(wo.rgba)).toEqual(Array.from(rgba));
  });

  it('refuses JPEG in RGB or planar layout and WebP in grey', async () => {
    const rgbJpeg = await tiff([{ width: 4, height: 4, pixels: rgb(4, 4), spp: 3, photometric: 2, compression: 7, encode: (r) => r }]);
    await expect(readGeoTiffInfo(rgbJpeg)).rejects.toThrow(/grey or YCbCr/);
    const planarJpeg = await tiff([{ width: 4, height: 4, pixels: rgb(4, 4), spp: 3, photometric: 6, compression: 7, planar: true, encode: (r) => r }]);
    await expect(readGeoTiffInfo(planarJpeg)).rejects.toThrow(/separate planes/);
    const greyWebp = await tiff([{ width: 4, height: 4, pixels: new Uint8Array(16), spp: 1, photometric: 1, compression: 50001, encode: (r) => r }]);
    await expect(readGeoTiffInfo(greyWebp)).rejects.toThrow(/RGB or RGBA/);
  });

  const u16 = (vals: number[], le = true) => { const b = new Uint8Array(vals.length * 2); const v = new DataView(b.buffer); vals.forEach((x, i) => v.setUint16(i * 2, x, le)); return b; };
  const f32 = (vals: number[], le = true) => { const b = new Uint8Array(vals.length * 4); const v = new DataView(b.buffer); vals.forEach((x, i) => v.setFloat32(i * 4, x, le)); return b; };

  it('stretches 16-bit grey from the 0.5th to the 99.5th percentile, with predictor 2 in either byte order', async () => {
    const vals = Array.from({ length: 200 * 10 }, (_, i) => 1000 + (i % 200) * 10); // 1000..2990 per row
    for (const le of [true, false]) {
      const blob = await tiff([{ width: 200, height: 10, pixels: u16(vals, le), spp: 1, photometric: 1, bits: 16, sampleBytes: 2, compression: 8, predictor: 2, le, fields: geo() }], { le });
      const out = await decodeGeoTiff(blob, await readGeoTiffInfo(blob));
      expect(out.stretch!.low).toBeGreaterThanOrEqual(1000);
      expect(out.stretch!.low).toBeLessThanOrEqual(1015);
      expect(out.stretch!.high).toBeGreaterThanOrEqual(2970);
      expect(out.stretch!.high).toBeLessThanOrEqual(2990);
      expect(out.rgba[0]).toBe(0);
      expect(out.rgba[199 * 4]).toBe(255);
      expect(out.rgba[100 * 4]).toBeGreaterThan(120);
      expect(out.rgba[100 * 4]).toBeLessThan(135);
    }
  });

  it('reads 32-bit float with the floating-point predictor, hiding NaN and NoData', async () => {
    const vals = Array.from({ length: 64 * 4 }, (_, i) => (i % 64) * 0.5 - 10);
    vals[3] = Number.NaN;
    vals[5] = -9999;
    for (const le of [true, false]) {
      const blob = await tiff([{ width: 64, height: 4, pixels: f32(vals, le), spp: 1, photometric: 1, bits: 32, sampleBytes: 4, compression: 8, predictor: 3, le, fields: [...geo(), { tag: 339, type: 3, values: [3] }, { tag: 42113, type: 2, text: '-9999' }] }], { le });
      const out = await decodeGeoTiff(blob, await readGeoTiffInfo(blob));
      expect(out.rgba[3 * 4 + 3]).toBe(0);
      expect(out.rgba[5 * 4 + 3]).toBe(0);
      expect(out.rgba[0 * 4 + 3]).toBe(255);
      expect(out.stretch!.low).toBeGreaterThanOrEqual(-10);
      expect(out.stretch!.high).toBeLessThanOrEqual(21.5);
      expect(out.rgba[63 * 4]).toBe(255);
    }
  });

  it.each(['-3.40282346639e+38', '-3.4e+38', '-3.4028234663852886e+38', '-9999.9', '1e+20', '0.1'])('hides Float32 NoData written as the decimal %s', async (text) => {
    const vals = Array.from({ length: 64 * 4 }, (_, i) => (i % 64) * 0.5 - 10);
    vals[5] = text.startsWith('-3.4') ? -3.4028234663852886e38 : Number(text);
    const blob = await tiff([{ width: 64, height: 4, pixels: f32(vals, true), spp: 1, photometric: 1, bits: 32, sampleBytes: 4, fields: [...geo(), { tag: 339, type: 3, values: [3] }, { tag: 42113, type: 2, text }] }]);
    const out = await decodeGeoTiff(blob, await readGeoTiffInfo(blob));
    expect(out.rgba[5 * 4 + 3]).toBe(0);
    expect(out.rgba[4 * 4 + 3]).toBe(255);
    expect(out.stretch!.low).toBeGreaterThanOrEqual(-10);
    expect(out.stretch!.high).toBeLessThanOrEqual(21.5);
  });

  it('draws a grey image with unspecified second and third samples as RGB, and keeps a declared alpha', async () => {
    const px = rgb(4, 4);
    const blob = await tiff([{ width: 4, height: 4, pixels: px, spp: 3, photometric: 1, extraSamples: [0, 0], fields: geo() }]);
    const out = await decodeGeoTiff(blob, await readGeoTiffInfo(blob));
    expectRgb(out.rgba, px, 16);
    const withAlpha = new Uint8Array(4 * 4 * 2).map((_, i) => (i % 2 ? 7 : i * 3));
    const ga = await tiff([{ width: 4, height: 4, pixels: withAlpha, spp: 2, photometric: 1, extraSamples: [2], fields: geo() }]);
    const go = await decodeGeoTiff(ga, await readGeoTiffInfo(ga));
    expect([go.rgba[0], go.rgba[1], go.rgba[3]]).toEqual([0, 0, 7]);
  });

  it('keeps colour balance in 16-bit RGB by sharing one stretch across the bands', async () => {
    const px: number[] = [];
    for (let i = 0; i < 400; i++) px.push(2000 + i, 1000 + i, 3000 + i);
    const blob = await tiff([{ width: 20, height: 20, pixels: u16(px), spp: 3, photometric: 2, bits: 16, sampleBytes: 2, fields: geo() }]);
    const out = await decodeGeoTiff(blob, await readGeoTiffInfo(blob));
    const p = 200 * 4;
    expect(out.rgba[p + 2]! > out.rgba[p]!).toBe(true);
    expect(out.rgba[p]! > out.rgba[p + 1]!).toBe(true);
  });

  it('refuses what it does not read, naming why', async () => {
    const jpeg = await tiff([{ width: 4, height: 4, pixels: new Uint8Array(48), spp: 3, photometric: 2 }]);
    const bytes = new Uint8Array(await jpeg.arrayBuffer());
    // Rewrite the compression value (tag 259) to JPEG (7).
    const v = new DataView(bytes.buffer);
    const ifd = v.getUint32(4, true);
    const n = v.getUint16(ifd, true);
    for (let i = 0; i < n; i++) if (v.getUint16(ifd + 2 + i * 12, true) === 259) v.setUint16(ifd + 2 + i * 12 + 8, 34887, true);
    await expect(readGeoTiffInfo(new Blob([bytes]))).rejects.toThrow(/LERC compression/);
    const uint32 = await tiff([{ width: 4, height: 4, pixels: new Uint8Array(64), spp: 1, photometric: 1, bits: 32, sampleBytes: 4 }]);
    await expect(readGeoTiffInfo(uint32)).rejects.toThrow(/8-bit and 16-bit integer and 32-bit floating-point/);
    await expect(readGeoTiffInfo(new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])]))).rejects.toThrow(GeoTiffError);
  });

  it('refuses oversized tiles and sample counts before reading any block', async () => {
    const setTag = async (img: Blob, tag: number, value: number): Promise<Blob> => {
      const bytes = new Uint8Array(await img.arrayBuffer());
      const v = new DataView(bytes.buffer);
      const ifd = v.getUint32(4, true);
      const n = v.getUint16(ifd, true);
      for (let i = 0; i < n; i++) {
        const at = ifd + 2 + i * 12;
        if (v.getUint16(at, true) !== tag) continue;
        if (v.getUint16(at + 2, true) === 3) v.setUint16(at + 8, value, true);
        else v.setUint32(at + 8, value, true);
      }
      return new Blob([bytes]);
    };
    const tiled = await tiff([{ width: 16, height: 16, pixels: new Uint8Array(16 * 16 * 3), spp: 3, photometric: 2, tile: 16 }]);
    await expect(readGeoTiffInfo(await setTag(tiled, 322, 65535))).rejects.toThrow(/tiles larger than 4096/);
    const grey = await tiff([{ width: 4, height: 4, pixels: new Uint8Array(16), spp: 1, photometric: 1 }]);
    await expect(readGeoTiffInfo(await setTag(grey, 277, 9))).rejects.toThrow(/9 samples per pixel/);
  });

  it('refuses a strip that holds less data than its rows need, for each compression', async () => {
    const px = rgb(2, 2);
    const short = async (spec: Partial<ImageSpec>) => tiff([{ width: 2, height: 2, pixels: px, spp: 3, photometric: 2, ...spec }]);
    // Uncompressed: the strip byte count says 6 of the 12 bytes.
    const none = new Uint8Array(await (await short({})).arrayBuffer());
    patchEntries(none, 0, (t) => t === 279, { value: 6 });
    await expect(decodeGeoTiff(new Blob([none]), await readGeoTiffInfo(new Blob([none])))).rejects.toThrow(/less data than the image needs/);
    // LZW and Deflate streams that end after half the strip.
    const lzw = await short({ compression: 5, encode: (raw) => lzwEncode(raw.subarray(0, 6)) });
    await expect(decodeGeoTiff(lzw, await readGeoTiffInfo(lzw))).rejects.toThrow(/less data than the image needs/);
    const halfZ = await zlib(px.subarray(0, 6));
    const zip = await short({ compression: 8, encode: () => halfZ });
    await expect(decodeGeoTiff(zip, await readGeoTiffInfo(zip))).rejects.toThrow(/less data than the image needs/);
    // A JPEG strip that decodes to fewer rows than the strip has.
    const grey = Uint8Array.from({ length: 12 }, (_, i) => i * 20);
    const jpg = await tiff([{ width: 4, height: 3, pixels: grey, spp: 1, photometric: 1, compression: 7, rowsPerStrip: 3, encode: (raw) => jpeg(4, 2, 1)(raw.subarray(0, 8)) }]);
    await expect(decodeGeoTiff(jpg, await readGeoTiffInfo(jpg), { tileDecoder: fakeDecoder([]) })).rejects.toThrow(/smaller than the block/);
  });

  it('still reads a short last strip, a last strip stored at full height, and an empty block as zeros', async () => {
    const blob = await tiff([{ width: W, height: H, pixels: src, spp: 3, photometric: 2, rowsPerStrip: 10, compression: 5 }]);
    expectRgb((await decodeGeoTiff(blob, await readGeoTiffInfo(blob))).rgba, src, W * H);
    // The last strip (3 rows) stored with 10 rows of data.
    const padded = await tiff([{ width: W, height: H, pixels: src, spp: 3, photometric: 2, rowsPerStrip: 10, encode: (raw) => { const b = new Uint8Array(W * 3 * 10); b.set(raw); return b; } }]);
    expectRgb((await decodeGeoTiff(padded, await readGeoTiffInfo(padded))).rgba, src, W * H);
    // A block with byte count 0 is empty and reads as zeros.
    const sparse = new Uint8Array(await (await tiff([{ width: 2, height: 2, pixels: rgb(2, 2).fill(9), spp: 3, photometric: 2 }])).arrayBuffer());
    patchEntries(sparse, 0, (t) => t === 279, { value: 0 });
    const out = await decodeGeoTiff(new Blob([sparse]), await readGeoTiffInfo(new Blob([sparse])));
    expect(Array.from(out.rgba.subarray(0, 4))).toEqual([0, 0, 0, 255]);
  });

  it('does not load the values of fields it does not use, nor repeated fields', async () => {
    const unknown = Array.from({ length: 4000 }, (_, i): Field => ({ tag: 50000 + i, type: 1, values: [0] }));
    const real = new Uint8Array(await (await tiff([{ width: 4, height: 4, pixels: new Uint8Array(16), spp: 1, photometric: 1, fields: unknown }])).arrayBuffer());
    patchEntries(real, 0, (t) => t >= 50000, { count: 1 << 20, value: real.length });
    const v = virtualBlob(real, real.length + (1 << 20));
    const info = await readGeoTiffInfo(v.blob);
    expect(info.width).toBe(4);
    expect(v.requested()).toBeLessThan(1 << 20);
    const repeated = Array.from({ length: 4000 }, (): Field => ({ tag: 34737, type: 1, values: [0] }));
    const real2 = new Uint8Array(await (await tiff([{ width: 4, height: 4, pixels: new Uint8Array(16), spp: 1, photometric: 1, fields: repeated }])).arrayBuffer());
    patchEntries(real2, 0, (t) => t === 34737, { count: 1 << 20, value: real2.length });
    const v2 = virtualBlob(real2, real2.length + (1 << 20));
    await readGeoTiffInfo(v2.blob);
    expect(v2.requested()).toBeLessThan(2 << 20);
  });

  it('refuses directories whose fields together exceed the metadata limit', async () => {
    const img = (subfile?: number): ImageSpec => ({ width: 4, height: 4, pixels: new Uint8Array(16), spp: 1, photometric: 1, ...(subfile ? { subfile } : {}), fields: [{ tag: 34737, type: 1, values: [0] }] });
    const real = new Uint8Array(await (await tiff([img(), ...Array.from({ length: 8 }, () => img(1))])).arrayBuffer());
    for (let k = 0; k < 9; k++) patchEntries(real, k, (t) => t === 34737, { count: 32 << 20, value: real.length });
    const v = virtualBlob(real, real.length + (32 << 20));
    await expect(readGeoTiffInfo(v.blob)).rejects.toThrow(/metadata is too large/);
  });

  it('applies an internal 1-bit mask stored with PackBits', async () => {
    const mask = new Uint8Array(W * H).map((_, i) => (i % 5 === 0 ? 0 : 1));
    const blob = await tiff([
      { width: W, height: H, pixels: src, spp: 3, photometric: 2, fields: geo(), rowsPerStrip: 4 },
      { width: W, height: H, pixels: mask, spp: 1, photometric: 4, bits: 1, subfile: 4, compression: 32773, rowsPerStrip: 4 },
    ]);
    const img = await decodeGeoTiff(blob, await readGeoTiffInfo(blob));
    for (let i = 0; i < W * H; i++) expect(img.rgba[i * 4 + 3]).toBe(i % 5 === 0 ? 0 : 255);
  });

  it('decodes PackBits literals, repeats and the no-op byte, and stops at the expected length', () => {
    expect(packBitsDecode(Uint8Array.from([2, 1, 2, 3, 0xfe, 9, 0x80, 0, 4]), 7)).toEqual(Uint8Array.from([1, 2, 3, 9, 9, 9, 4]));
    expect(packBitsDecode(Uint8Array.from([0xfd, 7]), 2)).toEqual(Uint8Array.from([7, 7]));
    const data = Uint8Array.from({ length: 1000 }, (_, i) => (i < 400 ? 5 : i % 7));
    expect(packBitsDecode(packBitsEncode(data), data.length)).toEqual(data);
  });

  it('refuses a PackBits block that ends early', async () => {
    const short = await tiff([{ width: W, height: H, pixels: src, spp: 3, photometric: 2, fields: geo(), rowsPerStrip: H, compression: 32773, encode: (raw) => packBitsEncode(raw.subarray(0, 6)) }]);
    await expect(decodeGeoTiff(short, await readGeoTiffInfo(short))).rejects.toThrow(/less data than the image needs/);
  });

  it('checks an internal mask before decoding it: tile size, block table, compression and sample size', async () => {
    const mask = new Uint8Array(W * H).fill(1);
    const build = async (spec: Partial<ImageSpec> = {}) => new Uint8Array(await (await tiff([
      { width: W, height: H, pixels: src, spp: 3, photometric: 2, tile: 16 },
      { width: W, height: H, pixels: mask, spp: 1, photometric: 4, bits: 1, subfile: 4, compression: 8, tile: 16, ...spec },
    ])).arrayBuffer());
    const decode = async (bytes: Uint8Array<ArrayBuffer>) => decodeGeoTiff(new Blob([bytes]), await readGeoTiffInfo(new Blob([bytes])));
    const big = await build();
    patchEntries(big, 1, (t) => t === 322 || t === 323, { value: 8192 });
    await expect(decode(big)).rejects.toThrow(/tiles larger than 4096/);
    const shortTable = await build();
    patchEntries(shortTable, 1, (t) => t === 324 || t === 325, { count: 1, value: 0 });
    await expect(decode(shortTable)).rejects.toThrow(/mask block table is shorter/);
    const lerc = await build();
    patchEntries(lerc, 1, (t) => t === 259, { value: 34887 });
    await expect(decode(lerc)).rejects.toThrow(/mask uses LERC compression/);
    const eight = await build();
    patchEntries(eight, 1, (t) => t === 258, { value: 8 });
    await expect(decode(eight)).rejects.toThrow(/1-bit/);
  });

  it('refuses an image or a mask whose bytes hold their bits in reverse order, and reads one that states the usual order', async () => {
    const rows = [[103, 104], [101, 102]];
    const open = (order: number, on: 'image' | 'mask') => {
      const bytes = elevationTiff({
        rows, type: 'uint8', mask: [[1, 1], [1, 0]],
        ...(on === 'image' ? { fields: [[266, 3, Uint8Array.of(order, 0), 1]] } : {}),
      });
      // The mask directory has no such field, so its compression entry, which states the default, is turned into one.
      if (on === 'mask') {
        patchEntries(bytes, 1, (t) => t === 259, { value: order });
        const v = new DataView(bytes.buffer);
        const first = v.getUint32(4, true);
        const second = v.getUint32(first + 2 + v.getUint16(first, true) * 12, true);
        for (let at = second + 2; at < second + 2 + v.getUint16(second, true) * 12; at += 12) if (v.getUint16(at, true) === 259) v.setUint16(at, 266, true);
      }
      const blob = new Blob([bytes]);
      return readGeoTiffInfo(blob).then((info) => decodeGeoTiff(blob, info));
    };
    await expect(open(2, 'image')).rejects.toThrow('The image stores the bits of each byte in reverse order (FillOrder 2), which OLV does not read.');
    await expect(open(2, 'mask')).rejects.toThrow('The image mask stores the bits of each byte in reverse order (FillOrder 2), which OLV does not read.');
    await expect(open(1, 'image')).resolves.toBeDefined();
    await expect(open(1, 'mask')).resolves.toBeDefined();
  });

  describe('hidden pixels', () => {
    const N = 200;
    const shown = Uint8Array.from({ length: N }, (_, i) => (i % 2 ? 0 : 1));
    const values = (fill: number) => Array.from({ length: N }, (_, i) => (shown[i] ? 100 + i / 2 : fill));
    const base = { width: 20, height: 10, photometric: 1, spp: 1 };
    const mask: ImageSpec = { ...base, photometric: 4, pixels: shown, bits: 1, subfile: 4 };
    const float: Field = { tag: 339, type: 3, values: [3, 3] };
    const decode = async (images: ImageSpec[], opts?: DecodeOptions) => {
      const blob = await tiff(images);
      return decodeGeoTiff(blob, await readGeoTiffInfo(blob), opts);
    };
    const alphas = (out: { rgba: Uint8ClampedArray }) => Array.from({ length: out.rgba.length / 4 }, (_, i) => out.rgba[i * 4 + 3]!);

    it.each([0, 65535])('leaves 16-bit samples of value %i hidden by a mask or by alpha out of the stretch', async (fill) => {
      const wide = { ...base, bits: 16, sampleBytes: 2 };
      const noData = await decode([{ ...wide, pixels: u16(values(fill)), fields: [...geo(), { tag: 42113, type: 2, text: String(fill) }] }]);
      expect(noData.stretch!.low).toBe(100);
      const masked = await decode([{ ...wide, pixels: u16(values(fill)), fields: geo() }, mask]);
      const alpha = await decode([{ ...wide, spp: 2, extraSamples: [2], pixels: u16(values(fill).flatMap((v, i) => [v, shown[i] ? 65535 : 0])), fields: geo() }]);
      for (const out of [masked, alpha]) {
        expect(out.stretch).toEqual(noData.stretch);
        expect(out.rgba).toEqual(noData.rgba);
      }
    });

    it.each([['0 to 255', 255], ['0 to 1', 1]])('hides zero and non-finite Float32 alpha on a scale of %s, and draws other values opaque', async (_scale, opaque) => {
      const a = (i: number) => (shown[i] ? (i === 0 ? opaque / 2 : opaque) : i === 1 ? Number.NaN : i === 3 ? Infinity : 0);
      const out = await decode([{ ...base, spp: 2, extraSamples: [2], bits: 32, sampleBytes: 4, pixels: f32(values(0).flatMap((v, i) => [v, a(i)])), fields: [...geo(), float] }]);
      expect(alphas(out)).toEqual(Array.from(shown, (v) => v * 255));
      expect(out.stretch!.low).toBe(100);
    });

    it('hides zero alpha in signed 16-bit images', async () => {
      const out = await decode([{ ...base, spp: 2, extraSamples: [2], bits: 16, sampleBytes: 2, pixels: u16(values(0).flatMap((v, i) => [v, shown[i] ? 32767 : 0])), fields: [...geo(), { tag: 339, type: 3, values: [2, 2] }] }]);
      expect(alphas(out)).toEqual(Array.from(shown, (v) => v * 255));
      expect(out.stretch!.low).toBe(100);
    });

    // The mask overview GDAL 3.13.3 writes for this 21 x 13 mask with AVERAGE.
    const GDAL_OVERVIEW = ['11111111111', '01111011110', '11111111111', '11111111111', '01111011110', '11111111111', '01111011110'];
    const full: ImageSpec = { ...base, width: 21, height: 13, pixels: new Uint8Array(273).fill(90), fields: geo() };
    const overview: ImageSpec = { ...base, width: 11, height: 7, pixels: new Uint8Array(77).fill(90), subfile: 1 };
    const fullMask: ImageSpec = { ...mask, width: 21, height: 13, pixels: Uint8Array.from({ length: 273 }, (_, i) => (((i % 21) ** 2 + 3 * Math.floor(i / 21) ** 2) % 5 === 1 ? 1 : 0)) };
    const small = { maxPixels: 100 };

    it.each<[string, Partial<ImageSpec>]>([['one strip', {}], ['strips of 3 rows', { rowsPerStrip: 3, compression: 8 }], ['tiles', { tile: 16, compression: 5 }]])(
      'reduces a full-resolution mask in %s onto an overview without one, as GDAL does',
      async (_name, layout) => {
        const out = await decode([full, overview, { ...fullMask, ...layout }], small);
        expect([out.width, out.height, out.maskNotApplied]).toEqual([11, 7, undefined]);
        expect(alphas(out)).toEqual([...GDAL_OVERVIEW.join('')].map((c) => (c === '1' ? 255 : 0)));
      },
    );

    it('uses the overview mask of the same size when there is one', async () => {
      const own: ImageSpec = { ...mask, width: 11, height: 7, pixels: Uint8Array.from({ length: 77 }, (_, i) => i % 2), subfile: 5 };
      expect(alphas(await decode([full, overview, fullMask, own], small))).toEqual(Array.from({ length: 77 }, (_, i) => (i % 2) * 255));
    });

    it('reduces the mask of the image when a mask of another size comes first in the file', async () => {
      const other: ImageSpec = { ...mask, width: 5, height: 4, pixels: new Uint8Array(20).fill(1) };
      const out = await decode([full, overview, other, fullMask], small);
      expect(out.maskNotApplied).toBeUndefined();
      expect(alphas(out)).toEqual([...GDAL_OVERVIEW.join('')].map((c) => (c === '1' ? 255 : 0)));
    });

    it('opens an image whose mask cannot be reduced or has another size, and gives the reason', async () => {
      const opened = async (images: ImageSpec[], opts?: DecodeOptions, patch?: (b: Uint8Array) => void) => {
        const bytes = new Uint8Array(await (await tiff(images)).arrayBuffer());
        patch?.(bytes);
        const blob = new Blob([bytes]);
        const out = await decodeGeoTiff(blob, await readGeoTiffInfo(blob), opts);
        expect(alphas(out).every((a) => a === 255)).toBe(true);
        return out.maskNotApplied;
      };
      const files = [full, overview, fullMask];
      expect(await opened(files, small, (b) => patchEntries(b, 2, (t) => t === 259, { value: 34887 }))).toMatch(/mask uses LERC compression/);
      expect(await opened(files, small, (b) => patchEntries(b, 2, (t) => t === 279, { value: 5 }))).toMatch(/less data than the image needs/);
      expect(await opened(files, small, (b) => patchEntries(b, 2, (t) => t === 279, { value: 65 * 1024 * 1024 }))).toMatch(/strip or tile over 64 MiB/);
      expect(await opened([full, { ...fullMask, width: 20, height: 13 }])).toMatch(/not the size of the image/);
    });

    it('stops when aborted while a mask is reduced', async () => {
      const stop = new AbortController();
      const blob = await tiff([full, overview, { ...fullMask, rowsPerStrip: 1 }]);
      const info = await readGeoTiffInfo(blob);
      let checks = 0;
      const signal = new Proxy(stop.signal, {
        get: (t, k) => {
          // The first check is the overview's one strip; the rest are mask strips.
          if (k === 'throwIfAborted' && ++checks === 3) stop.abort();
          const v = Reflect.get(t, k, t) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
      await expect(decodeGeoTiff(blob, info, { ...small, signal })).rejects.toThrow(/abort/i);
    });
  });

  it('refuses a directory chain that loops', async () => {
    const blob = await tiff([{ width: 4, height: 4, pixels: new Uint8Array(48), spp: 3, photometric: 2 }]);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const v = new DataView(bytes.buffer);
    const ifd = v.getUint32(4, true);
    const n = v.getUint16(ifd, true);
    v.setUint32(ifd + 2 + n * 12, ifd, true);
    await expect(readGeoTiffInfo(new Blob([bytes]))).rejects.toThrow(/loops/);
  });
});

describe('a long run of NULs in the NoData or the metadata field', () => {
  const NUL_RUN = Number(process.env.TIFF_NUL_RUN ?? 1 << 20);
  // An anchored regex takes time in the square of the run: minutes here. The linear trim takes a few ms.
  const LIMIT_MS = 5000;
  const ROWS = [[3, 4], [1, 2]];
  const timed = async <T>(run: () => Promise<T>): Promise<T> => {
    const t0 = performance.now();
    const out = await run();
    expect(performance.now() - t0).toBeLessThan(LIMIT_MS);
    return out;
  };

  it('is read quickly when another character follows it', async () => {
    const blob = new Blob([elevationTiff({ rows: ROWS, noData: `${'\0'.repeat(NUL_RUN)}9` })]);
    expect((await timed(() => readGeoTiffInfo(blob))).noData).toBeNull();
  }, 120_000);

  it('is read quickly in a reference grid, which is refused', async () => {
    const field = new TextEncoder().encode(`${'\0'.repeat(NUL_RUN)}9`);
    const probe = (spec: Partial<Parameters<typeof elevationTiff>[0]>) => probeReferenceGrid([fileOf('dem.tif', elevationTiff({ rows: ROWS, ...spec }))]);
    await timed(() => expect(probe({ noData: `${'\0'.repeat(NUL_RUN)}9` })).rejects.toThrow('is not a number'));
    await timed(() => expect(probe({ fields: [[42112, 2, field, field.length]] })).rejects.toThrow('The metadata of the file could not be read'));
  }, 120_000);

  it('at the end of the field is no part of the value', async () => {
    const info = await timed(() => readGeoTiffInfo(new Blob([elevationTiff({ rows: ROWS, noData: ` -9999 ${'\0'.repeat(NUL_RUN)}` })])));
    expect(info.noData).toBe(-9999);
  });
});
