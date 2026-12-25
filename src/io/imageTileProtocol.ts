/**
 * imageTileProtocol.ts: what the image tile worker is asked and answers, and
 * the memory one drawn window needs. Types and arithmetic only.
 */
import type { Affine, PixelWindow, Stretch } from './geotiffRead';
import type { CrsInfo } from './crs';

/** One resolution, cut into the windows it is drawn in. */
export interface TileLevel {
  readonly ifd: number;
  readonly width: number;
  readonly height: number;
  /** Window size: whole blocks, or a part of a block over 512 pixels. */
  readonly tileWidth: number;
  readonly tileHeight: number;
  /** Windows within one group rectangle need the same stored blocks; the group is one window where windows are whole blocks. */
  readonly groupWidth: number;
  readonly groupHeight: number;
  /** Most blocks the windows of one group meet. */
  readonly groupBlocks: number;
  /** How blocks are stored: as the samples are, compressed, or as JPEG or WebP, which the browser's image decoder reads. */
  readonly storage: 'raw' | 'packed' | 'picture';
  /** Bytes of one decoded block and of the largest stored one. */
  readonly blockBytes: number;
  readonly largestStoredBlock: number;
  readonly maskBlockBytes: number;
  /** Most bytes of one read that fetches several stored blocks; absent when each is read on its own. */
  readonly joinedReadBytes?: number;
  readonly maskNotApplied?: string;
}

/** An image opened for drawing in windows. Plain data, so it crosses to the page. */
export interface TiledImageInfo {
  readonly width: number;
  readonly height: number;
  readonly transform: Affine | null;
  readonly crs: CrsInfo | null;
  readonly samplesPerPixel: number;
  readonly bytesPerSample: number;
  /** True for 16-bit and floating-point samples, which are drawn with a stretch. */
  readonly stretched: boolean;
  /** How a 16-bit alpha band was read, when that has to be said. */
  readonly alphaNote?: string;
  /** Decoded mask blocks the worker keeps between reads while the image is open. */
  readonly keptBytes: number;
  /** Full resolution first. */
  readonly levels: readonly TileLevel[];
  /** False when a remote server gave neither an ETag nor a modification date to compare. */
  readonly versionChecked: boolean;
}

export type TileSource = { readonly file: File } | { readonly url: string };
export type TileWindow = PixelWindow & { readonly ifd: number };

export type TileRequest =
  | { readonly kind: 'open'; readonly session: string; readonly source: TileSource }
  | { readonly kind: 'windows'; readonly session: string; readonly windows: readonly TileWindow[]; readonly stretch: Stretch | null }
  | { readonly kind: 'stretch'; readonly session: string; readonly window: TileWindow };

export type TileMessage =
  | (TileRequest & { readonly id: number })
  | { readonly kind: 'cancel'; readonly id: number }
  | { readonly kind: 'close'; readonly session: string };

export interface DrawnWindow {
  readonly rgba: Uint8ClampedArray<ArrayBuffer>;
  /** The stretch drawn with; null for 8-bit samples and for a window with no value to draw. */
  readonly stretch: Stretch | null;
}

export type TileReply =
  | { readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly id: number; readonly ok: false; readonly code: string; readonly error: string };

export class TileReadError extends Error {
  /** `aborted`, `file` for a file the reader refuses, a range read code such as `resource-changed`, or `failed`. */
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'TileReadError';
    this.code = code;
  }
}

/** Bytes a drawn window keeps: its pixels in memory, and its texture with mipmaps (a third more). */
export function residentBytes(width: number, height: number): number {
  return width * height * 4 + Math.ceil((width * height * 16) / 3);
}

/** The size of a window. */
export type TileSize = Pick<PixelWindow, 'width' | 'height'>;

/**
 * Most bytes held at once while windows of one group are read and drawn: the
 * stored block and the copies its decoder takes, the neighbouring blocks fetched
 * with it, the decoded blocks, the mask
 * block, the samples, masks and 8-bit copy of one window, and the pixels of all
 * of them. One window alone keeps one decoded block at a time; several keep
 * every block of their group until the last is drawn.
 */
export function windowPeakBytes(image: Pick<TiledImageInfo, 'samplesPerPixel' | 'bytesPerSample'>, level: TileLevel, windows: readonly TileSize[]): number {
  const { samplesPerPixel: spp, bytesPerSample: bps } = image;
  const kept = windows.length > 1 ? level.groupBlocks : 1;
  const blockPixels = level.blockBytes / (spp * bps);
  const stored = level.largestStoredBlock;
  // An uncompressed block is used as it was read.
  const scratch = {
    raw: Math.max(stored, level.blockBytes) * kept,
    packed: stored + level.blockBytes * kept,
    picture: stored * 3 + level.blockBytes * kept + blockPixels * 8,
  }[level.storage];
  let largest = 0;
  let pixels = 0;
  for (const { width, height } of windows) {
    largest = Math.max(largest, width * height);
    pixels += width * height;
  }
  return Math.ceil(scratch + (level.joinedReadBytes ?? 0) + level.maskBlockBytes + largest * (spp * bps + 3 + (bps > 1 ? spp : 0)) + pixels * 4);
}
