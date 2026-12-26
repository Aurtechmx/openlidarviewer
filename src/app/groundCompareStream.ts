/**
 * groundCompareStream.ts: the returns around a profile line read from the open
 * COPC file itself, whatever the display holds. The read is the drawn-area
 * read: publisher classes, Withheld left out, counted against the hierarchy,
 * bounded, cancellable. One unreadable node refuses the whole comparison.
 */
import { AreaRefusedError, readCopcArea, type AreaReadProgress, type AreaReadResult, type AreaSource } from '../io/copc/copcAreaReader';
import { indexGapClause, indexGapRemedy } from './indexGapReason';

import type { ChunkDecoder } from '../io/copc/copcChunkDecode';
import type { ProfileFrame } from '../render/measure/profileGeometry';
import type { StreamingPointCloud } from '../render/streaming/StreamingPointCloud';
import type { StreamedScan } from './profileReturnsExport';

/** Why a streamed scan cannot be read around a line, or null. Keys of the comparison's reasons. */
export function streamRefusal(s: StreamedScan): 'ept' | 'tiles' | 'mesh' | 'beside' | 'closed' | null {
  if (s.cloud.kind === 'ept') return 'ept';
  if (s.cloud.kind === 'tiles') return 'tiles';
  if (s.cloud.kind !== 'copc') return 'mesh';
  if (s.statics > 0) return 'beside';
  return s.decoder ? null : 'closed';
}

/** The read could not supply every return; the message says why. */
export class StreamedReadError extends Error {
  readonly tooLarge: boolean;
  /** A sentence on what settles it, after a space, or ''. */
  readonly remedy: string;
  constructor(message: string, tooLarge: boolean, remedy = '') {
    super(message);
    this.tooLarge = tooLarge;
    this.remedy = remedy;
  }
}

/** At most this many compressed bytes are kept between the two reads; nodes past it are fetched again. */
const MAX_KEPT_CHUNK_BYTES = 64 * 1024 * 1024;

/**
 * The file's nodes for the two reads of one comparison. The strip read keeps a
 * copy of each node's compressed bytes (the decoder takes the buffer it is
 * handed), up to {@link MAX_KEPT_CHUNK_BYTES}; the wider read then uses each
 * kept copy once instead of fetching the node again, and the copies go with it.
 */
export class CorridorChunks {
  private readonly _kept = new Map<string, ArrayBuffer>();
  private _keptBytes = 0;
  private readonly _source: AreaSource;
  private readonly _budget: number;
  keeping = true;
  constructor(source: AreaSource, budget = MAX_KEPT_CHUNK_BYTES) {
    this._source = source;
    this._budget = budget;
  }

  /** Compressed bytes held for the wider read now. */
  get keptBytes(): number { return this._keptBytes; }

  get source(): AreaSource {
    const s = this._source;
    return {
      get metadata() { return s.metadata; },
      get cube() { return s.cube; },
      get rootPage() { return s.rootPage; },
      loadChildPage: (ref, signal) => s.loadChildPage(ref, signal),
      readNodeChunk: async (node, signal) => {
        const kept = this._kept.get(node.id);
        if (kept) {
          this._kept.delete(node.id);
          this._keptBytes -= kept.byteLength;
          return kept;
        }
        const bytes = await s.readNodeChunk(node, signal);
        if (this.keeping && this._keptBytes + bytes.byteLength <= this._budget) {
          this._kept.set(node.id, bytes.slice(0));
          this._keptBytes += bytes.byteLength;
        }
        return bytes;
      },
    };
  }
}

interface StreamedCorridorRequest {
  readonly cloud: StreamingPointCloud;
  /** Where the node bytes come from, when not straight from the cloud's file. */
  readonly chunks?: CorridorChunks;
  readonly decoder: ChunkDecoder;
  readonly frame: ProfileFrame;
  /** How far past the ends and to each side of the line to read, render units. */
  readonly along: number;
  readonly offset: number;
  readonly maxPoints: number;
  readonly signal: AbortSignal;
  readonly onProgress?: (p: AreaReadProgress) => void;
}

/** The corridor's corners in source coordinates, a float32 step wider than the box. */
export function corridorRing(r: Pick<StreamedCorridorRequest, 'cloud' | 'frame' | 'along' | 'offset'>): Array<[number, number]> {
  const { along, lateral, horizontalAnchor: a, horizontalLength } = r.frame;
  const [ox, oy] = r.cloud.renderOrigin;
  const reach = Math.abs(a[0]) + Math.abs(a[1]) + horizontalLength + r.along + r.offset;
  const pad = reach * 2 ** -22;
  const s0 = -r.along - pad, s1 = horizontalLength + r.along + pad, t = r.offset + pad;
  return ([[s0, -t], [s1, -t], [s1, t], [s0, t]] as const).map(([s, o]) => [
    a[0] + along[0] * s + lateral[0] * o + ox,
    a[1] + along[1] * s + lateral[1] * o + oy,
  ]);
}

/** Every return in the corridor box, or a {@link StreamedReadError}. Rethrows a cancellation. */
export async function readStreamedCorridor(r: StreamedCorridorRequest): Promise<AreaReadResult> {
  const wholeIndex = (): void => {
    const gap = r.cloud.octree.indexGap();
    if (gap) throw new StreamedReadError(indexGapClause(gap), false, indexGapRemedy(gap.cause));
  };
  wholeIndex();
  let read: AreaReadResult;
  try {
    read = await readCopcArea({
      source: r.chunks?.source ?? r.cloud.source, decoder: r.decoder, ring: corridorRing(r), renderOrigin: r.cloud.renderOrigin,
      signal: r.signal, maxPoints: r.maxPoints, ...(r.onProgress ? { onProgress: r.onProgress } : {}),
    });
  } catch (err) {
    if (r.signal.aborted || !(err instanceof AreaRefusedError)) throw err;
    throw new StreamedReadError(err.message, /more than|above the limit/.test(err.message));
  }
  if (!read.complete) throw new StreamedReadError(read.problems[0] ?? 'the read is incomplete', false);
  wholeIndex();
  return read;
}
