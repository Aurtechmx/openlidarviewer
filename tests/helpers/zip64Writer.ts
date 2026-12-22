/**
 * zip64Writer.ts: a small ZIP64 writer for the ZIP reader specs, and a sparse
 * Blob that stands in for an archive over 4 GiB without allocating it.
 *
 * The writer lays an archive out as byte segments at absolute offsets. Entry
 * data can be real bytes or a length of zeros, so an entry of several GiB
 * costs nothing until a test reads a slice of it.
 */
import { crc32 } from '../../src/convert/zipStore';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const U32 = 0xffffffff;
const U16 = 0xffff;

export interface Zip64Entry {
  readonly name: string;
  /** Entry data as stored in the archive (packed bytes for a deflated entry). */
  readonly data?: Uint8Array;
  /** Length of zero-filled data, used when `data` is not given. */
  readonly length?: number;
  /** Bytes written at the start of zero-filled data. */
  readonly head?: Uint8Array;
  readonly method?: 0 | 8;
  /** Unpacked size; defaults to the stored length. */
  readonly size?: number;
  /** CRC-32; defaults to the CRC of `data`, or 0. */
  readonly crc?: number;
  readonly flags?: number;
  /** Central fields written to the 0x0001 extra field; the rest keep 32-bit values. Default: all three. */
  readonly central?: { readonly size?: boolean; readonly compressedSize?: boolean; readonly offset?: boolean };
  /** Central extra field bytes written in place of the generated 0x0001 block. */
  readonly centralExtra?: Uint8Array;
  /** Central header offset written in place of the real one. */
  readonly centralOffset?: number;
  /** Write the local header with 0xFFFFFFFF sizes and a 0x0001 extra field (default true). */
  readonly localZip64?: boolean;
  /** Sizes [unpacked, packed] written in the local 0x0001 extra field, when they differ from the entry. */
  readonly localSizes?: readonly [number, number];
}

export interface Zip64Options {
  /** The classic end record holds 0xFFFF and 0xFFFFFFFF in place of the real values (default true). */
  readonly sentinels?: boolean;
  /** Classic end record values written in place of the real or sentinel ones. */
  readonly classic?: Partial<{ count: number; cdSize: number; cdOffset: number }>;
  /** ZIP64 end record values written in place of the real ones. */
  readonly record?: Partial<{ signature: number; count: number; countHere: number; cdSize: number; cdOffset: number }>;
  /** ZIP64 end locator values written in place of the real ones. */
  readonly locator?: Partial<{ offset: number; disks: number }>;
}

export interface ZipLayout {
  readonly segments: readonly { readonly offset: number; readonly bytes: Uint8Array }[];
  readonly size: number;
}

function setUint64(v: DataView, at: number, value: number): void {
  v.setUint32(at, value % 0x100000000, true);
  v.setUint32(at + 4, Math.floor(value / 0x100000000), true);
}

/** A 0x0001 (ZIP64) extra field block holding `values` as 64-bit fields. */
export function zip64ExtraBlock(values: readonly number[]): Uint8Array {
  const out = new Uint8Array(4 + values.length * 8);
  const v = new DataView(out.buffer);
  v.setUint16(0, 0x0001, true);
  v.setUint16(2, values.length * 8, true);
  values.forEach((x, i) => setUint64(v, 4 + i * 8, x));
  return out;
}

/** Lay out a ZIP64 archive of `entries`. */
export function zip64Layout(entries: readonly Zip64Entry[], opts: Zip64Options = {}): ZipLayout {
  const segments: { offset: number; bytes: Uint8Array }[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc(e.name);
    const packedLen = e.data ? e.data.length : (e.length ?? 0);
    const size = e.size ?? packedLen;
    const crc = e.crc ?? (e.data ? crc32(e.data) : 0);
    const method = e.method ?? 0;
    const flags = e.flags ?? 0x0800;
    const localZip64 = e.localZip64 ?? true;
    const localExtra = localZip64 ? zip64ExtraBlock(e.localSizes ?? [size, packedLen]) : new Uint8Array(0);
    const lfh = new Uint8Array(30 + name.length + localExtra.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 45, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, localZip64 ? U32 : packedLen, true);
    lv.setUint32(22, localZip64 ? U32 : size, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, localExtra.length, true);
    lfh.set(name, 30);
    lfh.set(localExtra, 30 + name.length);

    const which = e.central ?? { size: true, compressedSize: true, offset: true };
    const headerOffset = e.centralOffset ?? offset;
    const values: number[] = [];
    if (which.size) values.push(size);
    if (which.compressedSize) values.push(packedLen);
    if (which.offset) values.push(headerOffset);
    const extra = e.centralExtra ?? (values.length > 0 ? zip64ExtraBlock(values) : new Uint8Array(0));
    const cdh = new Uint8Array(46 + name.length + extra.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 45, true);
    cv.setUint16(6, 45, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, which.compressedSize ? U32 : packedLen, true);
    cv.setUint32(24, which.size ? U32 : size, true);
    cv.setUint16(28, name.length, true);
    cv.setUint16(30, extra.length, true);
    cv.setUint32(42, which.offset ? U32 : headerOffset, true);
    cdh.set(name, 46);
    cdh.set(extra, 46 + name.length);
    central.push(cdh);

    segments.push({ offset, bytes: lfh });
    const dataAt = offset + lfh.length;
    if (e.data) segments.push({ offset: dataAt, bytes: e.data });
    else if (e.head) segments.push({ offset: dataAt, bytes: e.head });
    offset = dataAt + packedLen;
  }
  const cdOffset = offset;
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const cd = new Uint8Array(cdSize);
  let p = 0;
  for (const c of central) {
    cd.set(c, p);
    p += c.length;
  }
  segments.push({ offset: cdOffset, bytes: cd });
  const r = opts.record ?? {};
  const recordAt = cdOffset + cdSize;
  const record = new Uint8Array(56);
  const rv = new DataView(record.buffer);
  rv.setUint32(0, r.signature ?? 0x06064b50, true);
  setUint64(rv, 4, 44);
  rv.setUint16(12, 45, true);
  rv.setUint16(14, 45, true);
  setUint64(rv, 24, r.countHere ?? r.count ?? entries.length);
  setUint64(rv, 32, r.count ?? entries.length);
  setUint64(rv, 40, r.cdSize ?? cdSize);
  setUint64(rv, 48, r.cdOffset ?? cdOffset);
  segments.push({ offset: recordAt, bytes: record });
  const l = opts.locator ?? {};
  const locator = new Uint8Array(20);
  const lv = new DataView(locator.buffer);
  lv.setUint32(0, 0x07064b50, true);
  setUint64(lv, 8, l.offset ?? recordAt);
  lv.setUint32(16, l.disks ?? 1, true);
  segments.push({ offset: recordAt + 56, bytes: locator });
  const sentinels = opts.sentinels ?? true;
  const c = opts.classic ?? {};
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  const count = c.count ?? (sentinels ? U16 : Math.min(entries.length, U16));
  ev.setUint16(8, count, true);
  ev.setUint16(10, count, true);
  ev.setUint32(12, c.cdSize ?? (sentinels ? U32 : cdSize), true);
  ev.setUint32(16, c.cdOffset ?? (sentinels ? U32 : Math.min(cdOffset, U32)), true);
  segments.push({ offset: recordAt + 76, bytes: eocd });
  return { segments, size: recordAt + 98 };
}

/** The archive as one byte array; gaps between segments are zeros. */
export function zipBytes(layout: ZipLayout): Uint8Array {
  const out = new Uint8Array(layout.size);
  for (const s of layout.segments) out.set(s.bytes, s.offset);
  return out;
}

/** The archive as a Blob. */
export function zipBlob(layout: ZipLayout): Blob {
  return new Blob([zipBytes(layout) as Uint8Array<ArrayBuffer>]);
}

/** Largest read a sparse blob serves, so a test cannot allocate gigabytes by mistake. */
const SPARSE_READ_MAX = 64 * 1024 * 1024;

/**
 * A read-only Blob stand-in for an archive larger than the test can hold:
 * size, slice and arrayBuffer, with zeros wherever no segment was written.
 */
export class SparseBlob {
  readonly size: number;
  readonly type = '';
  private readonly segments: ZipLayout['segments'];
  private readonly base: number;
  constructor(segments: ZipLayout['segments'], size: number, base = 0) {
    this.segments = segments;
    this.size = size;
    this.base = base;
  }

  static of(layout: ZipLayout): SparseBlob {
    return new SparseBlob(layout.segments, layout.size);
  }

  slice(start = 0, end = this.size): SparseBlob {
    const s = Math.min(Math.max(start, 0), this.size);
    const e = Math.min(Math.max(end, s), this.size);
    return new SparseBlob(this.segments, e - s, this.base + s);
  }

  arrayBuffer(): Promise<ArrayBuffer> {
    if (this.size > SPARSE_READ_MAX) return Promise.reject(new Error(`Sparse blob read of ${this.size} bytes is too large for a test.`));
    const out = new Uint8Array(this.size);
    const end = this.base + this.size;
    for (const seg of this.segments) {
      const segEnd = seg.offset + seg.bytes.length;
      if (segEnd <= this.base || seg.offset >= end) continue;
      const from = Math.max(seg.offset, this.base);
      const to = Math.min(segEnd, end);
      out.set(seg.bytes.subarray(from - seg.offset, to - seg.offset), from - this.base);
    }
    return Promise.resolve(out.buffer);
  }

  /** This stand-in typed as the Blob the reader takes. */
  asBlob(): Blob {
    return this as unknown as Blob;
  }
}

/**
 * `inner` as a Blob whose `failOn`-th read rejects, as a browser read of a
 * file that changed on disk or could not be allocated does. Reads are counted
 * across every slice.
 */
export function failingReads(inner: Blob, failOn: number): Blob {
  let reads = 0;
  const wrap = (part: Blob): Blob => ({
    size: part.size,
    type: '',
    slice: (start?: number, end?: number) => wrap(part.slice(start, end)),
    arrayBuffer: async () => {
      if (++reads === failOn) throw new DOMException('The requested file could not be read.', 'NotReadableError');
      return part.arrayBuffer();
    },
    stream: () => part.stream(),
  }) as unknown as Blob;
  return wrap(inner);
}
