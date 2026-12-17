/**
 * zipRead.ts: a bounded ZIP reader for review packages and zipped scans.
 *
 * Reads from a Blob, so a large stored entry (a scan) is handed on as a slice
 * of the archive and never copied into memory. Supports the store and deflate
 * methods and the classic (non-ZIP64) format, the same format the store-only
 * writer in `convert/zipStore.ts` produces.
 *
 * Every limit is checked from the central directory before any entry is read:
 * entry count, total and per-entry unpacked size, and the declared expansion
 * ratio. Names must be safe relative paths and unique. Inflation stops at the
 * declared size, and each entry read in memory is checked against its CRC-32.
 */
import { crc32 } from '../convert/zipStore';
import { unsafeEntryName } from '../export/safeText';

export type ZipReadErrorCode = 'not-zip' | 'zip64' | 'encrypted' | 'method' | 'name' | 'duplicate' | 'limit' | 'corrupt' | 'crc' | 'unsupported';

/** A ZIP that cannot be read, with a code for the caller and a plain reason. */
export class ZipReadError extends Error {
  readonly code: ZipReadErrorCode;
  readonly entry: string | null;
  constructor(code: ZipReadErrorCode, message: string, entry: string | null = null) {
    super(message);
    this.name = 'ZipReadError';
    this.code = code;
    this.entry = entry;
  }
}

export interface ZipReadLimits {
  readonly maxEntries: number;
  /** Sum of the unpacked sizes of every entry. */
  readonly maxTotalBytes: number;
  /** Unpacked size of one entry read into memory with {@link readZipEntry}. */
  readonly maxEntryBytes: number;
  /** Largest unpacked-to-packed ratio allowed for a deflated entry; deflate cannot exceed about 1032. */
  readonly maxRatio: number;
}

export const DEFAULT_ZIP_READ_LIMITS: ZipReadLimits = {
  maxEntries: 10_000,
  maxTotalBytes: 0xffffffff,
  maxEntryBytes: 512 * 1024 * 1024,
  maxRatio: 1100,
};

/** One file in the archive, as its central directory records it. */
export interface ZipDirEntry {
  readonly name: string;
  /** 0 = stored, 8 = deflated. */
  readonly method: 0 | 8;
  readonly compressedSize: number;
  /** Unpacked size in bytes. */
  readonly size: number;
  readonly crc: number;
  /** Offset of the entry's local header in the archive. */
  readonly headerOffset: number;
  /** Offset the entry's data must end at or before: the next local header, or the central directory. */
  readonly dataLimit: number;
}

const EOCD_SIG = 0x06054b50;
const CDH_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const EOCD_SIZE = 22;
const MAX_COMMENT = 0xffff;

async function bytesAt(blob: Blob, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

/** Read and check the archive's central directory. */
export async function readZipDirectory(blob: Blob, limits: ZipReadLimits = DEFAULT_ZIP_READ_LIMITS): Promise<ZipDirEntry[]> {
  if (blob.size < EOCD_SIZE) throw new ZipReadError('not-zip', 'The file is not a ZIP archive.');
  const tailStart = Math.max(0, blob.size - EOCD_SIZE - MAX_COMMENT);
  const tail = await bytesAt(blob, tailStart, blob.size);
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - EOCD_SIZE; i >= 0; i--) {
    if (tv.getUint32(i, true) === EOCD_SIG && i + EOCD_SIZE + tv.getUint16(i + 20, true) === tail.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipReadError('not-zip', 'The file is not a ZIP archive.');
  const disk = tv.getUint16(eocd + 4, true);
  const cdDisk = tv.getUint16(eocd + 6, true);
  const countHere = tv.getUint16(eocd + 8, true);
  const count = tv.getUint16(eocd + 10, true);
  const cdSize = tv.getUint32(eocd + 12, true);
  const cdOffset = tv.getUint32(eocd + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipReadError('zip64', 'ZIP64 archives are not supported.');
  }
  if (disk !== 0 || cdDisk !== 0 || countHere !== count) {
    throw new ZipReadError('unsupported', 'Split or multi-part ZIP archives are not supported.');
  }
  if (count > limits.maxEntries) {
    throw new ZipReadError('limit', `The archive holds ${count} files; at most ${limits.maxEntries} are allowed.`);
  }
  const eocdAbs = tailStart + eocd;
  if (cdOffset + cdSize > eocdAbs) throw new ZipReadError('corrupt', 'The ZIP central directory is damaged.');

  const cd = await bytesAt(blob, cdOffset, cdOffset + cdSize);
  const cv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const seen = new Set<string>();
  const found: { name: string; method: 0 | 8; compressedSize: number; size: number; crc: number; headerOffset: number; nameBytes: number }[] = [];
  let total = 0;
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.length || cv.getUint32(p, true) !== CDH_SIG) {
      throw new ZipReadError('corrupt', 'The ZIP central directory is damaged.');
    }
    const flags = cv.getUint16(p + 8, true);
    const method = cv.getUint16(p + 10, true);
    const crc = cv.getUint32(p + 16, true);
    const compressedSize = cv.getUint32(p + 20, true);
    const size = cv.getUint32(p + 24, true);
    const nameLen = cv.getUint16(p + 28, true);
    const extraLen = cv.getUint16(p + 30, true);
    const commentLen = cv.getUint16(p + 32, true);
    const headerOffset = cv.getUint32(p + 42, true);
    if (p + 46 + nameLen > cd.length) throw new ZipReadError('corrupt', 'The ZIP central directory is damaged.');
    const name = decoder.decode(cd.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;

    if (compressedSize === 0xffffffff || size === 0xffffffff || headerOffset === 0xffffffff) {
      throw new ZipReadError('zip64', 'ZIP64 archives are not supported.', name);
    }
    if (flags & 0x0001) throw new ZipReadError('encrypted', `"${name}" is encrypted.`, name);
    if (name.endsWith('/') && size === 0 && compressedSize === 0) continue;
    if (method !== 0 && method !== 8) {
      throw new ZipReadError('method', `"${name}" uses a compression method OLV does not read.`, name);
    }
    const unsafe = unsafeEntryName(name);
    if (unsafe) throw new ZipReadError('name', `A file in the archive has an unsafe name: ${unsafe}.`, name);
    if (seen.has(name)) throw new ZipReadError('duplicate', `"${name}" appears more than once.`, name);
    seen.add(name);
    if (method === 0 && compressedSize !== size) throw new ZipReadError('corrupt', `"${name}" has inconsistent sizes.`, name);
    if (method === 8 && size > Math.max(compressedSize, 1) * limits.maxRatio) {
      throw new ZipReadError('limit', `"${name}" expands far more than a normal file.`, name);
    }
    if (headerOffset + 30 + nameLen + compressedSize > cdOffset) throw new ZipReadError('corrupt', `"${name}" lies outside the archive data.`, name);
    total += size;
    if (total > limits.maxTotalBytes) throw new ZipReadError('limit', 'The archive unpacks to more data than is allowed.');
    found.push({ name, method, compressedSize, size, crc, headerOffset, nameBytes: nameLen });
  }
  // Each file's data must end before the next file begins: entries that share
  // bytes would let a small archive unpack the same data many times.
  // The local header's extra field is checked when the entry is read.
  const byOffset = found.slice().sort((x, y) => x.headerOffset - y.headerOffset);
  const limitOf = new Map<string, number>();
  for (let k = 0; k < byOffset.length; k++) {
    const cur = byOffset[k]!;
    const next = byOffset[k + 1];
    const limit = next ? next.headerOffset : cdOffset;
    if (next && cur.headerOffset + 30 + cur.nameBytes + cur.compressedSize > limit) {
      throw new ZipReadError('corrupt', `"${next.name}" overlaps another file in the archive.`, next.name);
    }
    limitOf.set(cur.name, limit);
  }
  return found.map((e) => ({
    name: e.name,
    method: e.method,
    compressedSize: e.compressedSize,
    size: e.size,
    crc: e.crc,
    headerOffset: e.headerOffset,
    dataLimit: limitOf.get(e.name)!,
  }));
}

/** Offset of an entry's data, after checking its local header agrees with the directory. */
async function dataStart(blob: Blob, entry: ZipDirEntry): Promise<number> {
  const head = await bytesAt(blob, entry.headerOffset, entry.headerOffset + 30);
  const hv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (head.length < 30 || hv.getUint32(0, true) !== LFH_SIG) {
    throw new ZipReadError('corrupt', `"${entry.name}" has a damaged header.`, entry.name);
  }
  const nameLen = hv.getUint16(26, true);
  const extraLen = hv.getUint16(28, true);
  const nameBytes = await bytesAt(blob, entry.headerOffset + 30, entry.headerOffset + 30 + nameLen);
  if (new TextDecoder().decode(nameBytes) !== entry.name || hv.getUint16(8, true) !== entry.method) {
    throw new ZipReadError('corrupt', `"${entry.name}" has a header that does not match the directory.`, entry.name);
  }
  const start = entry.headerOffset + 30 + nameLen + extraLen;
  if (start + entry.compressedSize > blob.size) throw new ZipReadError('corrupt', `"${entry.name}" is truncated.`, entry.name);
  if (start + entry.compressedSize > entry.dataLimit) {
    throw new ZipReadError('corrupt', `"${entry.name}" runs into the next file or the central directory.`, entry.name);
  }
  return start;
}

/** A stored entry as a slice of the archive, without reading it. */
export async function zipEntryBlob(blob: Blob, entry: ZipDirEntry): Promise<Blob> {
  if (entry.method !== 0) throw new ZipReadError('method', `"${entry.name}" is compressed and cannot be opened in place.`, entry.name);
  const start = await dataStart(blob, entry);
  return blob.slice(start, start + entry.size);
}

/** An entry's unpacked bytes, checked against its declared size and CRC-32. */
export async function readZipEntry(
  blob: Blob,
  entry: ZipDirEntry,
  limits: ZipReadLimits = DEFAULT_ZIP_READ_LIMITS,
): Promise<Uint8Array> {
  if (entry.size > limits.maxEntryBytes) {
    throw new ZipReadError('limit', `"${entry.name}" is too large to open in memory.`, entry.name);
  }
  const start = await dataStart(blob, entry);
  const packed = blob.slice(start, start + entry.compressedSize);
  let bytes: Uint8Array;
  if (entry.method === 0) {
    bytes = new Uint8Array(await packed.arrayBuffer());
  } else {
    if (typeof DecompressionStream === 'undefined') {
      throw new ZipReadError('unsupported', 'This browser cannot unpack compressed ZIP entries.', entry.name);
    }
    bytes = new Uint8Array(entry.size);
    let filled = 0;
    const reader = packed.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (filled + value.length > entry.size) {
          throw new ZipReadError('corrupt', `"${entry.name}" unpacks to more than its declared size.`, entry.name);
        }
        bytes.set(value, filled);
        filled += value.length;
      }
    } catch (e) {
      await reader.cancel().catch(() => undefined);
      if (e instanceof ZipReadError) throw e;
      throw new ZipReadError('corrupt', `"${entry.name}" could not be unpacked.`, entry.name);
    }
    if (filled !== entry.size) throw new ZipReadError('corrupt', `"${entry.name}" unpacks to less than its declared size.`, entry.name);
  }
  if (crc32(bytes) !== entry.crc) throw new ZipReadError('crc', `"${entry.name}" is damaged (checksum mismatch).`, entry.name);
  return bytes;
}
