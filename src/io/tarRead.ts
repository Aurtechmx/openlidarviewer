/**
 * tarRead.ts: a bounded tar reader for scans shipped as .tar or .tar.gz.
 *
 * Reads ustar, pax and GNU archives from a Blob. Entries are stored
 * uncompressed, so a scan is handed on as a slice of the archive and never
 * copied into memory.
 *
 * Every header is checked before it is trusted: the ustar magic, the header
 * checksum, and octal (or GNU base-256) number fields. A pax `path` or `size`
 * record and a GNU long name (`L`) override the header fields. Names must be
 * safe relative paths (export/safeText.ts) and unique. Sparse files, hard and
 * symbolic links, devices, FIFOs, global pax headers and other entry types
 * are refused, as is an entry whose data runs past the end of the file.
 */
import { unsafeEntryName } from '../export/safeText';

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
  /** Size of one pax extended header or GNU long name. */
  readonly maxMetaBytes: number;
}

export const DEFAULT_TAR_READ_LIMITS: TarReadLimits = {
  maxEntries: 10_000,
  maxMetaBytes: 64 * 1024,
};

/** One regular file or directory in the archive. */
export interface TarEntry {
  /** Relative path with `/` separators; a directory has no trailing slash. */
  readonly name: string;
  readonly kind: 'file' | 'directory';
  /** Data size in bytes. */
  readonly size: number;
  /** Offset of the entry's first data byte in the archive. */
  readonly dataOffset: number;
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
    throw new TarReadError('name', `The name "${latin1.decode(bytes)}" is not valid UTF-8.`);
  }
}

/** Parse pax records (`<length> <key>=<value>\n`), each length counting the whole record. */
function parsePax(data: Uint8Array): Map<string, string> {
  const out = new Map<string, string>();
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
    const key = latin1.decode(record.subarray(0, eq));
    let value: string;
    try {
      value = utf8.decode(record.subarray(eq + 1));
    } catch {
      throw new TarReadError('name', `The pax ${key} value is not valid UTF-8.`);
    }
    out.set(key, value);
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

const LINK_TYPES = new Set(['1', '2']);
const DEVICE_TYPES = new Set(['3', '4', '6']);

function typeRefusal(type: string, name: string): TarReadError {
  if (type === 'K') return new TarReadError('unsupported', 'This tar archive holds a link. Only regular files are read from a tar archive.');
  if (LINK_TYPES.has(type)) return new TarReadError('unsupported', `"${name}" is a link. Only regular files are read from a tar archive.`, name);
  if (DEVICE_TYPES.has(type)) return new TarReadError('unsupported', `"${name}" is a device or FIFO. Only regular files are read from a tar archive.`, name);
  if (type === 'S') return new TarReadError('unsupported', `"${name}" is a sparse file, which OLV does not read.`, name);
  if (type === 'g') return new TarReadError('unsupported', 'This tar archive has a global pax header, which OLV does not read.');
  return new TarReadError('unsupported', `"${name}" has the tar entry type "${type}", which OLV does not read.`, name);
}

/** Read and check every header in the archive. */
export async function readTarEntries(blob: Blob, limits: TarReadLimits = DEFAULT_TAR_READ_LIMITS): Promise<TarEntry[]> {
  if (blob.size < BLOCK) throw new TarReadError('not-tar', 'The file is not a tar archive.');
  const entries: TarEntry[] = [];
  const seen = new Set<string>();
  let pax: Map<string, string> | null = null;
  let longName: string | null = null;
  let pos = 0;
  // Each file can carry a pax and a long-name header, so the header count is capped at three per entry.
  const maxHeaders = limits.maxEntries * 3;
  let headers = 0;
  for (;;) {
    if (pos + BLOCK > blob.size) {
      // An archive cut at a block boundary after a whole entry is read as ended; a cut header is not.
      if (pos === blob.size && pax === null && longName === null && entries.length > 0) break;
      throw new TarReadError('truncated', 'The tar archive ends inside a header.');
    }
    const h = new Uint8Array(await blob.slice(pos, pos + BLOCK).arrayBuffer());
    if (isZeroBlock(h)) {
      if (pax !== null || longName !== null) throw new TarReadError('corrupt', 'The tar archive ends after a pax or long-name header with no file.');
      break;
    }
    if (!hasUstarMagic(h)) {
      throw new TarReadError(pos === 0 ? 'not-tar' : 'corrupt', pos === 0 ? 'The file is not a ustar, pax or GNU tar archive.' : 'A tar header has no ustar magic.');
    }
    if (++headers > maxHeaders) throw new TarReadError('limit', `The tar archive holds more than ${limits.maxEntries} entries.`);
    if (!checksumOk(h)) throw new TarReadError('checksum', 'A tar header checksum does not match.');
    const type = h[156] === 0 ? '0' : String.fromCharCode(h[156]!);
    let size = readNumber(h, 124, 12, 'size');
    const dataOffset = pos + BLOCK;

    if (type === 'x' || type === 'L') {
      if (size > limits.maxMetaBytes) throw new TarReadError('limit', `A ${type === 'x' ? 'pax header' : 'long name'} is larger than ${limits.maxMetaBytes} bytes.`);
      if ((type === 'x' && pax !== null) || (type === 'L' && longName !== null)) {
        throw new TarReadError('corrupt', 'Two pax or long-name headers in a row describe the same file.');
      }
      if (dataOffset + size > blob.size) throw new TarReadError('truncated', 'The tar archive ends inside a header.');
      const data = new Uint8Array(await blob.slice(dataOffset, dataOffset + size).arrayBuffer());
      if (type === 'x') pax = parsePax(data);
      else longName = decodeName(cString(data, 0, data.length));
      pos = dataOffset + Math.ceil(size / BLOCK) * BLOCK;
      continue;
    }

    let raw: string;
    if (pax?.has('path')) raw = pax.get('path')!;
    else if (longName !== null) raw = longName;
    else {
      const base = decodeName(cString(h, 0, 100));
      const prefix = isPosixUstar(h) ? decodeName(cString(h, 345, 155)) : '';
      raw = prefix ? `${prefix}/${base}` : base;
    }
    if (pax?.has('size')) {
      const v = pax.get('size')!;
      if (!/^\d{1,16}$/.test(v) || Number(v) > Number.MAX_SAFE_INTEGER) throw new TarReadError('number', `The pax size of "${raw}" is not a whole number.`, raw);
      size = Number(v);
    }
    const sparse = pax !== null && [...pax.keys()].some((k) => k.startsWith('GNU.sparse.'));
    pax = null;
    longName = null;

    if (sparse) throw typeRefusal('S', raw);
    const isDir = type === '5';
    if (!isDir && type !== '0' && type !== '7') throw typeRefusal(type, raw);

    let name = stripDotSlash(raw);
    if (isDir) name = name.replace(/\/+$/, '');
    if (isDir && (name === '' || name === '.')) {
      // The archive root (`./`) names nothing to read.
    } else {
      const unsafe = unsafeEntryName(name);
      if (unsafe) throw new TarReadError('name', `"${raw}" cannot be read: ${unsafe}.`, raw);
      if (!isDir) {
        if (seen.has(name)) throw new TarReadError('duplicate', `"${name}" appears twice in this tar archive.`, name);
        seen.add(name);
      }
      if (entries.length >= limits.maxEntries) throw new TarReadError('limit', `The tar archive holds more than ${limits.maxEntries} entries.`);
      if (isDir) size = 0;
      if (dataOffset + size > blob.size) throw new TarReadError('truncated', `"${name}" runs past the end of the tar archive.`, name);
      entries.push({ name, kind: isDir ? 'directory' : 'file', size, dataOffset });
    }
    pos = dataOffset + Math.ceil((isDir ? 0 : size) / BLOCK) * BLOCK;
  }
  return entries;
}

/** The entry's bytes as a slice of the archive; nothing is copied. */
export function tarEntryBlob(blob: Blob, entry: TarEntry): Blob {
  return blob.slice(entry.dataOffset, entry.dataOffset + entry.size);
}
