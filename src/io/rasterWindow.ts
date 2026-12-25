/**
 * rasterWindow.ts: read rectangles of a GeoTIFF over any range source.
 *
 * `openRaster` reads the directory chain once and checks it. After that
 * `readRasterWindow` reads only the strips or tiles that meet the rectangle,
 * and the internal mask blocks over them, and returns the samples as they are
 * stored, one typed array per band, with one validity byte per pixel. Nothing
 * is stretched, rescaled or coloured here; `rasterDisplay.ts` does that for
 * drawing. Strips work too, and an uncompressed strip is read a few rows at a
 * time, so a large single-strip file needs no more memory than the window.
 *
 * No DOM. A read that returns fewer bytes than asked for fails.
 */
import {
  alphaByteOf,
  blocksOf,
  checkMaskBlocks,
  checkSupported,
  decodeMask,
  decodeSamples,
  displaySpecOf,
  emptySample,
  GeoTiffError,
  isNoData,
  isWideAlpha,
  levelTransform,
  maskReadsOf,
  maskSourceOf,
  readTiffDirectory,
  sampleReader,
  statedAlphaMax,
  TiffReader,
  type Affine,
  type Blocks,
  type DisplaySpec,
  type GeoTiffInfo,
  type ImageIfd,
  type PixelWindow,
  type TiffBytes,
  type TiffDeclarations,
  type TileImageDecoder,
} from './geotiffRead';
import type { RangeSource } from './range/RangeSource';

/** Most bytes of one strip or tile, stored or decoded. */
export const RASTER_BLOCK_MAX_BYTES = 64 * 1024 * 1024;
/** Most bytes of samples one window returns. */
export const RASTER_WINDOW_MAX_BYTES = 256 * 1024 * 1024;
/** Decoded mask blocks kept per raster, so neighbouring windows do not read one again. */
export const RASTER_MASK_CACHE_BYTES = 4 * 1024 * 1024;

export type RasterSampleType = 'uint8' | 'uint16' | 'int16' | 'float32';
export type RasterSamples = Uint8Array | Uint16Array | Int16Array | Float32Array;

/** One resolution of the raster. */
export interface RasterImage {
  /** Directory index in the file; names the image in a window request. */
  readonly ifd: number;
  readonly width: number;
  readonly height: number;
  readonly tiled: boolean;
  /** Tile size, or the image width and rows per strip. */
  readonly blockWidth: number;
  readonly blockHeight: number;
  /** Block tables the image has: one per band when the bands are stored in separate planes, else 1. */
  readonly planes: number;
  /** Bytes of one decoded block, all its bands. */
  readonly blockBytes: number;
  /** The largest block as stored. */
  readonly largestStoredBlock: number;
  /** TIFF Compression; an overview can use another one than the full image. */
  readonly compression: number;
  /** Bytes of the largest mask block read for this image, stored and decoded together; 0 without a mask. */
  readonly maskBlockBytes: number;
  /** Why the file's internal mask is not applied to this image; absent when it is, or when there is none. */
  readonly maskNotApplied?: string;
}

export interface RasterMetadata extends Omit<GeoTiffInfo, 'images'> {
  readonly sampleType: RasterSampleType;
  readonly bytesPerSample: number;
  /** Index of the alpha band, or null. */
  readonly alphaBand: number | null;
  /** The largest value the file states for a 16-bit alpha band, or null. */
  readonly statedAlphaMax: number | null;
  /** False for JPEG and WebP, whose samples can differ from the ones that were compressed. */
  readonly lossless: boolean;
  /** Strips or tiles that follow each other in the file can be fetched in one read; see `joinBytes`. */
  readonly joinsReads: boolean;
  /** Most bytes of decoded mask blocks kept between reads, until `close`. */
  readonly maskCacheBytes: number;
  /** Full resolution first, then the overviews that hold the same bands and sample type, by decreasing size. */
  readonly images: readonly RasterImage[];
  /** Present when the raster was opened with `declarations`. */
  readonly declarations?: TiffDeclarations;
}

export interface RasterWindowRequest extends PixelWindow {
  readonly ifd: number;
  /** Band indexes from 0, in the order to return them; all bands by default. */
  readonly bands?: readonly number[];
}

export interface RasterWindow extends PixelWindow {
  readonly ifd: number;
  readonly bands: readonly number[];
  /** The stored samples of each band asked for, row by row from the top-left. */
  readonly samples: readonly RasterSamples[];
  /**
   * 1 for a pixel that holds a value, else 0. A pixel holds none when the file
   * stores no block for it, the internal mask or the alpha band hides it, a
   * band asked for is not finite, or every band asked for is NoData. The
   * alpha band holds no value, so it takes no part in the last two tests.
   */
  readonly valid: Uint8Array;
  /** 1 where the file stores no block, so the sample reads as NoData, or as zero without a NoData tag; null when every pixel is stored. */
  readonly absent: Uint8Array | null;
  /** Window pixel corner to map; null without georeferencing. */
  readonly transform: Affine | null;
}

/** A window before any band is separated: what the display conversion works from. */
export interface RawWindow {
  /** Chunky samples in file byte order. */
  readonly bytes: Uint8Array;
  readonly spec: DisplaySpec;
  /** 1 where the internal mask shows the pixel; null without a mask. */
  readonly visible: Uint8Array | null;
  readonly absent: Uint8Array | null;
}

/** How the internal mask over an image is read, window by window. */
export interface MaskReads {
  /** The mask is larger than the image and is reduced onto it. */
  readonly reduced: boolean;
  readonly blockWidth: number;
  readonly blockHeight: number;
  /** Most bytes of one read of neighbouring mask blocks; 0 when a window meets one block only. */
  readonly joinBytes: number;
  /** One window can take more reads than the limit given. */
  readonly tooMany: boolean;
}

/** A window of every band; `withoutMask` leaves the internal mask unread. */
export interface RawWindowRequest extends PixelWindow {
  readonly ifd: number;
  readonly joinBytes?: number;
  readonly withoutMask?: boolean;
}

export interface OpenRaster {
  /** Unique among the rasters opened in this page or worker. */
  readonly id: string;
  readonly metadata: RasterMetadata;
  readRasterWindow(request: RasterWindowRequest, signal?: AbortSignal): Promise<RasterWindow>;
  /**
   * Every band of a window, not separated or typed. Reads given the same
   * `shared` map, all of one image, decode a block they have in common once;
   * the map holds every block decoded for them. `joinBytes` is the most one
   * read of neighbouring blocks may take; it has no effect unless the raster
   * was opened with `joinReads`.
   */
  readRawWindow(request: RawWindowRequest, signal?: AbortSignal, shared?: Map<string, Uint8Array>): Promise<RawWindow>;
  /** The mask reads of image `ifd` cut into windows of this size from its top-left corner, each read at most `most` bytes; null without a mask. */
  maskReads(ifd: number, window: { readonly width: number; readonly height: number }, most: number, limit: number): MaskReads | null;
  /** Stop the reads in progress and let go of the source. Later reads are refused. */
  close(): Promise<void>;
}

export interface OpenRasterOptions {
  /** Decoder for JPEG and WebP blocks; the browser's by default. */
  readonly tileDecoder?: TileImageDecoder;
  /**
   * Read the directories in pieces of at least this many bytes, so a remote file
   * needs few requests. 0, the default, reads exactly the bytes each field needs.
   */
  readonly metadataReadBytes?: number;
  /** Most bytes of field values loaded from all directories together; 256 MiB by default. */
  readonly maxMetadataBytes?: number;
  /** Allow neighbouring strips or tiles to be fetched in one read, for a source where each read is a request. */
  readonly joinReads?: boolean;
  /** Read what the file states about its values (scale, offset, band unit, epoch) into `metadata.declarations`. */
  readonly declarations?: boolean;
}

interface Level {
  readonly image: ImageIfd;
  readonly info: RasterImage;
  readonly blocks: Blocks;
  readonly mask: { readonly image: ImageIfd; readonly blocks: Blocks; readonly reduced: boolean } | null;
  readonly spec: DisplaySpec;
  /** The file leaves out some of its blocks. */
  readonly sparse: boolean;
}

let opened = 0;

/** Serves reads from the last piece fetched, or fetches a new piece of at least `piece` bytes. */
function readAhead(source: TiffBytes, piece: number): TiffBytes {
  const kept: Array<{ at: number; bytes: Uint8Array }> = [];
  return {
    size: source.size,
    async read(offset, length, signal) {
      const hit = kept.find((k) => offset >= k.at && offset + length <= k.at + k.bytes.length);
      if (hit) return hit.bytes.subarray(offset - hit.at, offset - hit.at + length);
      const want = Math.min(source.size - offset, Math.max(length, piece));
      const bytes = await source.read(offset, want, signal);
      if (bytes.length < want) return bytes.subarray(0, Math.min(length, bytes.length));
      kept.push({ at: offset, bytes });
      if (kept.length > 4) kept.shift();
      return bytes.subarray(0, length);
    },
  };
}

/** `format` is the TIFF SampleFormat, 2 for signed integers. */
function sampleTypeOf(depth: number, format: number): RasterSampleType {
  if (depth === 8) return 'uint8';
  if (depth === 32) return 'float32';
  return format === 2 ? 'int16' : 'uint16';
}

/** Open a GeoTIFF for reading windows. The directory chain is read here, once. */
export async function openRaster(source: RangeSource, signal?: AbortSignal, options: OpenRasterOptions = {}): Promise<OpenRaster> {
  const size = await source.size();
  signal?.throwIfAborted();
  const bytes: TiffBytes = {
    size,
    read: async (offset, length, s) => new Uint8Array(await source.readRange(offset, length, s)),
  };
  const ahead = options.metadataReadBytes ?? 0;
  const directory = await readTiffDirectory(new TiffReader(ahead > 0 ? readAhead(bytes, ahead) : bytes), signal, options.maxMetadataBytes, options.declarations);
  signal?.throwIfAborted();
  const { le, images, info } = directory;
  const levels = new Map<number, Level>();
  const main = levelOf(images, images[0]!, le, info.noData);
  levels.set(0, main);
  for (const { ifd } of info.images.slice(1)) {
    const level = overviewOf(images, images[ifd]!, le, info.noData, main);
    if (level) levels.set(ifd, level);
  }
  const { depth, format, alphaSample, spp } = main.spec;
  const metadata: RasterMetadata = Object.freeze({
    ...info,
    transform: info.transform && Object.freeze({ ...info.transform }),
    crs: info.crs && Object.freeze({ ...info.crs }),
    sampleType: sampleTypeOf(depth, format),
    bytesPerSample: depth / 8,
    alphaBand: alphaSample >= 0 && alphaSample < spp ? alphaSample : null,
    statedAlphaMax: isWideAlpha(main.spec) ? statedAlphaMax(images[0]!.ifd, le, alphaSample) : null,
    lossless: info.compression !== 7 && info.compression !== 50001,
    joinsReads: options.joinReads === true,
    maskCacheBytes: maskCacheOf([...levels.values()]),
    images: Object.freeze([...levels.values()].map((l) => l.info)),
    ...(directory.declarations ? { declarations: Object.freeze(directory.declarations) } : {}),
  });
  return new Raster(new TiffReader(bytes), source, le, metadata, levels, options.tileDecoder);
}

/** The decoded size of the mask blocks that `levels` read, up to the most that are kept. */
function maskCacheOf(levels: readonly Level[]): number {
  const masks = new Map(levels.flatMap((l) => (l.mask ? [[l.mask.image.index, l.mask.blocks] as const] : [])));
  let bytes = 0;
  for (const b of masks.values()) {
    const block = Math.ceil(b.bw / 8) * b.bh;
    if (block <= RASTER_MASK_CACHE_BYTES) bytes += block * b.offsets.length;
  }
  return Math.min(RASTER_MASK_CACHE_BYTES, bytes);
}

/** Dimensions a window can address without losing an integer. */
function checkDimensions(img: ImageIfd, spp: number, bps: number): void {
  const { width, height } = img;
  const ok = Number.isSafeInteger(width) && Number.isSafeInteger(height) && width >= 1 && height >= 1 && Number.isSafeInteger(width * height * spp * bps);
  if (!ok) throw new GeoTiffError('The image dimensions are not valid.');
}

function levelOf(all: readonly ImageIfd[], img: ImageIfd, le: boolean, noData: number | null): Level {
  checkSupported(img.ifd, le);
  const spec = displaySpecOf(img.ifd, le, noData);
  const bps = spec.depth / 8;
  checkDimensions(img, spec.spp, bps);
  const blocks = blocksOf(img.ifd, le, img.width, img.height);
  if (![blocks.bw, blocks.bh].every((n) => Number.isSafeInteger(n) && n >= 1)) throw new GeoTiffError('The image block size is not valid.');
  const blockBytes = blocks.bw * blocks.bh * spec.spp * bps;
  if (!Number.isSafeInteger(blockBytes)) throw new GeoTiffError('The image block size is not valid.');
  const from = maskSourceOf(all, img);
  let mask: Level['mask'] = null;
  let maskNotApplied = from.reason;
  if (from.mask) {
    try {
      mask = { image: from.mask, blocks: checkMaskBlocks(from.mask, le), reduced: from.reduced };
    } catch (e) {
      // A mask of the image's own size that cannot be read refuses the image.
      if (!from.reduced) throw e;
      maskNotApplied = e instanceof GeoTiffError ? e.message : 'The image mask could not be read.';
    }
  }
  const info: RasterImage = Object.freeze({
    ifd: img.index,
    width: img.width,
    height: img.height,
    tiled: blocks.tiled,
    blockWidth: blocks.bw,
    blockHeight: blocks.bh,
    planes: blocks.planes,
    blockBytes,
    largestStoredBlock: blocks.counts.largest(),
    compression: blocks.compression,
    maskBlockBytes: mask ? Math.ceil(mask.blocks.bw / 8) * mask.blocks.bh + mask.blocks.counts.largest() : 0,
    ...(maskNotApplied ? { maskNotApplied } : {}),
  });
  return { image: img, info, blocks, mask, spec, sparse: blocks.counts.hasEmpty() };
}

/** An overview, or null when it cannot be read or does not hold the same bands as the full image. */
function overviewOf(all: readonly ImageIfd[], img: ImageIfd, le: boolean, noData: number | null, main: Level): Level | null {
  try {
    const level = levelOf(all, img, le, noData);
    const same = (['spp', 'photometric', 'alphaSample', 'depth', 'format'] as const).every((k) => level.spec[k] === main.spec[k]);
    return same ? level : null;
  } catch (e) {
    if (e instanceof GeoTiffError) return null;
    throw e;
  }
}

class Raster implements OpenRaster {
  readonly id = `raster-${++opened}`;
  readonly metadata: RasterMetadata;
  private readonly reader: TiffReader;
  private readonly source: RangeSource;
  private readonly le: boolean;
  private readonly levels: ReadonlyMap<number, Level>;
  private readonly decoder: TileImageDecoder | undefined;
  private readonly closing = new AbortController();
  /** Decoded mask blocks by directory and block, the least recently used first. */
  private readonly maskBlocks = new Map<string, Uint8Array>();
  private maskBytes = 0;

  constructor(reader: TiffReader, source: RangeSource, le: boolean, metadata: RasterMetadata, levels: ReadonlyMap<number, Level>, decoder: TileImageDecoder | undefined) {
    this.reader = reader;
    this.source = source;
    this.le = le;
    this.metadata = metadata;
    this.levels = levels;
    this.decoder = decoder;
  }

  async readRasterWindow(request: RasterWindowRequest, signal?: AbortSignal): Promise<RasterWindow> {
    const level = this.levelFor(request);
    const { spp } = level.spec;
    const bands = request.bands ?? Array.from({ length: spp }, (_, i) => i);
    if (bands.length === 0 || new Set(bands).size !== bands.length || !bands.every((b) => Number.isInteger(b) && b >= 0 && b < spp)) {
      throw new GeoTiffError(`The bands asked for are not among the image's ${spp}.`);
    }
    const needed = new Set(bands);
    if (this.metadata.alphaBand !== null) needed.add(this.metadata.alphaBand);
    const raw = await this.read(level, request, needed, signal);
    const { col, row, width, height, ifd } = request;
    const n = width * height;
    const get = sampleReader(level.spec, raw.bytes);
    const samples = bands.map((band) => {
      const out = this.newSamples(n);
      for (let i = 0; i < n; i++) out[i] = get(i * spp + band);
      return out;
    });
    const t = levelTransform(this.metadata, level.info);
    return {
      ifd,
      col,
      row,
      width,
      height,
      bands: [...bands],
      samples,
      valid: this.validityOf(level.spec, raw, samples.filter((_, i) => bands[i] !== this.metadata.alphaBand), get, n),
      absent: raw.absent,
      transform: t && { ...t, c: t.a * col + t.b * row + t.c, f: t.d * col + t.e * row + t.f },
    };
  }

  maskReads(ifd: number, window: { readonly width: number; readonly height: number }, most: number, limit: number): MaskReads | null {
    const level = this.levels.get(ifd);
    if (!level?.mask) return null;
    const { image, blocks, reduced } = level.mask;
    return { reduced, blockWidth: blocks.bw, blockHeight: blocks.bh, ...maskReadsOf(image, blocks, level.info.width, level.info.height, window, most, limit) };
  }

  async readRawWindow(request: RawWindowRequest, signal?: AbortSignal, shared?: Map<string, Uint8Array>): Promise<RawWindow> {
    const level = this.levelFor(request);
    return this.read(request.withoutMask ? { ...level, mask: null } : level, request, null, signal, shared, this.metadata.joinsReads ? request.joinBytes : undefined);
  }

  async close(): Promise<void> {
    if (this.closing.signal.aborted) return;
    this.closing.abort();
    this.maskBlocks.clear();
    this.maskBytes = 0;
    await this.source.close?.();
  }

  /** The image a request names, once its rectangle lies inside it. */
  private levelFor(w: PixelWindow & { readonly ifd: number }): Level {
    if (this.closing.signal.aborted) throw new GeoTiffError('The image is closed.');
    const level = this.levels.get(w.ifd);
    if (!level) throw new GeoTiffError(`The file has no image in directory ${w.ifd}.`);
    const { width, height } = level.info;
    const whole = [w.col, w.row, w.width, w.height].every(Number.isSafeInteger);
    if (!whole || w.col < 0 || w.row < 0 || w.width < 1 || w.height < 1 || w.width > width - w.col || w.height > height - w.row) {
      throw new GeoTiffError('The window lies outside the image.');
    }
    if (w.width * w.height * level.spec.spp * (level.spec.depth / 8) > RASTER_WINDOW_MAX_BYTES) {
      throw new GeoTiffError(`The window holds more than ${RASTER_WINDOW_MAX_BYTES / 1048576} MiB of samples. Read a smaller one.`);
    }
    return level;
  }

  private newSamples(n: number): RasterSamples {
    switch (this.metadata.sampleType) {
      case 'uint8': return new Uint8Array(n);
      case 'uint16': return new Uint16Array(n);
      case 'int16': return new Int16Array(n);
      default: return new Float32Array(n);
    }
  }

  /** Validity of each pixel; `values` are the bands asked for without the alpha band. */
  private validityOf(spec: DisplaySpec, raw: RawWindow, values: readonly RasterSamples[], get: (i: number) => number, n: number): Uint8Array {
    const alpha = this.metadata.alphaBand;
    const valid = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (raw.absent?.[i] || (raw.visible && !raw.visible[i])) continue;
      if (alpha !== null && alphaByteOf(spec, get(i * spec.spp + alpha)) === 0) continue;
      if (values.some((s) => !Number.isFinite(s[i]!))) continue;
      if (values.length > 0 && values.every((s) => isNoData(spec, s[i]!))) continue;
      valid[i] = 1;
    }
    return valid;
  }

  private async read(level: Level, w: PixelWindow, planes: ReadonlySet<number> | null, signal?: AbortSignal, shared?: Map<string, Uint8Array>, joinBytes?: number): Promise<RawWindow> {
    // Closing the raster stops the read as the caller's own signal does.
    const stop = new AbortController();
    const onAbort = (): void => stop.abort();
    if (signal?.aborted) stop.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    this.closing.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const { image, spec, blocks, mask, sparse } = level;
      const window = { col: w.col, row: w.row, width: w.width, height: w.height };
      const absent = sparse ? new Uint8Array(w.width * w.height) : undefined;
      const bytes = await decodeSamples(this.reader, image.ifd, this.le, image.width, image.height, spec.spp, spec.depth / 8, {
        signal: stop.signal,
        window,
        blocks,
        empty: emptySample(spec),
        maxBlockBytes: RASTER_BLOCK_MAX_BYTES,
        ...(joinBytes ? { joinBytes } : {}),
        ...(this.decoder ? { decoder: this.decoder } : {}),
        ...(planes ? { planes } : {}),
        ...(absent ? { absent } : {}),
        ...(shared
          ? {
              blockOf: async (key: string, load: () => Promise<Uint8Array>) => {
                const data = shared.get(key) ?? (await load());
                shared.set(key, data);
                return data;
              },
              hasBlock: (key: string) => shared.has(key),
            }
          : {}),
      });
      const visible = mask
        ? await decodeMask(this.reader, mask.image, this.le, image.width, image.height, {
            signal: stop.signal,
            window,
            blocks: mask.blocks,
            ...(joinBytes ? { joinBytes } : {}),
            blockOf: (k, load) => this.maskBlock(`${mask.image.index}:${k}`, load),
            hasBlock: (k) => this.maskBlocks.has(`${mask.image.index}:${k}`),
          })
        : null;
      stop.signal.throwIfAborted();
      return { bytes, spec, visible, absent: absent?.includes(1) ? absent : null };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.closing.signal.removeEventListener('abort', onAbort);
    }
  }

  private async maskBlock(key: string, load: () => Promise<Uint8Array>): Promise<Uint8Array> {
    const kept = this.maskBlocks.get(key);
    if (kept) {
      this.maskBlocks.delete(key);
      this.maskBlocks.set(key, kept);
      return kept;
    }
    const data = await load();
    if (this.closing.signal.aborted || data.length > RASTER_MASK_CACHE_BYTES || this.maskBlocks.has(key)) return data;
    // A part of a larger read is copied, so the cache holds no more than the bytes it counts.
    this.maskBlocks.set(key, data.length < data.buffer.byteLength ? data.slice() : data);
    this.maskBytes += data.length;
    for (const [old, bytes] of this.maskBlocks) {
      if (this.maskBytes <= RASTER_MASK_CACHE_BYTES) break;
      this.maskBlocks.delete(old);
      this.maskBytes -= bytes.length;
    }
    return data;
  }
}
