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
import { FLOAT32_MAX, shortensFloat32Max } from './float32Limit';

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
  /** The number of the GDAL_NODATA tag, NaN and infinities included; null without one. */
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
  /** How a 16-bit alpha band was read, when that has to be said; see {@link readingOfAlpha}. */
  readonly alphaNote?: string;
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

/** Value `i` of an entry. */
function valueAt(v: DataView, type: number, i: number, le: boolean): number {
  switch (type) {
    case 1:
    case 7:
      return v.getUint8(i);
    case 6:
      return v.getInt8(i);
    case 3:
      return v.getUint16(i * 2, le);
    case 8:
      return v.getInt16(i * 2, le);
    case 4:
      return v.getUint32(i * 4, le);
    case 9:
      return v.getInt32(i * 4, le);
    case 5:
      return v.getUint32(i * 8, le) / v.getUint32(i * 8 + 4, le);
    case 10:
      return v.getInt32(i * 8, le) / v.getInt32(i * 8 + 4, le);
    case 11:
      return v.getFloat32(i * 4, le);
    case 12:
      return v.getFloat64(i * 8, le);
    case 16:
    case 18:
      return Number(v.getBigUint64(i * 8, le));
    case 17:
      return Number(v.getBigInt64(i * 8, le));
    default:
      throw new GeoTiffError(`The file uses an unknown TIFF field type ${type}.`);
  }
}

/** The bytes of an entry's values, once it is known that all of them are loaded. */
function viewOf(e: Entry): DataView {
  if (e.bytes.byteLength < (TYPE_SIZE[e.type] ?? 0) * e.count) throw new GeoTiffError(`The TIFF field ${e.tag} is not loaded.`);
  return new DataView(e.bytes.buffer, e.bytes.byteOffset, e.bytes.byteLength);
}

function readValues(e: Entry, le: boolean): number[] {
  const v = viewOf(e);
  const out: number[] = [];
  for (let i = 0; i < e.count; i++) out.push(valueAt(v, e.type, i, le));
  return out;
}

/** The offsets or byte counts of an image's blocks, read from the bytes of the field, so a long table takes no more memory than in the file. */
export class BlockTable {
  readonly length: number;
  private readonly view: DataView;
  private readonly type: number;
  private readonly le: boolean;

  constructor(e: Entry, le: boolean) {
    this.view = viewOf(e);
    this.length = e.count;
    this.type = e.type;
    this.le = le;
    // An unknown field type is refused here, before any block is asked for.
    if (e.count > 0) this.at(0);
  }

  at(i: number): number {
    return valueAt(this.view, this.type, i, this.le);
  }

  largest(): number {
    let m = 0;
    for (let i = 0; i < this.length; i++) m = Math.max(m, this.at(i));
    return m;
  }

  /** True when a block is left out of the file. */
  hasEmpty(): boolean {
    for (let i = 0; i < this.length; i++) if (this.at(i) === 0) return true;
    return false;
  }
}

const MAX_IFDS = 64;
const MAX_ENTRIES = 4096;
const MAX_FIELD_BYTES = 64 * 1024 * 1024;
/** Most bytes of out-of-line field values loaded from all directories together. */
const MAX_METADATA_BYTES = 256 * 1024 * 1024;
/** Most bytes of shared JPEG tables; the tables a JPEG can define take under 4 KiB. */
const MAX_JPEG_TABLES_BYTES = 64 * 1024;
/** Largest strip or tile, stored or decompressed, read from a mask that is reduced onto an overview. */
const MAX_MASK_BLOCK_BYTES = 64 * 1024 * 1024;

async function readIfds(r: TiffReader, signal: AbortSignal | undefined, maxBytes: number, gdalMetadata = false): Promise<{ layout: Layout; ifds: Ifd[] }> {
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
    const load = async (tag: number, type: number, count: number, off: number): Promise<void> => {
      const size = TYPE_SIZE[type]! * count;
      if (size > MAX_FIELD_BYTES) throw new GeoTiffError('A TIFF field is too large.');
      loaded += size;
      if (loaded > maxBytes) throw new GeoTiffError('The TIFF metadata is too large.');
      ifd.set(tag, { tag, type, count, bytes: await r.bytes(off, size, signal) });
    };
    // The block tables come last: the other fields say how many of their entries the image needs.
    const tables: Array<readonly [tag: number, type: number, count: number, offset: number]> = [];
    const alphaFacts: Array<readonly [tag: number, type: number, count: number, offset: number]> = [];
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
      const off = (): number => (big ? Number(bv.getBigUint64(p + 12, le)) : bv.getUint32(p + 8, le));
      if (size <= inline) ifd.set(tag, { tag, type, count, bytes: block.slice(p + (big ? 12 : 8), p + (big ? 12 : 8) + size) });
      else if (BLOCK_TABLE_TAGS.has(tag)) tables.push([tag, type, count, off()]);
      else if (!(USED_TAGS.has(tag) || (gdalMetadata && tag === GDAL_METADATA)) || (tag === T.JPEGTables && size > MAX_JPEG_TABLES_BYTES)) {
        ifd.set(tag, { tag, type, count, bytes: NOT_LOADED });
        if (ALPHA_FACT_TAGS.has(tag) && size <= MAX_ALPHA_FACT_BYTES && off() + size <= r.size) alphaFacts.push([tag, type, count, off()]);
      }
      else await load(tag, type, Math.min(count, VALUES_USED[tag] ?? count), off());
    }
    for (const [tag, type, count, off] of tables) await load(tag, type, Math.min(count, blocksNeeded(ifd, tag, le)), off);
    if (ifds.length === 0 && hasWideAlpha(ifd, le)) {
      for (const [tag, type, count, off] of alphaFacts) if (loaded + TYPE_SIZE[type]! * count <= maxBytes) await load(tag, type, count, off);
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
  FillOrder: 266,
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
/** GDAL's XML of dataset and band items, loaded only for {@link TiffDeclarations}. */
const GDAL_METADATA = 42112;
const NOT_LOADED = new Uint8Array(0);
/** MaxSampleValue and SMaxSampleValue: the largest value of each sample. */
const MAX_SAMPLE_TAGS = [281, 341] as const;
/** Fields that can state the largest alpha value. Loaded for a 16-bit alpha band only, and left out where they cannot be read. */
const ALPHA_FACT_TAGS: ReadonlySet<number> = new Set([...MAX_SAMPLE_TAGS, GDAL_METADATA]);
/** Largest of those fields that is loaded. */
const MAX_ALPHA_FACT_BYTES = 64 * 1024;
const BLOCK_TABLE_TAGS: ReadonlySet<number> = new Set([T.StripOffsets, T.StripByteCounts, T.TileOffsets, T.TileByteCounts]);
/** Most values used of fields that hold one value per sample, and of the colour map of an 8-bit palette. The rest is not loaded. */
const VALUES_USED: Readonly<Record<number, number>> = { [T.BitsPerSample]: 8, [T.SampleFormat]: 8, [T.ExtraSamples]: 8, [T.ColorMap]: 768 };

/** Unsigned 16-bit samples with an alpha sample among them. False for a directory whose fields cannot be read. */
function hasWideAlpha(ifd: Ifd, le: boolean): boolean {
  try {
    const isAlpha = (nums(ifd, T.ExtraSamples, le) ?? []).some((x) => x === 1 || x === 2);
    return isAlpha && nums(ifd, T.BitsPerSample, le)?.[0] === 16 && (nums(ifd, T.SampleFormat, le)?.[0] ?? 1) === 1;
  } catch {
    return false;
  }
}

/** Blocks of one plane of an image. */
function blocksPerPlane(b: { readonly tiled: boolean; readonly across: number; readonly bh: number }, height: number): number {
  return (b.tiled ? b.across : 1) * Math.ceil(height / b.bh);
}

/** Entries of the block table `tag` that the image reads; 0 when the directory does not give a valid layout, which is refused where the image is used. */
function blocksNeeded(ifd: Ifd, tag: number, le: boolean): number {
  const tiled = ifd.has(T.TileWidth);
  if (tiled !== (tag === T.TileOffsets || tag === T.TileByteCounts)) return 0;
  try {
    const height = num(ifd, T.ImageLength, le);
    const across = tiled ? Math.ceil(num(ifd, T.ImageWidth, le) / num(ifd, T.TileWidth, le)) : 1;
    const bh = tiled ? num(ifd, T.TileLength, le) : Math.min(num(ifd, T.RowsPerStrip, le, height), height);
    const planes = num(ifd, T.PlanarConfig, le, 1) === 2 ? num(ifd, T.SamplesPerPixel, le, 1) : 1;
    const n = blocksPerPlane({ tiled, across, bh }, height) * planes;
    return n > 0 && Number.isFinite(n) ? Math.ceil(n) : 0;
  } catch {
    return 0;
  }
}

function num(ifd: Ifd, tag: number, le: boolean, fallback?: number): number {
  const e = ifd.get(tag);
  if (!e) {
    if (fallback === undefined) throw new GeoTiffError(`The TIFF lacks a required field (${tag}).`);
    return fallback;
  }
  return e.count > 0 ? valueAt(viewOf(e), e.type, 0, le) : NaN;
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

/** The first value of a key kept in GeoDoubleParams, or null. */
function geoKeyDouble(ifd: Ifd, le: boolean, key: number): number | null {
  const keys = nums(ifd, T.GeoKeyDirectory, le) ?? [];
  const at = keys.findIndex((k, i) => i >= 4 && i % 4 === 0 && k === key && keys[i + 1] === T.GeoDoubleParams);
  return at < 0 ? null : nums(ifd, T.GeoDoubleParams, le)?.[keys[at + 3]!] ?? null;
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
  /** Present when asked for. */
  readonly declarations?: TiffDeclarations;
}

/** What a file states about its values beyond their type and NoData, for a reader that uses the values as numbers. */
export interface TiffDeclarations {
  /** The GDAL_METADATA text of the first image, or null. */
  readonly gdalMetadata: string | null;
  /** The NoData text as written, or null; `GeoTiffInfo.noData` is null too when the text is no number. */
  readonly noDataText: string | null;
  /** The first image is marked as a reduced copy of another one. */
  readonly reduced: boolean;
  /** Images that are neither a reduced copy nor a mask. */
  readonly fullImages: number;
  /** CoordinateEpochGeoKey (5120), or null. */
  readonly coordinateEpoch: number | null;
  /** The Z terms of the georeferencing, height = scale * stored + offset; null when the file gives none, NaN when Z also depends on the position. */
  readonly heightPlacement: { readonly scale: number; readonly offset: number } | null;
}

/** Read the structure, georeferencing and CRS without decoding pixels. */
export async function readGeoTiffInfo(blob: Blob): Promise<GeoTiffInfo> {
  return (await readTiffDirectory(new TiffReader(blobBytes(blob)))).info;
}

/** Read the directory chain once: every image in the file and what it says about itself. */
export async function readTiffDirectory(r: TiffReader, signal?: AbortSignal, maxMetadataBytes = MAX_METADATA_BYTES, declarations = false): Promise<TiffDirectory> {
  const { layout, ifds } = await readIfds(r, signal, maxMetadataBytes, declarations);
  const all = classify(ifds, layout.le);
  return { le: layout.le, images: all, info: infoOf(layout, all), ...(declarations ? { declarations: declarationsOf(all, layout.le) } : {}) };
}

function heightPlacementOf(ifd: Ifd, le: boolean): TiffDeclarations['heightPlacement'] {
  const m = nums(ifd, T.ModelTransformation, le);
  if (m && m.length >= 16) return m[2] || m[6] || m[8] || m[9] ? { scale: NaN, offset: NaN } : { scale: m[10]!, offset: m[11]! };
  const tie = nums(ifd, T.ModelTiepoint, le);
  const sc = nums(ifd, T.ModelPixelScale, le);
  return tie && tie.length >= 6 && sc && sc.length >= 3 ? { scale: sc[2]!, offset: tie[5]! - tie[2]! * sc[2]! } : null;
}

function declarationsOf(all: readonly ImageIfd[], le: boolean): TiffDeclarations {
  const { ifd } = all[0]!;
  const text = (tag: number): string | null => {
    const e = ifd.get(tag);
    return e ? new TextDecoder().decode(e.bytes).replace(/\0+$/, '').trim() : null;
  };
  const reduced = (num(ifd, T.NewSubfileType, le, 0) & 1) !== 0;
  return {
    gdalMetadata: text(GDAL_METADATA),
    noDataText: text(T.GdalNoData),
    reduced,
    fullImages: all.filter((i) => i.kind === 'main' || i.kind === 'other').length,
    coordinateEpoch: geoKeyDouble(ifd, le, 5120),
    heightPlacement: heightPlacementOf(ifd, le),
  };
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
  const noData = nd ? noDataNumber(new TextDecoder().decode(nd.bytes).replace(/\0+$/, '').trim()) : null;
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

/** The number a NoData text states, with NaN and infinities in the spellings GDAL reads, or null when it states none. */
function noDataNumber(text: string): number | null {
  if (text === '') return null;
  const special = /^([+-]?)(?:(inf|infinity|1\.#inf)|nan|1\.#(?:qnan|snan|ind))$/i.exec(text);
  if (special && !special[2]) return NaN;
  if (special) return special[1] === '-' ? -Infinity : Infinity;
  const x = Number(text);
  return Number.isNaN(x) ? null : x;
}

export function checkSupported(ifd: Ifd, le: boolean): void {
  checkBitOrder(ifd, le, 'image');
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
    const tables = ifd.get(T.JPEGTables);
    if (tables && tables.count * TYPE_SIZE[tables.type]! > MAX_JPEG_TABLES_BYTES) throw new GeoTiffError('The shared JPEG tables are over 64 KiB, which OLV does not read.');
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

/** Bytes stored lowest bit first (FillOrder 2) would be read as other values. */
function checkBitOrder(ifd: Ifd, le: boolean, what: 'image' | 'image mask'): void {
  if (num(ifd, T.FillOrder, le, 1) !== 1) throw new GeoTiffError(`The ${what} stores the bits of each byte in reverse order (FillOrder 2), which OLV does not read.`);
}

function checkTileSize(ifd: Ifd, le: boolean, what: 'image' | 'image mask'): void {
  if (!ifd.get(T.TileWidth)) return;
  const tw = num(ifd, T.TileWidth, le);
  const th = num(ifd, T.TileLength, le);
  if (!(tw >= 1 && th >= 1 && tw <= 4096 && th <= 4096)) throw new GeoTiffError(`The ${what} uses tiles larger than 4096 pixels, which OLV does not read.`);
}

/** Bound what a transparency mask can allocate before any of its blocks is read. */
function checkMask(ifd: Ifd, le: boolean): void {
  checkBitOrder(ifd, le, 'image mask');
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
      const from = at;
      at += INFLATE_PIECE;
      to.enqueue((input as Uint8Array<ArrayBuffer>).subarray(from, at));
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
  readonly offsets: BlockTable;
  readonly counts: BlockTable;
  readonly bw: number;
  readonly bh: number;
  readonly across: number;
  readonly tiled: boolean;
  /** Planes with blocks of their own; the tables list the blocks of one plane after another. */
  readonly planes: number;
  /** TIFF Compression of the blocks. */
  readonly compression: number;
}

export function blocksOf(ifd: Ifd, le: boolean, width: number, height: number): Blocks {
  const compression = num(ifd, T.Compression, le, 1);
  const spp = num(ifd, T.SamplesPerPixel, le, 1);
  const planes = num(ifd, T.PlanarConfig, le, 1) === 2 && spp > 1 ? spp : 1;
  const table = (tag: number): BlockTable | null => {
    const e = ifd.get(tag);
    return e ? new BlockTable(e, le) : null;
  };
  if (ifd.has(T.TileWidth)) {
    const bw = num(ifd, T.TileWidth, le);
    const bh = num(ifd, T.TileLength, le);
    const offsets = table(T.TileOffsets);
    const counts = table(T.TileByteCounts);
    if (!offsets || !counts || bw <= 0 || bh <= 0) throw new GeoTiffError('The tiled image lacks its tile table.');
    return { offsets, counts, bw, bh, across: Math.ceil(width / bw), tiled: true, planes, compression };
  }
  const rows = Math.min(num(ifd, T.RowsPerStrip, le, height), height);
  const offsets = table(T.StripOffsets);
  const counts = table(T.StripByteCounts);
  if (!offsets || !counts || rows <= 0) throw new GeoTiffError('The image lacks its strip table.');
  return { offsets, counts, bw: width, bh: rows, across: 1, tiled: false, planes, compression };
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

/** Most pixels of a JPEG or WebP picture for a last strip stored with all of its RowsPerStrip rows. */
const FULL_STRIP_MAX_PIXELS = 1024 * 1024;

/**
 * The size a JPEG states in its frame header, found as decoders find it: any
 * byte before a marker is skipped. The largest is taken when there are several
 * headers before the first scan. Null when there is none.
 */
function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let width = 0;
  let height = 0;
  for (let p = 2; p < b.length;) {
    while (p < b.length && b[p] !== 0xff) p++;
    while (p < b.length && b[p] === 0xff) p++;
    const marker = b[p++];
    if (marker === undefined || marker === 0xd9 || marker === 0xda) break;
    // Stuffed zeros, restart markers and TEM have no length.
    if (marker <= 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc && p + 7 <= b.length) {
      height = Math.max(height, (b[p + 3]! << 8) | b[p + 4]!);
      width = Math.max(width, (b[p + 5]! << 8) | b[p + 6]!);
    }
    p += Math.max(2, ((b[p] ?? 0) << 8) | (b[p + 1] ?? 0));
  }
  return width > 0 && height > 0 ? { width, height } : null;
}

/** The size a WebP states: its canvas, or the frame header of a file without one. Null when there is none. */
function webpSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 25) return null;
  const text = String.fromCharCode(...b.subarray(0, 4), ...b.subarray(8, 16));
  if (text === 'RIFFWEBPVP8L') return b[20] === 0x2f ? { width: 1 + (b[21]! | ((b[22]! & 0x3f) << 8)), height: 1 + ((b[22]! >> 6) | (b[23]! << 2) | ((b[24]! & 0x0f) << 10)) } : null;
  // A lossless picture can take fewer bytes than the headers of the other two.
  if (b.length < 30) return null;
  if (text === 'RIFFWEBPVP8X') return { width: 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)), height: 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)) };
  if (text === 'RIFFWEBPVP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return { width: b[26]! | ((b[27]! & 0x3f) << 8), height: b[28]! | ((b[29]! & 0x3f) << 8) };
  return null;
}

/** Refuse, before it is decoded, a picture larger than its block, whose memory nothing has accounted for. Codecs pad a side to 16 pixels at most. */
function checkPicture(bytes: Uint8Array, comp: number, bw: number, bh: number): void {
  const kind = comp === 7 ? 'JPEG' : 'WebP';
  const size = comp === 7 ? jpegSize(bytes) : webpSize(bytes);
  if (!size) throw new GeoTiffError(`A ${kind} tile in the image could not be decoded.`);
  if (size.width > Math.ceil(bw / 16) * 16 || size.height > Math.ceil(bh / 16) * 16) {
    throw new GeoTiffError(`A ${kind} block in the image holds a picture of ${size.width} x ${size.height} pixels, larger than its ${bw} x ${bh} block; the file is damaged.`);
  }
}

async function decodeImageBlock(raw: Uint8Array, ifd: Ifd, comp: number, rowBytes: number, expected: number, spp: number, storedRows: number, decoder: TileImageDecoder): Promise<Uint8Array> {
  const tables = comp === 7 ? (ifd.get(T.JPEGTables)?.bytes ?? null) : null;
  const bytes = comp === 7 ? jpegWithTables(tables, raw) : raw;
  checkPicture(bytes, comp, rowBytes / spp, storedRows);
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

/** Reads the stored bytes of blocks. */
type BlockBytes = Pick<TiffReader, 'bytes'>;

/** Most spare bytes between two blocks fetched in one read; some writers put a few bytes around each block. */
export const JOINED_READ_GAP = 64;

/** True when the block `next` can be fetched in the same read, of at most `most` bytes, as the blocks from `start` to `end`. */
function joins(start: number, end: number, next: readonly [offset: number, count: number], most: number): boolean {
  return next[0] >= end && next[0] - end <= JOINED_READ_GAP && next[0] + next[1] - start <= most;
}

/**
 * Reads the blocks of a window one after another, fetching blocks that follow
 * each other in the file in one read of at most `most` bytes. `rangeOf` gives
 * the offset and byte count of the block that is read `i`th, or null when there
 * is none. One fetched run is held at a time, and each of its bytes is given out once.
 */
function joinedReads(r: BlockBytes, most: number, rangeOf: (i: number) => readonly [offset: number, count: number] | null): (i: number) => BlockBytes {
  let held: { at: number; end: number; bytes: Uint8Array } | null = null;
  return (i) => ({
    async bytes(offset, count, signal) {
      if (!held || offset < held.at || offset + count > held.end) {
        let end = offset + count;
        for (let j = i + 1; ; j++) {
          const next = rangeOf(j);
          if (!next || !joins(offset, end, next, most)) break;
          end = next[0] + next[1];
        }
        held = null;
        const bytes = await r.bytes(offset, end - offset, signal);
        held = { at: offset, end, bytes };
      }
      const start = held.bytes.length - (held.end - offset);
      const out = held.bytes.subarray(start, start + count);
      held.at = offset + count;
      return out;
    },
  });
}

/**
 * One strip or tile, decompressed to `expected` bytes. A block with byte count 0
 * is empty and reads as zeros here. A block that decodes to fewer bytes is refused.
 */
async function decodeBlock(r: BlockBytes, ifd: Ifd, le: boolean, offset: number, count: number, expected: number, bitsPerRowUnit: { rowBytes: number; spp: number; bps?: number; storedRows?: number }, decoder: TileImageDecoder = browserTileDecoder, signal?: AbortSignal): Promise<Uint8Array> {
  if (count === 0) return new Uint8Array(expected);
  const raw = await r.bytes(offset, count, signal);
  signal?.throwIfAborted();
  const comp = num(ifd, T.Compression, le, 1);
  if (comp === 7 || comp === 50001) {
    const { rowBytes, spp, storedRows = expected / rowBytes } = bitsPerRowUnit;
    return decodeImageBlock(raw, ifd, comp, rowBytes, expected, spp, storedRows, decoder);
  }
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
  /** The bytes of the sample that a block the file leaves out holds; zeros by default. */
  readonly empty?: Uint8Array;
  /** Fetch blocks that follow each other in the file in reads of up to this many bytes; each block on its own by default. */
  readonly joinBytes?: number;
  /** Returns a decoded block, named by `key`, from a store or by calling `load`. Its bytes are only read. */
  readonly blockOf?: (key: string, load: () => Promise<Uint8Array>) => Promise<Uint8Array>;
  /** True for a block that store holds, which a joined read leaves out. */
  readonly hasBlock?: (key: string) => boolean;
}

/** Decode the samples of one IFD, `bps` bytes each in file byte order, chunky. */
export async function decodeSamples(r: TiffReader, ifd: Ifd, le: boolean, width: number, height: number, spp: number, bps: number, o: SampleReadOptions = {}): Promise<Uint8Array> {
  const planar = num(ifd, T.PlanarConfig, le, 1) === 2 && spp > 1;
  const b = o.blocks ?? blocksOf(ifd, le, width, height);
  const win = o.window ?? { col: 0, row: 0, width, height };
  const out = new Uint8Array(win.width * win.height * spp * bps);
  const perPlane = blocksPerPlane(b, height);
  const planes = planar ? spp : 1;
  const unit = planar ? 1 : spp;
  if (b.offsets.length < perPlane * planes || b.counts.length < perPlane * planes) {
    throw new GeoTiffError('The image block table is shorter than the image.');
  }
  const right = win.col + win.width;
  const bottom = win.row + win.height;
  const rowBytes = b.bw * unit * bps;
  // Rows of an uncompressed strip can be read on their own.
  const rowsAlone = !b.tiled && b.compression === 1 && num(ifd, T.Predictor, le, 1) === 1;
  // A last strip can be stored with all of its rows.
  const declaredRows = b.tiled ? b.bh : num(ifd, T.RowsPerStrip, le, height);
  const storedRows = declaredRows * b.bw <= FULL_STRIP_MAX_PIXELS ? Math.max(b.bh, declaredRows) : b.bh;
  /** Where block (tx, ty) of plane `p` meets the window, and the rows of it to read. */
  const blockAt = (p: number, ty: number, tx: number) => {
    const k = p * perPlane + ty * b.across + tx;
    const by = ty * b.bh;
    const stored = b.tiled ? b.bh : Math.min(b.bh, height - by);
    const y0 = Math.max(by, win.row);
    const y1 = Math.min(by + stored, height, bottom);
    const counted = b.counts.at(k);
    const partial = rowsAlone && y1 - y0 < stored && counted >= rowBytes * stored;
    const first = partial ? y0 : by;
    const rows = partial ? y1 - y0 : stored;
    const expected = rowBytes * rows;
    return { key: `${k}:${first}:${rows}`, y0, y1, first, expected, offset: b.offsets.at(k) + (first - by) * rowBytes, count: partial ? expected : counted };
  };
  const ty0 = Math.floor(win.row / b.bh);
  const tx0 = b.tiled ? Math.floor(win.col / b.bw) : 0;
  const down = Math.ceil(bottom / b.bh) - ty0;
  const wide = Math.ceil(right / b.bw) - tx0;
  const skipped = (p: number): boolean => planar && o.planes !== undefined && !o.planes.has(p);
  const joined = o.joinBytes
    ? joinedReads(r, o.joinBytes, (i) => {
        const p = Math.floor(i / (down * wide));
        if (p >= planes || skipped(p)) return null;
        const { key, offset, count } = blockAt(p, ty0 + (Math.floor(i / wide) % down), tx0 + (i % wide));
        return count > 0 && !o.hasBlock?.(key) ? [offset, count] : null;
      })
    : null;
  for (let p = 0; p < planes; p++) {
    if (skipped(p)) continue;
    for (let ty = ty0; ty * b.bh < bottom; ty++) {
      for (let tx = tx0; tx * b.bw < right; tx++) {
        o.signal?.throwIfAborted();
        const { key, y0, y1, first, expected, offset, count } = blockAt(p, ty, tx);
        const bx = tx * b.bw;
        const x0 = Math.max(bx, win.col);
        const x1 = Math.min(bx + b.bw, width, right);
        if (o.maxBlockBytes !== undefined && Math.max(expected, count) > o.maxBlockBytes) {
          throw new GeoTiffError(`The image has a strip or tile over ${Math.floor(o.maxBlockBytes / 1048576)} MiB, which OLV does not read in windows. Store it in tiles of 256 or 512 pixels.`);
        }
        const from = joined ? joined((p * down + ty - ty0) * wide + tx - tx0) : r;
        const load = async (): Promise<Uint8Array> => {
          const block = await decodeBlock(from, ifd, le, offset, count, expected, { rowBytes, spp: unit, bps, storedRows }, o.decoder, o.signal);
          if (count === 0 && o.empty?.some((x) => x !== 0)) for (let i = 0; i < expected; i++) block[i] = o.empty[i % bps]!;
          return block;
        };
        const data = await (o.blockOf ? o.blockOf(key, load) : load());
        const w = x1 - x0;
        for (let y = y0; y < y1; y++) {
          const src = (y - first) * rowBytes + (x0 - bx) * unit * bps;
          const at = (y - win.row) * win.width + (x0 - win.col);
          const dst = at * spp * bps;
          if (planar) {
            for (let x = 0; x < w; x++) for (let q = 0; q < bps; q++) out[dst + (x * spp + p) * bps + q] = data[src + x * bps + q]!;
          } else out.set(data.subarray(src, src + w * spp * bps), dst);
          if (o.absent && count === 0) o.absent.fill(1, at, at + w);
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
  /** As in {@link SampleReadOptions}. */
  readonly joinBytes?: number;
  /** Returns block `k` decoded, from a cache or by calling `load`. */
  readonly blockOf?: (k: number, load: () => Promise<Uint8Array>) => Promise<Uint8Array>;
  /** True for a block that cache holds, which a joined read leaves out. */
  readonly hasBlock?: (k: number) => boolean;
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
  const ty0 = Math.floor(footprint(win.row, mh, height)[0] / b.bh);
  const tx0 = b.tiled ? Math.floor(footprint(win.col, mw, width)[0] / b.bw) : 0;
  const wide = Math.ceil(srcRight / b.bw) - tx0;
  const joined = o.joinBytes
    ? joinedReads(r, o.joinBytes, (i) => {
        const ty = ty0 + Math.floor(i / wide);
        const k = ty * b.across + tx0 + (i % wide);
        return ty * b.bh < srcBottom && b.counts.at(k) > 0 && !o.hasBlock?.(k) ? [b.offsets.at(k), b.counts.at(k)] : null;
      })
    : null;
  for (let ty = ty0; ty * b.bh < srcBottom; ty++) {
    for (let tx = tx0; tx * b.bw < srcRight; tx++) {
      o.signal?.throwIfAborted();
      const k = ty * b.across + tx;
      const bx = tx * b.bw;
      const by = ty * b.bh;
      const bh = b.tiled ? b.bh : Math.min(b.bh, mh - by);
      if (reduced && Math.max(rowBytes * bh, b.counts.at(k)) > MAX_MASK_BLOCK_BYTES) throw new GeoTiffError(MASK_BLOCK_TOO_LARGE);
      const load = (): Promise<Uint8Array> => decodeBlock(joined ? joined((ty - ty0) * wide + tx - tx0) : r, ifd, le, b.offsets.at(k), b.counts.at(k), rowBytes * bh, { rowBytes, spp: 1 }, undefined, o.signal);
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

/** Most blocks of `block` mask pixels that one window meets along an axis, for windows laid end to end over `side` image pixels. */
function maskBlocksAcross(window: number, side: number, maskSide: number, block: number): number {
  const all = Math.ceil(maskSide / block);
  if (window >= side) return all;
  const per = (window * maskSide) / side;
  if (Number.isInteger(per) && (per % block === 0 || block % per === 0)) return Math.max(1, per / block);
  return Math.min(all, Math.ceil(per / block) + 1);
}

/** The mask blocks, as [first, end), under each window along an axis. A window that meets the same ones as the window before it is left out. */
function maskSpans(window: number, side: number, maskSide: number, block: number): Array<readonly [number, number]> {
  const spans: Array<readonly [number, number]> = [];
  for (let at = 0; at < side; at += window) {
    const first = Math.floor(footprint(at, maskSide, side)[0] / block);
    const end = Math.ceil(footprint(Math.min(at + window, side) - 1, maskSide, side)[1] / block);
    const last = spans.at(-1);
    if (last?.[0] !== first || last[1] !== end) spans.push([first, end]);
  }
  return spans;
}

/**
 * How the mask blocks under one window are fetched, for an image of `width` x
 * `height` cut into windows of one size from its top-left corner: the bytes of a
 * joined read, at most `most` and 0 when no window meets two blocks, and whether
 * a window takes more than `limit` reads.
 */
export function maskReadsOf(mask: ImageIfd, b: Blocks, width: number, height: number, window: { readonly width: number; readonly height: number }, most: number, limit: number): { readonly joinBytes: number; readonly tooMany: boolean } {
  const blocks = maskBlocksAcross(window.width, width, mask.width, b.bw) * maskBlocksAcross(window.height, height, mask.height, b.bh);
  const joinBytes = blocks > 1 ? Math.min(most, blocks * (b.counts.largest() + JOINED_READ_GAP)) : 0;
  return { joinBytes, tooMany: blocks > limit && takesMoreReads() };

  function takesMoreReads(): boolean {
    const across = maskSpans(window.width, width, mask.width, b.bw);
    for (const [ty0, ty1] of maskSpans(window.height, height, mask.height, b.bh)) {
      for (const [tx0, tx1] of across) {
        let reads = 0;
        let start = 0;
        let end = -Infinity;
        for (let ty = ty0; ty < ty1; ty++) {
          for (let tx = tx0; tx < tx1; tx++) {
            const k = ty * b.across + tx;
            const block = [b.offsets.at(k), b.counts.at(k)] as const;
            if (block[1] === 0) {
              end = -Infinity;
              continue;
            }
            if (!joins(start, end, block, joinBytes)) {
              reads++;
              start = block[0];
            }
            end = block[0] + block[1];
          }
        }
        if (reads > limit) return true;
      }
    }
    return false;
  }
}

const MASK_BLOCK_TOO_LARGE = 'The image mask has a strip or tile over 64 MiB.';

/** Refuse a mask whose block table does not cover it. */
function checkMaskTable(b: Blocks, height: number): void {
  const blocks = blocksPerPlane(b, height);
  if (b.offsets.length < blocks || b.counts.length < blocks) throw new GeoTiffError('The image mask block table is shorter than the mask.');
}

/** The block table of a mask. Refuses, before any block is read, an unsupported layout, a short table and a block over the limit. */
export function checkMaskBlocks(mask: ImageIfd, le: boolean): Blocks {
  checkMask(mask.ifd, le);
  const b = blocksOf(mask.ifd, le, mask.width, mask.height);
  checkMaskTable(b, mask.height);
  const decoded = Math.ceil(b.bw / 8) * Math.min(b.bh, b.tiled ? b.bh : mask.height);
  if (Math.max(decoded, b.counts.largest()) > MAX_MASK_BLOCK_BYTES) throw new GeoTiffError(MASK_BLOCK_TOO_LARGE);
  return b;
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
  const n = img.width * img.height;
  const absent = isWideAlpha(spec) ? new Uint8Array(n) : undefined;
  const raw = await decodeSamples(r, img.ifd, le, img.width, img.height, spec.spp, spec.depth / 8, { signal: opts.signal, decoder: opts.tileDecoder, empty: emptySample(spec), ...(absent ? { absent } : {}) });
  const { visible, reason: maskNotApplied } = await maskFor(r, all, img, le, opts.signal);
  const alpha = absent ? readingOfAlpha(statedAlphaMax(all[0]!.ifd, le, spec.alphaSample), largestAlpha(spec, raw, n, visible, absent)) : null;
  const { rgba, stretch } = composeRgba(alpha ? { ...spec, alphaMax: alpha.max } : spec, raw, n, visible);
  return {
    width: img.width,
    height: img.height,
    rgba,
    transform: levelTransform(info, img),
    ...(spec.depth === 8 ? {} : { stretch: stretch ?? { low: 0, high: 0 } }),
    ...(maskNotApplied ? { maskNotApplied } : {}),
    ...(alpha?.note ? { alphaNote: alpha.note } : {}),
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
  /** The alpha value that is opaque in unsigned 16-bit samples; 65535 when absent. See {@link readingOfAlpha}. */
  readonly alphaMax?: AlphaMax;
  readonly depth: number;
  /** TIFF SampleFormat: 1 unsigned, 2 signed, 3 floating point. */
  readonly format: number;
  readonly le: boolean;
  /** The sample values that are NoData; compare with {@link isNoData}. */
  readonly noData: readonly number[];
  /** The value of the samples in a block the file leaves out. */
  readonly emptyValue: number;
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
  const format = (nums(ifd, T.SampleFormat, le) ?? [1])[0]!;
  const alphaAt = extra.findIndex((x) => x === 1 || x === 2);
  return {
    spp,
    photometric,
    colorBands,
    alphaSample: alphaAt >= 0 ? declaredBands + alphaAt : -1,
    depth,
    format,
    le,
    ...noDataOf(noData, depth, format),
    palette: photometric === 3 ? nums(ifd, T.ColorMap, le) : null,
  };
}

/**
 * RGBA for `n` pixels of chunky samples. 16-bit and floating-point samples are
 * drawn with `fixed`, or with limits taken from these pixels; `stretch` is the
 * one used, null when no pixel holds a value to draw.
 */
export function composeRgba(spec: DisplaySpec, raw: Uint8Array, n: number, visible: Uint8Array | null, fixed?: Stretch): { rgba: Uint8ClampedArray<ArrayBuffer>; stretch: Stretch | null } {
  const { spp, photometric, colorBands, alphaSample, palette } = spec;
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
    } else if (spec.noData.length > 0) {
      let all = true;
      for (let k = 0; k < colorBands; k++) if (!isNoData(spec, samples[s + k]!)) all = false;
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

/** The value that is opaque in a 16-bit alpha band. */
export type AlphaMax = 255 | 65535;

/** An alpha band whose samples are unsigned 16-bit, so what is opaque has to be decided. */
export function isWideAlpha(spec: Pick<DisplaySpec, 'alphaSample' | 'spp' | 'depth' | 'format'>): boolean {
  return spec.depth === 16 && spec.format === 1 && spec.alphaSample >= 0 && spec.alphaSample < spec.spp;
}

/**
 * The largest value the first image states for sample `sample`, or null: the
 * MaxSampleValue and SMaxSampleValue tags, and the band maximum in the GDAL
 * metadata. 65535 in a tag is its default for 16-bit samples and states nothing.
 */
export function statedAlphaMax(ifd: Ifd, le: boolean, sample: number): number | null {
  const loaded = (tag: number): Entry | null => {
    const e = ifd.get(tag);
    return e && e.count > 0 && e.bytes.byteLength >= (TYPE_SIZE[e.type] ?? Infinity) * e.count ? e : null;
  };
  const stated: number[] = [];
  for (const tag of MAX_SAMPLE_TAGS) {
    const e = loaded(tag);
    const v = e && e.type !== 2 && sample < e.count ? valueAt(viewOf(e), e.type, sample, le) : null;
    if (v !== null && v !== 65535) stated.push(v);
  }
  const xml = loaded(GDAL_METADATA);
  if (xml) {
    for (const [, attributes, value] of new TextDecoder().decode(xml.bytes).matchAll(/<Item\s([^<>]*)>([^<]*)<\/Item>/g)) {
      if (/\bname="STATISTICS_MAXIMUM"/.test(attributes!) && new RegExp(`\\bsample="${sample}"`).test(attributes!) && value!.trim() !== '') stated.push(Number(value));
    }
  }
  const usable = stated.filter((v) => Number.isFinite(v) && v > 0);
  return usable.length > 0 ? Math.max(...usable) : null;
}

/** The largest 16-bit alpha value of the pixels that the file stores and the mask shows, or null when there is none. */
export function largestAlpha(spec: DisplaySpec, raw: Uint8Array, n: number, visible: Uint8Array | null, absent: Uint8Array | null): number | null {
  const get = sampleReader(spec, raw);
  let largest = -1;
  for (let p = 0; p < n; p++) {
    if (absent?.[p] || (visible && !visible[p])) continue;
    largest = Math.max(largest, get(p * spec.spp + spec.alphaSample));
  }
  return largest < 0 ? null : largest;
}

/** Which 16-bit alpha value is opaque, and what the layer info says about it. */
export interface AlphaReading {
  readonly max: AlphaMax;
  readonly note: string | null;
}

/**
 * Decide the scale of a 16-bit alpha band, 65535 unless both hold:
 *
 * - no alpha value read is over 255;
 * - the file states 255 as the largest value or, where it states none, 255 is
 *   the largest value read.
 *
 * Every other reading leaves values up to 255 transparent. The note says when
 * 255 is taken as opaque, and when the values read leave their pixels
 * transparent.
 */
export function readingOfAlpha(stated: number | null, largest: number | null): AlphaReading {
  const small = largest === null || largest <= 255;
  if (small && stated === 255) return { max: 255, note: 'alpha read as 0 to 255, the largest value the file states for its 16-bit alpha' };
  if (stated === null && largest === 255) return { max: 255, note: 'alpha read as 0 to 255: the largest 16-bit alpha value read is 255' };
  if (largest === 0) return { max: 65535, note: 'every alpha value read is 0, so those pixels are transparent' };
  if (small && largest !== null) return { max: 65535, note: `the 16-bit alpha values read are at most ${largest} of 65,535, so those pixels are transparent` };
  return { max: 65535, note: null };
}

/**
 * An alpha sample as a byte. 8-bit alpha is kept, and a 16-bit unsigned one
 * keeps its high byte, or is kept up to 255 where 255 is opaque. A signed or floating-point alpha does not state its scale
 * (GDAL writes Float32 as 0 to 255, others as 0 to 1): zero, negative and
 * non-finite values are transparent, any other is opaque.
 */
export function alphaByteOf(spec: Pick<DisplaySpec, 'depth' | 'format' | 'alphaMax'>, a: number): number {
  if (spec.depth === 8) return a;
  if (spec.depth === 16 && spec.format === 1) return spec.alphaMax === 255 ? Math.min(a, 255) : a >> 8;
  return a > 0 && Number.isFinite(a) ? 255 : 0;
}

/**
 * The samples that are NoData, and the sample a block the file leaves out
 * holds: NoData as GDAL fills it, clamped to the sample type, or 0.
 *
 * Writers print NoData as a rounded decimal. A Float32 sample is NoData when it
 * is the Float32 nearest to that decimal, or when it is the lowest or highest
 * Float32 and the decimal is that limit rounded or cut to the digits it has.
 * `-3.40282e+38` is such a decimal and also has a nearest Float32 of its own,
 * so it stands for both. No other sample is NoData, however close it is. NaN
 * and infinite samples hold no value in any image, so they are not listed.
 */
function noDataOf(noData: number | null, depth: number, format: number): { noData: readonly number[]; emptyValue: number } {
  if (noData === null) return { noData: [], emptyValue: 0 };
  if (depth !== 32) {
    const low = format === 2 ? -(2 ** (depth - 1)) : 0;
    return { noData: [noData], emptyValue: Number.isNaN(noData) ? 0 : Math.max(low, Math.min(low + 2 ** depth - 1, Math.round(noData))) };
  }
  const nearest = Math.fround(noData);
  const values = [nearest].filter(Number.isFinite);
  const limit = Math.sign(noData) * FLOAT32_MAX;
  if (!values.includes(limit) && shortensFloat32Max(Math.abs(noData))) values.push(limit);
  return { noData: values, emptyValue: nearest };
}

/** The one test for a NoData sample, used for drawing, for the stretch and for validity. */
export function isNoData(spec: Pick<DisplaySpec, 'noData'>, x: number): boolean {
  return x === spec.noData[0] || x === spec.noData[1];
}

/** The bytes of a sample in a block the file leaves out, in file byte order. */
export function emptySample(spec: Pick<DisplaySpec, 'emptyValue' | 'depth' | 'format' | 'le'>): Uint8Array {
  const out = new Uint8Array(spec.depth / 8);
  const v = new DataView(out.buffer);
  if (spec.depth === 8) v.setUint8(0, spec.emptyValue);
  else if (spec.depth === 32) v.setFloat32(0, spec.emptyValue, spec.le);
  else if (spec.format === 2) v.setInt16(0, spec.emptyValue, spec.le);
  else v.setUint16(0, spec.emptyValue, spec.le);
  return out;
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
        if (hidden[p]) bytes[i] = 0;
        else bytes[i] = scale === 0 ? 128 : Math.max(0, Math.min(255, Math.round((get(i) - low) * scale)));
      } else {
        bytes[i] = alphaByteOf(spec, get(i));
      }
    }
  }
  return { bytes, hidden, stretch };
}

/** 1 for each pixel that is masked, transparent, not finite in a colour band, or NoData in all of them. */
function hiddenPixels(spec: DisplaySpec, get: (i: number) => number, n: number, visible: Uint8Array | null): Uint8Array {
  const { spp, colorBands, alphaSample } = spec;
  const hasAlpha = alphaSample >= 0 && alphaSample < spp;
  const hidden = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    if ((visible && !visible[p]) || (hasAlpha && alphaByteOf(spec, get(p * spp + alphaSample)) === 0)) {
      hidden[p] = 1;
      continue;
    }
    let allNoData = spec.noData.length > 0;
    let bad = false;
    for (let k = 0; k < colorBands; k++) {
      const x = get(p * spp + k);
      if (!Number.isFinite(x)) bad = true;
      if (!isNoData(spec, x)) allNoData = false;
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
  if (min > max) return null;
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
