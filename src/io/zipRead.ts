/**
 * zipRead.ts: a bounded ZIP reader for review packages and zipped scans.
 *
 * Reads from a Blob, so a large stored entry (a scan) is handed on as a slice
 * of the archive and never copied into memory. Supports the store and deflate
 * methods, the classic format the store-only writer in `convert/zipStore.ts`
 * produces, and ZIP64: the ZIP64 end records and the 0x0001 extra field that
 * hold 64-bit counts, sizes and offsets. A 64-bit value above
 * Number.MAX_SAFE_INTEGER is refused as corrupt. Split archives are refused.
 *
 * Every limit is checked from the central directory before any entry is read:
 * entry count, total and per-entry unpacked size, and the declared expansion
 * ratio. The directory's declared size must fit its entry count before it is
 * read, and a read the browser refuses is reported as a ZipReadError. Names must be safe relative paths and unique. Inflation stops at the
 * declared size, and each entry read in memory is checked against its CRC-32.
 */
import { crc32 } from '../convert/zipStore';
import { displayEntryName, unsafeEntryName } from '../export/safeText';

export type ZipReadErrorCode = 'not-zip' | 'encrypted' | 'method' | 'name' | 'duplicate' | 'limit' | 'corrupt' | 'crc' | 'unsupported';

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
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const EOCD_SIZE = 22;
const ZIP64_LOCATOR_SIZE = 20;
const ZIP64_EOCD_MIN_SIZE = 56;
const ZIP64_EXTRA_ID = 0x0001;
const MAX_COMMENT = 0xffff;
const U16_SENTINEL = 0xffff;
const U32_SENTINEL = 0xffffffff;
/** High 32 bits of Number.MAX_SAFE_INTEGER (2^53 - 1). */
const MAX_SAFE_HIGH = 0x1fffff;

/** The fixed part of a central directory header, the smallest one can be. */
const CDH_FIXED = 46;
/** The largest central directory header: the fixed part plus a full name, extra field and comment. */
const CDH_MAX = CDH_FIXED + 3 * 0xffff;

/** Bytes of the archive. A read the browser refuses (a file changed on disk, an allocation failure) is a ZipReadError. */
async function bytesAt(blob: Blob, start: number, end: number): Promise<Uint8Array> {
  try {
    return new Uint8Array(await blob.slice(start, end).arrayBuffer());
  } catch {
    throw new ZipReadError('corrupt', 'Part of the archive could not be read from the file.');
  }
}

function damagedDirectory(): ZipReadError {
  return new ZipReadError('corrupt', 'The ZIP central directory is damaged.');
}

/** A little-endian 64-bit value, or null when it is above Number.MAX_SAFE_INTEGER. */
function readUint64(v: DataView, at: number): number | null {
  const lo = v.getUint32(at, true);
  const hi = v.getUint32(at + 4, true);
  return hi > MAX_SAFE_HIGH ? null : hi * 0x100000000 + lo;
}

/** The data of the first 0x0001 (ZIP64) block in an extra field, or null when there is none. */
function zip64Extra(extra: Uint8Array): DataView | null {
  const v = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  let q = 0;
  while (q + 4 <= extra.length) {
    const id = v.getUint16(q, true);
    const len = v.getUint16(q + 2, true);
    if (q + 4 + len > extra.length) return null;
    if (id === ZIP64_EXTRA_ID) return new DataView(extra.buffer, extra.byteOffset + q + 4, len);
    q += 4 + len;
  }
  return null;
}

/** Reads 64-bit fields from a ZIP64 extra block in order; null when a field is missing or unsafe. */
class Zip64Fields {
  private at = 0;
  private readonly block: DataView | null;
  constructor(block: DataView | null) {
    this.block = block;
  }
  next64(): number | null {
    if (!this.block || this.at + 8 > this.block.byteLength) return null;
    const value = readUint64(this.block, this.at);
    this.at += 8;
    return value;
  }
  next32(): number | null {
    if (!this.block || this.at + 4 > this.block.byteLength) return null;
    const value = this.block.getUint32(this.at, true);
    this.at += 4;
    return value;
  }
}

interface EndRecord {
  readonly disk: number;
  readonly cdDisk: number;
  readonly countHere: number;
  readonly count: number;
  readonly cdSize: number;
  readonly cdOffset: number;
  /** Offset the central directory must end at or before. */
  readonly cdEnd: number;
}

/**
 * The ZIP64 end record, when the classic one holds a 0xFFFF or 0xFFFFFFFF
 * field and a ZIP64 locator sits just before it. Without a locator the classic
 * values stand: a classic archive can hold exactly 65,535 entries.
 */
async function zip64EndRecord(blob: Blob, classic: EndRecord, eocdAbs: number): Promise<EndRecord> {
  const sentinel = classic.disk === U16_SENTINEL || classic.cdDisk === U16_SENTINEL
    || classic.countHere === U16_SENTINEL || classic.count === U16_SENTINEL
    || classic.cdSize === U32_SENTINEL || classic.cdOffset === U32_SENTINEL;
  if (!sentinel || eocdAbs < ZIP64_LOCATOR_SIZE) return classic;
  const locatorAbs = eocdAbs - ZIP64_LOCATOR_SIZE;
  const loc = await bytesAt(blob, locatorAbs, eocdAbs);
  const lv = new DataView(loc.buffer, loc.byteOffset, loc.byteLength);
  if (lv.getUint32(0, true) !== ZIP64_LOCATOR_SIG) return classic;
  const recordDisk = lv.getUint32(4, true);
  const recordOffset = readUint64(lv, 8);
  const disks = lv.getUint32(16, true);
  if (recordDisk !== 0 || disks > 1) {
    throw new ZipReadError('unsupported', 'Split or multi-part ZIP archives are not supported.');
  }
  if (recordOffset === null || recordOffset + ZIP64_EOCD_MIN_SIZE > locatorAbs) throw damagedDirectory();
  const rec = await bytesAt(blob, recordOffset, recordOffset + ZIP64_EOCD_MIN_SIZE);
  const rv = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
  const recordSize = readUint64(rv, 4);
  if (rv.getUint32(0, true) !== ZIP64_EOCD_SIG || recordSize === null
    || recordSize < ZIP64_EOCD_MIN_SIZE - 12 || recordOffset + 12 + recordSize > locatorAbs) {
    throw damagedDirectory();
  }
  const countHere = readUint64(rv, 24);
  const count = readUint64(rv, 32);
  const cdSize = readUint64(rv, 40);
  const cdOffset = readUint64(rv, 48);
  if (countHere === null || count === null || cdSize === null || cdOffset === null) throw damagedDirectory();
  const z: EndRecord = { disk: rv.getUint32(16, true), cdDisk: rv.getUint32(20, true), countHere, count, cdSize, cdOffset, cdEnd: recordOffset };
  // A classic field that is not a sentinel must agree with the ZIP64 record.
  const agrees = (c: number, s: number, v: number): boolean => c === s || c === v;
  if (!agrees(classic.disk, U16_SENTINEL, z.disk) || !agrees(classic.cdDisk, U16_SENTINEL, z.cdDisk)
    || !agrees(classic.countHere, U16_SENTINEL, z.countHere) || !agrees(classic.count, U16_SENTINEL, z.count)
    || !agrees(classic.cdSize, U32_SENTINEL, z.cdSize) || !agrees(classic.cdOffset, U32_SENTINEL, z.cdOffset)) {
    throw damagedDirectory();
  }
  return z;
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
  const eocdAbs = tailStart + eocd;
  const classic: EndRecord = {
    disk: tv.getUint16(eocd + 4, true),
    cdDisk: tv.getUint16(eocd + 6, true),
    countHere: tv.getUint16(eocd + 8, true),
    count: tv.getUint16(eocd + 10, true),
    cdSize: tv.getUint32(eocd + 12, true),
    cdOffset: tv.getUint32(eocd + 16, true),
    cdEnd: eocdAbs,
  };
  const { disk, cdDisk, countHere, count, cdSize, cdOffset, cdEnd } = await zip64EndRecord(blob, classic, eocdAbs);
  if (disk !== 0 || cdDisk !== 0 || countHere !== count) {
    throw new ZipReadError('unsupported', 'Split or multi-part ZIP archives are not supported.');
  }
  if (count > limits.maxEntries) {
    throw new ZipReadError('limit', `The archive holds ${count} files; at most ${limits.maxEntries} are allowed.`);
  }
  // Each header takes 46 to 46 + 3 * 65,535 bytes, so the declared size must
  // fit the entry count before the directory is read into memory.
  if (cdSize < count * CDH_FIXED || cdSize > count * CDH_MAX) throw damagedDirectory();
  if (cdOffset + cdSize > cdEnd) throw damagedDirectory();

  const cd = await bytesAt(blob, cdOffset, cdOffset + cdSize);
  const cv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const seen = new Set<string>();
  const found: { name: string; method: 0 | 8; compressedSize: number; size: number; crc: number; headerOffset: number; nameBytes: number }[] = [];
  let total = 0;
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + CDH_FIXED > cd.length || cv.getUint32(p, true) !== CDH_SIG) throw damagedDirectory();
    const flags = cv.getUint16(p + 8, true);
    const method = cv.getUint16(p + 10, true);
    const crc = cv.getUint32(p + 16, true);
    let compressedSize: number | null = cv.getUint32(p + 20, true);
    let size: number | null = cv.getUint32(p + 24, true);
    const nameLen = cv.getUint16(p + 28, true);
    const extraLen = cv.getUint16(p + 30, true);
    const commentLen = cv.getUint16(p + 32, true);
    const diskStart = cv.getUint16(p + 34, true);
    let headerOffset: number | null = cv.getUint32(p + 42, true);
    if (p + 46 + nameLen > cd.length) throw damagedDirectory();
    const name = decoder.decode(cd.subarray(p + 46, p + 46 + nameLen));
    const extraStart = p + 46 + nameLen;
    p += 46 + nameLen + extraLen + commentLen;

    // ZIP64: each 32-bit field set to 0xFFFFFFFF (and a 0xFFFF disk number)
    // takes its value from the 0x0001 extra field, in this fixed order.
    if (size === U32_SENTINEL || compressedSize === U32_SENTINEL || headerOffset === U32_SENTINEL || diskStart === U16_SENTINEL) {
      if (extraStart + extraLen > cd.length) throw damagedDirectory();
      const fields = new Zip64Fields(zip64Extra(cd.subarray(extraStart, extraStart + extraLen)));
      if (size === U32_SENTINEL) size = fields.next64();
      if (compressedSize === U32_SENTINEL) compressedSize = fields.next64();
      if (headerOffset === U32_SENTINEL) headerOffset = fields.next64();
      const disk64 = diskStart === U16_SENTINEL ? fields.next32() : diskStart;
      if (size === null || compressedSize === null || headerOffset === null || disk64 === null) {
        throw new ZipReadError('corrupt', `"${displayEntryName(name)}" has a damaged ZIP64 size or offset.`, name);
      }
      if (disk64 !== 0) throw new ZipReadError('unsupported', 'Split or multi-part ZIP archives are not supported.');
    }
    if (flags & 0x0001) throw new ZipReadError('encrypted', `"${displayEntryName(name)}" is encrypted.`, name);
    // A directory entry holds no data. A deflated one still has the 2 bytes of an empty stream.
    if (name.endsWith('/') && size === 0) continue;
    if (method !== 0 && method !== 8) {
      throw new ZipReadError('method', `"${displayEntryName(name)}" uses a compression method OLV does not read.`, name);
    }
    const unsafe = unsafeEntryName(name);
    if (unsafe) throw new ZipReadError('name', `A file in the archive has an unsafe name: ${unsafe}.`, name);
    if (seen.has(name)) throw new ZipReadError('duplicate', `"${displayEntryName(name)}" appears more than once.`, name);
    seen.add(name);
    if (method === 0 && compressedSize !== size) throw new ZipReadError('corrupt', `"${displayEntryName(name)}" has inconsistent sizes.`, name);
    if (method === 8 && size > Math.max(compressedSize, 1) * limits.maxRatio) {
      throw new ZipReadError('limit', `"${displayEntryName(name)}" expands far more than a normal file.`, name);
    }
    if (headerOffset + 30 + nameLen + compressedSize > cdOffset) throw new ZipReadError('corrupt', `"${displayEntryName(name)}" lies outside the archive data.`, name);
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
      throw new ZipReadError('corrupt', `"${displayEntryName(next.name)}" overlaps another file in the archive.`, next.name);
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
    throw new ZipReadError('corrupt', `"${displayEntryName(entry.name)}" has a damaged header.`, entry.name);
  }
  const nameLen = hv.getUint16(26, true);
  const extraLen = hv.getUint16(28, true);
  const nameBytes = await bytesAt(blob, entry.headerOffset + 30, entry.headerOffset + 30 + nameLen);
  if (new TextDecoder().decode(nameBytes) !== entry.name || hv.getUint16(8, true) !== entry.method) {
    throw new ZipReadError('corrupt', `"${displayEntryName(entry.name)}" has a header that does not match the directory.`, entry.name);
  }
  // A ZIP64 local header sets both 32-bit sizes to 0xFFFFFFFF and carries both
  // in its 0x0001 extra field. They must match the directory, unless the sizes
  // follow the data in a data descriptor (flag bit 3).
  const localPacked = hv.getUint32(18, true);
  const localSize = hv.getUint32(22, true);
  if ((localPacked === U32_SENTINEL || localSize === U32_SENTINEL) && !(hv.getUint16(6, true) & 0x0008)) {
    const extraAt = entry.headerOffset + 30 + nameLen;
    const extra = await bytesAt(blob, extraAt, extraAt + extraLen);
    const fields = new Zip64Fields(extra.length === extraLen ? zip64Extra(extra) : null);
    const size64 = fields.next64();
    const packed64 = fields.next64();
    const size = localSize === U32_SENTINEL ? size64 : localSize;
    const packed = localPacked === U32_SENTINEL ? packed64 : localPacked;
    if (size !== entry.size || packed !== entry.compressedSize) {
      throw new ZipReadError('corrupt', `"${displayEntryName(entry.name)}" has a header that does not match the directory.`, entry.name);
    }
  }
  const start = entry.headerOffset + 30 + nameLen + extraLen;
  if (start + entry.compressedSize > blob.size) throw new ZipReadError('corrupt', `"${displayEntryName(entry.name)}" is truncated.`, entry.name);
  if (start + entry.compressedSize > entry.dataLimit) {
    throw new ZipReadError('corrupt', `"${displayEntryName(entry.name)}" runs into the next file or the central directory.`, entry.name);
  }
  return start;
}

/** A stored entry as a slice of the archive, without reading it. */
export async function zipEntryBlob(blob: Blob, entry: ZipDirEntry): Promise<Blob> {
  if (entry.method !== 0) throw new ZipReadError('method', `"${displayEntryName(entry.name)}" is compressed and cannot be opened in place.`, entry.name);
  const start = await dataStart(blob, entry);
  return blob.slice(start, start + entry.size);
}

/** A deflated entry's packed bytes as a slice of the archive, for a caller that inflates and checks them itself. */
export async function zipPackedBlob(blob: Blob, entry: ZipDirEntry): Promise<Blob> {
  const start = await dataStart(blob, entry);
  return blob.slice(start, start + entry.compressedSize);
}

/** An entry's unpacked bytes, checked against its declared size and CRC-32. */
export async function readZipEntry(
  blob: Blob,
  entry: ZipDirEntry,
  limits: ZipReadLimits = DEFAULT_ZIP_READ_LIMITS,
): Promise<Uint8Array> {
  if (entry.size > limits.maxEntryBytes) {
    throw new ZipReadError('limit', `"${displayEntryName(entry.name)}" is too large to open in memory.`, entry.name);
  }
  const start = await dataStart(blob, entry);
  const packed = blob.slice(start, start + entry.compressedSize);
  let bytes: Uint8Array;
  if (entry.method === 0) {
    bytes = await bytesAt(blob, start, start + entry.compressedSize);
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
          throw new ZipReadError('corrupt', `"${displayEntryName(entry.name)}" unpacks to more than its declared size.`, entry.name);
        }
        bytes.set(value, filled);
        filled += value.length;
      }
    } catch (e) {
      await reader.cancel().catch(() => undefined);
      if (e instanceof ZipReadError) throw e;
      throw new ZipReadError('corrupt', `"${displayEntryName(entry.name)}" could not be unpacked.`, entry.name);
    }
    if (filled !== entry.size) throw new ZipReadError('corrupt', `"${displayEntryName(entry.name)}" unpacks to less than its declared size.`, entry.name);
  }
  if (crc32(bytes) !== entry.crc) throw new ZipReadError('crc', `"${displayEntryName(entry.name)}" is damaged (checksum mismatch).`, entry.name);
  return bytes;
}
