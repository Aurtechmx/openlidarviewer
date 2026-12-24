/**
 * rasterDisplay.ts: windows of an open raster as pixels to draw.
 *
 * Uses the same hidden-pixel, stretch and colour steps as the whole-image path
 * (`composeRgba`), so a window equals the same rectangle of the whole image
 * drawn with the same stretch.
 */
import { composeRgba, type PixelWindow, type Stretch } from './geotiffRead';
import type { DrawnWindow, TiledImageInfo, TileLevel } from './imageTileProtocol';
import { RASTER_BLOCK_MAX_BYTES, type OpenRaster, type RasterImage } from './rasterWindow';

/** Shortest side of a drawn window made of whole blocks. */
const TILE_MIN_SIDE = 256;
/** A block with a longer side is drawn in several windows, none longer than this. */
const TILE_MAX_SIDE = 512;

export async function drawWindow(raster: OpenRaster, window: PixelWindow & { readonly ifd: number }, stretch: Stretch | null, signal?: AbortSignal, shared?: Map<string, Uint8Array>): Promise<DrawnWindow> {
  const raw = await raster.readRawWindow(window, signal, shared);
  return composeRgba(raw.spec, raw.bytes, window.width * window.height, raw.visible, stretch ?? undefined);
}

/**
 * Draw windows of one image, each stored block they share decoded once. Without
 * a stretch, the first window that shows a value gives it to the ones after it.
 */
export async function drawWindows(raster: OpenRaster, windows: ReadonlyArray<PixelWindow & { readonly ifd: number }>, stretch: Stretch | null, signal?: AbortSignal): Promise<DrawnWindow[]> {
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

function levelOf(i: RasterImage): TileLevel | null {
  if (Math.max(i.blockBytes, i.largestStoredBlock) > RASTER_BLOCK_MAX_BYTES) return null;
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
    storage: i.compression === 1 ? 'raw' : i.compression === 7 || i.compression === 50001 ? 'picture' : 'packed',
    blockBytes: i.blockBytes,
    largestStoredBlock: i.largestStoredBlock,
    maskBlockBytes: i.maskBlockBytes,
    ...(i.maskNotApplied ? { maskNotApplied: i.maskNotApplied } : {}),
  };
}

/** What the page needs to place an open raster and to ask for its windows. */
export function tiledImageInfo(raster: OpenRaster, versionChecked: boolean): TiledImageInfo {
  const m = raster.metadata;
  return {
    width: m.width,
    height: m.height,
    transform: m.transform,
    crs: m.crs,
    samplesPerPixel: m.samplesPerPixel,
    bytesPerSample: m.bytesPerSample,
    stretched: m.sampleType !== 'uint8',
    keptBytes: m.maskCacheBytes,
    levels: m.images.map(levelOf).filter((l) => l !== null),
    versionChecked,
  };
}
