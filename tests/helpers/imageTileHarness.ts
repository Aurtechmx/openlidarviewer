/**
 * imageTileHarness.ts: the image tile worker, its client and the scheduler
 * joined in one thread, with a drawing surface that records what it is given.
 */
import { createImageTileHost, type ImageTileHostOptions } from '../../src/io/imageTileHost';
import type { TileMessage } from '../../src/io/imageTileProtocol';
import type { WorkerLike } from '../../src/io/workerPool/DecodeWorkerPool';
import type { TileMark, TileSpan, TileSurface } from '../../src/app/imageTileScheduler';
import type { ImageCorners, TileCamera } from '../../src/app/imageTileView';

/** A worker whose messages run here. `hold` keeps its answers back until `release`. */
export function inlineWorker(options: ImageTileHostOptions = {}) {
  let held: Array<() => void> | null = null;
  let live = true;
  const sent: TileMessage[] = [];
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage: (message: unknown) => {
      sent.push(message as TileMessage);
      host(message as TileMessage);
    },
    terminate: () => { live = false; },
  } as WorkerLike;
  const host = createImageTileHost((reply) => {
    const deliver = (): void => {
      if (live) worker.onmessage?.({ data: reply } as MessageEvent);
    };
    if (held) held.push(deliver);
    else deliver();
  }, options);
  return {
    worker,
    sent,
    get live() { return live; },
    get waiting() { return held?.length ?? 0; },
    hold: () => { held ??= []; },
    release: () => {
      const all = held ?? [];
      held = null;
      for (const f of all) f();
    },
    crash: () => worker.onerror?.({} as ErrorEvent),
  };
}

/** Looks straight down on `width` x `height` scene units around (cx, cy), at `scale` device pixels per unit. */
export function mapCamera(cx: number, cy: number, width: number, height: number, scale = 1): TileCamera {
  const [sx, sy] = [2 / width, 2 / height];
  return { viewProjection: [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, -0.001, 0, -cx * sx, -cy * sy, 0, 1], width: width * scale, height: height * scale };
}

export interface Drawn {
  readonly span: TileSpan;
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8ClampedArray;
}

export class RecordingSurface implements TileSurface {
  view: TileCamera | null = null;
  corners: ImageCorners | null = null;
  readonly held = new Map<string, Drawn>();
  shown: ReadonlySet<string> = new Set();
  marks: readonly TileMark[] = [];
  /** Every window handed over, in order. */
  readonly puts: string[] = [];
  /** Called after each change of what is on screen. */
  onPresent: () => void = () => undefined;

  camera(): TileCamera | null { return this.view; }
  place(corners: ImageCorners): void { this.corners = corners; }
  put(key: string, span: TileSpan, width: number, height: number, rgba: Uint8ClampedArray): void {
    this.puts.push(key);
    this.held.set(key, { span, width, height, rgba });
  }
  drop(key: string): void { this.held.delete(key); }
  present(keys: ReadonlySet<string>, marks: readonly TileMark[]): void {
    this.shown = keys;
    this.marks = marks;
    this.onPresent();
  }

  /** Bytes of the windows held, in memory and as textures with mipmaps. */
  bytes(): number {
    return [...this.held.values()].reduce((n, d) => n + d.width * d.height * 4 + Math.ceil((d.width * d.height * 16) / 3), 0);
  }
}

/** Let reads and their answers run until `done`, or fail after a few seconds. */
export async function until(done: () => boolean, what = 'the reads to finish'): Promise<void> {
  const limit = Date.now() + 5000;
  while (!done()) {
    if (Date.now() > limit) throw new Error(`Waited too long for ${what}.`);
    await new Promise((r) => setTimeout(r, 1));
  }
}

/** Give pending work `turns` turns of the event loop. */
export async function turns(n = 20): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
}
