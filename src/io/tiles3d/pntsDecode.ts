/**
 * pntsDecode.ts — decode a `.pnts` tile body into the streaming pipeline's
 * chunk shape.
 *
 * The streaming scheduler is format-neutral about decoding: it obtains an
 * opaque metadata object from the source and hands it, with the tile bytes, to
 * an injected {@link ChunkDecoder}. COPC and EPT both hand it LAS chunk
 * metadata. A `.pnts` body carries none of that, so this module supplies its
 * own metadata shape and its own decoder.
 *
 * WHAT A PNTS TILE DOES NOT CARRY, and what the chunk therefore omits:
 * intensity, classification, return number, return count and GPS time. A point
 * tile has none of them, and `DecodedChunk` makes every measured channel
 * optional, so this decoder allocates nothing for them. A zero is not a
 * reading: zero classification is "never classified" and zero intensity is not
 * a measured zero, so an absent channel and a zero-filled one must stay
 * distinguishable. A source backed by these tiles also advertises only the
 * colour modes the format actually carries, so nothing offers to paint a scan
 * by a channel that holds no information. `tests/pntsDecode.test.ts` pins both.
 *
 * WHAT IT CAN CARRY, beyond position and colour: surface normals, from either a
 * float32 `NORMAL` or an oct-encoded `NORMAL_OCT16P` accessor. `parsePnts` has
 * always read them; they now cross into the chunk, so the normals shading path,
 * the point inspector and the resident-snapshot export reach a streamed tileset
 * the same way they reach a static cloud.
 *
 * A Draco-compressed tile (3DTILES_draco_point_compression) decodes before
 * the steps below. In a page the stream decodes in the layer's Draco worker,
 * started on the layer's first Draco tile and closed by {@link
 * PntsChunkDecoder.dispose}; without `Worker` it decodes in the calling
 * thread. A worker that dies is replaced, within {@link DRACO_WORKER_RESTARTS},
 * and the tile it held is refused until {@link
 * PntsChunkDecoder.retryRequested} gives it one more try. Each tile carries its
 * own position quantisation step; the decoder keeps the largest one seen so far,
 * scaled by the tile's placement, as {@link PntsChunkDecoder.dracoPositionStep}.
 *
 * Positions arrive tile-local. The tile's own `RTC_CENTER`, then its cumulative
 * placement down the tileset tree, then the render origin are applied in
 * float64 before the float32 store, which is the same order the LAS path uses
 * and the reason a city-scale tileset does not lose precision at the far edge.
 *
 * ONE COLOUR MEANING PER LAYER. A point tile states colour per tile: some tiles
 * of a tileset can carry RGB while others carry none, and the document says
 * nothing about which. The reader that merged a whole tileset in one pass could
 * see every tile before it painted anything, and kept colour only when EVERY
 * tile carried it. A streaming reader sees one tile at a time, so that check
 * cannot be made up front. It is made here instead, by the decoder that serves
 * one layer: the first tile with points settles whether the layer's colour is
 * the colour tiles state or the elevation ramp, and every tile after it is
 * drawn in THAT meaning. A tile that disagrees is never re-interpreted into the
 * other meaning, and the mixture is reported through {@link
 * PntsChunkDecoderOptions.onColourNotice} rather than left for a viewer to
 * misread as one meaning.
 *
 * Nothing is fabricated to make that work. A tile with no colour keeps no
 * `rgb`, so the point inspector, the resident-snapshot export and the patch
 * view all keep reading "this states no colour"; only the on-screen colour
 * buffer is filled, and only flat.
 *
 * No fetch, no DOM.
 */

import { decodePnts, decodePntsDracoInThread, type PntsTile } from './pnts';
import { loadPntsDracoWorkerClient } from '../draco/lazyChunks';
import type { PntsDracoDecodeFn, PntsDracoWorkerCrash } from '../draco/pntsDracoProtocol';
import type { DracoPositionStep, SourceFloat32Step } from '../../model/PointCloud';
import { coarserFloat32Step, largestFloat32Steps, placedFloat32Step } from '../sourceFloat32';
import { transformNormal } from './tileTransform';
import type { ChunkDecoder, DecodedChunk } from '../copc/copcChunkDecode';

/**
 * Metadata for decoding one `.pnts` body.
 *
 * `format` discriminates this from LAS chunk metadata at the decoder seam.
 * LAS metadata carries no `format` field, so a decoder narrows with an `in`
 * check and no existing metadata site had to change.
 */
export interface PntsDecodeMetadata {
  readonly format: 'pnts';
  /**
   * Column-major 4x4 placing this tile in the tileset root frame: the product
   * of every `transform` from the root down to this tile.
   */
  readonly tileTransform: readonly number[];
  /** Render origin, subtracted in float64 before the float32 store. */
  readonly renderOrigin: readonly [number, number, number];
  /**
   * The tile's id in its tileset, the same on every retry. It is how a tile
   * that stopped a Draco worker is recognised and refused; without it such a
   * tile is decoded again.
   */
  readonly tileId?: string;
}

/** Whether a decoder was handed point-tile metadata rather than LAS metadata. */
export function isPntsMetadata(meta: unknown): meta is PntsDecodeMetadata {
  return typeof meta === 'object' && meta !== null && (meta as { format?: unknown }).format === 'pnts';
}

/** Apply a column-major 4x4 to (x, y, z), in float64. */
function applyMatrix(
  m: readonly number[],
  x: number,
  y: number,
  z: number,
): [number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

/** What one decoded tile said about colour. */
export type TileColourState = 'colour' | 'no-colour';

/** What one decoded tile said about surface normals. */
export type TileNormalsState = 'normals' | 'no-normals';

/**
 * One layer's answer about one channel, folded from the tiles decoded so far.
 *
 * Colour and normals both need it and must not drift apart, so the rule is
 * written once and read at two states. See {@link TilesetColourConsensus} for
 * why `settled` is fixed by the first tile with points.
 */
interface ChannelConsensus<S extends string> {
  readonly settled: S | null;
  readonly disagreeing: number;
}

/**
 * Fold one decoded tile into a layer's consensus about one channel. Pure.
 *
 * An empty tile leaves the consensus alone: it states nothing either way, and
 * letting one settle the meaning would hand every tile after it a decision made
 * from no points.
 */
function noteTileChannel<S extends string>(
  state: ChannelConsensus<S>,
  pointCount: number,
  seen: S,
): ChannelConsensus<S> {
  if (pointCount <= 0) return state;
  if (state.settled === null) return { settled: seen, disagreeing: 0 };
  if (state.settled === seen) return state;
  return { settled: state.settled, disagreeing: state.disagreeing + 1 };
}

/**
 * One tileset layer's colour meaning, folded from the tiles decoded so far.
 *
 * `settled` is what the first tile with points established, and it never
 * changes after that. That fixity is the guard, not an implementation detail:
 * nodes already uploaded to the scene cannot be repainted from here, so a
 * meaning that could change would leave the earlier nodes carrying the old one
 * beside nodes carrying the new one, which is the failure this exists to
 * prevent.
 */
export interface TilesetColourConsensus {
  /** The layer's one colour meaning, or null before any tile with points. */
  readonly settled: TileColourState | null;
  /** How many tiles disagreed with it. */
  readonly disagreeing: number;
}

/** No tile decoded yet, so the layer's colour meaning is not established. */
export const NO_TILE_DECODED: TilesetColourConsensus = { settled: null, disagreeing: 0 };

/**
 * Fold one decoded tile into a layer's colour consensus. Pure.
 *
 * An empty tile leaves the consensus alone. It states nothing about colour
 * either way, and letting one settle the meaning would hand every tile after it
 * a decision made from no points.
 */
export function noteTileColour(
  state: TilesetColourConsensus,
  tile: { readonly pointCount: number; readonly hasColour: boolean },
): TilesetColourConsensus {
  return noteTileChannel(state, tile.pointCount, tile.hasColour ? 'colour' : 'no-colour');
}

/**
 * One tileset layer's answer about surface normals, folded the same way its
 * colour meaning is: the first tile with points settles it and it never moves.
 *
 * Normals vary per tile exactly as colour does, and the same two failures
 * follow from letting a layer hold both answers at once. Half a layer painted
 * by measured direction and half by an elevation ramp is two meanings under one
 * legend; half a layer carrying normals into the inspector, the profile section
 * and the resident-snapshot export, from a layer that states it has none, is a
 * measurement that appears for some points and not others with nothing saying
 * which is which.
 */
export interface TilesetNormalsConsensus {
  /** The layer's one answer, or null before any tile with points. */
  readonly settled: TileNormalsState | null;
  /** How many tiles disagreed with it. */
  readonly disagreeing: number;
}

/** No tile decoded yet, so the layer's normals answer is not established. */
export const NO_TILE_DECODED_NORMALS: TilesetNormalsConsensus = {
  settled: null,
  disagreeing: 0,
};

/** Fold one decoded tile into a layer's normals consensus. Pure. */
export function noteTileNormals(
  state: TilesetNormalsConsensus,
  tile: { readonly pointCount: number; readonly hasNormals: boolean },
): TilesetNormalsConsensus {
  return noteTileChannel(state, tile.pointCount, tile.hasNormals ? 'normals' : 'no-normals');
}

/**
 * What a user is told when the layer's colour is the colour tiles state and
 * some tiles state none. Those tiles are drawn flat, so the scene holds one
 * colour meaning plus a visibly blank stand-in for the tiles that have nothing
 * to show, rather than two meanings that look alike.
 */
export const MIXED_TILE_COLOUR_KEPT_NOTICE =
  'Some tiles in this tileset carry colour and others do not. The tiles that ' +
  'state no colour are drawn flat grey rather than ramped by height, so the ' +
  'scene keeps one colour meaning.';

/**
 * What a user is told when the layer's colour is the elevation ramp and some
 * tiles do carry colour. Their colour is withheld, which is the rule the merged
 * reader enforced when it could read every tile at once.
 */
export const MIXED_TILE_COLOUR_DROPPED_NOTICE =
  'Some tiles in this tileset carry colour and others do not. No tile colour ' +
  'is used and the whole layer is drawn by the elevation ramp, so the scene ' +
  'keeps one colour meaning.';

/** The notice for a mixed tileset, or null while every tile has agreed. */
export function tilesetColourNotice(state: TilesetColourConsensus): string | null {
  if (state.disagreeing === 0) return null;
  return state.settled === 'colour'
    ? MIXED_TILE_COLOUR_KEPT_NOTICE
    : MIXED_TILE_COLOUR_DROPPED_NOTICE;
}

/**
 * What a user is told when the layer carries surface normals and some tiles
 * state none. Those tiles keep no normals and are drawn flat under the Normal
 * mode, so the absence is visible rather than filled in with a direction.
 */
export const MIXED_TILE_NORMALS_KEPT_NOTICE =
  'Some tiles in this tileset carry surface normals and others do not. The ' +
  'tiles that state none are drawn flat grey under Normal colouring, and no ' +
  'direction is reported for their points.';

/**
 * What a user is told when the layer's first tile stated no normals and a later
 * one does. Those normals are withheld, so the layer holds one answer: the
 * Normal colour mode is not offered, and no part of the scan reports a
 * direction the rest of it cannot.
 */
export const MIXED_TILE_NORMALS_DROPPED_NOTICE =
  'Some tiles in this tileset carry surface normals and others do not. The ' +
  'layer states none, so no tile normals are used and Normal colouring is not ' +
  'offered for this scan.';

/** The normals notice for a mixed tileset, or null while every tile has agreed. */
export function tilesetNormalsNotice(state: TilesetNormalsConsensus): string | null {
  if (state.disagreeing === 0) return null;
  return state.settled === 'normals'
    ? MIXED_TILE_NORMALS_KEPT_NOTICE
    : MIXED_TILE_NORMALS_DROPPED_NOTICE;
}

/**
 * A decoded tile that states no colour, inside a layer whose colour meaning IS
 * the colour tiles state.
 *
 * `rgb` stays ABSENT: the mark is not a colour and never becomes one in the
 * data model. It exists so the renderer can draw the node flat instead of
 * ramping it by height beside neighbours painted from their own RGB, which is a
 * display decision and belongs nowhere else.
 */
export interface ColourUnstatedChunk extends DecodedChunk {
  readonly colourUnstated: true;
}

/** Construction options for {@link PntsChunkDecoder}. */
export interface PntsChunkDecoderOptions {
  /**
   * Called once, with the notice text, the first time a tile disagrees with the
   * layer's settled colour. The decoder owns no user surface, so the shell
   * passes one in; without it the layer still holds one colour meaning, and
   * nothing says why.
   */
  readonly onColourNotice?: (message: string) => void;
  /**
   * Called once, with the notice text, the first time a tile disagrees with the
   * layer's settled answer about surface normals. Same contract as {@link
   * onColourNotice}: without it the layer still holds one answer, and nothing
   * says why a Normal chip is missing or a patch is drawn flat.
   */
  readonly onNormalsNotice?: (message: string) => void;
  /**
   * The point / decoded-byte ceilings one tile may reach on this device, from
   * {@link pntsDeviceDecodeLimits}. Omitted, the decoder uses the desktop
   * defaults `parsePnts` already applies. Passing the mobile limits is what
   * makes a single legal-but-large tile refused at decode on a phone rather than
   * allocated: the scheduler admits a node on `ASSUMED_TILE_POINTS` before the
   * real size is known, so this is the first place the true `POINTS_LENGTH` is
   * measured against a device-sized bound.
   */
  readonly decodeLimits?: { readonly maxPoints: number; readonly maxDecodedBytes: number };
  /**
   * Called with {@link PntsChunkDecoder.dracoPositionStep} each time a decoded
   * tile changes it: the first Draco tile with quantised positions, and every
   * later tile whose placed step is larger or differs by axis. The shell
   * states the step in the Scan Report, so a streamed Draco tileset never
   * shows quantised coordinates without saying so.
   */
  readonly onDracoPositionStep?: (step: DracoPositionStep) => void;
  /** Called with {@link PntsChunkDecoder.float32Step} each time a decoded tile changes it. */
  readonly onFloat32Step?: (step: SourceFloat32Step) => void;
  /**
   * Starts the worker that decodes this layer's Draco tiles, called on the
   * first Draco tile and again after a worker dies, up to {@link
   * DRACO_WORKER_RESTARTS} more times. Null, or a throw, decodes the tiles in
   * the calling thread. Omitted, a page starts the app's Draco worker and a
   * context without `Worker` decodes in the calling thread.
   */
  readonly dracoWorker?: () => PntsDracoWorker | null | Promise<PntsDracoWorker | null>;
}

/** The part of `PntsDracoWorkerClient` the decoder uses. */
export interface PntsDracoWorker {
  readonly decode: PntsDracoDecodeFn;
  /** How the worker died, or null while it lives. */
  readonly crash: PntsDracoWorkerCrash | null;
  dispose(): void;
}

/**
 * How many times one layer replaces a Draco worker that died. A tile that kills
 * its worker is refused until a retry is asked for, and for good after a second
 * death, so it can spend two restarts. The bound covers deaths no single tile
 * explains, such as a device short of memory.
 */
export const DRACO_WORKER_RESTARTS = 3;

/** The app's Draco worker in a page, or null where there is no `Worker`. */
async function startDracoWorker(): Promise<PntsDracoWorker | null> {
  if (typeof Worker === 'undefined') return null;
  const { PntsDracoWorkerClient } = await loadPntsDracoWorkerClient();
  return new PntsDracoWorkerClient();
}

/**
 * Decode a `.pnts` body into a chunk the streaming renderer can store.
 *
 * One instance serves one tileset layer, which is what lets it hold that
 * layer's colour meaning across the tiles it decodes. Construct a fresh one per
 * layer.
 *
 * Throws when handed metadata for another format rather than guessing, since a
 * mis-routed body would decode into plausible-looking rubbish.
 */
export class PntsChunkDecoder implements ChunkDecoder {
  private readonly _onColourNotice: ((message: string) => void) | undefined;
  private readonly _onNormalsNotice: ((message: string) => void) | undefined;
  private readonly _decodeLimits:
    | { readonly maxPoints: number; readonly maxDecodedBytes: number }
    | undefined;
  private _colour: TilesetColourConsensus = NO_TILE_DECODED;
  private _normals: TilesetNormalsConsensus = NO_TILE_DECODED_NORMALS;
  private _noticed = false;
  private _normalsNoticed = false;
  private _dracoStepLargest = 0;
  private _dracoStepSmallest = Infinity;
  private readonly _onDracoPositionStep: ((step: DracoPositionStep) => void) | undefined;
  private _float32Step: SourceFloat32Step | undefined;
  private readonly _onFloat32Step: ((step: SourceFloat32Step) => void) | undefined;
  private readonly _startDracoWorker: () => PntsDracoWorker | null | Promise<PntsDracoWorker | null>;
  private _dracoWorker: Promise<PntsDracoWorker | null> | null = null;
  private _dracoWorkerStarted: PntsDracoWorker | null = null;
  private _dracoRestartsLeft = DRACO_WORKER_RESTARTS;
  /** How many Draco workers died on each tile, by tile id. A tile not listed stopped none. */
  private readonly _dracoDeaths = new Map<string, number>();
  /** Tiles listed above that a retry allows in a worker once more. */
  private readonly _dracoAllowed = new Set<string>();
  private _disposed = false;

  constructor(options: PntsChunkDecoderOptions = {}) {
    this._onColourNotice = options.onColourNotice;
    this._onDracoPositionStep = options.onDracoPositionStep;
    this._onFloat32Step = options.onFloat32Step;
    this._onNormalsNotice = options.onNormalsNotice;
    this._decodeLimits = options.decodeLimits;
    this._startDracoWorker = options.dracoWorker ?? startDracoWorker;
  }

  /**
   * Close the layer's Draco worker, if one was started. Its queued and running
   * decodes reject, and a Draco tile decoded after this is refused. Called
   * when the layer's streaming session is disposed.
   */
  dispose(): void {
    this._disposed = true;
    this._dracoWorkerStarted?.dispose();
    this._dracoWorkerStarted = null;
  }

  /** Start a Draco worker for the layer; null decodes in the calling thread. */
  private async _openDracoWorker(): Promise<PntsDracoWorker | null> {
    let worker: PntsDracoWorker | null;
    try {
      worker = await this._startDracoWorker();
    } catch {
      worker = null;
    }
    // Closed while the worker was starting: it is closed at once.
    if (worker && this._disposed) worker.dispose();
    else this._dracoWorkerStarted = worker;
    return worker;
  }

  /**
   * Drop a worker that died, so the next Draco tile starts another. Every tile
   * that meets the same dead worker calls this and only the first one acts, so
   * they share one restart and one worker runs at a time.
   *
   * The tile the worker held is refused until {@link retryRequested}. The
   * scheduler retries a failed node a few times on its own, and those tries are
   * refused. The tile never decodes in the calling thread: what took the worker
   * down could take the page down.
   *
   * A worker that died before its module ran says nothing about the tile. No
   * worker can be loaded here, so the layer decodes in the calling thread, as
   * it does once the restarts are spent.
   */
  private _retireDracoWorker(opened: Promise<PntsDracoWorker | null>, worker: PntsDracoWorker): void {
    if (this._dracoWorker !== opened || worker.crash === null) return;
    const { started, tileId } = worker.crash;
    worker.dispose();
    this._dracoWorkerStarted = null;
    if (started && tileId !== null) {
      this._dracoDeaths.set(tileId, (this._dracoDeaths.get(tileId) ?? 0) + 1);
      this._dracoAllowed.delete(tileId);
    }
    if (started && this._dracoRestartsLeft > 0) {
      this._dracoRestartsLeft--;
      this._dracoWorker = null;
    } else {
      this._dracoWorker = Promise.resolve(null);
    }
  }

  /**
   * The user asked for the failed tiles again. A tile that stopped one worker
   * may go to a worker once more, while the layer has a replacement left: a
   * device short of memory can stop a worker on a tile that decodes later. A
   * tile that stopped two stays refused.
   */
  retryRequested(): void {
    for (const [tileId, deaths] of this._dracoDeaths) if (deaths === 1) this._dracoAllowed.add(tileId);
  }

  /**
   * Throw when the layer is closed, or when a Draco worker died on this tile
   * and no retry allows it. `inWorker` is false once the decode would run in
   * the calling thread, where no such tile is allowed.
   */
  private _checkDracoTile(tileId: string | undefined, inWorker = true): void {
    if (this._disposed) throw new Error('The PNTS Draco decode worker has been closed.');
    if (tileId === undefined || !this._dracoDeaths.has(tileId)) return;
    // With no replacement left, another death would move the whole layer to the calling thread.
    if (!inWorker || this._dracoRestartsLeft === 0 || !this._dracoAllowed.has(tileId)) {
      throw new Error('PNTS: the Draco decode worker stopped on this tile, so it is not decoded again.');
    }
  }

  /**
   * The Draco decode this layer's tiles use: the layer's worker, or the calling
   * thread when there is none. When the worker dies, the tile it held fails and
   * the tiles still waiting for it go to the next worker. Each pass of the loop
   * after the first follows a dead worker, so the restart bound ends it.
   */
  private readonly _dracoDecode: PntsDracoDecodeFn = async (job) => {
    for (;;) {
      this._checkDracoTile(job.tileId);
      job.signal?.throwIfAborted();
      const opened = (this._dracoWorker ??= this._openDracoWorker());
      const worker = await opened;
      if (worker !== null && worker.crash !== null) {
        this._retireDracoWorker(opened, worker);
        continue;
      }
      this._checkDracoTile(job.tileId, worker !== null);
      if (worker === null) return decodePntsDracoInThread(job);
      try {
        return await worker.decode(job);
      } catch (err) {
        if (worker.crash === null) throw err;
        this._retireDracoWorker(opened, worker);
        // A body the worker had taken is gone with it; one still here was waiting.
        if (job.buffer.byteLength === 0) throw err;
      }
    }
  };

  /** The layer's colour meaning as the tiles decoded so far have settled it. */
  get colourConsensus(): TilesetColourConsensus {
    return this._colour;
  }

  /** The mixed-tileset notice, or null while every tile has agreed. */
  get colourNotice(): string | null {
    return tilesetColourNotice(this._colour);
  }

  /** The layer's normals answer as the tiles decoded so far have settled it. */
  get normalsConsensus(): TilesetNormalsConsensus {
    return this._normals;
  }

  /** The mixed-normals notice, or null while every tile has agreed. */
  get normalsNotice(): string | null {
    return tilesetNormalsNotice(this._normals);
  }

  /**
   * The largest Draco position quantisation step of the tiles decoded so far,
   * in the tileset root frame's units, or undefined while no decoded tile had
   * quantised Draco positions. `largestAxis` is set when tiles or axes differ.
   */
  get dracoPositionStep(): DracoPositionStep | undefined {
    if (this._dracoStepLargest === 0) return undefined;
    return {
      step: this._dracoStepLargest,
      largestAxis: this._dracoStepLargest - this._dracoStepSmallest > this._dracoStepLargest * 1e-9,
    };
  }

  /**
   * The step of the 32-bit float positions of the tiles decoded so far, in the
   * tileset root frame's units and axes: per axis the largest of any tile.
   * Undefined while every decoded tile was POSITION_QUANTIZED.
   */
  get float32Step(): SourceFloat32Step | undefined {
    return this._float32Step;
  }

  async decode(chunk: ArrayBuffer, meta: unknown, signal?: AbortSignal): Promise<DecodedChunk> {
    if (!isPntsMetadata(meta)) {
      throw new Error('PntsChunkDecoder was handed metadata for another format.');
    }
    // The streaming decoder throws away batch ids and the batch table, so it
    // asks the parser not to copy the batch-table binary or materialise
    // BATCH_ID. That halves nothing here but spares a copy of the whole
    // batch-table binary section per tile on the path that never reads it.
    const tile = await decodePnts(chunk, {
      keepBatchMetadata: false,
      // A Draco tile checks it around the decode, so a node the scheduler
      // has cancelled skips the decode or its result.
      ...(signal ? { signal } : {}),
      dracoDecode: (job) => this._dracoDecode(meta.tileId === undefined ? job : { ...job, tileId: meta.tileId }),
      // Device-sized ceilings when the shell supplied them: on mobile a single
      // legal-but-large tile is refused here on its true decoded size, before
      // the first position array is allocated, rather than admitted at the
      // desktop default. Omitted, `decodePnts` keeps its desktop defaults.
      ...(this._decodeLimits
        ? {
            maxPoints: this._decodeLimits.maxPoints,
            maxDecodedBytes: this._decodeLimits.maxDecodedBytes,
          }
        : {}),
    });
    return this._decodeSync(tile, meta);
  }

  private _decodeSync(tile: PntsTile, meta: PntsDecodeMetadata): DecodedChunk {
    if (tile.dracoPositionStep !== undefined) this._noteDracoStep(tile.dracoPositionStep, meta.tileTransform);
    const n = tile.pointsLength;
    const [ox, oy, oz] = meta.renderOrigin;
    // RTC_CENTER and, for a POSITION_QUANTIZED tile, QUANTIZED_VOLUME_OFFSET
    // are both translations added to the stored positions. They are summed in
    // float64 here, never in the Float32 store, so a tile far from the origin
    // keeps the precision its encoding carries.
    const rtcBase = tile.rtcCenter ?? [0, 0, 0];
    const volume = tile.quantizedVolumeOffset ?? [0, 0, 0];
    const rtc = [rtcBase[0] + volume[0], rtcBase[1] + volume[1], rtcBase[2] + volume[2]] as const;
    // Transformed IN PLACE into the tile's own position array rather than a
    // second Float32Array of the same size. `decodePnts` allocated `positions`
    // fresh for this tile and nothing else aliases it, so the tile buffer is
    // this decoder's to overwrite; it is discarded with `tile` after decode.
    // Each point reads its three components before any is written, so the
    // in-place write is safe within one iteration.
    const positions = tile.positions;
    if (tile.quantizedVolumeOffset === null) this._noteFloat32Step(positions, n, rtc, meta.tileTransform);

    for (let i = 0; i < n; i++) {
      const j = i * 3;
      // RTC_CENTER first: the tile stores positions relative to it, and the
      // transform places the tile, not the offset.
      const [wx, wy, wz] = applyMatrix(
        meta.tileTransform,
        positions[j] + rtc[0],
        positions[j + 1] + rtc[1],
        positions[j + 2] + rtc[2],
      );
      positions[j] = wx - ox;
      positions[j + 1] = wy - oy;
      positions[j + 2] = wz - oz;
    }

    // Normals are directions, not positions: they take the inverse-transpose of
    // the tile transform's linear part (RTC_CENTER and the render origin are
    // translations and do not touch a direction), renormalised. Transformed in
    // place into the tile's own normal array for the same ownership reason the
    // positions are. See `transformNormal`.
    if (tile.normals !== null) {
      const normals = tile.normals;
      for (let i = 0; i < n; i++) {
        const j = i * 3;
        const [nx, ny, nz] = transformNormal(meta.tileTransform, [
          normals[j]!,
          normals[j + 1]!,
          normals[j + 2]!,
        ]);
        normals[j] = nx;
        normals[j + 1] = ny;
        normals[j + 2] = nz;
      }
    }

    // The layer's colour meaning, settled by the first tile with points and
    // fixed from then on. See the note at the top of this file.
    this._colour = noteTileColour(this._colour, {
      pointCount: n,
      hasColour: tile.colors !== null,
    });
    this._raiseColourNoticeOnce();

    // The layer's normals answer, settled the same way and for the same reason.
    // A tile that disagrees never has its normals re-interpreted: either the
    // layer carries them and this tile simply states none, or the layer states
    // none and this tile's normals are withheld.
    this._normals = noteTileNormals(this._normals, {
      pointCount: n,
      hasNormals: tile.normals !== null,
    });
    this._raiseNormalsNoticeOnce();

    // Intensity, classification, return number, return count and GPS time are
    // simply absent — see the note at the top of this file. Nothing is
    // allocated for them, so a reader is told the channel is missing rather
    // than handed `pointCount` zeros that look like readings.
    //
    // Normals are the one channel a point tile CAN state. They are carried
    // through, transformed into the same root frame as the positions above by
    // the inverse-transpose of the tile transform, never invented for a tile
    // that has none.
    const decoded: DecodedChunk = {
      pointCount: n,
      positions,
      ...(this._normals.settled === 'normals' && tile.normals !== null
        ? { normals: tile.normals }
        : {}),
    };
    if (this._colour.settled !== 'colour') {
      // The layer is drawn by the elevation ramp. A tile that does carry colour
      // has it withheld rather than painted beside ramped neighbours, because
      // half a scene in stated colour and half in a height ramp is two
      // meanings. Withholding states nothing false.
      return decoded;
    }
    if (tile.colors !== null) return { ...decoded, rgb: tile.colors };
    // Nothing to show and nothing invented: `rgb` stays absent, and the mark
    // only tells the renderer to draw this node flat.
    const unstated: ColourUnstatedChunk = { ...decoded, colourUnstated: true };
    return unstated;
  }

  /**
   * Fold one tile's Draco step into the layer's: the tile-local step times the
   * length the tile transform gives a unit step along each local axis.
   */
  private _noteDracoStep(step: number, m: readonly number[]): void {
    const before = this.dracoPositionStep;
    for (let axis = 0; axis < 3; axis++) {
      const s = step * Math.hypot(m[axis * 4], m[axis * 4 + 1], m[axis * 4 + 2]);
      if (!Number.isFinite(s) || s <= 0) continue;
      this._dracoStepLargest = Math.max(this._dracoStepLargest, s);
      this._dracoStepSmallest = Math.min(this._dracoStepSmallest, s);
    }
    const after = this.dracoPositionStep;
    if (after !== undefined && (before === undefined || after.step !== before.step || after.largestAxis !== before.largestAxis)) {
      this._onDracoPositionStep?.(after);
    }
  }

  /** Fold one tile's 32-bit positions, stored about `centre` and placed by `m`, into the layer's step. */
  private _noteFloat32Step(stored: Float32Array, count: number, centre: readonly [number, number, number], m: readonly number[]): void {
    const steps = largestFloat32Steps(count, (i, a) => stored[i * 3 + a]!);
    const placed = [...m];
    const at = applyMatrix(m, centre[0], centre[1], centre[2]);
    for (let r = 0; r < 3; r++) placed[12 + r] = at[r]!;
    const before = this._float32Step;
    const after = coarserFloat32Step(before, placedFloat32Step(steps, placed));
    this._float32Step = after;
    if (after && (!before || before.zero !== after.zero || after.step.some((s, a) => s !== before.step[a]))) this._onFloat32Step?.(after);
  }

  /** Report the mixture the first time one appears, and only then. */
  private _raiseColourNoticeOnce(): void {
    if (this._noticed) return;
    const notice = tilesetColourNotice(this._colour);
    if (notice === null) return;
    this._noticed = true;
    this._onColourNotice?.(notice);
  }

  /** Report a normals mixture the first time one appears, and only then. */
  private _raiseNormalsNoticeOnce(): void {
    if (this._normalsNoticed) return;
    const notice = tilesetNormalsNotice(this._normals);
    if (notice === null) return;
    this._normalsNoticed = true;
    this._onNormalsNotice?.(notice);
  }
}

/**
 * The colour modes a point tile can honestly drive.
 *
 * Intensity and classification are absent from the format, so they are absent
 * here. Elevation is derived from position and is always available.
 *
 * This is the format's CEILING, not any one layer's offer. Colour and normals
 * are stated per tile, so a source narrows this list to what its tiles have
 * actually stated: RGB leaves it for a tileset whose tiles carry none, and
 * `normal` joins it once a tile has stated normals. See
 * `TilesetStreamingSource.availableColorModes`.
 */
export const PNTS_COLOR_MODES = ['rgb', 'elevation'] as const;
