/**
 * The message protocol between the PNTS decoder and the Draco decode worker.
 *
 * A Draco PNTS tile's decode is one job: the whole tile body, the byte range
 * of its Draco stream, the attribute ids and the point count. The body is
 * transferred to the worker, which decodes the stream in place and transfers
 * the body back with the decoded arrays, so no byte of the tile is copied on
 * the way and the uncompressed channels beside the stream can still be read
 * from it afterwards.
 *
 * The messages follow the decode worker pool (`workerPool/DecodeWorkerPool.ts`):
 * `{ type: 'decode', requestId, job }` in, and exactly one of `decoded`,
 * `error` or `cancelled` back per request. A `cancel` that arrives before the
 * decode starts skips it, and the reply is then `cancelled`. A decode already
 * running in WebAssembly completes, and the pool drops its reply. The worker
 * posts one `{ type: 'ready' }` when its module has run, which tells a worker
 * that could not be loaded from one that stopped later.
 *
 * Pure: no `Worker`, no WebAssembly. The worker module passes the decoder in,
 * so this file runs in Node against a fake worker and the page that imports
 * its types never loads the decoder.
 */
import type { PntsDracoAttributes, PntsDracoSemantic } from './pntsDracoDecode';

/** One tile's Draco decode, as the PNTS decoder hands it over. */
export interface PntsDracoJob {
  /**
   * The whole tile body. The decode owns it from the call until it hands it
   * back in its result; the caller reads it only from there.
   */
  readonly buffer: ArrayBuffer;
  /** Where the extension's byteOffset places the stream within `buffer`. */
  readonly byteOffset: number;
  /** The stream's byteLength. */
  readonly byteLength: number;
  /** The Draco attribute unique id of each semantic to decode. */
  readonly ids: Readonly<Partial<Record<PntsDracoSemantic, number>>>;
  /** The tile's POINTS_LENGTH, which the stream must match. */
  readonly pointsLength: number;
  /** An aborted signal rejects with its reason. */
  readonly signal?: AbortSignal;
  /** Names the tile in {@link PntsDracoWorkerCrash}; the decode does not read it. */
  readonly tileId?: string;
}

/** How a Draco worker died. */
export interface PntsDracoWorkerCrash {
  /** False when the worker died before its module ran, so no tile can be the cause. */
  readonly started: boolean;
  /**
   * The tile the worker held when it died, whether or not its decode had been
   * aborted, or null when it held none or the tile has no id.
   */
  readonly tileId: string | null;
}

/** What a decode hands back: the decoded arrays and the tile body. */
export interface PntsDracoResult {
  readonly attributes: PntsDracoAttributes;
  /** The tile body the job carried, for the channels read beside the stream. */
  readonly buffer: ArrayBuffer;
}

/** A Draco decode for one PNTS tile, in the page or in a worker. */
export type PntsDracoDecodeFn = (job: PntsDracoJob) => Promise<PntsDracoResult>;

/** The job as it crosses to the worker: everything but the signal. */
export type PntsDracoWireJob = Omit<PntsDracoJob, 'signal'>;

export interface PntsDracoDecodeMessage {
  readonly type: 'decode';
  readonly requestId: number;
  readonly job: PntsDracoWireJob;
}

export interface PntsDracoCancelMessage {
  readonly type: 'cancel';
  readonly requestId: number;
}

export type PntsDracoInMessage = PntsDracoDecodeMessage | PntsDracoCancelMessage;

/** Posted once by the worker, when its module has run. */
export interface PntsDracoReadyMessage {
  readonly type: 'ready';
}

export type PntsDracoReply =
  | { readonly type: 'decoded'; readonly requestId: number; readonly decoded: PntsDracoResult }
  | { readonly type: 'error'; readonly requestId: number; readonly error: string }
  | { readonly type: 'cancelled'; readonly requestId: number };

/** The stream decode the worker runs: `decodePntsDraco`, passed in by the worker module. */
export type PntsDracoStreamDecode = (request: {
  readonly stream: Uint8Array;
  readonly ids: Readonly<Partial<Record<PntsDracoSemantic, number>>>;
  readonly pointsLength: number;
  readonly signal?: AbortSignal;
}) => Promise<PntsDracoAttributes>;

/** Every distinct buffer a result holds, for the transfer list of its reply. */
export function pntsDracoTransferables(result: PntsDracoResult): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>([result.buffer]);
  for (const value of Object.values(result.attributes)) {
    if (ArrayBuffer.isView(value)) out.add(value.buffer as ArrayBuffer);
  }
  return [...out];
}

function isAbort(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

/**
 * The worker's message handler. Each `decode` gets exactly one reply: the
 * result with every buffer in the transfer list, the decode's error message,
 * or `cancelled` when a `cancel` for it stopped the decode. A message of
 * another type is ignored.
 */
export function createPntsDracoMessageHandler(
  decode: PntsDracoStreamDecode,
  post: (reply: PntsDracoReply, transfer: Transferable[]) => void,
): (message: PntsDracoInMessage) => Promise<void> {
  const running = new Map<number, AbortController>();
  return async (message) => {
    if (message.type === 'cancel') {
      running.get(message.requestId)?.abort();
      return;
    }
    if (message.type !== 'decode') return;
    const { requestId, job } = message;
    const controller = new AbortController();
    running.set(requestId, controller);
    try {
      // A cancel is its own message event. Yield one macrotask so a cancel
      // posted right behind this decode is handled before the decode starts;
      // once the decoder module is loaded the decode itself runs without a yield.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      controller.signal.throwIfAborted();
      const attributes = await decode({
        stream: new Uint8Array(job.buffer, job.byteOffset, job.byteLength),
        ids: job.ids,
        pointsLength: job.pointsLength,
        signal: controller.signal,
      });
      const decoded: PntsDracoResult = { attributes, buffer: job.buffer };
      post({ type: 'decoded', requestId, decoded }, pntsDracoTransferables(decoded));
    } catch (err) {
      if (controller.signal.aborted && isAbort(err)) {
        post({ type: 'cancelled', requestId }, []);
      } else {
        post({ type: 'error', requestId, error: err instanceof Error ? err.message : String(err) }, []);
      }
    } finally {
      running.delete(requestId);
    }
  };
}
