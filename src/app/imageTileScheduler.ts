/**
 * imageTileScheduler.ts: reads the windows of large images that the camera
 * sees, within one memory budget shared by all of them.
 *
 * Each layer asks for the windows of one resolution at a time. Windows of the
 * resolution drawn before stay on screen until the new ones are in, so two
 * resolutions never overlap. Memory is reserved for a read before it starts and
 * held until the worker has answered, also when the read was stopped. A read
 * the view has left is stopped; its late answer is dropped. The least recently
 * wanted windows are released first.
 *
 * Room for one read is kept free of the windows wanted by all layers, so the
 * next read can always start. Windows cut from one large block are read
 * together as far as memory allows, so the block is decoded once for them.
 *
 * 16-bit and floating-point images keep one stretch per layer, taken from an
 * overview of at most {@link TILE_STRETCH_PIXELS} pixels or, without one, from
 * the first window that shows a value. It changes only through `restretch`.
 *
 * No DOM and no three.js.
 */
import type { Stretch } from '../io/geotiffRead';
import { residentBytes, TileReadError, windowPeakBytes, type DrawnWindow, type TiledImageInfo, type TileLevel, type TileSize, type TileSource, type TileWindow } from '../io/imageTileProtocol';
import { levelFor, patchBounds, tilesIn, visiblePatch, type ImageCorners, type TileCamera, type TileRect, type VisiblePatch } from './imageTileView';

/** Memory for the windows of all layers: reads in progress, pixels, textures and the mask blocks the worker keeps. */
export const TILE_BUDGET_BYTES = 128 * 1024 * 1024;
/** Windows read at the same time, all layers together. */
export const TILE_CONCURRENCY = 2;
/** Most pixels read to choose a stretch. */
export const TILE_STRETCH_PIXELS = 512 * 1024;
/** Most windows one layer draws at once. */
const TILE_MAX_COUNT = 1024;

/** The reads the scheduler needs; `ImageTileWorkerClient` in the app. */
export interface TileReads {
  /** True once the reader has failed; every later request is refused. */
  readonly failed: boolean;
  open(session: string, source: TileSource, signal?: AbortSignal): Promise<TiledImageInfo>;
  windows(session: string, windows: readonly TileWindow[], stretch: Stretch | null, signal?: AbortSignal): Promise<readonly DrawnWindow[]>;
  stretch(session: string, window: TileWindow, signal?: AbortSignal): Promise<Stretch | null>;
  close(session: string): void;
  dispose(): void;
}

/** Where a window lies in its image, as fractions of the image's width and height. */
export interface TileSpan {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
}

export interface TileMark {
  readonly key: string;
  readonly span: TileSpan;
  readonly state: 'pending' | 'failed';
}

/** What a layer draws on; `ImageTileOverlay` in the app. */
export interface TileSurface {
  /** The camera of the last frame that drew the layer, or null before one. */
  camera(): TileCamera | null;
  place(corners: ImageCorners, z: number): void;
  put(key: string, span: TileSpan, width: number, height: number, rgba: Uint8ClampedArray<ArrayBuffer>): void;
  drop(key: string): void;
  /** Show these windows and marks, and hide the rest. */
  present(keys: ReadonlySet<string>, marks: readonly TileMark[]): void;
}

export interface TileStatus {
  /** The resolution wanted for the view, or null while the image is out of view. */
  readonly level: TileLevel | null;
  readonly wanted: number;
  readonly ready: number;
  readonly failed: number;
  readonly stretch: Stretch | null;
  /** `detail`: no resolution in the file is coarse enough to fit this view in memory. `stopped`: the reader failed. */
  readonly problem: 'detail' | 'stopped' | null;
  /** The code of the last failed read, while a window is failed. */
  readonly failure: string | null;
}

export interface TileLayerEvents {
  status(s: TileStatus): void;
  /** The source is not the file that was opened; the layer cannot be continued. */
  changed(): void;
  /** `restretch` found no visible value, or with `unread` could not read the values, and left the stretch as it was. */
  nothingToStretch(unread: boolean): void;
}

export interface TileSchedulerOptions {
  readonly budgetBytes?: number;
  /** Most layers open together. */
  readonly layers: number;
  /** Most resident pixels of one layer, and of all image layers together. */
  readonly layerPixels: number;
  readonly totalPixels: () => number;
  /** Pixels the layers drawn whole hold. */
  readonly otherPixels: () => number;
}

interface Tile {
  readonly key: string;
  readonly rect: TileRect;
  readonly revision: number;
  readonly span: TileSpan;
  state: 'queued' | 'reading' | 'ready' | 'failed';
  bytes: number;
  used: number;
}

interface Job {
  readonly layer: TileLayer;
  /** The windows read, all of one group; none for a read of the stretch. */
  readonly tiles: readonly Tile[];
  readonly bytes: number;
  readonly abort: AbortController;
}

/** What the windows of the shown layers may take. */
interface Share {
  /** Bytes for windows and one read, all layers together. */
  readonly bytes: number;
  /** Bytes of them kept free for a read. */
  readonly reserve: number;
  readonly layers: number;
  /** Pixels of one layer. */
  readonly pixels: number;
}

/** The windows of one layer for a view, and the bytes its largest read takes. */
interface Choice {
  readonly level: number;
  readonly rects: readonly TileRect[];
  readonly read: number;
}

export class ImageTileScheduler {
  private readonly options: TileSchedulerOptions;
  private readonly budget: number;
  private readonly createReads: () => TileReads;
  private reads: TileReads | null = null;
  private readonly layers: TileLayer[] = [];
  private readonly jobs = new Set<Job>();
  private held = 0;
  private peak = 0;
  private clock = 0;
  private turn = 0;
  private named = 0;
  private opening = 0;
  private planned = '';
  private readonly sessions = new Set<string>();

  constructor(createReads: () => TileReads, options: TileSchedulerOptions) {
    this.createReads = createReads;
    this.options = options;
    this.budget = options.budgetBytes ?? TILE_BUDGET_BYTES;
  }

  /** Bytes reserved or resident, the most there were at once, and the reads in progress. */
  usage(): { readonly bytes: number; readonly peakBytes: number; readonly reads: number; readonly windows: number } {
    return { bytes: this.held, peakBytes: this.peak, reads: this.jobs.size, windows: this.layers.reduce((n, l) => n + l.residentCount(), 0) };
  }

  /** Pixels of all windows resident or being read. */
  pixels(): number {
    return this.layers.reduce((n, l) => n + l.pixels(), 0);
  }

  /** Release every window no view needs. */
  trim(): void {
    while (this.evict(false));
  }

  /**
   * Open an image. The session holds the source until `close`. `alwaysDrawn` is
   * false when the coarsest resolution is too large to be drawn as a whole, or
   * to be drawn over a corner of four windows with the most layers open.
   */
  async open(source: TileSource, signal?: AbortSignal): Promise<{ readonly session: string; readonly info: TiledImageInfo; readonly alwaysDrawn: boolean }> {
    const session = `image-${++this.named}`;
    if (this.reads?.failed) this.lost();
    this.reads ??= this.createReads();
    const reads = this.reads;
    this.opening++;
    try {
      const file = await reads.open(session, source, signal);
      const info = { ...file, levels: file.levels.filter((_, i) => partFits(file, i, 2, 2, 1, this.budget)) };
      if (signal?.aborted) {
        reads.close(session);
        throw new TileReadError('aborted', 'The read was stopped.');
      }
      if (info.levels.length === 0) {
        reads.close(session);
        throw new TileReadError('file', 'The image has no tiles or strips small enough to read in windows. Store it in tiles of 256 or 512 pixels.');
      }
      this.sessions.add(session);
      const coarsest = info.levels.length - 1;
      const alwaysDrawn = partFits(info, coarsest, Infinity, Infinity, 1, this.budget) && partFits(info, coarsest, 2, 2, this.options.layers, this.budget);
      return { session, info, alwaysDrawn };
    } finally {
      this.opening--;
      this.releaseReads();
    }
  }

  /** Let go of a session that was opened and not given to `add`. */
  close(session: string): void {
    if (this.sessions.delete(session)) this.reads?.close(session);
    this.releaseReads();
  }

  add(session: string, info: TiledImageInfo, surface: TileSurface, events: TileLayerEvents): TileLayer {
    const layer = new TileLayer(session, info, surface, events, {
      changed: () => this.run(),
      cancel: () => {
        for (const j of this.jobs) if (j.layer === layer && !layer.needs(j.tiles)) j.abort.abort();
      },
      release: (bytes) => { this.held -= bytes; },
      tick: () => ++this.clock,
      closed: () => {
        this.layers.splice(this.layers.indexOf(layer), 1);
        this.planned = '';
        this.close(session);
        this.run();
      },
    });
    this.layers.push(layer);
    this.planned = '';
    return layer;
  }

  /** Plan every layer for the frame just drawn, and start what is missing. */
  update(): void {
    const shown = this.layers.filter((l) => l.active);
    if (shown.length === 0) return;
    const share = {
      bytes: this.budget - this.layers.reduce((n, l) => n + l.keeps, 0),
      layers: shown.length,
      pixels: Math.min(this.options.layerPixels, Math.floor(Math.max(0, this.options.totalPixels() - this.options.otherPixels()) / shown.length)),
    };
    const moved = shown.map((l) => l.look()).includes(true);
    const signature = JSON.stringify(share);
    if (moved || signature !== this.planned) {
      this.planned = signature;
      // A larger read of one layer leaves less for the windows of all, so the choice is repeated until its largest read fits the reserve.
      let reserve = 0;
      for (;;) {
        const choices = shown.map((l) => l.choose({ ...share, reserve }));
        const most = Math.max(...choices.map((c) => c?.read ?? 0));
        if (most <= reserve) {
          shown.forEach((l, i) => l.plan(choices[i] ?? null));
          break;
        }
        reserve = most;
      }
    }
    while (this.pixels() + this.options.otherPixels() > this.options.totalPixels() && this.evict(true));
    this.run();
  }

  /** The reader failed, and the sessions it held with it. */
  private lost(): void {
    this.reads?.dispose();
    this.reads = null;
    this.sessions.clear();
    for (const l of this.layers) l.stopped();
  }

  /** End the worker once no image uses it. */
  private releaseReads(): void {
    if (this.sessions.size > 0 || this.opening > 0) return;
    this.reads?.dispose();
    this.reads = null;
  }

  private run(): void {
    while (this.reads && this.jobs.size < TILE_CONCURRENCY) {
      const next = this.nextJob();
      if (!next) return;
      const { layer } = next;
      const kept = layer.uncharged;
      if (!this.makeRoom(next.bytes + kept, next.tiles, layer, true)) return;
      // More windows of the same group, while there is room without giving up one on screen.
      let job: Job = next;
      for (const tile of layer.siblings(next.tiles)) {
        const tiles = [...job.tiles, tile];
        const bytes = layer.cost(tiles);
        if (!this.makeRoom(bytes + kept, tiles, layer, false)) break;
        job = { ...job, tiles, bytes };
      }
      this.start(job, kept);
    }
  }

  private start(job: Job, kept: number): void {
    const { layer, tiles } = job;
    this.held += job.bytes + kept;
    layer.charged = true;
    this.peak = Math.max(this.peak, this.held);
    this.jobs.add(job);
    for (const t of tiles) t.state = 'reading';
    layer.busy++;
    layer.read(this.reads!, tiles, job.abort.signal).then(
      (done) => this.settle(job, done, null),
      (e: unknown) => this.settle(job, null, e),
    );
  }

  /** The next read, taking the layers in turn. */
  private nextJob(): Job | null {
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[(this.turn + i) % this.layers.length]!;
      const want = layer.nextRead();
      if (!want) continue;
      this.turn = (this.turn + i + 1) % this.layers.length;
      return { layer, tiles: want.tiles, bytes: want.bytes, abort: new AbortController() };
    }
    return null;
  }

  private settle(job: Job, done: (() => number) | null, error: unknown): void {
    this.jobs.delete(job);
    this.held -= job.bytes;
    job.layer.busy--;
    // A read stopped or overtaken while it ran leaves nothing behind.
    if (!job.layer.closed && !job.abort.signal.aborted) {
      if (error instanceof TileReadError && error.code === 'worker') this.lost();
      else if (done) this.held += done();
      else job.layer.failed(job.tiles, error);
    }
    this.run();
  }

  private makeRoom(bytes: number, tiles: readonly Tile[], layer: TileLayer, drawn: boolean): boolean {
    const pixels = tiles.reduce((n, t) => n + t.rect.width * t.rect.height, 0);
    const fits = (): boolean =>
      this.held + bytes <= this.budget &&
      layer.pixels() + pixels <= this.options.layerPixels &&
      this.pixels() + this.options.otherPixels() + pixels <= this.options.totalPixels();
    while (!fits()) if (!this.evict(drawn)) return false;
    return true;
  }

  /** Release the least recently wanted window; `drawn` also allows one still drawn while its replacement loads. */
  private evict(drawn: boolean): boolean {
    for (const alsoDrawn of drawn ? [false, true] : [false]) {
      let oldest: { layer: TileLayer; tile: Tile } | null = null;
      for (const layer of this.layers) {
        const tile = layer.oldestSpare(alsoDrawn);
        if (tile && (!oldest || tile.used < oldest.tile.used)) oldest = { layer, tile };
      }
      if (oldest) {
        oldest.layer.discard(oldest.tile);
        return true;
      }
    }
    return false;
  }
}

interface LayerHost {
  changed(): void;
  /** Stop the reads of this layer that it needs no window of. */
  cancel(): void;
  release(bytes: number): void;
  tick(): number;
  closed(): void;
}

interface DrawnSet {
  readonly level: number;
  readonly revision: number;
}

export class TileLayer {
  /** Reads in progress for this layer. */
  busy = 0;
  closed = false;
  /** The mask blocks the worker keeps for this image are counted. */
  charged = false;
  private readonly session: string;
  private readonly info: TiledImageInfo;
  private readonly surface: TileSurface;
  private readonly events: TileLayerEvents;
  private readonly host: LayerHost;
  private readonly tiles = new Map<string, Tile>();
  private corners: ImageCorners | null = null;
  private z = 0;
  private visible = true;
  private want: Tile[] = [];
  /** The set the view needs, and the one on screen. */
  private target: DrawnSet | null = null;
  private drawn: DrawnSet | null = null;
  private planned = '';
  /** The camera last planned for, and the part of the image it sees. */
  private view: TileCamera | null = null;
  private patch: VisiblePatch | null = null;
  private stretch: Stretch | null = null;
  private revision = 0;
  /** An overview small enough to take the first stretch from; null once used. */
  private stretchFrom: TileLevel | null;
  /** The window asked for by `restretch`. */
  private restretchOf: TileWindow | null = null;
  /** The stretch window being read. */
  private stretching: TileWindow | null = null;
  private problem: TileStatus['problem'] = null;
  private failure: string | null = null;
  private reported = '';

  constructor(session: string, info: TiledImageInfo, surface: TileSurface, events: TileLayerEvents, host: LayerHost) {
    this.session = session;
    this.info = info;
    this.surface = surface;
    this.events = events;
    this.host = host;
    this.stretchFrom = info.stretched ? (info.levels.find((l) => l.width * l.height <= TILE_STRETCH_PIXELS) ?? null) : null;
  }

  get active(): boolean {
    return this.visible && this.corners !== null && !this.closed && this.problem !== 'stopped';
  }

  /** Draw the image at these scene corners. */
  place(corners: ImageCorners, z: number): void {
    this.corners = corners;
    this.z = z;
    this.surface.place(corners, z);
    this.invalidate();
  }

  /** Stop drawing and release every window: the image has no place in this scan. */
  unplace(): void {
    this.corners = null;
    this.stop();
    for (const t of [...this.tiles.values()]) this.discard(t);
    this.drawn = null;
    this.show();
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.invalidate();
    if (visible) return;
    this.stop();
    this.show();
  }

  /** Read again the windows that failed. */
  retry(): void {
    for (const t of [...this.tiles.values()]) if (t.state === 'failed') this.tiles.delete(t.key);
    this.failure = null;
    this.replan();
    this.host.changed();
  }

  /** Take the stretch from what the view shows. Every window is read again with it. */
  restretch(): void {
    const camera = this.view;
    if (!this.info.stretched || !this.active || !camera || !this.target) return;
    const { width, height, levels } = this.info;
    const patch = visiblePatch(this.corners!, this.z, width, height, camera);
    if (!patch) return;
    for (let i = this.target.level; i < levels.length; i++) {
      const l = levels[i]!;
      const b = patchBounds(patch, l, width, height);
      let [w, h] = [b.col1 - b.col0, b.row1 - b.row0];
      if (w < 1 || h < 1) return;
      const fits = w * h <= TILE_STRETCH_PIXELS;
      if (!fits && i < levels.length - 1) continue;
      let [col, row] = [b.col0, b.row0];
      if (!fits) {
        // No coarser level: the middle of the view.
        const side = Math.floor(Math.sqrt(TILE_STRETCH_PIXELS));
        const wide = Math.min(w, Math.max(side, Math.floor(TILE_STRETCH_PIXELS / h)));
        const high = Math.min(h, Math.floor(TILE_STRETCH_PIXELS / wide));
        col += Math.floor((w - wide) / 2);
        row += Math.floor((h - high) / 2);
        [w, h] = [wide, high];
      }
      this.restretchOf = { ifd: l.ifd, col, row, width: w, height: h };
      break;
    }
    this.host.changed();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stop();
    for (const t of [...this.tiles.values()]) this.discard(t);
    this.uncharge();
    this.host.closed();
  }

  /** Plan again at the next frame even when the camera has not moved. */
  invalidate(): void {
    this.planned = '';
  }

  pixels(): number {
    let n = 0;
    for (const t of this.tiles.values()) if (t.state === 'ready' || t.state === 'reading') n += t.rect.width * t.rect.height;
    return n;
  }

  residentCount(): number {
    let n = 0;
    for (const t of this.tiles.values()) if (t.state === 'ready') n++;
    return n;
  }

  /** Bytes of mask blocks the worker may keep for this image. */
  get keeps(): number {
    return this.problem === 'stopped' ? 0 : this.info.keptBytes;
  }

  /** The part of `keeps` not counted yet. */
  get uncharged(): number {
    return this.charged ? 0 : this.info.keptBytes;
  }

  /** Take the camera of the last frame. True when the view, the image or its windows changed since the last plan. */
  look(): boolean {
    const camera = this.surface.camera();
    if (!camera) return false;
    const signature = [...Array.from(camera.viewProjection), camera.width, camera.height].join();
    if (signature === this.planned) return false;
    this.planned = signature;
    this.view = camera;
    this.patch = visiblePatch(this.corners!, this.z, this.info.width, this.info.height, camera);
    return true;
  }

  /** The finest windows for the view that fit the share; level -1 when none do, null before a view. */
  choose(share: Share): Choice | null {
    const { view, patch } = this;
    if (!view) return null;
    const { width, height, levels } = this.info;
    if (patch) {
      for (let i = levelFor(levels, patch, width, height); i < levels.length; i++) {
        const rects = tilesIn(patch, levels, i, width, height, TILE_MAX_COUNT);
        const read = rects ? this.fits(rects, i, share) : null;
        if (read !== null) return { level: i, rects: rects!, read };
      }
    }
    return { level: -1, rects: [], read: 0 };
  }

  plan(choice: Choice | null): void {
    if (!choice) return;
    this.problem = choice.level < 0 && this.patch ? 'detail' : null;
    this.target = choice.level < 0 ? null : { level: choice.level, revision: this.revision };
    this.wantTiles(choice.rects);
    this.show();
  }

  /** The next read this layer needs and the memory to reserve for it. */
  nextRead(): { readonly tiles: readonly Tile[]; readonly bytes: number } | null {
    if (!this.active) return null;
    if (this.restretchOf && !this.stretching) return { tiles: [], bytes: this.peakOf(this.restretchOf) };
    const settling = this.info.stretched && this.stretch === null;
    // Until the stretch is known only one read runs, so no two windows can choose their own.
    if (settling && this.busy > 0) return null;
    const tile = this.want.find((t) => t.state === 'queued');
    if (!tile) return null;
    const first = this.firstStretch();
    if (first) return { tiles: [], bytes: first.bytes };
    return { tiles: [tile], bytes: this.cost([tile]) };
  }

  /** The queued windows that need the same stored blocks as `tiles`. */
  siblings([first]: readonly Tile[]): readonly Tile[] {
    if (!first) return [];
    const { groupWidth, groupHeight } = this.info.levels[first.rect.level]!;
    const group = ({ level, col, row }: TileRect): string => [level, Math.floor(col / groupWidth), Math.floor(row / groupHeight)].join();
    return this.want.filter((t) => t !== first && t.state === 'queued' && group(t.rect) === group(first.rect));
  }

  /** True while the layer wants one of these windows, or the stretch when there are none. */
  needs(tiles: readonly Tile[]): boolean {
    return tiles.length === 0 ? this.stretching !== null : tiles.some((t) => this.tiles.get(t.key) === t);
  }

  /** Start the read `nextRead` named. The result applies it and returns the bytes it leaves resident. */
  read(reads: TileReads, tiles: readonly Tile[], signal: AbortSignal): Promise<() => number> {
    if (tiles.length > 0) {
      const windows = tiles.map(({ rect: { level, col, row, width, height } }) => ({ ifd: this.info.levels[level]!.ifd, col, row, width, height }));
      return reads.windows(this.session, windows, this.stretch, signal).then((drawn) => () => {
        const bytes = tiles.reduce((n, t, i) => n + this.arrived(t, drawn[i]!), 0);
        this.show();
        return bytes;
      });
    }
    const asked = this.restretchOf;
    const window = asked ?? this.firstStretch()!.window;
    this.stretching = window;
    const finished = (): void => {
      if (this.stretching === window) this.stretching = null;
    };
    return reads.stretch(this.session, window, signal).finally(finished).then((s) => () => {
      if (asked) {
        if (this.restretchOf === asked) this.restretchOf = null;
        if (s) this.setStretch(s);
        else this.events.nothingToStretch(false);
      } else {
        this.stretchFrom = null;
        this.stretch ??= s;
        // The room kept for this read goes to the windows.
        this.invalidate();
      }
      this.report();
      return 0;
    });
  }

  failed(tiles: readonly Tile[], error: unknown): void {
    const code = error instanceof TileReadError ? error.code : 'failed';
    if (code === 'aborted') return;
    if (code === 'resource-changed') return this.events.changed();
    if (tiles.length > 0) {
      for (const t of tiles) t.state = 'failed';
      this.failure = code;
    } else if (this.restretchOf) {
      this.restretchOf = null;
      this.events.nothingToStretch(true);
    } else {
      this.stretchFrom = null;
      this.invalidate();
    }
    this.show();
  }

  /** The reader failed: nothing more can be read. */
  stopped(): void {
    this.stop();
    this.uncharge();
    this.problem = 'stopped';
    this.show();
  }

  /** The window wanted longest ago that this view does not need. */
  oldestSpare(alsoDrawn: boolean): Tile | null {
    let oldest: Tile | null = null;
    const wanted = new Set(this.want);
    for (const t of this.tiles.values()) {
      if (t.state !== 'ready' || wanted.has(t)) continue;
      if (!alsoDrawn && this.active && this.drawn && this.drawn !== this.target && isOf(t, this.drawn)) continue;
      if (!oldest || t.used < oldest.used) oldest = t;
    }
    return oldest;
  }

  discard(tile: Tile): void {
    if (tile.state === 'ready') {
      this.host.release(tile.bytes);
      this.surface.drop(tile.key);
    }
    this.tiles.delete(tile.key);
  }

  private setStretch(s: Stretch): void {
    this.stretch = s;
    this.revision++;
    if (this.target) this.target = { level: this.target.level, revision: this.revision };
    this.replan();
  }

  /** Queue what is missing of the windows in view. The camera may be still, so no frame would ask for it. */
  private replan(): void {
    this.invalidate();
    this.wantTiles(this.want.map((t) => t.rect));
    this.show();
  }

  private uncharge(): void {
    if (this.charged) this.host.release(this.info.keptBytes);
    this.charged = false;
  }

  private arrived(tile: Tile, drawn: DrawnWindow): number {
    if (this.tiles.get(tile.key) !== tile) return 0;
    if (this.info.stretched && this.stretch === null && drawn.stretch) this.stretch = drawn.stretch;
    const { width, height } = tile.rect;
    tile.state = 'ready';
    tile.bytes = residentBytes(width, height);
    this.surface.put(tile.key, tile.span, width, height, drawn.rgba);
    return tile.bytes;
  }

  /** The memory to reserve for reading windows of one group together. */
  cost(tiles: readonly Tile[]): number {
    return readBytes(this.info, this.info.levels[tiles[0]!.rect.level]!, tiles.map((t) => t.rect));
  }

  /** The read that gives the first stretch, or null when none is due. */
  private firstStretch(): { readonly window: TileWindow; readonly bytes: number } | null {
    const l = this.stretch === null ? this.stretchFrom : null;
    if (!l) return null;
    const window = { ifd: l.ifd, col: 0, row: 0, width: l.width, height: l.height };
    return { window, bytes: this.peakOf(window) };
  }

  private peakOf(w: TileWindow): number {
    return windowPeakBytes(this.info, this.info.levels.find((l) => l.ifd === w.ifd)!, [w]);
  }

  /** The bytes of the largest read these windows need, or null when they do not fit the share. */
  private fits(rects: readonly TileRect[], index: number, share: Share): number | null {
    const { info } = this;
    let bytes = 0;
    let pixels = 0;
    for (const r of rects) {
      bytes += residentBytes(r.width, r.height);
      pixels += r.width * r.height;
    }
    const read = Math.max(largestRead(info, index), this.firstStretch()?.bytes ?? 0);
    return bytes * share.layers + Math.max(read, share.reserve) <= share.bytes && pixels <= share.pixels ? read : null;
  }

  /** Drop the queued and running windows not in `rects`, and queue the missing ones. */
  private wantTiles(rects: readonly TileRect[]): void {
    const { levels } = this.info;
    const tick = this.host.tick();
    this.want = rects.map((rect) => {
      const l = levels[rect.level]!;
      const key = `${l.ifd}/${rect.tx}/${rect.ty}/${this.revision}`;
      let tile = this.tiles.get(key);
      if (!tile) {
        const span = { u0: rect.col / l.width, v0: rect.row / l.height, u1: (rect.col + rect.width) / l.width, v1: (rect.row + rect.height) / l.height };
        tile = { key, rect, revision: this.revision, span, state: 'queued', bytes: 0, used: tick };
        this.tiles.set(key, tile);
      }
      tile.used = tick;
      return tile;
    });
    const wanted = new Set(this.want);
    for (const t of [...this.tiles.values()]) {
      if (wanted.has(t) || t.state === 'ready' || (t.state === 'failed' && t.revision === this.revision)) continue;
      this.tiles.delete(t.key);
    }
    this.host.cancel();
  }

  private stop(): void {
    this.target = null;
    this.restretchOf = null;
    this.stretching = null;
    if (this.problem === 'detail') this.problem = null;
    this.wantTiles([]);
  }

  /** Put the right set on screen: the wanted one, or the one before it while the wanted one is incomplete. */
  private show(): void {
    if (this.closed) return;
    const waiting = this.want.some((t) => t.state === 'queued' || t.state === 'reading');
    const before = this.drawn;
    if (this.target) {
      const same = before && before.level === this.target.level && before.revision === this.target.revision;
      const kept = before && !same && waiting && [...this.tiles.values()].some((t) => t.state === 'ready' && isOf(t, before));
      if (!kept) this.drawn = this.target;
    }
    // A part of the image without a mark on the rest would pass for all of it.
    if (this.problem === 'detail') this.drawn = null;
    const drawn = this.drawn;
    const keys = new Set<string>();
    if (drawn) for (const t of this.tiles.values()) if (t.state === 'ready' && isOf(t, drawn)) keys.add(t.key);
    // While another resolution is still drawn, only the part of the view it leaves open is marked.
    const covered = drawn === this.target ? [] : [...this.tiles.values()].filter((t) => keys.has(t.key)).map((t) => t.span);
    const marks = this.want.flatMap((t): TileMark[] =>
      keys.has(t.key) || covered.some((c) => overlap(c, t.span)) ? [] : [{ key: t.key, span: t.span, state: t.state === 'failed' ? 'failed' : 'pending' }]);
    this.surface.present(keys, marks);
    this.report();
  }

  private report(): void {
    const count = (state: Tile['state']): number => this.want.reduce((n, t) => n + (t.state === state ? 1 : 0), 0);
    const failed = count('failed');
    const status: TileStatus = {
      level: this.target ? this.info.levels[this.target.level]! : null,
      wanted: this.want.length,
      ready: count('ready'),
      failed,
      stretch: this.stretch,
      problem: this.problem,
      failure: failed > 0 ? this.failure : null,
    };
    const text = JSON.stringify(status);
    if (text === this.reported) return;
    this.reported = text;
    this.events.status(status);
  }
}

/** Bytes to reserve while windows of one group are read: never less than the windows then keep. */
function readBytes(info: TiledImageInfo, level: TileLevel, windows: readonly TileSize[]): number {
  return Math.max(windowPeakBytes(info, level, windows), windows.reduce((n, w) => n + residentBytes(w.width, w.height), 0));
}

/** The bytes of the largest read a resolution needs: one window, or the stretch taken from it or a coarser one. */
function largestRead(info: TiledImageInfo, index: number): number {
  const read = readBytes(info, info.levels[index]!, [windowSize(info.levels[index]!)]);
  if (!info.stretched) return read;
  return Math.max(read, ...info.levels.slice(index).map((l) => windowPeakBytes(info, l, [{ width: TILE_STRETCH_PIXELS, height: 1 }])));
}

const windowSize = (l: TileLevel): TileSize => ({ width: Math.min(l.tileWidth, l.width), height: Math.min(l.tileHeight, l.height) });

/** True when the part of a level under `across` x `down` windows, for each of `layers` like it, fits the budget with a read. Two by two is the least a view over a corner needs. */
function partFits(info: TiledImageInfo, index: number, across: number, down: number, layers: number, budget: number): boolean {
  const l = info.levels[index]!;
  const { width, height } = windowSize(l);
  const each = info.keptBytes + residentBytes(Math.min(across * width, l.width), Math.min(down * height, l.height));
  return each * layers + largestRead(info, index) <= budget;
}

const isOf = (t: Tile, set: DrawnSet): boolean => t.rect.level === set.level && t.revision === set.revision;
const overlap = (a: TileSpan, b: TileSpan): boolean => a.u0 < b.u1 && b.u0 < a.u1 && a.v0 < b.v1 && b.v0 < a.v1;
