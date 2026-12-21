/**
 * gunzipFile.ts: open a gzip-compressed LAS (`.las.gz`, as the Compress export
 * writes) as the LAS or LAZ file it holds, and read a gzip-compressed tar
 * (`.tar.gz`, `.tgz`) as a stream for untarScan.ts.
 *
 * The gzip magic bytes (1f 8b) decide, not the name, and the first 512
 * decompressed bytes decide what is inside. The file is decompressed with the
 * browser's DecompressionStream. A LAS is held whole up to the whole-file
 * limit. A tar is read in order as it decompresses and only the scan it holds
 * is kept (untarScan.ts), with the whole tar under the same limit. Past the
 * limit the scan is unpacked into browser storage when the caller passes
 * `store` (scanStore.ts), and refused where that is not available. A ZIP or
 * any other file inside a gzip is refused.
 */
import { LoadError } from './loadErrors';
import { MAX_WHOLE_FILE_BYTES } from './loadPlan';
import { isGzipHead, isTarHead } from './gzipMagic';
import { gzipSizeFloor, readGzipIsize } from './gzipSize';
import { parseLasHeaderFields } from './lasHeader';
import type { StoreScan } from './storedScans';
import type { TarPart } from './tarRead';

export { isGzipHead };

/** The refusal for a gzip file that holds something other than LAS, LAZ or tar. */
export const GZIP_NOT_LAS = 'This gzip file does not hold a LAS, LAZ or tar file. Only a .las.gz or .tar.gz is opened; extract other compressed files first.';

/** The refusal for a .las.gz or .tar.gz whose inner file is past the whole-file limit. */
export function gzipTooLargeMessage(maxBytes: number, inner: 'las' | 'tar' = 'las'): string {
  return inner === 'tar'
    ? `The tar archive inside this .tar.gz is larger than ${formatMiB(maxBytes)}, the most a compressed file can be opened at. Extract the scan and open it, which streams from disk.`
    : `The LAS inside this .las.gz is larger than ${formatMiB(maxBytes)}, the most a compressed file can be opened at. Extract it and open the LAS file, which streams from disk.`;
}

function formatMiB(bytes: number): string {
  return bytes >= 1024 * 1024 * 1024 ? `${bytes / (1024 * 1024 * 1024)} GiB` : `${Math.round(bytes / 1024)} KiB`;
}

/** The bytes read before the inner file is judged: one tar header. */
const HEAD_BYTES = 512;

/** `site.las.gz` becomes `site.las`; a `.gz` with no inner extension becomes LAS. */
function innerName(name: string): string {
  const bare = name.replace(/\.(gz|gzip)$/i, '');
  return /\.(las|laz)$/i.test(bare) ? bare : `${bare}.las`;
}

function classify(head: Uint8Array): 'las' | 'tar' | null {
  if (isLasMagic(head)) return 'las';
  if (isTarHead(head.slice().buffer)) return 'tar';
  return null;
}

/** The first HEAD_BYTES of `parts`, copied. */
function headOf(parts: readonly Uint8Array[]): Uint8Array {
  const head = new Uint8Array(Math.min(HEAD_BYTES, parts.reduce((n, p) => n + p.byteLength, 0)));
  let at = 0;
  for (const p of parts) {
    if (at >= head.byteLength) break;
    const k = Math.min(p.byteLength, head.byteLength - at);
    head.set(p.subarray(0, k), at);
    at += k;
  }
  return head;
}

/** What an aborted read rejects with. */
export function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Aborted', 'AbortError');
}

/** The refusal for a gzip stream that does not decompress, is cut, or fails its own checks. */
export function damagedGzip(cause: unknown): LoadError {
  return new LoadError('malformed-file', 'This gzip file is damaged and cannot be decompressed.', undefined, { cause, userFacing: true });
}

/** True for the refusal of a scan past the in-memory limit, which storage can take. */
function isPastMemoryLimit(err: unknown): boolean {
  return err instanceof LoadError && err.category === 'memory-constraint';
}

/**
 * Past the in-memory limit by the size in the gzip trailer alone. A cut or
 * damaged file can state any size there, so this is a reason to try storage
 * and is never shown.
 */
export class StatedPastLimit extends Error {}

/**
 * Read a scan in memory, or have `toStorage` unpack it when it is past the
 * in-memory limit. The refusal stands when storage is not available. With
 * `stopEarly`, `inMemory` may reject with StatedPastLimit before it gathers
 * anything. When storage is not available after that, it runs again without
 * `stopEarly`, and the bytes decide between damaged and too large.
 */
export async function inMemoryOrStored<T>(inMemory: (stopEarly: boolean) => Promise<T>, toStorage: (() => Promise<File | null>) | undefined): Promise<T | File> {
  try {
    return await inMemory(toStorage !== undefined);
  } catch (err) {
    const stated = err instanceof StatedPastLimit;
    if (!toStorage || !(stated || isPastMemoryLimit(err))) throw err;
    const stored = await toStorage();
    if (stored) return stored;
    if (stated) return inMemory(false);
    throw err;
  }
}

/** The size the LAS header in `head` describes, or 0: a LAZ, or a header that does not parse. */
export function lasSizeFromHeader(head: Uint8Array): number {
  // The compression bit of the point format marks a LAZ, whose size its header does not give.
  if (head.byteLength < 105 || (head[104]! & 0xc0) !== 0) return 0;
  try {
    const h = parseLasHeaderFields(head.slice().buffer);
    return h.offsetToPointData + h.pointCount * h.pointDataRecordLength;
  } catch {
    return 0;
  }
}

/** The decompressed bytes of `file`, refused when the browser has no DecompressionStream. */
function decompressedReader(file: File): ReadableStreamDefaultReader<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new LoadError('unsupported-format', 'This browser cannot decompress a gzip file. Extract the scan and open it.', undefined, { userFacing: true });
  }
  return file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
}

/**
 * What the gzip `file` holds, judged from its first decompressed bytes: a LAS
 * (or LAZ) or a tar. Refuses a gzip that holds anything else or whose first
 * bytes cannot be decompressed. Reads no further than one tar header.
 */
export async function gzipInner(file: File, opts: { signal?: AbortSignal } = {}): Promise<'las' | 'tar'> {
  const reader = decompressedReader(file);
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < HEAD_BYTES) {
      if (opts.signal?.aborted) throw abortReason(opts.signal);
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      total += value.byteLength;
    }
  } catch (err) {
    if (opts.signal?.aborted ?? false) throw err;
    throw damagedGzip(err);
  } finally {
    reader.cancel().catch(() => {});
  }
  // A file shorter than one tar header can still be a LAS.
  const inner = parts.length > 0 ? classify(headOf(parts)) : null;
  if (inner === null) throw new LoadError('unsupported-format', GZIP_NOT_LAS, undefined, { userFacing: true });
  return inner;
}

/**
 * The LAS or LAZ a gzip holds when `file` is gzip, otherwise `file` itself.
 * Refuses a gzip that does not hold LAS or LAZ, that is damaged, or that
 * decompresses past `maxBytes`. A tar inside opens through scanFromTarGz
 * (untarScan.ts), which keeps only the scan; gunzipLasOrTar tells the two
 * apart in the same read.
 */
export async function gunzipIfGzip(
  file: File,
  opts: { maxBytes?: number; signal?: AbortSignal } = {},
): Promise<File> {
  if (!isGzipHead(await file.slice(0, 2).arrayBuffer())) return file;
  const out = await gunzipLasOrTar(file, opts);
  if (out === 'tar') throw new LoadError('unsupported-format', 'A tar inside a gzip opens through scanFromTarGz.');
  return out;
}

/**
 * The LAS or LAZ the gzip `file` holds, or 'tar' when it holds a tar, judged
 * from the first decompressed bytes in the same read: a LAS is decompressed
 * once, and the read stops at the first tar header for a tar. Refuses a gzip
 * that holds anything else or that is damaged. A LAS that decompresses past
 * `maxBytes` is unpacked by `store`, or refused without it.
 */
export async function gunzipLasOrTar(
  file: File,
  opts: { maxBytes?: number; signal?: AbortSignal; store?: StoreScan } = {},
): Promise<File | 'tar'> {
  const { store } = opts;
  return inMemoryOrStored(
    (stopEarly) => readLasOrTar(file, opts.maxBytes ?? MAX_WHOLE_FILE_BYTES, opts.signal, stopEarly),
    store && (() => store({ kind: 'gzip-las', file, name: innerName(file.name) }, file.lastModified)),
  );
}

/**
 * The in-memory half of gunzipLasOrTar. `stopEarly` refuses a LAS as soon as
 * its header and the gzip trailer put it past `maxBytes`, before its bytes are
 * gathered.
 */
async function readLasOrTar(file: File, maxBytes: number, signal: AbortSignal | undefined, stopEarly: boolean): Promise<File | 'tar'> {
  const reader = decompressedReader(file);
  const parts: Uint8Array[] = [];
  let total = 0;
  let inner: 'las' | 'tar' | null = null;
  try {
    for (;;) {
      if (signal?.aborted) throw abortReason(signal);
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      parts.push(value);
      if (inner === null && total >= HEAD_BYTES) {
        inner = classify(headOf(parts));
        if (inner === null) throw new LoadError('unsupported-format', GZIP_NOT_LAS, undefined, { userFacing: true });
        if (inner === 'tar') break;
        if (stopEarly && gzipSizeFloor(file.size, await readGzipIsize(file), lasSizeFromHeader(headOf(parts))) > maxBytes) {
          throw new StatedPastLimit();
        }
      }
      if (total > maxBytes) {
        const known = inner ?? classify(headOf(parts)) ?? 'las';
        // The tar reader applies its own cap to a tar.
        if (known === 'tar') {
          inner = 'tar';
          break;
        }
        throw new LoadError('memory-constraint', gzipTooLargeMessage(maxBytes, known), undefined, { userFacing: true });
      }
    }
  } catch (err) {
    reader.cancel().catch(() => {});
    if (err instanceof LoadError || err instanceof StatedPastLimit || (signal?.aborted ?? false)) throw err;
    throw damagedGzip(err);
  }
  if (inner === 'tar') {
    reader.cancel().catch(() => {});
    return 'tar';
  }
  // A file shorter than one tar header can still be a LAS.
  if (inner === null && parts.length > 0) inner = classify(headOf(parts));
  if (inner === null) throw new LoadError('unsupported-format', GZIP_NOT_LAS, undefined, { userFacing: true });
  if (inner === 'tar') return 'tar';
  return new File(parts as BlobPart[], innerName(file.name), { lastModified: file.lastModified });
}

/**
 * The tar a gzip holds, read in order as it decompresses (the TarByteSource
 * tarRead.ts reads). Only the bytes the caller takes are kept; read and
 * stepped-over bytes are dropped. Refuses a damaged gzip, and a tar that
 * decompresses past `maxBytes`. `signal` is checked before each decompressed
 * chunk; an aborted read rejects with the signal's reason. `reader` replaces
 * the decompressed stream, for a caller with checks of its own.
 */
export class GzipTarStream {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  /** The unread rest of the current decompressed chunk. */
  private chunk: Uint8Array = new Uint8Array(0);
  private total = 0;
  private ended = false;
  private readonly maxBytes: number;
  private readonly signal: AbortSignal | undefined;

  constructor(file: File, maxBytes: number = MAX_WHOLE_FILE_BYTES, signal?: AbortSignal, reader?: ReadableStreamDefaultReader<Uint8Array>) {
    this.maxBytes = maxBytes;
    this.signal = signal;
    this.reader = reader ?? decompressedReader(file);
  }

  /** True when there are unread bytes, false at the end of the stream. */
  private async fill(): Promise<boolean> {
    while (this.chunk.byteLength === 0) {
      if (this.ended) return false;
      if (this.signal?.aborted) throw abortReason(this.signal);
      let next: ReadableStreamReadResult<Uint8Array>;
      try {
        next = await this.reader.read();
      } catch (err) {
        if (err instanceof LoadError || (this.signal?.aborted ?? false)) throw err;
        throw damagedGzip(err);
      }
      if (next.done) {
        this.ended = true;
        return false;
      }
      this.total += next.value.byteLength;
      if (this.total > this.maxBytes) {
        throw new LoadError('memory-constraint', gzipTooLargeMessage(this.maxBytes, 'tar'), undefined, { userFacing: true });
      }
      this.chunk = next.value;
    }
    return true;
  }

  /** Consume up to `n` bytes, handing each piece to `use` when given. Returns the count consumed. */
  private async consume(n: number, use?: TarPart): Promise<number> {
    let got = 0;
    while (got < n && await this.fill()) {
      const k = Math.min(n - got, this.chunk.byteLength);
      const part = this.chunk.subarray(0, k);
      this.chunk = this.chunk.subarray(k);
      await use?.(part);
      got += k;
    }
    return got;
  }

  async read(n: number): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    const got = await this.consume(n, (p) => void parts.push(p));
    const out = new Uint8Array(got);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.byteLength;
    }
    return out;
  }

  skip(n: number): Promise<number> {
    return this.consume(n);
  }

  pour(n: number, use: TarPart): Promise<number> {
    return this.consume(n, use);
  }

  /** Read to the end of the gzip stream, so a damaged end or a tar past the limit is refused. */
  async drain(): Promise<void> {
    while (await this.fill()) this.chunk = new Uint8Array(0);
  }

  /** Stop decompressing. */
  cancel(): void {
    this.reader.cancel().catch(() => {});
  }
}

function isLasMagic(b: Uint8Array): boolean {
  return b.byteLength >= 4 && b[0] === 0x4c && b[1] === 0x41 && b[2] === 0x53 && b[3] === 0x46;
}
