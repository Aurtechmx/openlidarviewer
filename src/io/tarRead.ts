/**
 * tarRead.ts: a bounded tar reader for scans shipped as .tar or .tar.gz.
 *
 * Reads ustar, pax and GNU archives in one pass from the start, either from a
 * Blob or from a stream of bytes (a .tar.gz as it decompresses). Entries are
 * stored uncompressed, so a scan in a Blob is handed on as a slice of the
 * archive and never copied into memory. From a stream, the caller names the
 * entries whose bytes are kept; every other entry's bytes are read past and
 * dropped.
 *
 * Every header is checked before it is trusted: the ustar magic, the header
 * checksum, and octal (or GNU base-256) number fields. A pax `path` or `size`
 * record and a GNU long name (`L`) override the header fields; other pax
 * records (extended attributes, times) are skipped undecoded. Names must be
 * safe relative paths (export/safeText.ts) and unique. Links, devices and
 * FIFOs are listed with no data for the caller to judge (untarScan.ts).
 * Sparse files and other entry types are refused, as is an entry whose data
 * runs past the end of the file.
 *
 * A global pax header (`g`, which `git archive` writes to hold the commit id
 * as a `comment` record) is read with POSIX rules: its records apply to every
 * later entry until a later global header replaces them, an extended (`x`)
 * header overrides them for its own entry, and an empty value removes the
 * key. A global header that sets `size`, `path` or `linkpath` is refused,
 * since it would give every entry the same size, name or link target.
 */
import { displayEntryName, unsafeEntryName } from '../export/safeText';

export type TarReadErrorCode = 'not-tar' | 'checksum' | 'number' | 'name' | 'duplicate' | 'limit' | 'truncated' | 'unsupported' | 'corrupt';

/** A tar archive that cannot be read, with a code for the caller and a plain reason. */
export class TarReadError extends Error {
  readonly code: TarReadErrorCode;
  readonly entry: string | null;
  constructor(code: TarReadErrorCode, message: string, entry: string | null = null) {
    super(message);
    this.name = 'TarReadError';
    this.code = code;
    this.entry = entry;
  }
}

export interface TarReadLimits {
  /** Files and directories, not counting pax or long-name headers. */
  readonly maxEntries: number;
  /**
   * Size of one pax extended or global header or GNU long name, and of the
   * global pax records in force at one time.
   */
  readonly maxMetaBytes: number;
}

export const DEFAULT_TAR_READ_LIMITS: TarReadLimits = {
  maxEntries: 10_000,
  maxMetaBytes: 64 * 1024,
};

/**
 * One entry in the archive. `link` is a hard or symbolic link and `special` a
 * device or FIFO; neither has data to read.
 */
export interface TarEntry {
  /** Relative path with `/` separators; a directory has no trailing slash. */
  readonly name: string;
  readonly kind: 'file' | 'directory' | 'link' | 'special';
  /** Data size in bytes. */
  readonly size: number;
  /** Offset of the entry's first data byte in the archive. */
  readonly dataOffset: number;
}

/** Receives an entry's bytes, one part at a time and in order. */
export type TarPart = (part: Uint8Array) => void | Promise<void>;

/**
 * Archive bytes read in order from the start. Each call returns fewer bytes
 * than asked only at the end of the archive.
 */
export interface TarByteSource {
  /** The next `n` bytes, copied. */
  read(n: number): Promise<Uint8Array>;
  /** Steps over the next `n` bytes and returns how many there were. */
  skip(n: number): Promise<number>;
  /** Hands the next `n` bytes to `use` in parts, for an entry the caller keeps, and returns how many there were. */
  pour(n: number, use: TarPart): Promise<number>;
}

/** A Blob read as a TarByteSource; `skip` reads nothing. */
function blobSource(blob: Blob): TarByteSource {
  let pos = 0;
  const step = (n: number): [number, number] => {
    const start = pos;
    pos = Math.min(blob.size, pos + n);
    return [start, pos];
  };
  const read = async (n: number): Promise<Uint8Array> => {
    const [start, end] = step(n);
    return end > start ? new Uint8Array(await blob.slice(start, end).arrayBuffer()) : new Uint8Array(0);
  };
  return {
    read,
    skip: async (n) => {
      const [start, end] = step(n);
      return end - start;
    },
    pour: async (n, use) => {
      const part = await read(n);
      await use(part);
      return part.byteLength;
    },
  };
}

const BLOCK = 512;
const MAGIC_OFFSET = 257;

const utf8 = new TextDecoder('utf-8', { fatal: true });
const latin1 = new TextDecoder('latin1');

/** True when a 512-byte header carries the ustar magic (POSIX `ustar\0` or GNU `ustar `). */
export function hasUstarMagic(b: Uint8Array): boolean {
  return b.byteLength >= MAGIC_OFFSET + 6
    && b[257] === 0x75 && b[258] === 0x73 && b[259] === 0x74 && b[260] === 0x61 && b[261] === 0x72
    && (b[262] === 0 || b[262] === 0x20);
}

function isPosixUstar(b: Uint8Array): boolean {
  return b[262] === 0 && b[263] === 0x30 && b[264] === 0x30;
}

function isZeroBlock(b: Uint8Array): boolean {
  for (let i = 0; i < BLOCK; i++) if (b[i] !== 0) return false;
  return true;
}

/** An octal field (leading spaces, then digits, ended by NUL or space) or a GNU base-256 field. */
function readNumber(b: Uint8Array, start: number, length: number, field: string): number {
  const first = b[start]!;
  if (first & 0x80) {
    // GNU base-256: big-endian, high bit of the first byte set. A negative value (0xff) is refused.
    if (first === 0xff) throw new TarReadError('number', `The ${field} field is negative.`);
    let value = first & 0x7f;
    for (let i = 1; i < length; i++) {
      value = value * 256 + b[start + i]!;
      if (value > Number.MAX_SAFE_INTEGER) throw new TarReadError('number', `The ${field} field is too large.`);
    }
    return value;
  }
  let i = start;
  const end = start + length;
  while (i < end && b[i] === 0x20) i++;
  let value = 0;
  let digits = 0;
  for (; i < end; i++) {
    const c = b[i]!;
    if (c === 0 || c === 0x20) break;
    if (c < 0x30 || c > 0x37) throw new TarReadError('number', `The ${field} field is not an octal number.`);
    value = value * 8 + (c - 0x30);
    digits++;
  }
  for (; i < end; i++) {
    if (b[i] !== 0 && b[i] !== 0x20) throw new TarReadError('number', `The ${field} field is not an octal number.`);
  }
  if (digits === 0) throw new TarReadError('number', `The ${field} field is empty.`);
  return value;
}

/** The checksum check: the field holds the byte sum of the header with the field itself read as spaces. */
function checksumOk(b: Uint8Array): boolean {
  let stored: number;
  try {
    stored = readNumber(b, 148, 8, 'checksum');
  } catch {
    return false;
  }
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < BLOCK; i++) {
    const v = i >= 148 && i < 156 ? 0x20 : b[i]!;
    unsigned += v;
    signed += v > 127 ? v - 256 : v;
  }
  return stored === unsigned || stored === signed;
}

function cString(b: Uint8Array, start: number, length: number): Uint8Array {
  let end = start;
  while (end < start + length && b[end] !== 0) end++;
  return b.subarray(start, end);
}

function decodeName(bytes: Uint8Array): string {
  try {
    return utf8.decode(bytes);
  } catch {
    throw new TarReadError('name', `The name "${displayEntryName(latin1.decode(bytes))}" is not valid UTF-8.`);
  }
}

/**
 * Parse pax records (`<length> <key>=<value>\n`), each length counting the
 * whole record. Values stay as bytes: extended attribute records
 * (`SCHILY.xattr.*`, `LIBARCHIVE.xattr.*`) hold binary data, so only the
 * values this reader uses are decoded. Each value is a view of `data`.
 */
export function parsePax(data: Uint8Array): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  let pos = 0;
  while (pos < data.length) {
    if (data[pos] === 0) break;
    let len = 0;
    let p = pos;
    while (p < data.length && data[p]! >= 0x30 && data[p]! <= 0x39) {
      len = len * 10 + (data[p]! - 0x30);
      if (len > data.length) throw new TarReadError('corrupt', 'A pax header record is longer than its header.');
      p++;
    }
    if (p === pos || data[p] !== 0x20 || len <= p - pos + 1 || pos + len > data.length || data[pos + len - 1] !== 0x0a) {
      throw new TarReadError('corrupt', 'A pax header record is malformed.');
    }
    const record = data.subarray(p + 1, pos + len - 1);
    const eq = record.indexOf(0x3d);
    if (eq <= 0) throw new TarReadError('corrupt', 'A pax header record has no key.');
    out.set(latin1.decode(record.subarray(0, eq)), record.subarray(eq + 1));
    pos += len;
  }
  return out;
}

/** Drop leading `./` segments, which `tar -c .` writes before every name. */
function stripDotSlash(name: string): string {
  let n = name;
  while (n.startsWith('./')) n = n.slice(2);
  return n;
}

/** Records a global pax header may not set: each would apply to every later entry. */
const GLOBAL_LAYOUT_KEYS = ['size', 'path', 'linkpath'] as const;

const SPARSE_PREFIX = 'GNU.sparse.';

/**
 * Global pax records in force. `bytes` (key and value bytes) and `sparseKeys`
 * (the `GNU.sparse.*` keys) are kept up to date on each merge, so the work per
 * entry depends only on the size of that entry's own extended header.
 */
export interface GlobalPax {
  readonly records: Map<string, Uint8Array>;
  bytes: number;
  readonly sparseKeys: Set<string>;
}

/**
 * Merge a global pax header into the records in force: an empty value removes
 * the key. Refuses a header that sets a layout key, and records in force
 * larger than `maxBytes`. Kept values are copies of their own size.
 */
export function mergeGlobalPax(global: GlobalPax, records: Map<string, Uint8Array>, maxBytes: number): void {
  for (const key of GLOBAL_LAYOUT_KEYS) {
    const v = records.get(key);
    if (v !== undefined && v.length > 0) {
      throw new TarReadError('unsupported', `This tar archive has a global pax header that sets "${key}" for every entry, which OLV does not read.`);
    }
  }
  for (const [k, v] of records) {
    const old = global.records.get(k);
    if (old !== undefined) global.bytes -= k.length + old.length;
    if (v.length === 0) {
      global.records.delete(k);
      global.sparseKeys.delete(k);
    } else {
      // A copy, so a kept record does not hold the rest of its header's payload.
      global.records.set(k, v.slice());
      global.bytes += k.length + v.length;
      if (k.startsWith(SPARSE_PREFIX)) global.sparseKeys.add(k);
    }
  }
  if (global.bytes > maxBytes) throw new TarReadError('limit', `The global pax records in this tar archive are larger than ${maxBytes} bytes.`);
}

/**
 * The value of pax `key` for one entry: its extended header first, then the
 * global records. An empty value in the extended header removes the key, so
 * the header field is used.
 */
function paxValue(pax: Map<string, Uint8Array> | null, global: GlobalPax, key: string): Uint8Array | undefined {
  const local = pax?.get(key);
  if (local !== undefined) return local.length > 0 ? local : undefined;
  return global.records.get(key);
}

/**
 * Whether an entry is a GNU sparse file: its extended header sets a
 * `GNU.sparse.*` record, or a global one stays in force because the extended
 * header does not clear it with an empty value.
 */
function isSparse(pax: Map<string, Uint8Array> | null, global: GlobalPax): boolean {
  let cleared = 0;
  if (pax !== null) {
    for (const [k, v] of pax) {
      if (!k.startsWith(SPARSE_PREFIX)) continue;
      if (v.length > 0) return true;
      if (global.sparseKeys.has(k)) cleared++;
    }
  }
  return cleared < global.sparseKeys.size;
}

const LINK_TYPES = new Set(['1', '2']);
const DEVICE_TYPES = new Set(['3', '4', '6']);

/** The refusal for a link, device or FIFO entry that the caller needs as a file. */
export function notRegularError(entry: TarEntry): TarReadError {
  return entry.kind === 'link'
    ? new TarReadError('unsupported', `"${displayEntryName(entry.name)}" is a link. Only regular files are read from a tar archive.`, entry.name)
    : new TarReadError('unsupported', `"${displayEntryName(entry.name)}" is a device or FIFO. Only regular files are read from a tar archive.`, entry.name);
}

function typeRefusal(type: string, name: string): TarReadError {
  if (type === 'S') return new TarReadError('unsupported', `"${displayEntryName(name)}" is a sparse file, which OLV does not read.`, name);
  return new TarReadError('unsupported', `"${displayEntryName(name)}" has the tar entry type "${displayEntryName(type)}", which OLV does not read.`, name);
}

function entryKind(type: string): TarEntry['kind'] | null {
  if (type === '0' || type === '7') return 'file';
  if (type === '5') return 'directory';
  if (LINK_TYPES.has(type)) return 'link';
  if (DEVICE_TYPES.has(type)) return 'special';
  return null;
}

/**
 * Read and check every header in the archive. `signal` is checked before each
 * header is read; an aborted walk rejects with the signal's reason.
 */
export async function readTarEntries(
  blob: Blob,
  limits: TarReadLimits = DEFAULT_TAR_READ_LIMITS,
  signal?: AbortSignal,
): Promise<TarEntry[]> {
  if (blob.size < BLOCK) throw new TarReadError('not-tar', 'The file is not a tar archive.');
  return (await walkTar(blobSource(blob), limits, signal)).entries;
}

/** The entries of an archive read from a TarByteSource, with the bytes of the entries the caller kept. */
export interface TarStreamRead {
  readonly entries: TarEntry[];
  /** The bytes of each kept entry, as parts in order. */
  readonly kept: Map<TarEntry, Uint8Array[]>;
}

/**
 * Read and check every header in an archive read in order from `source`, with
 * the checks readTarEntries makes. `keep` is asked once for each file entry
 * after its header is checked. The bytes of an entry it accepts with `true` are
 * returned in `kept`; a function it returns receives them as they are read, and
 * nothing is held. The bytes of every other entry are stepped over.
 */
export async function readTarStream(
  source: TarByteSource,
  opts: { limits?: TarReadLimits; signal?: AbortSignal; keep?: (entry: TarEntry) => boolean | TarPart } = {},
): Promise<TarStreamRead> {
  return walkTar(source, opts.limits ?? DEFAULT_TAR_READ_LIMITS, opts.signal, opts.keep);
}

async function walkTar(
  source: TarByteSource,
  limits: TarReadLimits,
  signal?: AbortSignal,
  keep?: (entry: TarEntry) => boolean | TarPart,
): Promise<TarStreamRead> {
  const entries: TarEntry[] = [];
  const kept = new Map<TarEntry, Uint8Array[]>();
  const seen = new Set<string>();
  let pax: Map<string, Uint8Array> | null = null;
  // Records from global pax headers, in force for every later entry.
  const globalPax: GlobalPax = { records: new Map(), bytes: 0, sparseKeys: new Set() };
  let longName: string | null = null;
  let longLink = false;
  let sawEntry = false;
  let pos = 0;
  // Each entry can carry a pax, a long-name and a long-link header, so the header count is capped at four per entry.
  // Global pax headers count toward the same cap.
  const maxHeaders = limits.maxEntries * 4;
  let headers = 0;
  /** Step over the block padding after `size` data bytes; an archive may end inside it. */
  const skipPadding = async (size: number): Promise<void> => {
    const pad = Math.ceil(size / BLOCK) * BLOCK - size;
    if (pad > 0) pos += await source.skip(pad);
  };
  for (;;) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    const pending = pax !== null || longName !== null || longLink;
    const h = await source.read(BLOCK);
    if (h.byteLength < BLOCK) {
      // An archive that stops after a whole entry, with or without its block padding or end blocks, is read as ended; a cut header is not.
      if (h.byteLength === 0 && !pending && sawEntry) break;
      if (pos === 0) throw new TarReadError('not-tar', 'The file is not a tar archive.');
      throw new TarReadError('truncated', 'The tar archive ends inside a header.');
    }
    if (isZeroBlock(h)) {
      if (pending) throw new TarReadError('corrupt', 'The tar archive ends after a pax or long-name header with no file.');
      break;
    }
    if (!hasUstarMagic(h)) {
      throw new TarReadError(pos === 0 ? 'not-tar' : 'corrupt', pos === 0 ? 'The file is not a ustar, pax or GNU tar archive.' : 'A tar header has no ustar magic.');
    }
    if (++headers > maxHeaders) throw new TarReadError('limit', `The tar archive has more than ${maxHeaders} headers.`);
    if (!checksumOk(h)) throw new TarReadError('checksum', 'A tar header checksum does not match.');
    const type = h[156] === 0 ? '0' : String.fromCharCode(h[156]!);
    let size = readNumber(h, 124, 12, 'size');
    pos += BLOCK;
    const dataOffset = pos;

    if (type === 'g') {
      if (size > limits.maxMetaBytes) throw new TarReadError('limit', `A global pax header is larger than ${limits.maxMetaBytes} bytes.`);
      const data = await source.read(size);
      pos += data.byteLength;
      if (data.byteLength < size) throw new TarReadError('truncated', 'The tar archive ends inside a header.');
      mergeGlobalPax(globalPax, parsePax(data), limits.maxMetaBytes);
      await skipPadding(size);
      continue;
    }

    if (type === 'x' || type === 'L' || type === 'K') {
      if (size > limits.maxMetaBytes) throw new TarReadError('limit', `A ${type === 'x' ? 'pax header' : type === 'L' ? 'long name' : 'long link target'} is larger than ${limits.maxMetaBytes} bytes.`);
      if ((type === 'x' && pax !== null) || (type === 'L' && longName !== null) || (type === 'K' && longLink)) {
        throw new TarReadError('corrupt', 'Two pax or long-name headers in a row describe the same file.');
      }
      if (type === 'K') {
        // A GNU long link target: the target is never followed, so it is not read.
        const got = await source.skip(size);
        pos += got;
        if (got < size) throw new TarReadError('truncated', 'The tar archive ends inside a header.');
        longLink = true;
      } else {
        const data = await source.read(size);
        pos += data.byteLength;
        if (data.byteLength < size) throw new TarReadError('truncated', 'The tar archive ends inside a header.');
        if (type === 'x') pax = parsePax(data);
        else longName = decodeName(cString(data, 0, data.length));
      }
      await skipPadding(size);
      continue;
    }

    let raw: string;
    const paxPath = paxValue(pax, globalPax, 'path');
    if (paxPath !== undefined) raw = decodeName(paxPath);
    else if (longName !== null) raw = longName;
    else {
      const base = decodeName(cString(h, 0, 100));
      const prefix = isPosixUstar(h) ? decodeName(cString(h, 345, 155)) : '';
      raw = prefix ? `${prefix}/${base}` : base;
    }
    const paxSize = paxValue(pax, globalPax, 'size');
    if (paxSize !== undefined) {
      const v = latin1.decode(paxSize);
      if (!/^\d{1,16}$/.test(v) || Number(v) > Number.MAX_SAFE_INTEGER) throw new TarReadError('number', `The pax size of "${displayEntryName(raw)}" is not a whole number.`, raw);
      size = Number(v);
    }
    const sparse = isSparse(pax, globalPax);
    pax = null;
    longName = null;
    longLink = false;
    sawEntry = true;

    if (sparse) throw typeRefusal('S', raw);
    const isDir = type === '5';
    const kind = entryKind(type);
    if (kind === null) throw typeRefusal(type, raw);
    // A symbolic link, device or FIFO has no data. A hard link can carry data in a pax archive, which is stepped over.
    if (type === '2' || kind === 'special') size = 0;
    if (isDir) size = 0;

    let name = stripDotSlash(raw);
    if (isDir) {
      let end = name.length;
      while (name[end - 1] === '/') end--;
      name = name.slice(0, end);
    }
    if (!(isDir && (name === '' || name === '.'))) {
      // The archive root (`./`) names nothing to read, so it is not listed.
      const unsafe = unsafeEntryName(name);
      if (unsafe) throw new TarReadError('name', `A file in the tar archive has an unsafe name: ${unsafe}.`, raw);
      if (!isDir) {
        if (seen.has(name)) throw new TarReadError('duplicate', `"${displayEntryName(name)}" appears twice in this tar archive.`, name);
        seen.add(name);
      }
      if (entries.length >= limits.maxEntries) throw new TarReadError('limit', `The tar archive holds more than ${limits.maxEntries} entries.`);
      const entry: TarEntry = { name, kind, size, dataOffset };
      let got: number;
      const wanted = kind === 'file' && (keep?.(entry) ?? false);
      if (typeof wanted === 'function') {
        got = await source.pour(size, wanted);
      } else if (wanted) {
        const parts: Uint8Array[] = [];
        got = await source.pour(size, (part) => void parts.push(part));
        kept.set(entry, parts);
      } else {
        got = await source.skip(size);
      }
      pos += got;
      if (got < size) throw new TarReadError('truncated', `"${displayEntryName(name)}" runs past the end of the tar archive.`, name);
      entries.push(entry);
    }
    await skipPadding(size);
  }
  return { entries, kept };
}

/** The entry's bytes as a slice of the archive; nothing is copied. */
export function tarEntryBlob(blob: Blob, entry: TarEntry): Blob {
  return blob.slice(entry.dataOffset, entry.dataOffset + entry.size);
}
