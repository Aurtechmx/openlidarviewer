/**
 * scanUnpack.ts: unpack the scan in a .las.gz, a deflated .zip entry or a
 * .tar.gz into one file in browser storage, for an archive too large to unpack
 * in memory. Runs in scanUnpackWorker.ts; pure over the directory it is given.
 *
 * Bytes are written as they decompress and at most one write buffer is held.
 * The unpack is refused:
 *  - before the output is opened, when the scan and its streaming index do not
 *    fit in the storage the browser reports, less the reserve every index
 *    build keeps (storagePreflight.ts). A gzip states its size only modulo
 *    4 GiB, so the same limit is applied again to the bytes written, and a cut
 *    gzip states any size, so a lack of space is stated for one only when its
 *    size is established (ScanSize);
 *  - past MAX_UNPACKED_BYTES, or past MAX_UNPACK_RATIO times the packed size
 *    once the content is past the in-memory limit;
 *  - when a ZIP entry does not unpack to its declared size and CRC-32, or a
 *    gzip stream is damaged, cut, or disagrees with the size in its trailer.
 * The caller deletes the directory after any failure, and cancels by ending the
 * worker.
 */
import { crc32 } from '../convert/zipStore';
import { displayEntryName } from '../export/safeText';
import { archiveRefusal } from './archivePick';
import { detectCopc } from './copc/copcDetect';
import { formatByteSize } from './formatByteSize';
import { damagedGzip, GzipTarStream, lasSizeFromHeader } from './gunzipFile';
import { gzipSizeFloor, readGzipIsize } from './gzipSize';
import { decodeContext } from './lasDecodeShared';
import { lasOriginFor } from './lasDataOrigin';
import { parseLasHeaderFields } from './lasHeader';
import { LoadError, type LoadErrorCategory } from './loadErrors';
import { MAX_WHOLE_FILE_BYTES } from './loadPlan';
import type { OpfsDirHandle, OpfsFileHandle } from './heavy/opfsSpillStore';
import { estimateIndexDiskDemand, STORAGE_HEADROOM_FLOOR_BYTES, STORAGE_HEADROOM_FRACTION, type StorageEstimateReading } from './heavy/storagePreflight';
import { tileSchemaForHeader } from './heavy/tileRecord';
import type { UnpackRequest } from './storedScans';
import { readTarGzScan } from './untarScan';

/** The most bytes one archive is unpacked to. */
export const MAX_UNPACKED_BYTES = 64 * 1024 ** 3;
/** The most an archive may unpack to, as a multiple of its packed size. */
export const MAX_UNPACK_RATIO = 200;
/** The name of the scan inside its storage directory. */
export const STORED_SCAN_FILE = 'scan';
/** Bytes gathered before one write. */
const WRITE_BYTES = 1024 * 1024;
/** Bytes read before the first progress report and between two reports. */
const PROGRESS_STEP_BYTES = 4 * 1024 * 1024;

export interface UnpackEnv {
  readonly dir: OpfsDirHandle;
  readonly estimate: () => Promise<StorageEstimateReading>;
  /** The share of the packed bytes read so far, 0 to 1. */
  readonly onProgress?: (fraction: number) => void;
  /** Overrides for tests. */
  readonly maxBytes?: number;
  readonly maxRatio?: number;
  /** The most a compressed file is opened at in memory. */
  readonly memoryBytes?: number;
}

/** The size of a scan before it is unpacked. */
interface ScanSize {
  readonly bytes: number;
  /**
   * Set when `bytes` rests on the trailer of a gzip, or when memory could hold
   * the scan. Reads the gzip to its end without keeping it, refuses a damaged
   * one, and resolves with the scan's size.
   */
  readonly confirm?: () => Promise<number>;
}

export interface UnpackedScan {
  readonly name: string;
  readonly bytes: number;
}

/** Browser storage has no file API this context can write with. */
export class StorageUnwritableError extends Error {
  constructor(cause?: unknown) {
    super('browser storage cannot be written here', { cause });
    this.name = 'StorageUnwritableError';
  }
}

const EXTRACT = 'Extract the file and open it, which streams from disk';

function tooLargeUnpacked(name: string, maxBytes: number): LoadError {
  return archiveRefusal(`"${displayEntryName(name)}" unpacks to more than ${formatByteSize(maxBytes)}, the most an archive is unpacked to. ${EXTRACT}.`, 'memory-constraint');
}

function tooCompressed(name: string, ratio: number): LoadError {
  return archiveRefusal(`"${displayEntryName(name)}" unpacks to more than ${ratio} times its compressed size, the most an archive of this size is unpacked to. ${EXTRACT}.`, 'memory-constraint');
}

function outOfStorage(name: string, cause?: unknown): LoadError {
  return archiveRefusal(`Browser storage ran out while "${displayEntryName(name)}" was being unpacked. ${EXTRACT}, or free disk space and open the archive again.`, 'memory-constraint', cause);
}

/** The bytes written reached `limitBytes`, the usable storage less the index. */
function pastUsableStorage(name: string, limitBytes: number): LoadError {
  return archiveRefusal(`"${displayEntryName(name)}" unpacks to more than the ${formatByteSize(limitBytes)} of browser storage that can be used for it. ${EXTRACT}, or free disk space and open the archive again.`, 'memory-constraint');
}

function notEnoughStorage(name: string, scanBytes: number, indexBytes: number, usableBytes: number): LoadError {
  const parts = indexBytes > 0
    ? `${formatByteSize(scanBytes + indexBytes)} of browser storage (${formatByteSize(scanBytes)} for the scan and up to ${formatByteSize(indexBytes)} for its streaming index)`
    : `${formatByteSize(scanBytes)} of browser storage`;
  return archiveRefusal(`"${displayEntryName(name)}" needs about ${parts}, and about ${formatByteSize(Math.max(0, usableBytes))} can be used. ${EXTRACT}, or free disk space and open the archive again.`, 'memory-constraint');
}

/** Storage that may be used: what is free less the index reserve, or no figure when the browser gives none. */
export function usableStorage(reading: StorageEstimateReading): number | null {
  const { available, quotaBytes, usageBytes } = reading;
  if (!available || !Number.isFinite(quotaBytes) || !Number.isFinite(usageBytes)) return null;
  const free = Math.max(0, quotaBytes! - usageBytes!);
  return free - Math.max(STORAGE_HEADROOM_FLOOR_BYTES, free * STORAGE_HEADROOM_FRACTION);
}

/**
 * The most the streaming index of the scan starting with `head` occupies. A
 * COPC file streams without one. Zero for a head no index can be built from,
 * which the loader refuses once the file opens.
 */
export function indexBytesFor(head: Uint8Array): number {
  const bytes = head.slice().buffer;
  if (detectCopc(bytes).isCopc) return 0;
  try {
    const header = parseLasHeaderFields(bytes);
    const schema = tileSchemaForHeader(header.pointFormat, decodeContext(header, lasOriginFor(header, null).origin));
    const demand = estimateIndexDiskDemand({ pointCount: header.pointCount, schema });
    return demand.known ? demand.bytes : 0;
  } catch {
    return 0;
  }
}

/** An open output file: a sync access handle, or a writable stream where there is none. */
interface Output {
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
  /** Let go of the file without keeping what was written. */
  discard(): Promise<void>;
}

/**
 * Open `file` for writing. Sync access handles exist in workers from Safari
 * 15.2, Chrome 102 and Firefox 111; createWritable covers Chrome 86 to 101.
 */
async function openOutput(file: OpfsFileHandle): Promise<Output> {
  let cause: unknown;
  if (typeof file.createSyncAccessHandle === 'function') {
    try {
      const handle = await file.createSyncAccessHandle();
      let at = 0;
      return {
        write: async (bytes) => {
          let done = 0;
          while (done < bytes.byteLength) {
            const n = await handle.write(done === 0 ? bytes : bytes.subarray(done), { at });
            if (!(n > 0)) throw new Error(`the browser stored ${String(n)} of ${bytes.byteLength - done} bytes`);
            at += n;
            done += n;
          }
        },
        close: async () => {
          await handle.flush();
          await handle.close();
        },
        discard: async () => handle.close(),
      };
    } catch (err) {
      cause = err;
    }
  }
  if (typeof file.createWritable !== 'function') throw new StorageUnwritableError(cause);
  try {
    const writable = await file.createWritable();
    return {
      write: (bytes) => writable.write(bytes),
      close: () => writable.close(),
      discard: () => (writable.abort ? writable.abort() : writable.close()),
    };
  } catch (err) {
    throw new StorageUnwritableError(err);
  }
}

/** Writes one scan, checking storage from its header before the file is opened. */
class ScanSink {
  private readonly buffer = new Uint8Array(WRITE_BYTES);
  private filled = 0;
  private written = 0;
  /** The most bytes the scan may take, set with the output. */
  private limit = Infinity;
  private output: Output | null = null;
  private readonly env: UnpackEnv;
  private readonly name: string;
  private readonly sizeFrom: (head: Uint8Array) => ScanSize;
  private size: ScanSize = { bytes: 0 };

  /** `sizeFrom` gives the scan's size, or the least it can be, from its first bytes. */
  constructor(env: UnpackEnv, name: string, sizeFrom: (head: Uint8Array) => ScanSize) {
    this.env = env;
    this.name = name;
    this.sizeFrom = sizeFrom;
  }

  async write(part: Uint8Array): Promise<void> {
    let at = 0;
    while (at < part.byteLength) {
      const k = Math.min(part.byteLength - at, WRITE_BYTES - this.filled);
      this.buffer.set(part.subarray(at, at + k), this.filled);
      this.filled += k;
      at += k;
      if (this.filled === WRITE_BYTES) await this.flush();
    }
  }

  async finish(): Promise<UnpackedScan> {
    await this.flush();
    await this.stored(() => this.output!.close());
    this.output = null;
    return { name: this.name, bytes: this.written };
  }

  async discard(): Promise<void> {
    const output = this.output;
    this.output = null;
    await output?.discard();
  }

  private async open(): Promise<Output> {
    const head = this.buffer.subarray(0, this.filled);
    this.size = this.sizeFrom(head);
    const usable = usableStorage(await this.env.estimate());
    if (usable !== null) {
      const index = indexBytesFor(head);
      let scan = Math.max(this.size.bytes, this.filled);
      if (scan + index > usable && this.size.confirm) scan = await this.size.confirm();
      if (scan + index > usable) throw notEnoughStorage(this.name, scan, index, usable);
      this.limit = usable - index;
    }
    let file: OpfsFileHandle;
    try {
      file = await this.env.dir.getFileHandle(STORED_SCAN_FILE, { create: true });
    } catch (err) {
      throw new StorageUnwritableError(err);
    }
    return openOutput(file);
  }

  private async flush(): Promise<void> {
    this.output ??= await this.open();
    if (this.written + this.filled > this.limit) {
      await this.confirmIfSmall();
      throw pastUsableStorage(this.name, this.limit);
    }
    await this.stored(() => this.output!.write(this.buffer.subarray(0, this.filled)));
    this.written += this.filled;
    this.filled = 0;
  }

  /** Refuses a damaged gzip that memory could hold so far, before storage is given as the reason. */
  private async confirmIfSmall(): Promise<void> {
    if (this.written <= (this.env.memoryBytes ?? MAX_WHOLE_FILE_BYTES)) await this.size.confirm?.();
  }

  /** Run a storage call, with its failure as a refusal the user can act on. */
  private async stored(call: () => Promise<void>): Promise<void> {
    try {
      await call();
    } catch (err) {
      await this.confirmIfSmall();
      if ((err as { name?: unknown } | null)?.name === 'QuotaExceededError') throw outOfStorage(this.name, err);
      throw archiveRefusal(`"${displayEntryName(this.name)}" could not be written to browser storage. ${EXTRACT}.`, 'memory-constraint', err);
    }
  }
}

/**
 * The unpacked bytes of `packed`, read a chunk at a time. Counts both sides
 * for progress and refuses past the size and ratio limits. `atEnd` runs once
 * at the end of the stream with the unpacked total.
 */
function guardedReader(
  packed: Blob,
  format: CompressionFormat,
  name: string,
  env: UnpackEnv,
  atEnd?: (total: number) => Promise<void>,
): ReadableStreamDefaultReader<Uint8Array> {
  const maxBytes = env.maxBytes ?? MAX_UNPACKED_BYTES;
  const maxRatio = env.maxRatio ?? MAX_UNPACK_RATIO;
  const memoryBytes = env.memoryBytes ?? MAX_WHOLE_FILE_BYTES;
  let read = 0;
  let reported = 0;
  const count = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, out) {
      read += chunk.byteLength;
      if (read - reported >= PROGRESS_STEP_BYTES || read === packed.size) {
        reported = read;
        env.onProgress?.(read / packed.size);
      }
      out.enqueue(chunk);
    },
  });
  let total = 0;
  const check = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, out) {
      total += chunk.byteLength;
      if (total > maxBytes) throw tooLargeUnpacked(name, maxBytes);
      if (total > memoryBytes && total > packed.size * maxRatio) throw tooCompressed(name, maxRatio);
      out.enqueue(chunk);
    },
    flush: () => atEnd?.(total),
  });
  return (packed.stream() as ReadableStream<Uint8Array>)
    .pipeThrough(count)
    .pipeThrough(new DecompressionStream(format) as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)
    .pipeThrough(check)
    .getReader();
}

/** Refuses a gzip whose trailer size disagrees with the bytes it unpacked to. */
function gzipReader(file: File, name: string, env: UnpackEnv): ReadableStreamDefaultReader<Uint8Array> {
  return guardedReader(file, 'gzip', name, env, async (total) => {
    if (await readGzipIsize(file) !== total % 2 ** 32) throw damagedGzip(new Error('the gzip trailer states another size'));
  });
}

/** Run `body` over each chunk of `reader`; a stream that breaks is refused with `damaged`. */
async function eachChunk(reader: ReadableStreamDefaultReader<Uint8Array>, damaged: (cause: unknown) => LoadError, body: (chunk: Uint8Array) => Promise<void>): Promise<void> {
  try {
    for (;;) {
      let next: ReadableStreamReadResult<Uint8Array>;
      try {
        next = await reader.read();
      } catch (err) {
        throw err instanceof LoadError ? err : damaged(err);
      }
      if (next.done) return;
      await body(next.value);
    }
  } catch (err) {
    reader.cancel().catch(() => {});
    throw err;
  }
}

/** Read the gzip `file` to its end, keeping nothing, and return the size of its content. Refuses a damaged one. */
async function gzipContentBytes(file: File, name: string, env: UnpackEnv): Promise<number> {
  let total = 0;
  await eachChunk(gzipReader(file, name, env), damagedGzip, async (chunk) => {
    total += chunk.byteLength;
  });
  return total;
}

async function unpackGzipLas(req: Extract<UnpackRequest, { kind: 'gzip-las' }>, env: UnpackEnv): Promise<ScanSink> {
  const isize = await readGzipIsize(req.file);
  const sink = new ScanSink(env, req.name, (head) => {
    const byHeader = lasSizeFromHeader(head);
    const bytes = gzipSizeFloor(req.file.size, isize, byHeader);
    // The LAS header and the gzip trailer agreeing to the byte establishes the size.
    if (byHeader > 0 && bytes === byHeader) return { bytes };
    return { bytes, confirm: () => gzipContentBytes(req.file, req.name, env) };
  });
  await guardSink(sink, () => eachChunk(gzipReader(req.file, req.name, env), damagedGzip, (chunk) => sink.write(chunk)));
  return sink;
}

async function unpackGzipTar(req: Extract<UnpackRequest, { kind: 'gzip-tar' }>, env: UnpackEnv): Promise<ScanSink> {
  const stream = new GzipTarStream(req.file, Infinity, undefined, gzipReader(req.file, req.file.name, env));
  let sink: ScanSink | null = null;
  try {
    await readTarGzScan(stream, {
      keep: (entry, name) => {
        const { size: bytes } = entry;
        const confirm = async (): Promise<number> => {
          await gzipContentBytes(req.file, req.file.name, env);
          return bytes;
        };
        // The size is from a tar header whose checksum matched.
        const s = new ScanSink(env, name, () => (bytes > (env.memoryBytes ?? MAX_WHOLE_FILE_BYTES) ? { bytes } : { bytes, confirm }));
        sink = s;
        return (part) => s.write(part);
      },
    });
  } catch (err) {
    await (sink as ScanSink | null)?.discard().catch(() => {});
    throw err;
  }
  // readTarGzScan refuses an archive with no scan, so a sink was made.
  return sink!;
}

async function unpackZip(req: Extract<UnpackRequest, { kind: 'zip' }>, env: UnpackEnv): Promise<ScanSink> {
  const maxBytes = env.maxBytes ?? MAX_UNPACKED_BYTES;
  const maxRatio = env.maxRatio ?? MAX_UNPACK_RATIO;
  if (req.size > maxBytes) throw tooLargeUnpacked(req.name, maxBytes);
  if (req.size > req.packed.size * maxRatio) throw tooCompressed(req.name, maxRatio);
  const shown = `"${displayEntryName(req.name)}"`;
  const bad = (why: string, cause?: unknown): LoadError => archiveRefusal(`This ZIP cannot be read: ${shown} ${why}`, 'malformed-file', cause);
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = guardedReader(req.packed, 'deflate-raw', req.name, env);
  } catch (err) {
    // Chrome 80 to 102 has DecompressionStream without deflate-raw.
    throw archiveRefusal(`This browser cannot unpack a compressed ZIP file. ${EXTRACT}.`, 'unsupported-format', err);
  }
  const sink = new ScanSink(env, req.name, () => ({ bytes: req.size }));
  let total = 0;
  let crc = 0;
  await guardSink(sink, async () => {
    await eachChunk(reader, (cause) => bad('could not be unpacked.', cause), async (chunk) => {
      total += chunk.byteLength;
      if (total > req.size) throw bad('unpacks to more than its declared size.');
      crc = crc32(chunk, crc);
      await sink.write(chunk);
    });
    if (total !== req.size) throw bad('unpacks to less than its declared size.');
    if (crc !== req.crc) throw bad('is damaged (checksum mismatch).');
  });
  return sink;
}

/** Run `body`, letting go of the output when it fails. */
async function guardSink(sink: ScanSink, body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (err) {
    await sink.discard().catch(() => {});
    throw err;
  }
}

/** Unpack the scan `req` names into `env.dir`. The caller deletes the directory when this rejects. */
export async function unpackScan(req: UnpackRequest, env: UnpackEnv): Promise<UnpackedScan> {
  const sink = req.kind === 'zip' ? await unpackZip(req, env) : req.kind === 'gzip-tar' ? await unpackGzipTar(req, env) : await unpackGzipLas(req, env);
  let done!: UnpackedScan;
  await guardSink(sink, async () => {
    done = await sink.finish();
  });
  return done;
}

/** main to worker: unpack `request` into the directory `store`. */
export interface UnpackMessage {
  readonly store: string;
  readonly request: UnpackRequest;
}

/** worker to main. `unavailable` means this browser has no storage the worker can write. */
export type UnpackReply =
  | { readonly type: 'progress'; readonly fraction: number }
  | { readonly type: 'done'; readonly name: string; readonly bytes: number }
  | { readonly type: 'unavailable' }
  | { readonly type: 'error'; readonly category: LoadErrorCategory; readonly message: string };

/** The refusal for an unpack that stopped for a reason of its own. */
export function unpackFailed(request: UnpackRequest, cause?: unknown): LoadError {
  const name = request.kind === 'gzip-tar' ? request.file.name : request.name;
  return archiveRefusal(`"${displayEntryName(name)}" could not be unpacked into browser storage. ${EXTRACT}.`, 'memory-constraint', cause);
}

/** Do what `message` asks and return the closing reply. Never rejects. */
export async function answerUnpack(
  message: UnpackMessage,
  host: Omit<UnpackEnv, 'dir'> & { readonly getRoot: () => Promise<OpfsDirHandle> },
): Promise<UnpackReply> {
  try {
    let dir: OpfsDirHandle;
    try {
      dir = await (await host.getRoot()).getDirectoryHandle(message.store, { create: true });
    } catch (err) {
      throw new StorageUnwritableError(err);
    }
    const { name, bytes } = await unpackScan(message.request, { ...host, dir });
    return { type: 'done', name, bytes };
  } catch (err) {
    if (err instanceof StorageUnwritableError) return { type: 'unavailable' };
    const refusal = err instanceof LoadError ? err : unpackFailed(message.request, err);
    return { type: 'error', category: refusal.category, message: refusal.message };
  }
}
