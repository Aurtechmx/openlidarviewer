/**
 * eptBinaryRoute.ts: decodes the binary tiles of one opened EPT dataset by the
 * dispatch policy, on the page or in the decode worker.
 *
 * The worker belongs to the page session, like the EPT LASzip worker: the first
 * tile that needs it starts it, later datasets reuse it, and it is closed when
 * the page goes. A worker that dies is replaced on the next tile, at most
 * `maxWorkerStarts` times until the user asks for the failed tiles again.
 */
import type { ChunkDecodeMetadata, DecodedChunk } from '../copc/copcChunkDecode';
import type { EptStreamingPointCloud } from '../../render/streaming/EptStreamingPointCloud';
import { withFailureAction } from '../loadErrors';
import { DecodeReservations } from '../decodeReservations';
import { markedDecode } from '../../perf/streamMarksHook';
import { checkEptBinaryTile, eptBinaryTilePeakBytes } from './eptBinaryDecode';
import { activeEptBinaryDispatch, eptBinaryPlace, type EptBinaryDispatchPolicy } from './eptBinaryDispatch';
import { loadEptBinaryWorkerClient } from './lazyChunks';
import type { EptBinaryWorkerClient } from './worker/eptBinaryWorkerClient';

type Client = Pick<EptBinaryWorkerClient, 'decodeTile' | 'poolStats' | 'broken' | 'dispose'>;
/** Register a disposer with the owner of page-session resources. */
export type OwnForPage = (label: string, dispose: () => void) => void;

/** The page session's decode worker: started on demand, replaced when it dies. */
export class EptBinaryWorkerHolder {
  private readonly _start: () => Promise<Client>;
  private readonly _maxStarts: number;
  private _client: Client | null = null;
  private _starting: Promise<Client | null> | null = null;
  private _starts = 0;
  private _generation = 0;
  private _disposed = false;

  constructor(maxStarts: number, start: () => Promise<Client> = startClient) {
    this._maxStarts = maxStarts;
    this._start = start;
  }

  /** A number no other opened dataset of the page has. */
  nextGeneration(): number {
    return ++this._generation;
  }

  /** The live client without starting one. */
  get client(): Client | null {
    return this._client && !this._client.broken ? this._client : null;
  }

  /** The live client, started if needed, or null when none can start. */
  acquire(): Promise<Client | null> {
    if (this.client) return Promise.resolve(this.client);
    this._starting ??= this._startOne().finally(() => { this._starting = null; });
    return this._starting;
  }

  /** Allow a fresh set of starts, after the user asked for the failed tiles again. */
  allowRestart(): void {
    this._starts = 0;
  }

  dispose(): void {
    this._disposed = true;
    this._client?.dispose();
    this._client = null;
  }

  private async _startOne(): Promise<Client | null> {
    this._client?.dispose();
    this._client = null;
    if (this._disposed || this._starts >= this._maxStarts) return null;
    this._starts++;
    let client: Client;
    try {
      client = await this._start();
    } catch {
      return null;
    }
    if (this._disposed) {
      client.dispose();
      return null;
    }
    this._client = client;
    return client;
  }
}

async function startClient(): Promise<Client> {
  const { EptBinaryWorkerClient } = await loadEptBinaryWorkerClient();
  return new EptBinaryWorkerClient();
}

export class EptBinaryRoute {
  private readonly _cloud: EptStreamingPointCloud;
  private readonly _policy: EptBinaryDispatchPolicy;
  private readonly _workers: EptBinaryWorkerHolder;
  private readonly _generation: number;
  private readonly _reserved: DecodeReservations;

  constructor(cloud: EptStreamingPointCloud, policy: EptBinaryDispatchPolicy, workers: EptBinaryWorkerHolder) {
    this._cloud = cloud;
    this._policy = policy;
    this._workers = workers;
    this._generation = workers.nextGeneration();
    this._reserved = new DecodeReservations(policy.maxReservedBytes);
  }

  /** Bytes set aside for decodes in progress. */
  get reservedBytes(): number {
    return this._reserved.bytes;
  }

  reserve(signal: AbortSignal, meta: ChunkDecodeMetadata): boolean {
    const bytes = eptBinaryTilePeakBytes(this._cloud.metadata.schema, meta.pointCount, meta.pointSemantics);
    return this._reserved.reserve(signal, bytes);
  }

  release(signal: AbortSignal): void {
    const client = signal.aborted ? this._workers.client : null;
    if (!client) {
      this._reserved.release(signal);
      return;
    }
    // One worker runs one tile at a time: a later dispatch means it left this one.
    const at = client.poolStats().dispatched;
    this._reserved.release(signal, () => {
      const now = client.poolStats();
      return now.active === 0 || now.broken || now.disposed || now.dispatched > at;
    });
  }

  retryRequested(): void {
    this._workers.allowRestart();
  }

  async decode(buffer: ArrayBuffer, meta: ChunkDecodeMetadata, signal?: AbortSignal): Promise<DecodedChunk> {
    const { pointCount, rgbEightBit, pointSemantics } = meta;
    const page = (): DecodedChunk => markedDecode(signal, () =>
      this._cloud.decodeBinary(buffer, pointCount, rgbEightBit, pointSemantics));
    if (eptBinaryPlace(this._policy, pointCount, true) === 'page') return page();
    // Checked here, so that a worker that dies is only ever holding good bytes.
    checkEptBinaryTile(buffer.byteLength, pointCount, this._cloud.metadata.schema);
    const worker = await this._workers.acquire();
    if (signal?.aborted) throw new Error('EPT decode aborted');
    switch (eptBinaryPlace(this._policy, pointCount, worker !== null)) {
      case 'page':
        return page();
      case 'refuse':
        this._cloud.noteDecodeWorkerMissing(this._policy.fallbackMaxPoints);
        throw withFailureAction(new Error('The EPT decode worker could not start.'), 'retry-cached');
      case 'worker': {
        const chunk = await worker!.decodeTile({
          generation: this._generation, buffer, pointCount, schema: this._cloud.metadata.schema,
          renderOrigin: this._cloud.renderOrigin, rgbEightBit, pointSemantics,
        }, signal);
        if (signal?.aborted) throw new Error('EPT decode aborted');
        return this._cloud.noteBinaryDecode(chunk);
      }
    }
  }
}

/** The page session's worker, built with the first route that may use one. */
let holder: EptBinaryWorkerHolder | null = null;

/**
 * The route for `cloud`'s tiles, or null when the policy keeps every tile on
 * the page. `own` closes the worker with the page.
 */
export function openEptBinaryRoute(cloud: EptStreamingPointCloud, own: OwnForPage): EptBinaryRoute | null {
  const policy = activeEptBinaryDispatch();
  if (!policy.worker || cloud.dataType !== 'binary') return null;
  if (!holder) {
    const created = new EptBinaryWorkerHolder(policy.maxWorkerStarts);
    holder = created;
    own('EPT binary decode worker', () => created.dispose());
  }
  return new EptBinaryRoute(cloud, policy, holder);
}
