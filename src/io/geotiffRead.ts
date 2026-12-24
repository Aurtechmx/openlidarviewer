/**
 * geotiffRead.ts: read a local GeoTIFF image for display as a map layer.
 *
 * Reads classic TIFF and BigTIFF, in either byte order, with strips or tiles,
 * chunky or planar layout. Supports 8-bit unsigned samples (grey, RGB, palette,
 * with or without alpha), no compression, LZW, Deflate and PackBits, and the horizontal
 * predictor. JPEG (grey or YCbCr) and WebP tiles are decoded by the browser's
 * image decoder. Other layouts are refused with a reason.
 *
 * Georeferencing comes from ModelTransformation, or ModelTiepoint with
 * ModelPixelScale, and the CRS from the GeoKeys. Transparency comes from an
 * alpha sample, the GDAL_NODATA tag, or an internal mask. Reduced-resolution
 * images (overviews) are listed so a caller can decode one within a pixel
 * budget.
 *
 * No DOM. Reads from a Blob in ranges. The directory, block, mask and display
 * steps are exported for `rasterWindow.ts`, which reads windows of an image over
 * any range source; both paths run the same code.
 */
import { crsFromGeoTiff, type CrsInfo } from './crs';

export class GeoTiffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeoTiffError';
  }
}

/** Pixel (column, row) to map (x, y): x = a·col + b·row + c, y = d·col + e·row + f, at pixel corners. */
export interface Affine {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

export interface GeoTiffImageInfo {
  readonly width: number;
  readonly height: number;
  /** IFD index in the file. */
  readonly ifd: number;
}

export interface GeoTiffInfo {
  readonly bigTiff: boolean;
  readonly width: number;
  readonly height: number;
  readonly samplesPerPixel: number;
  readonly photometric: number;
  readonly compression: number;
  readonly hasAlpha: boolean;
  readonly noData: number | null;
  readonly hasMask: boolean;
  /** Pixel corner to map, for the full-resolution image. */
  readonly transform: Affine | null;
  /** True when the transform rotates or shears the image. */
  readonly rotated: boolean;
  readonly crs: CrsInfo | null;
  /** True when the full-resolution image is stored in tiles, false when it is in strips. */
  readonly tiled: boolean;
  /** Full resolution first, then reduced-resolution images by decreasing size. */
  readonly images: readonly GeoTiffImageInfo[];
}

export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  /** RGBA, 4 bytes per pixel, row-major from the top-left. */
  readonly rgba: Uint8ClampedArray;
  /** Pixel corner to map for this image's pixels. */
  readonly transform: Affine | null;
  /** For 16-bit and floating-point samples: the sample values drawn as black and white. */
  readonly stretch?: { readonly low: number; readonly high: number };
  /** Why the file's internal mask is not applied to this image; absent when it is, or when there is none. */
  readonly maskNotApplied?: string;
}

// ── Byte access ─────────────────────────────────────────────────────────────

/** Where the reader takes its bytes from. `read` returns exactly the bytes asked for, or fewer when the source ends early. */
export interface TiffBytes {
  readonly size: number;
  read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>;
}

const blobBytes = (blob: Blob): TiffBytes => ({
  size: blob.size,
  read: async (offset, length) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
});

export class TiffReader {
  private readonly source: TiffBytes;
  constructor(source: TiffBytes) {
    this.source = source;
  }
  get size(): number {
    return this.source.size;
  }
  async bytes(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > this.size) {
      throw new GeoTiffError('The file refers to data past its end; it is truncated or damaged.');
    }
    const got = await this.source.read(offset, length, signal);
    if (got.length !== length) throw new GeoTiffError('The file ended before all the data asked for was read.');
    return got;
  }
}

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8, 17: 8, 18: 8 };

interface Entry {
  readonly tag: number;
  readonly type: number;
  readonly count: number;
  readonly bytes: Uint8Array;
}

export type Ifd = Map<number, Entry>;

interface Layout {
  readonly le: boolean;
  readonly big: boolean;
}

function readValues(e: Entry, le: boolean): number[] {
  if (e.bytes.byteLength < (TYPE_SIZE[e.type] ?? 0) * e.count) throw new GeoTiffError(`The TIFF field ${e.tag} is not loaded.`);
  const v = new DataView(e.bytes.buffer, e.bytes.byteOffset, e.bytes.byteLength);
  const out: number[] = [];
  for (let i = 0; i < e.count; i++) {
    switch (e.type) {
      case 1:
      case 7:
        out.push(v.getUint8(i));
        break;
      case 6:
        out.push(v.getInt8(i));
        break;
      case 3:
        out.push(v.getUint16(i * 2, le));
        break;
      case 8:
        out.push(v.getInt16(i * 2, le));
        break;
      case 4:
        out.push(v.getUint32(i * 4, le));
        break;
      case 9:
        out.push(v.getInt32(i * 4, le));
        break;
      case 5:
        out.push(v.getUint32(i * 8, le) / v.getUint32(i * 8 + 4, le));
        break;
      case 10:
        out.push(v.getInt32(i * 8, le) / v.getInt32(i * 8 + 4, le));
        break;
      case 11:
        out.push(v.getFloat32(i * 4, le));
        break;
      case 12:
        out.push(v.getFloat64(i * 8, le));
        break;
      case 16:
      case 18:
        out.push(Number(v.getBigUint64(i * 8, le)));
        break;
      case 17:
        out.push(Number(v.getBigInt64(i * 8, le)));
        break;
      default:
        throw new GeoTiffError(`The file uses an unknown TIFF field type ${e.type}.`);
    }
  }
  return out;
}

const MAX_IFDS = 64;
const MAX_ENTRIES = 4096;
const MAX_FIELD_BYTES = 64 * 1024 * 1024;
/** Most bytes of out-of-line field values loaded from all directories together. */
const MAX_METADATA_BYTES = 256 * 1024 * 1024;
/** Largest strip or tile, stored or decompressed, read from a mask that is reduced onto an overview. */
const MAX_MASK_BLOCK_BYTES = 64 * 1024 * 1024;

async function readIfds(r: TiffReader, signal?: AbortSignal): Promise<{ layout: Layout; ifds: Ifd[] }> {
  const head = await r.bytes(0, Math.min(16, r.size), signal);
  if (head.length < 8) throw new GeoTiffError('The file is too short to be a TIFF.');
  const order = String.fromCharCode(head[0]!, head[1]!);
  if (order !== 'II' && order !== 'MM') throw new GeoTiffError('The file is not a TIFF.');
  const le = order === 'II';
  const hv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const version = hv.getUint16(2, le);
  let big: boolean;
  let next: number;
  if (version === 42) {
    big = false;
    next = hv.getUint32(4, le);
  } else if (version === 43) {
    if (head.length < 16 || hv.getUint16(4, le) !== 8) throw new GeoTiffError('The BigTIFF header is not valid.');
    big = true;
    next = Number(hv.getBigUint64(8, le));
  } else {
    throw new GeoTiffError('The file is not a TIFF.');
  }
  const ifds: Ifd[] = [];
  const seen = new Set<number>();
  let loaded = 0;
  while (next !== 0) {
    if (seen.has(next) || ifds.length >= MAX_IFDS) throw new GeoTiffError('The TIFF directory chain loops or is too long.');
    seen.add(next);
    signal?.throwIfAborted();
    const cntBytes = await r.bytes(next, big ? 8 : 2, signal);
    const cv = new DataView(cntBytes.buffer, cntBytes.byteOffset, cntBytes.byteLength);
    const n = big ? Number(cv.getBigUint64(0, le)) : cv.getUint16(0, le);
    if (n > MAX_ENTRIES) throw new GeoTiffError('A TIFF directory has too many entries.');
    const entrySize = big ? 20 : 12;
    const start = next + (big ? 8 : 2);
    const block = await r.bytes(start, n * entrySize + (big ? 8 : 4), signal);
    const bv = new DataView(block.buffer, block.byteOffset, block.byteLength);
    const ifd: Ifd = new Map();
    const seenTags = new Set<number>();
    for (let i = 0; i < n; i++) {
      const p = i * entrySize;
      const tag = bv.getUint16(p, le);
      const type = bv.getUint16(p + 2, le);
      const count = big ? Number(bv.getBigUint64(p + 4, le)) : bv.getUint32(p + 4, le);
      const size = (TYPE_SIZE[type] ?? 0) * count;
      // A repeated tag keeps its first entry; an entry of a type OLV cannot read counts as that entry.
      if (seenTags.has(tag)) continue;
      seenTags.add(tag);
      if (!TYPE_SIZE[type]) continue;
      const inline = big ? 8 : 4;
      let bytes: Uint8Array;
      if (size <= inline) bytes = block.slice(p + (big ? 12 : 8), p + (big ? 12 : 8) + size);
      else if (!USED_TAGS.has(tag)) bytes = NOT_LOADED;
      else {
        if (size > MAX_FIELD_BYTES) throw new GeoTiffError('A TIFF field is too large.');
        loaded += size;
        if (loaded > MAX_METADATA_BYTES) throw new GeoTiffError('The TIFF metadata is too large.');
        const off = big ? Number(bv.getBigUint64(p + 12, le)) : bv.getUint32(p + 8, le);
        bytes = await r.bytes(off, size, signal);
      }
      ifd.set(tag, { tag, type, count, bytes });
    }
    ifds.push(ifd);
    next = big ? Number(bv.getBigUint64(n * entrySize, le)) : bv.getUint32(n * entrySize, le);
  }
  if (ifds.length === 0) throw new GeoTiffError('The TIFF holds no image.');
  return { layout: { le, big }, ifds };
}

const T = {
  NewSubfileType: 254,
  ImageWidth: 256,
  ImageLength: 257,
  BitsPerSample: 258,
  Compression: 259,
  Photometric: 262,
  StripOffsets: 273,
  SamplesPerPixel: 277,
  RowsPerStrip: 278,
  StripByteCounts: 279,
  PlanarConfig: 284,
  Predictor: 317,
  ColorMap: 320,
  TileWidth: 322,
  TileLength: 323,
  TileOffsets: 324,
  TileByteCounts: 325,
  ExtraSamples: 338,
  SampleFormat: 339,
  ModelPixelScale: 33550,
  ModelTiepoint: 33922,
  ModelTransformation: 34264,
  GeoKeyDirectory: 34735,
  GeoDoubleParams: 34736,
  GeoAsciiParams: 34737,
  JPEGTables: 347,
  GdalNoData: 42113,
} as const;

/** Tags whose out-of-line values are loaded; other fields keep their tag, type and count only. */
const USED_TAGS: ReadonlySet<number> = new Set(Object.values(T));
const NOT_LOADED = new Uint8Array(0);

function num(ifd: Ifd, tag: number, le: boolean, fallback?: number): number {
  const e = ifd.get(tag);
  if (!e) {
    if (fallback === undefined) throw new GeoTiffError(`The TIFF lacks a required field (${tag}).`);
    return fallback;
  }
  return readValues(e, le)[0]!;
}

function nums(ifd: Ifd, tag: number, le: boolean): number[] | null {
  const e = ifd.get(tag);
  return e ? readValues(e, le) : null;
}

/** GeoKey arrays re-encoded as little-endian bytes, the layout `crsFromGeoTiff` reads. */
function leBytes(e: Entry, le: boolean, width: 2 | 8): Uint8Array {
  if (le) return e.bytes;
  const vals = readValues(e, le);
  const out = new Uint8Array(vals.length * width);
  const v = new DataView(out.buffer);
  vals.forEach((x, i) => (width === 2 ? v.setUint16(i * 2, x, true) : v.setFloat64(i * 8, x, true)));
  return out;
}

function geoKey(ifd: Ifd, le: boolean, key: number): number | null {
  const keys = nums(ifd, T.GeoKeyDirectory, le);
  if (!keys) return null;
  for (let i = 4; i + 3 < keys.length; i += 4) if (keys[i] === key && keys[i + 1] === 0) return keys[i + 3]!;
  return null;
}

function transformOf(ifd: Ifd, le: boolean): Affine | null {
  const m = nums(ifd, T.ModelTransformation, le);
  let t: Affine | null = null;
  if (m && m.length >= 16) {
    t = { a: m[0]!, b: m[1]!, c: m[3]!, d: m[4]!, e: m[5]!, f: m[7]! };
  } else {
    const tie = nums(ifd, T.ModelTiepoint, le);
    const sc = nums(ifd, T.ModelPixelScale, le);
    if (tie && tie.length >= 6 && sc && sc.length >= 2) {
      const [i, j, , x, y] = tie as [number, number, number, number, number];
      t = { a: sc[0]!, b: 0, c: x - i * sc[0]!, d: 0, e: -sc[1]!, f: y + j * sc[1]! };
    }
  }
  if (!t) return null;
  if (![t.a, t.b, t.c, t.d, t.e, t.f].every(Number.isFinite) || t.a * t.e - t.b * t.d === 0) {
    throw new GeoTiffError('The image georeferencing is not valid.');
  }
  // GTRasterTypeGeoKey 2 = PixelIsPoint: the tie point is a pixel centre.
  if (geoKey(ifd, le, 1025) === 2) t = { ...t, c: t.c - (t.a + t.b) / 2, f: t.f - (t.d + t.e) / 2 };
  return t;
}

export interface ImageIfd {
  readonly ifd: Ifd;
  readonly index: number;
  readonly width: number;
  readonly height: number;
  readonly kind: 'main' | 'overview' | 'mask' | 'overview-mask' | 'other';
}

function classify(ifds: Ifd[], le: boolean): ImageIfd[] {
  return ifds.map((ifd, index) => {
    const sub = num(ifd, T.NewSubfileType, le, 0);
    const width = num(ifd, T.ImageWidth, le);
    const height = num(ifd, T.ImageLength, le);
    const isMask = (sub & 4) !== 0 && num(ifd, T.Photometric, le, 0) === 4;
    const reduced = (sub & 1) !== 0;
    const kind = index === 0 ? 'main' : isMask ? (reduced ? 'overview-mask' : 'mask') : reduced ? 'overview' : 'other';
    return { ifd, index, width, height, kind };
  });
}

/** The parsed directory chain of one file. */
export interface TiffDirectory {
  readonly le: boolean;
  readonly images: readonly ImageIfd[];
  readonly info: GeoTiffInfo;
}

/** Read the structure, georeferencing and CRS without decoding pixels. */
export async function readGeoTiffInfo(blob: Blob): Promise<GeoTiffInfo> {
  return (await readTiffDirectory(new TiffReader(blobBytes(blob)))).info;
}

/** Read the directory chain once: every image in the file and what it says about itself. */
export async function readTiffDirectory(r: TiffReader, signal?: AbortSignal): Promise<TiffDirectory> {
  const { layout, ifds } = await readIfds(r, signal);
  const all = classify(ifds, layout.le);
  return { le: layout.le, images: all, info: infoOf(layout, all) };
}

function infoOf({ le, big }: Layout, all: readonly ImageIfd[]): GeoTiffInfo {
  const main = all[0]!;
  const ifd = main.ifd;
  checkSupported(ifd, le);
  const samples = num(ifd, T.SamplesPerPixel, le, 1);
  const photometric = num(ifd, T.Photometric, le);
  const extra = nums(ifd, T.ExtraSamples, le) ?? [];
  const keyEntry = ifd.get(T.GeoKeyDirectory);
  let crs: CrsInfo | null = null;
  if (keyEntry) {
    const ascii = ifd.get(T.GeoAsciiParams)?.bytes ?? null;
    const dbl = ifd.get(T.GeoDoubleParams);
    try {
      crs = crsFromGeoTiff(leBytes(keyEntry, le, 2), ascii, dbl ? leBytes(dbl, le, 8) : null);
    } catch {
      crs = null;
    }
  }
  const nd = ifd.get(T.GdalNoData);
  const noDataText = nd ? new TextDecoder().decode(nd.bytes).replace(/\0+$/, '').trim() : '';
  const noData = noDataText !== '' && Number.isFinite(Number(noDataText)) ? Number(noDataText) : null;
  const transform = transformOf(ifd, le);
  const overviews = all.filter((i) => i.kind === 'overview' && i.width < main.width).sort((a, b) => b.width - a.width);
  return {
    bigTiff: big,
    width: main.width,
    height: main.height,
    samplesPerPixel: samples,
    photometric,
    compression: num(ifd, T.Compression, le, 1),
    hasAlpha: extra.some((x) => x === 1 || x === 2),
    noData,
    hasMask: all.some((i) => i.kind === 'mask'),
    transform,
    rotated: transform !== null && (transform.b !== 0 || transform.d !== 0),
    crs,
    tiled: ifd.has(T.TileWidth),
    images: [main, ...overviews].map((i) => ({ width: i.width, height: i.height, ifd: i.index })),
  };
}

export function checkSupported(ifd: Ifd, le: boolean): void {
  const bits = nums(ifd, T.BitsPerSample, le) ?? [1];
  const fmt = nums(ifd, T.SampleFormat, le) ?? [1];
  const comp = num(ifd, T.Compression, le, 1);
  const photometric = num(ifd, T.Photometric, le);
  const predictor = num(ifd, T.Predictor, le, 1);
  if (![1, 5, 7, 8, 32773, 32946, 50001].includes(comp)) {
    throw new GeoTiffError(`The image uses ${compressionName(comp)} compression; OLV reads uncompressed, LZW, Deflate, PackBits, JPEG and WebP GeoTIFFs.`);
  }
  const depth = bits[0]!;
  const sf = fmt[0]!;
  const uniform = bits.every((b) => b === depth) && fmt.every((f) => f === sf);
  if (!uniform || !((depth === 8 && sf === 1) || (depth === 16 && (sf === 1 || sf === 2)) || (depth === 32 && sf === 3))) {
    throw new GeoTiffError('The image uses samples OLV does not read; it reads 8-bit and 16-bit integer and 32-bit floating-point samples.');
  }
  if (depth !== 8 && (comp === 7 || comp === 50001)) throw new GeoTiffError('JPEG and WebP images must use 8-bit samples.');
  if (depth !== 8 && photometric === 3) throw new GeoTiffError('The palette image does not use 8-bit samples.');
  const spp0 = num(ifd, T.SamplesPerPixel, le, 1);
  const planar0 = num(ifd, T.PlanarConfig, le, 1) === 2 && spp0 > 1;
  if (comp === 7) {
    if (planar0) throw new GeoTiffError('The JPEG image stores its colours in separate planes, which OLV does not read.');
    if (!((photometric === 6 && spp0 === 3) || (photometric === 1 && spp0 === 1))) {
      throw new GeoTiffError('OLV reads JPEG GeoTIFFs in grey or YCbCr colour, with no extra samples.');
    }
  } else if (comp === 50001) {
    if (planar0 || photometric !== 2 || (spp0 !== 3 && spp0 !== 4)) throw new GeoTiffError('OLV reads WebP GeoTIFFs in RGB or RGBA colour.');
  } else if (![0, 1, 2, 3].includes(photometric)) throw new GeoTiffError(`The image uses colour model ${photometric}, which OLV does not read.`);
  if (photometric === 3 && !ifd.get(T.ColorMap)) throw new GeoTiffError('The palette image has no colour map.');
  if (predictor !== 1 && predictor !== 2 && !(predictor === 3 && depth === 32)) throw new GeoTiffError('The image uses a predictor OLV does not read.');
  // Bound what one block can allocate before any block is read.
  const spp = num(ifd, T.SamplesPerPixel, le, 1);
  if (!Number.isInteger(spp) || spp < 1 || spp > 5) throw new GeoTiffError(`The image has ${spp} samples per pixel; OLV reads 1 to 5.`);
  if (bits.length !== 1 && bits.length !== spp) throw new GeoTiffError('The image lists a sample size for a different number of samples than it has.');
  checkTileSize(ifd, le, 'image');
}

const COMPRESSION_NAMES: Readonly<Record<number, string>> = { 6: 'old-style JPEG', 7: 'JPEG', 32773: 'PackBits', 34887: 'LERC', 50000: 'ZSTD', 50001: 'WebP' };

function compressionName(comp: number): string {
  return COMPRESSION_NAMES[comp] ?? `method ${comp}`;
}

function checkTileSize(ifd: Ifd, le: boolean, what: 'image' | 'image mask'): void {
  if (!ifd.get(T.TileWidth)) return;
  const tw = num(ifd, T.TileWidth, le);
  const th = num(ifd, T.TileLength, le);
  if (!(tw >= 1 && th >= 1 && tw <= 4096 && th <= 4096)) throw new GeoTiffError(`The ${what} uses tiles larger than 4096 pixels, which OLV does not read.`);
}

/** Bound what a transparency mask can allocate before any of its blocks is read. */
function checkMask(ifd: Ifd, le: boolean): void {
  const comp = num(ifd, T.Compression, le, 1);
  if (![1, 5, 8, 32773, 32946].includes(comp)) {
    throw new GeoTiffError(`The image mask uses ${compressionName(comp)} compression; OLV reads uncompressed, LZW, Deflate and PackBits masks.`);
  }
  const bits = nums(ifd, T.BitsPerSample, le) ?? [1];
  if (num(ifd, T.SamplesPerPixel, le, 1) !== 1 || bits.length !== 1 || bits[0] !== 1) throw new GeoTiffError('The image mask is not a 1-bit mask.');
  checkTileSize(ifd, le, 'image mask');
}

// ── Decompression ───────────────────────────────────────────────────────────

/** PackBits run-length decoding, stopping once `expected` bytes are out. */
export function packBitsDecode(input: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let op = 0;
  let ip = 0;
  while (op < expected && ip < input.length) {
    const n = input[ip++]!;
    if (n < 128) {
      // n + 1 literal bytes.
      const take = Math.min(n + 1, expected - op, input.length - ip);
      out.set(input.subarray(ip, ip + take), op);
      op += take;
      ip += n + 1;
    } else if (n > 128) {
      // One byte repeated 257 - n times.
      if (ip >= input.length) break;
      const take = Math.min(257 - n, expected - op);
      out.fill(input[ip++]!, op, op + take);
      op += take;
    }
    // 128 is a no-op.
  }
  return op === expected ? out : out.subarray(0, op);
}

/** TIFF LZW (MSB-first codes, early change). */
export function lzwDecode(input: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let op = 0;
  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const length = new Uint16Array(4096);
  for (let i = 0; i < 256; i++) {
    suffix[i] = i;
    length[i] = 1;
    prefix[i] = -1;
  }
  let next = 258;
  let width = 9;
  let bitPos = 0;
  let old = -1;
  const totalBits = input.length * 8;
  const readCode = (): number => {
    if (bitPos + width > totalBits) return 257;
    let code = 0;
    for (let k = 0; k < width; k++) {
      const bit = (input[(bitPos + k) >> 3]! >> (7 - ((bitPos + k) & 7))) & 1;
      code = (code << 1) | bit;
    }
    bitPos += width;
    return code;
  };
  const write = (code: number): number => {
    const len = length[code]!;
    if (op + len > expected) throw new GeoTiffError('An LZW block decodes to more data than expected.');
    let c = code;
    for (let k = len - 1; k >= 0; k--) {
      out[op + k] = suffix[c]!;
      c = prefix[c]!;
    }
    const first = out[op]!;
    op += len;
    return first;
  };
  for (;;) {
    const code = readCode();
    if (code === 257) break;
    if (code === 256) {
      next = 258;
      width = 9;
      old = -1;
      continue;
    }
    if (old === -1) {
      if (code > 255) throw new GeoTiffError('An LZW block is damaged.');
      write(code);
      old = code;
      continue;
    }
    let first: number;
    if (code < next) {
      first = write(code);
      if (next < 4096) {
        prefix[next] = old;
        suffix[next] = first;
        length[next] = length[old]! + 1;
        next++;
      }
    } else if (code === next) {
      // The new code is the old string plus its own first byte.
      const oldFirst = (() => {
        let c = old;
        while (prefix[c]! !== -1) c = prefix[c]!;
        return suffix[c]!;
      })();
      if (next >= 4096) throw new GeoTiffError('An LZW block is damaged.');
      prefix[next] = old;
      suffix[next] = oldFirst;
      length[next] = length[old]! + 1;
      next++;
      write(code);
    } else {
      throw new GeoTiffError('An LZW block is damaged.');
    }
    old = code;
    if (next + 1 >= 1 << width && width < 12) width++;
  }
  return op === expected ? out : out.subarray(0, op);
}

/** Bytes of a stored Deflate block handed to the decompressor at a time. */
const INFLATE_PIECE = 64 * 1024;

async function inflate(input: Uint8Array, expected: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new GeoTiffError('This browser cannot unpack Deflate data.');
  let at = 0;
  // Handed over in pieces of the block as read, so the stored block is not copied whole.
  const pieces = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull: (to) => {
      if (at >= input.length) return to.close();
      to.enqueue((input as Uint8Array<ArrayBuffer>).subarray(at, (at += INFLATE_PIECE)));
    },
  });
  const stream = pieces.pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  const out = new Uint8Array(expected);
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (n + value.length > expected) throw new GeoTiffError('A Deflate block decodes to more data than expected.');
      out.set(value, n);
      n += value.length;
    }
  } catch (e) {
    await reader.cancel().catch(() => undefined);
    if (e instanceof GeoTiffError) throw e;
    throw new GeoTiffError('A Deflate block is damaged.');
  }
  return n === expected ? out : out.subarray(0, n);
}

// ── Decoding ────────────────────────────────────────────────────────────────

export interface Blocks {
  readonly offsets: number[];
  readonly counts: number[];
  readonly bw: number;
  readonly bh: number;
  readonly across: number;
  readonly tiled: boolean;
  /** TIFF Compression of the blocks. */
  readonly compression: number;
}

export function blocksOf(ifd: Ifd, le: boolean, width: number, height: number): Blocks {
  const compression = num(ifd, T.Compression, le, 1);
  const tw = ifd.get(T.TileWidth);
  if (tw) {
    const bw = num(ifd, T.TileWidth, le);
    const bh = num(ifd, T.TileLength, le);
    const offsets = nums(ifd, T.TileOffsets, le);
    const counts = nums(ifd, T.TileByteCounts, le);
    if (!offsets || !counts || bw <= 0 || bh <= 0) throw new GeoTiffError('The tiled image lacks its tile table.');
    return { offsets, counts, bw, bh, across: Math.ceil(width / bw), tiled: true, compression };
  }
  const rows = Math.min(num(ifd, T.RowsPerStrip, le, height), height);
  const offsets = nums(ifd, T.StripOffsets, le);
  const counts = nums(ifd, T.StripByteCounts, le);
  if (!offsets || !counts || rows <= 0) throw new GeoTiffError('The image lacks its strip table.');
  return { offsets, counts, bw: width, bh: rows, across: 1, tiled: false, compression };
}

/** Decodes one complete JPEG or WebP image to RGBA. */
export type TileImageDecoder = (bytes: Uint8Array, mime: 'image/jpeg' | 'image/webp') => Promise<{ width: number; height: number; data: Uint8ClampedArray }>;

/** The browser's image decoder, reading pixels back without colour management or premultiplied alpha. */
export const browserTileDecoder: TileImageDecoder = async (bytes, mime) => {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
    throw new GeoTiffError(`This browser cannot decode ${mime === 'image/jpeg' ? 'JPEG' : 'WebP'} image tiles.`);
  }
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  } catch {
    throw new GeoTiffError(`A ${mime === 'image/jpeg' ? 'JPEG' : 'WebP'} tile in the image could not be decoded.`);
  }
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new GeoTiffError('This browser cannot read image tiles back.');
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width: img.width, height: img.height, data: img.data };
};

/** A complete JPEG from a TIFF JPEG block: the shared tables, then the block without its own start marker. */
function jpegWithTables(tables: Uint8Array | null, block: Uint8Array): Uint8Array {
  if (!tables || tables.length < 4 || block.length < 2) return block;
  const head = tables.subarray(0, tables.length - 2); // drop the tables' end-of-image marker
  const body = block[0] === 0xff && block[1] === 0xd8 ? block.subarray(2) : block;
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

async function decodeImageBlock(raw: Uint8Array, ifd: Ifd, le: boolean, comp: number, rowBytes: number, expected: number, spp: number, decoder: TileImageDecoder): Promise<Uint8Array> {
  const tablesEntry = ifd.get(T.JPEGTables);
  const tables = comp === 7 && tablesEntry ? Uint8Array.from(readValues(tablesEntry, le)) : null;
  const bytes = comp === 7 ? jpegWithTables(tables, raw) : raw;
  const img = await decoder(bytes, comp === 7 ? 'image/jpeg' : 'image/webp');
  const bw = rowBytes / spp;
  const bh = expected / rowBytes;
  // A tile or strip image covers its whole block; a larger one carries codec padding.
  if (img.width < bw || img.height < bh) {
    throw new GeoTiffError(`A ${comp === 7 ? 'JPEG' : 'WebP'} block in the image is smaller than the block size; the file is damaged.`);
  }
  const out = new Uint8Array(expected);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const s = (y * img.width + x) * 4;
      const d = y * rowBytes + x * spp;
      for (let k = 0; k < spp; k++) out[d + k] = img.data[s + k]!;
    }
  }
  return out;
}

/** Undo horizontal differencing (predictor 2) on samples of `bps` bytes, `spp` interleaved, in the file's byte order. */
function undoPredictor2(data: Uint8Array, rowBytes: number, spp: number, bps: number, le: boolean): void {
  if (bps === 1) {
    for (let row = 0; row * rowBytes < data.length; row++) {
      const base = row * rowBytes;
      for (let i = spp; i < rowBytes; i++) data[base + i] = (data[base + i]! + data[base + i - spp]!) & 0xff;
    }
    return;
  }
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const per = rowBytes / bps;
  for (let row = 0; row * rowBytes < data.length; row++) {
    const base = row * rowBytes;
    for (let i = spp; i < per; i++) {
      const at = base + i * bps;
      const prev = at - spp * bps;
      if (bps === 2) v.setUint16(at, (v.getUint16(at, le) + v.getUint16(prev, le)) & 0xffff, le);
      else v.setUint32(at, (v.getUint32(at, le) + v.getUint32(prev, le)) >>> 0, le);
    }
  }
}

/** Undo the floating-point predictor (3): byte-plane differencing, most significant plane first. */
function undoPredictor3(data: Uint8Array, rowBytes: number, spp: number, bps: number, le: boolean): void {
  const count = rowBytes / bps;
  const tmp = new Uint8Array(rowBytes);
  for (let row = 0; row * rowBytes < data.length; row++) {
    const base = row * rowBytes;
    const rowData = data.subarray(base, base + rowBytes);
    for (let i = spp; i < rowBytes; i++) rowData[i] = (rowData[i]! + rowData[i - spp]!) & 0xff;
    tmp.set(rowData);
    for (let k = 0; k < count; k++) {
      for (let b = 0; b < bps; b++) {
        // Plane b holds byte b counted from the most significant.
        rowData[k * bps + (le ? bps - 1 - b : b)] = tmp[b * count + k]!;
      }
    }
  }
}

/**
 * One strip or tile, decompressed to `expected` bytes. A block with byte count 0
 * is empty and reads as zeros. A block that decodes to fewer bytes is refused.
 */
async function decodeBlock(r: TiffReader, ifd: Ifd, le: boolean, offset: number, count: number, expected: number, bitsPerRowUnit: { rowBytes: number; spp: number; bps?: number }, decoder: TileImageDecoder = browserTileDecoder, signal?: AbortSignal): Promise<Uint8Array> {
  if (count === 0) return new Uint8Array(expected);
  const raw = await r.bytes(offset, count, signal);
  signal?.throwIfAborted();
  const comp = num(ifd, T.Compression, le, 1);
  if (comp === 7 || comp === 50001) return decodeImageBlock(raw, ifd, le, comp, bitsPerRowUnit.rowBytes, expected, bitsPerRowUnit.spp, decoder);
  let data: Uint8Array;
  if (comp === 1) data = raw.length >= expected ? raw.subarray(0, expected) : raw;
  else if (comp === 5) data = lzwDecode(raw, expected);
  else if (comp === 32773) data = packBitsDecode(raw, expected);
  else data = await inflate(raw, expected);
  if (data.length < expected) throw new GeoTiffError('An image block holds less data than the image needs; the file is truncated or damaged.');
  const predictor = num(ifd, T.Predictor, le, 1);
  const bps = bitsPerRowUnit.bps ?? 1;
  if (predictor === 2) undoPredictor2(data, bitsPerRowUnit.rowBytes, bitsPerRowUnit.spp, bps, le);
  else if (predictor === 3) undoPredictor3(data, bitsPerRowUnit.rowBytes, bitsPerRowUnit.spp, bps, le);
  return data;
}

/** A rectangle of pixels: `col` and `row` are inside it, `col + width` and `row + height` are not. */
export interface PixelWindow {
  readonly col: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface SampleReadOptions {
  readonly signal?: AbortSignal;
  readonly decoder?: TileImageDecoder;
  /** The pixels to read; the whole image by default. Only the blocks that meet it are read. */
  readonly window?: PixelWindow;
  /** The block table, when the caller already holds it. */
  readonly blocks?: Blocks;
  /** Planes to read from an image stored in separate planes; all by default. The others stay zero. */
  readonly planes?: ReadonlySet<number>;
  /** Most bytes of one block, stored or decoded. Unlimited by default. */
  readonly maxBlockBytes?: number;
  /** One byte per window pixel, set to 1 where the file stores no block. */
  readonly absent?: Uint8Array;
  /** Returns a decoded block, named by `key`, from a store or by calling `load`. Its bytes are only read. */
  readonly blockOf?: (key: string, load: () => Promise<Uint8Array>) => Promise<Uint8Array>;
}

/** Decode the samples of one IFD, `bps` bytes each in file byte order, chunky. */
export async function decodeSamples(r: TiffReader, ifd: Ifd, le: boolean, width: number, height: number, spp: number, bps: number, o: SampleReadOptions = {}): Promise<Uint8Array> {
  const planar = num(ifd, T.PlanarConfig, le, 1) === 2 && spp > 1;
  const b = o.blocks ?? blocksOf(ifd, le, width, height);
  const win = o.window ?? { col: 0, row: 0, width, height };
  const out = new Uint8Array(win.width * win.height * spp * bps);
  const blocksPerPlane = b.tiled ? b.across * Math.ceil(height / b.bh) : Math.ceil(height / b.bh);
  const planes = planar ? spp : 1;
  const unit = planar ? 1 : spp;
  if (b.offsets.length < blocksPerPlane * planes || b.counts.length < blocksPerPlane * planes) {
    throw new GeoTiffError('The image block table is shorter than the image.');
  }
  const right = win.col + win.width;
  const bottom = win.row + win.height;
  const rowBytes = b.bw * unit * bps;
  // Rows of an uncompressed strip can be read on their own.
  const rowsAlone = !b.tiled && b.compression === 1 && num(ifd, T.Predictor, le, 1) === 1;
  for (let p = 0; p < planes; p++) {
    if (planar && o.planes && !o.planes.has(p)) continue;
    for (let ty = Math.floor(win.row / b.bh); ty * b.bh < bottom; ty++) {
      for (let tx = b.tiled ? Math.floor(win.col / b.bw) : 0; tx * b.bw < right; tx++) {
        o.signal?.throwIfAborted();
        const k = p * blocksPerPlane + ty * b.across + tx;
        const bx = tx * b.bw;
        const by = ty * b.bh;
        const stored = b.tiled ? b.bh : Math.min(b.bh, height - by);
        const x0 = Math.max(bx, win.col);
        const x1 = Math.min(bx + b.bw, width, right);
        const y0 = Math.max(by, win.row);
        const y1 = Math.min(by + stored, height, bottom);
        const partial = rowsAlone && y1 - y0 < stored && b.counts[k]! >= rowBytes * stored;
        const first = partial ? y0 : by;
        const rows = partial ? y1 - y0 : stored;
        const expected = rowBytes * rows;
        const offset = b.offsets[k]! + (first - by) * rowBytes;
        const count = partial ? expected : b.counts[k]!;
        if (o.maxBlockBytes !== undefined && Math.max(expected, count) > o.maxBlockBytes) {
          throw new GeoTiffError(`The image has a strip or tile over ${Math.floor(o.maxBlockBytes / 1048576)} MiB, which OLV does not read in windows. Store it in tiles of 256 or 512 pixels.`);
        }
        const load = (): Promise<Uint8Array> => decodeBlock(r, ifd, le, offset, count, expected, { rowBytes, spp: unit, bps }, o.decoder, o.signal);
        const data = await (o.blockOf ? o.blockOf(`${k}:${first}:${rows}`, load) : load());
        const w = x1 - x0;
        for (let y = y0; y < y1; y++) {
          const src = (y - first) * rowBytes + (x0 - bx) * unit * bps;
          const at = (y - win.row) * win.width + (x0 - win.col);
          const dst = at * spp * bps;
          if (planar) {
            for (let x = 0; x < w; x++) for (let q = 0; q < bps; q++) out[dst + (x * spp + p) * bps + q] = data[src + x * bps + q]!;
          } else out.set(data.subarray(src, src + w * spp * bps), dst);
          if (o.absent && b.counts[k] === 0) o.absent.fill(1, at, at + w);
        }
      }
    }
  }
  return out;
}

/** The source pixels output pixel `i` of `out` covers along an axis of `src` pixels, as [first, end). */
function footprint(i: number, src: number, out: number): [number, number] {
  return [Math.floor((i * src) / out), Math.min(src, Math.ceil(((i + 1) * src) / out))];
}

/** True when a bit in [from, to), counted from the most significant bit of `data[at]`, is set. */
function anyBit(data: Uint8Array, at: number, from: number, to: number): boolean {
  const first = from >> 3;
  const last = (to - 1) >> 3;
  const head = 0xff >> (from & 7);
  const tail = (0xff00 >> (((to - 1) & 7) + 1)) & 0xff;
  if (first === last) return (data[at + first]! & head & tail) !== 0;
  if (data[at + first]! & head || data[at + last]! & tail) return true;
  for (let b = first + 1; b < last; b++) if (data[at + b]!) return true;
  return false;
}

export interface MaskReadOptions {
  readonly signal?: AbortSignal;
  /** The output pixels to read; all by default. Only the mask blocks under them are read. */
  readonly window?: PixelWindow;
  readonly blocks?: Blocks;
  /** Returns block `k` decoded, from a cache or by calling `load`. */
  readonly blockOf?: (k: number, load: () => Promise<Uint8Array>) => Promise<Uint8Array>;
}

/**
 * A 1-bit transparency mask (GDAL internal mask) at `width` x `height`, 1 =
 * visible. A larger mask is reduced one block at a time: a pixel is visible when
 * any mask pixel it covers is, as in the mask overviews GDAL builds with AVERAGE.
 */
export async function decodeMask(r: TiffReader, mask: ImageIfd, le: boolean, width: number, height: number, o: MaskReadOptions = {}): Promise<Uint8Array> {
  const { ifd, width: mw, height: mh } = mask;
  checkMask(ifd, le);
  const b = o.blocks ?? blocksOf(ifd, le, mw, mh);
  const win = o.window ?? { col: 0, row: 0, width, height };
  const rowBytes = Math.ceil(b.bw / 8);
  checkMaskTable(b, mh);
  const reduced = mw !== width || mh !== height;
  const out = new Uint8Array(win.width * win.height);
  const winRight = win.col + win.width;
  const winBottom = win.row + win.height;
  const srcRight = footprint(winRight - 1, mw, width)[1];
  const srcBottom = footprint(winBottom - 1, mh, height)[1];
  for (let ty = Math.floor(footprint(win.row, mh, height)[0] / b.bh); ty * b.bh < srcBottom; ty++) {
    for (let tx = b.tiled ? Math.floor(footprint(win.col, mw, width)[0] / b.bw) : 0; tx * b.bw < srcRight; tx++) {
      o.signal?.throwIfAborted();
      const k = ty * b.across + tx;
      const bx = tx * b.bw;
      const by = ty * b.bh;
      const bh = b.tiled ? b.bh : Math.min(b.bh, mh - by);
      if (reduced && Math.max(rowBytes * bh, b.counts[k]!) > MAX_MASK_BLOCK_BYTES) throw new GeoTiffError(MASK_BLOCK_TOO_LARGE);
      const load = (): Promise<Uint8Array> => decodeBlock(r, ifd, le, b.offsets[k]!, b.counts[k]!, rowBytes * bh, { rowBytes, spp: 1 }, undefined, o.signal);
      const data = await (o.blockOf ? o.blockOf(k, load) : load());
      const right = Math.min(bx + b.bw, mw);
      const bottom = Math.min(by + bh, mh);
      // Output columns this block reaches, and the block columns [from, to) each one covers.
      const left = Math.max(win.col, Math.floor((bx * width) / mw));
      const from = new Int32Array(winRight - left);
      const to = new Int32Array(winRight - left);
      let cols = 0;
      for (; left + cols < winRight; cols++) {
        const [x0, x1] = footprint(left + cols, mw, width);
        if (x0 >= right) break;
        from[cols] = Math.max(x0, bx) - bx;
        to[cols] = Math.min(x1, right) - bx;
      }
      for (let y = Math.max(win.row, Math.floor((by * height) / mh)); y < winBottom; y++) {
        const [y0, y1] = footprint(y, mh, height);
        if (y0 >= bottom) break;
        for (let my = Math.max(y0, by); my < Math.min(y1, bottom); my++) {
          const at = (my - by) * rowBytes;
          const row = (y - win.row) * win.width + left - win.col;
          for (let c = 0; c < cols; c++) if (!out[row + c] && anyBit(data, at, from[c]!, to[c]!)) out[row + c] = 1;
        }
      }
    }
  }
  return out;
}

const MASK_BLOCK_TOO_LARGE = 'The image mask has a strip or tile over 64 MiB.';

/** Refuse a mask whose block table does not cover it. */
function checkMaskTable(b: Blocks, height: number): void {
  const blocks = b.tiled ? b.across * Math.ceil(height / b.bh) : Math.ceil(height / b.bh);
  if (b.offsets.length < blocks || b.counts.length < blocks) throw new GeoTiffError('The image mask block table is shorter than the mask.');
}

/** The block table of a mask. Refuses, before any block is read, an unsupported layout, a short table and a block over the limit. */
export function checkMaskBlocks(mask: ImageIfd, le: boolean): Blocks {
  checkMask(mask.ifd, le);
  const b = blocksOf(mask.ifd, le, mask.width, mask.height);
  checkMaskTable(b, mask.height);
  const decoded = Math.ceil(b.bw / 8) * Math.min(b.bh, b.tiled ? b.bh : mask.height);
  if (Math.max(decoded, largest(b.counts)) > MAX_MASK_BLOCK_BYTES) throw new GeoTiffError(MASK_BLOCK_TOO_LARGE);
  return b;
}

/** The largest value of a list too long to spread into Math.max. */
export function largest(values: readonly number[]): number {
  let m = 0;
  for (const v of values) if (v > m) m = v;
  return m;
}

/**
 * The internal mask that covers `img`: the one of the same size, else the
 * full-resolution mask, to be reduced. `reason` says why a mask in the file
 * covers neither.
 */
export function maskSourceOf(all: readonly ImageIfd[], img: ImageIfd): { mask: ImageIfd | null; reduced: boolean; reason?: string } {
  const own = all.find((m) => (m.kind === 'mask' || m.kind === 'overview-mask') && m.width === img.width && m.height === img.height);
  if (own) return { mask: own, reduced: false };
  const masks = all.filter((m) => m.kind === 'mask');
  if (masks.length === 0) return { mask: null, reduced: false };
  const full = masks.find((m) => m.width === all[0]!.width && m.height === all[0]!.height);
  if (!full) return { mask: null, reduced: false, reason: 'The image mask is not the size of the image.' };
  return { mask: full, reduced: true };
}

/**
 * The visibility of each pixel of `img` from the file's internal mask. A mask
 * that cannot be reduced leaves the image unmasked, with the reason.
 */
async function maskFor(r: TiffReader, all: readonly ImageIfd[], img: ImageIfd, le: boolean, signal?: AbortSignal): Promise<{ visible: Uint8Array | null; reason?: string }> {
  const { mask, reduced, reason } = maskSourceOf(all, img);
  if (!mask) return { visible: null, ...(reason ? { reason } : {}) };
  if (!reduced) return { visible: await decodeMask(r, mask, le, img.width, img.height, { signal }) };
  try {
    return { visible: await decodeMask(r, mask, le, img.width, img.height, { signal }) };
  } catch (e) {
    if (signal?.aborted) throw e;
    return { visible: null, reason: e instanceof GeoTiffError ? e.message : 'The image mask could not be read.' };
  }
}

export interface DecodeOptions {
  /** Most pixels to decode; the largest image within it is chosen. */
  readonly maxPixels?: number;
  /** Longest side to decode, for a GPU texture limit. */
  readonly maxSide?: number;
  readonly signal?: AbortSignal;
  /** Decoder for JPEG and WebP tiles; the browser's by default. */
  readonly tileDecoder?: TileImageDecoder;
}

export const DEFAULT_MAX_PIXELS = 16 * 1024 * 1024;

/** Decode the largest image (full resolution or overview) within the pixel budget, as RGBA. */
export async function decodeGeoTiff(blob: Blob, info: GeoTiffInfo, opts: DecodeOptions = {}): Promise<DecodedImage> {
  const max = opts.maxPixels ?? DEFAULT_MAX_PIXELS;
  const side = opts.maxSide ?? Infinity;
  const pick = info.images.find((i) => i.width * i.height <= max && i.width <= side && i.height <= side);
  if (!pick) {
    throw new GeoTiffError(
      `The image is ${info.width.toLocaleString('en-US')} × ${info.height.toLocaleString('en-US')} pixels with no overview small enough to show. Add overviews (for example with gdaladdo) and open it again.`,
    );
  }
  const r = new TiffReader(blobBytes(blob));
  const { le, images: all } = await readTiffDirectory(r);
  const img = all[pick.ifd]!;
  checkSupported(img.ifd, le);
  const spec = displaySpecOf(img.ifd, le, info.noData);
  const raw = await decodeSamples(r, img.ifd, le, img.width, img.height, spec.spp, spec.depth / 8, { signal: opts.signal, decoder: opts.tileDecoder });
  const { visible, reason: maskNotApplied } = await maskFor(r, all, img, le, opts.signal);
  const { rgba, stretch } = composeRgba(spec, raw, img.width * img.height, visible);
  return {
    width: img.width,
    height: img.height,
    rgba,
    transform: levelTransform(info, img),
    ...(spec.depth === 8 ? {} : { stretch: stretch ?? { low: 0, high: 0 } }),
    ...(maskNotApplied ? { maskNotApplied } : {}),
  };
}

/** The pixel-corner transform of a reduced image: the full-resolution one with each axis scaled by its own ratio. */
export function levelTransform(info: Pick<GeoTiffInfo, 'transform' | 'width' | 'height'>, img: { readonly width: number; readonly height: number }): Affine | null {
  const t = info.transform;
  const sx = info.width / img.width;
  const sy = info.height / img.height;
  return t ? { a: t.a * sx, b: t.b * sy, c: t.c, d: t.d * sx, e: t.e * sy, f: t.f } : null;
}

/** The sample values drawn as black and white. */
export interface Stretch {
  readonly low: number;
  readonly high: number;
}

/** How an image's samples become colours. */
export interface DisplaySpec {
  readonly spp: number;
  /** Colour model drawn: 0 inverted grey, 1 grey, 2 RGB, 3 palette. */
  readonly photometric: number;
  readonly colorBands: number;
  /** Index of the alpha sample, or -1. */
  readonly alphaSample: number;
  readonly depth: number;
  /** TIFF SampleFormat: 1 unsigned, 2 signed, 3 floating point. */
  readonly format: number;
  readonly le: boolean;
  /** NoData as the stored sample type holds it. */
  readonly noData: number | null;
  readonly palette: readonly number[] | null;
}

export function displaySpecOf(ifd: Ifd, le: boolean, noData: number | null): DisplaySpec {
  const spp = num(ifd, T.SamplesPerPixel, le, 1);
  // JPEG YCbCr tiles come out of the decoder as RGB.
  const declared = num(ifd, T.Photometric, le) === 6 ? 2 : num(ifd, T.Photometric, le);
  const extra = nums(ifd, T.ExtraSamples, le) ?? [];
  // A grey image whose second and third samples are unspecified extras (as GDAL
  // writes multi-band rasters) is drawn with samples 1, 2 and 3 as red, green, blue.
  const greyAsRgb = declared === 1 && spp >= 3 && (extra[0] ?? 0) === 0 && (extra[1] ?? 0) === 0;
  const photometric = greyAsRgb ? 2 : declared;
  const depth = (nums(ifd, T.BitsPerSample, le) ?? [8])[0]!;
  const colorBands = photometric === 2 ? 3 : 1;
  const declaredBands = declared === 2 ? 3 : 1;
  if (spp < colorBands) throw new GeoTiffError('The image has fewer samples than its colour model needs.');
  const alphaAt = extra.findIndex((x) => x === 1 || x === 2);
  return {
    spp,
    photometric,
    colorBands,
    alphaSample: alphaAt >= 0 ? declaredBands + alphaAt : -1,
    depth,
    format: (nums(ifd, T.SampleFormat, le) ?? [1])[0]!,
    le,
    noData: depth === 32 ? float32NoData(noData) : noData,
    palette: photometric === 3 ? nums(ifd, T.ColorMap, le) : null,
  };
}

/**
 * RGBA for `n` pixels of chunky samples. 16-bit and floating-point samples are
 * drawn with `fixed`, or with limits taken from these pixels; `stretch` is the
 * one used, null when no pixel holds a value to draw.
 */
export function composeRgba(spec: DisplaySpec, raw: Uint8Array, n: number, visible: Uint8Array | null, fixed?: Stretch): { rgba: Uint8ClampedArray<ArrayBuffer>; stretch: Stretch | null } {
  const { spp, photometric, colorBands, alphaSample, noData, palette } = spec;
  const stretched = spec.depth === 8 ? null : stretchTo8Bit(spec, raw, n, visible, fixed);
  const samples = stretched ? stretched.bytes : raw;
  const rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const s = i * spp;
    let rr: number;
    let gg: number;
    let bb: number;
    if (photometric === 2) {
      rr = samples[s]!;
      gg = samples[s + 1]!;
      bb = samples[s + 2]!;
    } else if (photometric === 3) {
      const v = samples[s]!;
      rr = palette![v]! >> 8;
      gg = palette![256 + v]! >> 8;
      bb = palette![512 + v]! >> 8;
    } else {
      const v = photometric === 0 ? 255 - samples[s]! : samples[s]!;
      rr = gg = bb = v;
    }
    let a = alphaSample >= 0 ? samples[s + alphaSample]! : 255;
    if (stretched) {
      if (stretched.hidden[i]) a = 0;
    } else if (noData !== null) {
      let all = true;
      for (let k = 0; k < colorBands; k++) if (samples[s + k] !== noData) all = false;
      if (all) a = 0;
    }
    if (visible && !visible[i]) a = 0;
    rgba[i * 4] = rr;
    rgba[i * 4 + 1] = gg;
    rgba[i * 4 + 2] = bb;
    rgba[i * 4 + 3] = a;
  }
  return { rgba, stretch: stretched ? stretched.stretch : null };
}

/** Reads sample `i` of chunky samples in file byte order. */
export function sampleReader(spec: Pick<DisplaySpec, 'depth' | 'format' | 'le'>, raw: Uint8Array): (i: number) => number {
  if (spec.depth === 8) return (i) => raw[i]!;
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const { le } = spec;
  if (spec.depth === 32) return (i) => v.getFloat32(i * 4, le);
  return spec.format === 2 ? (i) => v.getInt16(i * 2, le) : (i) => v.getUint16(i * 2, le);
}

/**
 * An alpha sample as a byte. 8-bit alpha is kept, and a 16-bit unsigned one
 * keeps its high byte. A signed or floating-point alpha does not state its scale
 * (GDAL writes Float32 as 0 to 255, others as 0 to 1): zero, negative and
 * non-finite values are transparent, any other is opaque.
 */
export function alphaByteOf(spec: Pick<DisplaySpec, 'depth' | 'format'>, a: number): number {
  if (spec.depth === 8) return a;
  if (spec.depth === 16 && spec.format === 1) return a >> 8;
  return a > 0 && Number.isFinite(a) ? 255 : 0;
}

/**
 * The Float32 sample a NoData text stands for. Writers print the value as a
 * rounded decimal, so it is rounded to Float32; text that rounds to the lowest
 * or highest Float32 at the digits it carries stands for that limit.
 */
function float32NoData(noData: number | null): number | null {
  if (noData === null) return null;
  const f = Math.fround(noData);
  const MAX = 3.4028234663852886e38;
  if (Math.abs(Math.abs(noData) - MAX) <= MAX * 1e-3) return Math.sign(noData) * MAX;
  return f;
}

/**
 * 16-bit or floating-point samples as 8-bit for display: the colour bands share
 * one linear stretch, so colour balance is kept. NaN and NoData pixels, pixels
 * whose alpha is transparent and pixels the mask hides are hidden.
 */
function stretchTo8Bit(spec: DisplaySpec, raw: Uint8Array, n: number, visible: Uint8Array | null, fixed?: Stretch): { bytes: Uint8Array; hidden: Uint8Array; stretch: Stretch | null } {
  const { spp, colorBands } = spec;
  const get = sampleReader(spec, raw);
  const hidden = hiddenPixels(spec, get, n, visible);
  const bytes = new Uint8Array(n * spp);
  const stretch = fixed ?? stretchLimits(spec, get, n, hidden);
  if (!stretch) return { bytes, hidden: hidden.fill(1), stretch: null };
  const { low, high } = stretch;
  const scale = high > low ? 255 / (high - low) : 0;
  for (let p = 0; p < n; p++) {
    for (let k = 0; k < spp; k++) {
      const i = p * spp + k;
      if (k < colorBands) {
        bytes[i] = hidden[p] ? 0 : scale === 0 ? 128 : Math.max(0, Math.min(255, Math.round((get(i) - low) * scale)));
      } else {
        bytes[i] = alphaByteOf(spec, get(i));
      }
    }
  }
  return { bytes, hidden, stretch };
}

/** 1 for each pixel that is masked, transparent, not finite in a colour band, or NoData in all of them. */
function hiddenPixels(spec: DisplaySpec, get: (i: number) => number, n: number, visible: Uint8Array | null): Uint8Array {
  const { spp, colorBands, alphaSample, noData } = spec;
  const hasAlpha = alphaSample >= 0 && alphaSample < spp;
  const hidden = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    if ((visible && !visible[p]) || (hasAlpha && alphaByteOf(spec, get(p * spp + alphaSample)) === 0)) {
      hidden[p] = 1;
      continue;
    }
    let allNoData = noData !== null;
    let bad = false;
    for (let k = 0; k < colorBands; k++) {
      const x = get(p * spp + k);
      if (!Number.isFinite(x)) bad = true;
      if (x !== noData) allNoData = false;
    }
    if (bad || allNoData) hidden[p] = 1;
  }
  return hidden;
}

/** The 0.5th and 99.5th percentile of the colour samples of the pixels not in `hidden`, or null when there is none. */
function stretchLimits(spec: DisplaySpec, get: (i: number) => number, n: number, hidden: Uint8Array): Stretch | null {
  const { spp, colorBands } = spec;
  let min = Infinity;
  let max = -Infinity;
  for (let p = 0; p < n; p++) {
    if (hidden[p]) continue;
    for (let k = 0; k < colorBands; k++) {
      const x = get(p * spp + k);
      if (x < min) min = x;
      if (x > max) max = x;
    }
  }
  if (!(min <= max)) return null;
  const BINS = 65536;
  const span = max - min;
  const bin = (x: number) => (span === 0 ? 0 : Math.min(BINS - 1, Math.floor(((x - min) / span) * BINS)));
  const hist = new Uint32Array(BINS);
  let total = 0;
  for (let p = 0; p < n; p++) {
    if (hidden[p]) continue;
    for (let k = 0; k < colorBands; k++) {
      hist[bin(get(p * spp + k))]!++;
      total++;
    }
  }
  const at = (q: number) => {
    const want = q * total;
    let acc = 0;
    for (let b = 0; b < BINS; b++) {
      acc += hist[b]!;
      if (acc > want) return min + (b / BINS) * span;
    }
    return max;
  };
  const low = at(0.005);
  let high = at(0.995);
  if (high <= low) high = low === max ? low : max;
  return { low, high };
}

/** Map coordinates of a pixel corner. */
export function pixelToMap(t: Affine, col: number, row: number): [number, number] {
  return [t.a * col + t.b * row + t.c, t.d * col + t.e * row + t.f];
}
