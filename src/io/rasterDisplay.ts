/**
 * rasterDisplay.ts: windows of an open raster as pixels to draw.
 *
 * Uses the same hidden-pixel, stretch and colour steps as the whole-image path
 * (`composeRgba`), so a window equals the same rectangle of the whole image
 * drawn with the same stretch.
 */
import { composeRgba, GeoTiffError, JOINED_READ_GAP, largestAlpha, readingOfAlpha, type AlphaReading, type PixelWindow, type Stretch } from './geotiffRead';
import type { DrawnWindow, TiledImageInfo, TileLevel } from './imageTileProtocol';
import { RASTER_BLOCK_MAX_BYTES, type OpenRaster, type RasterImage, type RawWindow } from './rasterWindow';

/** Shortest side of a drawn window made of whole blocks. */
const TILE_MIN_SIDE = 256;
/** A block with a longer side is drawn in several windows, none longer than this. */
const TILE_MAX_SIDE = 512;
/** Most bytes fetched in one read of neighbouring strips or tiles. */
const JOINED_READ_MAX_BYTES = 4 * 1024 * 1024;
/**
 * Most strips and tiles of a remote image read for one group of windows, since
 * each can take a request of its own: 256 one-row strips in 5 planes, or 16 x 16
 * tiles of 16 pixels, the smallest TIFF allows, in 5 planes.
 */
const REMOTE_GROUP_MAX_BLOCKS = 256 * 5;
/** Most requests for the internal mask under one window of a remote image. */
const REMOTE_MASK_MAX_READS = 1280;
/** Largest overview read whole to decide the scale of a 16-bit alpha band. */
const ALPHA_OVERVIEW_PIXELS = 512 * 1024;
/** Where windows are read for it when there is no such overview, as parts of the width and height. */
const ALPHA_WINDOWS_AT = [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]] as const;

type ImageWindow = PixelWindow & { readonly ifd: number };

/** How the 16-bit alpha band of a raster is drawn, once {@link readAlpha} has decided it. */
const alphaReadings = new WeakMap<OpenRaster, AlphaReading>();

/**
 * Decide the scale of a 16-bit alpha band, the same for every window, from what
 * the file states and the values of a small overview or of a few windows spread
 * over the image. Does nothing for any other raster.
 */
export async function readAlpha(raster: OpenRaster, signal?: AbortSignal): Promise<void> {
  const { alphaBand, sampleType, images, statedAlphaMax } = raster.metadata;
  const level = images.map((i) => levelOf(raster, i)).filter((l) => l !== null).at(-1);
  if (alphaBand === null || sampleType !== 'uint16' || !level) return;
  const { ifd, width, height, tileWidth, tileHeight } = level;
  const part = ([x, y]: readonly [number, number]): ImageWindow => {
    const col = Math.floor((x * width) / tileWidth) * tileWidth;
    const row = Math.floor((y * height) / tileHeight) * tileHeight;
    return { ifd, col, row, width: Math.min(tileWidth, width - col), height: Math.min(tileHeight, height - row) };
  };
  const windows = width * height <= ALPHA_OVERVIEW_PIXELS ? [{ ifd, col: 0, row: 0, width, height }] : ALPHA_WINDOWS_AT.map(part);
  let largest: number | null = null;
  for (const w of windows) {
    try {
      const raw = await rawWindow(raster, w, signal);
      const found = largestAlpha(raw.spec, raw.bytes, w.width * w.height, raw.visible, raw.absent);
      if (found !== null) largest = Math.max(largest ?? 0, found);
    } catch {
      // A part that cannot be read is reported where it is drawn.
      signal?.throwIfAborted();
    }
  }
  alphaReadings.set(raster, readingOfAlpha(statedAlphaMax, largest));
}

export async function drawWindow(raster: OpenRaster, window: ImageWindow, stretch: Stretch | null, signal?: AbortSignal, shared?: Map<string, Uint8Array>): Promise<DrawnWindow> {
  const raw = await rawWindow(raster, window, signal, shared);
  const alpha = alphaReadings.get(raster);
  return composeRgba(alpha ? { ...raw.spec, alphaMax: alpha.max } : raw.spec, raw.bytes, window.width * window.height, raw.visible, stretch ?? undefined);
}

function rawWindow(raster: OpenRaster, window: ImageWindow, signal?: AbortSignal, shared?: Map<string, Uint8Array>): Promise<RawWindow> {
  const image = raster.metadata.images.find((i) => i.ifd === window.ifd);
  const { joinBytes, maskNotApplied } = image ? readsOf(raster, image) : { joinBytes: 0, maskNotApplied: undefined };
  return raster.readRawWindow({ ...window, ...(joinBytes > 0 ? { joinBytes } : {}), ...(maskNotApplied ? { withoutMask: true } : {}) }, signal, shared);
}

/**
 * Draw windows of one image, each stored block they share decoded once. Without
 * a stretch, the first window that shows a value gives it to the ones after it.
 */
export async function drawWindows(raster: OpenRaster, windows: readonly ImageWindow[], stretch: Stretch | null, signal?: AbortSignal): Promise<DrawnWindow[]> {
  const shared = windows.length > 1 ? new Map<string, Uint8Array>() : undefined;
  const out: DrawnWindow[] = [];
  let using = stretch;
  for (const w of windows) {
    const drawn = await drawWindow(raster, w, using, signal, shared);
    using ??= drawn.stretch;
    out.push(drawn);
  }
  return out;
}

/** Window side, group side and the blocks a group meets, along one axis of an image of `side` pixels. */
function cut(block: number, side: number): { readonly window: number; readonly group: number; readonly blocks: number } {
  if (Math.min(block, side) <= TILE_MAX_SIDE) {
    const blocks = block >= side ? 1 : Math.ceil(TILE_MIN_SIDE / block);
    const window = Math.min(block * blocks, side);
    return { window, group: window, blocks };
  }
  if (block >= side) return { window: TILE_MAX_SIDE, group: side, blocks: 1 };
  // Equal parts of a block, so that no window meets two of them.
  for (let n = Math.ceil(block / TILE_MAX_SIDE); block / n >= TILE_MIN_SIDE / 2; n++) if (block % n === 0) return { window: block / n, group: block, blocks: 1 };
  return { window: TILE_MAX_SIDE, group: block, blocks: 2 };
}

/** Strips and tiles one group of windows meets, all planes counted. */
const storedBlocks = (i: RasterImage): number => cut(i.blockWidth, i.width).blocks * cut(i.blockHeight, i.height).blocks * i.planes;

/** How the windows of one resolution of a remote image are fetched. */
interface RemoteReads {
  /** Most bytes of one read of neighbouring blocks, of the image or of its mask; 0 when each block is read on its own. */
  readonly joinBytes: number;
  /** What would take too many requests; the resolution is then left out. */
  readonly tooMany?: 'image' | 'mask';
  /** Why a full-resolution mask is not reduced onto this image. */
  readonly maskNotApplied?: string;
  /** Size of a mask block, when `tooMany` is the mask. */
  readonly maskBlock?: string;
}

const LOCAL_READS: RemoteReads = { joinBytes: 0 };
/** Worked out once per image, since a mask can have a long block table. */
const remoteReads = new WeakMap<OpenRaster, Map<number, RemoteReads>>();

function readsOf(raster: OpenRaster, i: RasterImage): RemoteReads {
  if (!raster.metadata.joinsReads) return LOCAL_READS;
  let known = remoteReads.get(raster);
  if (!known) {
    known = new Map();
    remoteReads.set(raster, known);
  }
  let reads = known.get(i.ifd);
  if (!reads) {
    reads = remoteReadsOf(raster, i);
    known.set(i.ifd, reads);
  }
  return reads;
}

function remoteReadsOf(raster: OpenRaster, i: RasterImage): RemoteReads {
  const blocks = storedBlocks(i);
  if (blocks > REMOTE_GROUP_MAX_BLOCKS) return { joinBytes: 0, tooMany: 'image' };
  const joinBytes = blocks > 1 ? Math.min(JOINED_READ_MAX_BYTES, blocks * (i.largestStoredBlock + JOINED_READ_GAP)) : 0;
  const window = { width: cut(i.blockWidth, i.width).window, height: cut(i.blockHeight, i.height).window };
  const mask = raster.maskReads(i.ifd, window, JOINED_READ_MAX_BYTES, REMOTE_MASK_MAX_READS);
  if (!mask) return { joinBytes };
  if (!mask.tooMany) return { joinBytes: Math.max(joinBytes, mask.joinBytes) };
  if (!mask.reduced) return { joinBytes, tooMany: 'mask', maskBlock: `${mask.blockWidth} x ${mask.blockHeight}` };
  return { joinBytes, maskNotApplied: `One window would take over ${REMOTE_MASK_MAX_READS.toLocaleString('en-US')} requests for the image mask.` };
}

function storageOf(compression: number): TileLevel['storage'] {
  if (compression === 1) return 'raw';
  return compression === 7 || compression === 50001 ? 'picture' : 'packed';
}

function levelOf(raster: OpenRaster, i: RasterImage): TileLevel | null {
  if (Math.max(i.blockBytes, i.largestStoredBlock) > RASTER_BLOCK_MAX_BYTES) return null;
  const { joinBytes, tooMany, maskNotApplied = i.maskNotApplied } = readsOf(raster, i);
  if (tooMany) return null;
  const x = cut(i.blockWidth, i.width);
  const y = cut(i.blockHeight, i.height);
  return {
    ifd: i.ifd,
    width: i.width,
    height: i.height,
    tileWidth: x.window,
    tileHeight: y.window,
    groupWidth: x.group,
    groupHeight: y.group,
    groupBlocks: x.blocks * y.blocks,
    storage: storageOf(i.compression),
    blockBytes: i.blockBytes,
    largestStoredBlock: i.largestStoredBlock,
    maskBlockBytes: maskNotApplied ? 0 : i.maskBlockBytes,
    ...(joinBytes > 0 ? { joinedReadBytes: joinBytes } : {}),
    ...(maskNotApplied ? { maskNotApplied } : {}),
  };
}

/** What the page needs to place an open raster and to ask for its windows. Refuses a remote image whose every resolution needs too many requests. */
export function tiledImageInfo(raster: OpenRaster, versionChecked: boolean): TiledImageInfo {
  const m = raster.metadata;
  const full = m.images[0]!;
  if (m.images.every((i) => readsOf(raster, i).tooMany)) {
    const { tooMany, maskBlock } = readsOf(raster, full);
    const stored = tooMany === 'mask' ? `The image mask is stored in blocks of ${maskBlock} pixels, so each part of the image` : `The image is stored in blocks of ${full.blockWidth} x ${full.blockHeight} pixels, so each part of it`;
    throw new GeoTiffError(`${stored} would take thousands of requests. Store it in tiles of 256 or 512 pixels.`);
  }
  const alphaNote = alphaReadings.get(raster)?.note;
  return {
    width: m.width,
    height: m.height,
    ...(alphaNote ? { alphaNote } : {}),
    transform: m.transform,
    crs: m.crs,
    samplesPerPixel: m.samplesPerPixel,
    bytesPerSample: m.bytesPerSample,
    stretched: m.sampleType !== 'uint8',
    keptBytes: m.maskCacheBytes,
    levels: m.images.map((i) => levelOf(raster, i)).filter((l) => l !== null),
    versionChecked,
  };
}
