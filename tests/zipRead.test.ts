/**
 * zipRead.test.ts: the bounded ZIP reader used to open review packages.
 */
import { describe, it, expect } from 'vitest';
import { buildZip, crc32 } from '../src/convert/zipStore';
import { readZipDirectory, readZipEntry, zipEntryBlob, ZipReadError, DEFAULT_ZIP_READ_LIMITS } from '../src/io/zipRead';
import { failingReads, SparseBlob, zip64ExtraBlock, zip64Layout, zipBlob, type Zip64Entry } from './helpers/zip64Writer';

const enc = (s: string) => new TextEncoder().encode(s);
const blobOf = (bytes: Uint8Array) => new Blob([bytes as Uint8Array<ArrayBuffer>]);

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

interface RawEntry {
  name: string;
  data: Uint8Array;
  method?: number;
  size?: number;
  crc?: number;
  flags?: number;
  lfhName?: string;
  /** Extra field bytes written into the local header. */
  lfhExtra?: Uint8Array;
  /** Extra field length declared in the local header, without writing the bytes. */
  lfhExtraLen?: number;
  /** Bytes at the end of the previous entry's data that are also the start of this entry's local header. */
  sharePrev?: number;
}

/** A hand-built ZIP, so tests can write what the store-only writer never would. */
function rawZip(entries: RawEntry[], opts: { count?: number } = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc(e.name);
    const lname = enc(e.lfhName ?? e.name);
    const size = e.size ?? e.data.length;
    const crc = e.crc ?? 0;
    const extra = e.lfhExtra ?? new Uint8Array(0);
    const lfh = new Uint8Array(30 + lname.length + extra.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, e.flags ?? 0x0800, true);
    lv.setUint16(8, e.method ?? 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, e.data.length, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, lname.length, true);
    lv.setUint16(28, e.lfhExtraLen ?? extra.length, true);
    lfh.set(lname, 30);
    lfh.set(extra, 30 + lname.length);
    if (e.sharePrev) {
      const prev = parts.pop()!;
      parts.push(prev.subarray(0, prev.length - e.sharePrev));
      offset -= e.sharePrev;
    }
    const cdh = new Uint8Array(46 + name.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, e.flags ?? 0x0800, true);
    cv.setUint16(10, e.method ?? 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, e.data.length, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cdh.set(name, 46);
    parts.push(lfh, e.data);
    central.push(cdh);
    offset += lfh.length + e.data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, opts.count ?? entries.length, true);
  ev.setUint16(10, opts.count ?? entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...central, eocd];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let p = 0;
  for (const a of all) {
    out.set(a, p);
    p += a.length;
  }
  return out;
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ZipReadError);
    return (e as ZipReadError).code;
  }
  return 'no-error';
}

describe('readZipDirectory', () => {
  it('lists the entries of an archive written by the store-only writer', async () => {
    const zip = buildZip([
      { name: 'manifest.json', bytes: enc('{"a":1}') },
      { name: 'report/report.pdf', bytes: new Uint8Array([1, 2, 3, 4]) },
    ]);
    const dir = await readZipDirectory(blobOf(zip));
    expect(dir.map((e) => [e.name, e.size, e.method])).toEqual([
      ['manifest.json', 7, 0],
      ['report/report.pdf', 4, 0],
    ]);
  });

  it('skips empty directory entries', async () => {
    const zip = rawZip([{ name: 'views/', data: new Uint8Array(0) }, { name: 'views/a.png', data: enc('x'), crc: crc32(enc('x')) }]);
    const dir = await readZipDirectory(blobOf(zip));
    expect(dir.map((e) => e.name)).toEqual(['views/a.png']);
  });

  it('skips a deflated directory entry, whose empty stream takes 2 bytes', async () => {
    const empty = await deflateRaw(new Uint8Array(0));
    expect(empty).toHaveLength(2);
    const file = { name: 'views/a.png', data: enc('x'), crc: crc32(enc('x')) };
    const dir = await readZipDirectory(blobOf(rawZip([{ name: 'views/', data: empty, method: 8, size: 0 }, file])));
    expect(dir.map((e) => e.name)).toEqual(['views/a.png']);
    // A name that ends in a slash and holds data is not a directory entry.
    expect(await codeOf(readZipDirectory(blobOf(rawZip([{ name: 'views/', data: enc('data') }, file]))))).toBe('name');
  });

  it('refuses a file that is not a ZIP', async () => {
    expect(await codeOf(readZipDirectory(blobOf(enc('not a zip at all, just text'))))).toBe('not-zip');
  });

  it('reads a classic archive with exactly 65,535 entries, which has no ZIP64 records', async () => {
    const zip = buildZip(Array.from({ length: 0xffff }, (_, i) => ({ name: `f${i}`, bytes: new Uint8Array(0) })));
    expect(await codeOf(readZipDirectory(blobOf(zip)))).toBe('limit');
    const dir = await readZipDirectory(blobOf(zip), { ...DEFAULT_ZIP_READ_LIMITS, maxEntries: 0xffff });
    expect(dir).toHaveLength(0xffff);
    expect(dir.at(-1)!.name).toBe('f65534');
  });

  it('refuses a classic count of 65,535 that does not match the directory', async () => {
    const zip = rawZip([{ name: 'a', data: enc('x') }], { count: 0xffff });
    expect(await codeOf(readZipDirectory(blobOf(zip), { ...DEFAULT_ZIP_READ_LIMITS, maxEntries: 0xffff }))).toBe('corrupt');
  });

  it('refuses encrypted entries', async () => {
    const zip = rawZip([{ name: 'a', data: enc('x'), flags: 0x0801 }]);
    expect(await codeOf(readZipDirectory(blobOf(zip)))).toBe('encrypted');
  });

  it('refuses compression methods other than store and deflate', async () => {
    const zip = rawZip([{ name: 'a', data: enc('x'), method: 12 }]);
    expect(await codeOf(readZipDirectory(blobOf(zip)))).toBe('method');
  });

  it.each(['../evil.txt', '/abs.txt', 'a\\b.txt', 'C:/x.txt', 'a//b'])('refuses the unsafe name %s', async (name) => {
    const zip = rawZip([{ name, data: enc('x') }]);
    expect(await codeOf(readZipDirectory(blobOf(zip)))).toBe('name');
  });

  it('refuses duplicate names', async () => {
    const zip = rawZip([{ name: 'a.txt', data: enc('x') }, { name: 'a.txt', data: enc('y') }]);
    expect(await codeOf(readZipDirectory(blobOf(zip)))).toBe('duplicate');
  });

  it('refuses entries whose data overlaps', async () => {
    const zip = rawZip([{ name: 'a.txt', data: enc('xxxx') }, { name: 'b.txt', data: enc('yyyy') }]);
    const v = new DataView(zip.buffer);
    const cd = v.getUint32(zip.length - 22 + 16, true);
    // Point the second file's central record at the first file's data.
    v.setUint32(cd + 46 + 'a.txt'.length + 42, 0, true);
    expect(await codeOf(readZipDirectory(blobOf(zip)))).toBe('corrupt');
  });

  it('refuses an entry whose multi-byte name puts its data over the next header', async () => {
    // "é" is one UTF-16 unit and two UTF-8 bytes. The last byte of a.txt's data
    // is also the first byte of the next local header.
    const a = new Uint8Array([1, 2, 3, 0x50]);
    const zip = rawZip([
      { name: '\u00e9', data: a, crc: crc32(a) },
      { name: 'b.txt', data: enc('yyyy'), crc: crc32(enc('yyyy')), sharePrev: 1 },
    ]);
    expect(await codeOf(readZipDirectory(blobOf(zip)))).toBe('corrupt');
  });

  it('reads valid entries whose local headers carry extra fields', async () => {
    const zip = rawZip([
      { name: 'a.txt', data: enc('xxxx'), crc: crc32(enc('xxxx')), lfhExtra: new Uint8Array([0x75, 0x70, 0, 0]) },
      { name: '\u00e9.txt', data: enc('yyyy'), crc: crc32(enc('yyyy')), lfhExtra: new Uint8Array([0x75, 0x70, 0, 0]) },
    ]);
    const dir = await readZipDirectory(blobOf(zip));
    expect(new TextDecoder().decode(await readZipEntry(blobOf(zip), dir[0]!))).toBe('xxxx');
    expect(new TextDecoder().decode(await readZipEntry(blobOf(zip), dir[1]!))).toBe('yyyy');
  });

  it('refuses more entries than the limit', async () => {
    const zip = buildZip([1, 2, 3].map((i) => ({ name: `f${i}`, bytes: enc('x') })));
    expect(await codeOf(readZipDirectory(blobOf(zip), { ...DEFAULT_ZIP_READ_LIMITS, maxEntries: 2 }))).toBe('limit');
  });

  it('refuses a total unpacked size over the limit', async () => {
    const zip = buildZip([{ name: 'a', bytes: new Uint8Array(100) }, { name: 'b', bytes: new Uint8Array(100) }]);
    expect(await codeOf(readZipDirectory(blobOf(zip), { ...DEFAULT_ZIP_READ_LIMITS, maxTotalBytes: 150 }))).toBe('limit');
  });

  it('refuses an entry whose declared expansion ratio is over the limit', async () => {
    const zip = rawZip([{ name: 'bomb', data: new Uint8Array(10), method: 8, size: 10_000_000 }]);
    expect(await codeOf(readZipDirectory(blobOf(zip)))).toBe('limit');
  });
});

describe('readZipEntry', () => {
  it('returns stored bytes and checks their CRC', async () => {
    const zip = buildZip([{ name: 'a.txt', bytes: enc('hello') }]);
    const blob = blobOf(zip);
    const [entry] = await readZipDirectory(blob);
    expect(new TextDecoder().decode(await readZipEntry(blob, entry!))).toBe('hello');
  });

  it('inflates deflated entries', async () => {
    const text = enc('review package '.repeat(200));
    const zip = rawZip([{ name: 'a.txt', data: await deflateRaw(text), method: 8, size: text.length, crc: crc32(text) }]);
    const blob = blobOf(zip);
    const [entry] = await readZipDirectory(blob);
    expect(await readZipEntry(blob, entry!)).toEqual(text);
  });

  it('fails a CRC mismatch', async () => {
    const zip = rawZip([{ name: 'a.txt', data: enc('hello'), crc: 1234 }]);
    const blob = blobOf(zip);
    const [entry] = await readZipDirectory(blob);
    expect(await codeOf(readZipEntry(blob, entry!))).toBe('crc');
  });

  it('stops inflating past the declared size', async () => {
    const text = enc('a'.repeat(5000));
    const zip = rawZip([{ name: 'a.txt', data: await deflateRaw(text), method: 8, size: 100, crc: crc32(text) }]);
    const blob = blobOf(zip);
    const [entry] = await readZipDirectory(blob);
    expect(await codeOf(readZipEntry(blob, entry!))).toBe('corrupt');
  });

  it('fails when the local header names a different file', async () => {
    const zip = rawZip([{ name: 'a.txt', lfhName: 'b.txt', data: enc('x'), crc: crc32(enc('x')) }]);
    const blob = blobOf(zip);
    const [entry] = await readZipDirectory(blob);
    expect(await codeOf(readZipEntry(blob, entry!))).toBe('corrupt');
  });
});

describe('local header extents', () => {
  it('refuses a local extra field that moves an entry onto the next entry\'s data', async () => {
    const d = enc('PAYLOAD!');
    // a.txt declares an extra field as long as its own data plus b.txt's
    // header, so its data would start where b.txt's data starts.
    const zip = rawZip([
      { name: 'a.txt', data: enc('fillfill'), crc: crc32(d), lfhExtraLen: 8 + 30 + 'b.txt'.length },
      { name: 'b.txt', data: d, crc: crc32(d) },
    ]);
    const blob = blobOf(zip);
    const dir = await readZipDirectory(blob);
    expect(await codeOf(readZipEntry(blob, dir[0]!))).toBe('corrupt');
    expect(await codeOf(zipEntryBlob(blob, dir[0]!))).toBe('corrupt');
    expect(new TextDecoder().decode(await readZipEntry(blob, dir[1]!))).toBe('PAYLOAD!');
  });

  it('refuses a local extra field that moves the last entry into the central directory', async () => {
    const zip = rawZip([{ name: 'a.txt', data: enc('xxxx'), crc: crc32(enc('xxxx')), lfhExtraLen: 10 }]);
    const blob = blobOf(zip);
    const dir = await readZipDirectory(blob);
    expect(await codeOf(zipEntryBlob(blob, dir[0]!))).toBe('corrupt');
  });
});

describe('zipEntryBlob', () => {
  it('returns a stored entry as a slice of the archive', async () => {
    const zip = buildZip([{ name: 'scan.laz', bytes: new Uint8Array([9, 8, 7, 6]) }]);
    const blob = blobOf(zip);
    const [entry] = await readZipDirectory(blob);
    const part = await zipEntryBlob(blob, entry!);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(new Uint8Array([9, 8, 7, 6]));
  });
});

const GiB = 1024 * 1024 * 1024;
const SCAN_LIMITS = { ...DEFAULT_ZIP_READ_LIMITS, maxTotalBytes: Number.MAX_SAFE_INTEGER };

describe('ZIP64 archives', () => {
  it('lists and reads stored and deflated entries whose sizes and offsets are in ZIP64 fields', async () => {
    const text = enc('review package '.repeat(200));
    const blob = zipBlob(zip64Layout([
      { name: 'a.txt', data: enc('hello') },
      { name: 'b.txt', data: await deflateRaw(text), method: 8, size: text.length, crc: crc32(text) },
    ]));
    const dir = await readZipDirectory(blob);
    expect(dir.map((e) => [e.name, e.size, e.method])).toEqual([['a.txt', 5, 0], ['b.txt', text.length, 8]]);
    expect(new TextDecoder().decode(await readZipEntry(blob, dir[0]!))).toBe('hello');
    expect(await readZipEntry(blob, dir[1]!)).toEqual(text);
    expect(new TextDecoder().decode(await (await zipEntryBlob(blob, dir[0]!)).arrayBuffer())).toBe('hello');
  });

  it('reads the ZIP64 extra field in order when only some central fields hold 0xFFFFFFFF', async () => {
    const blob = zipBlob(zip64Layout([
      { name: 'a.txt', data: enc('one'), central: { offset: true } },
      { name: 'b.txt', data: enc('two'), central: { compressedSize: true } },
      { name: 'c.txt', data: enc('three'), central: { size: true, offset: true } },
      { name: 'd.txt', data: enc('four'), central: {}, localZip64: false },
    ]));
    const dir = await readZipDirectory(blob);
    const texts = await Promise.all(dir.map(async (e) => new TextDecoder().decode(await readZipEntry(blob, e))));
    expect(texts).toEqual(['one', 'two', 'three', 'four']);
  });

  it('reads an archive whose classic end record holds real values beside ZIP64 records', async () => {
    // As a streamed archive is written: local sizes are 0xFFFFFFFF with zeros
    // in the extra field, and the real sizes follow in a data descriptor.
    const blob = zipBlob(zip64Layout(
      [{ name: 'a.txt', data: enc('hello'), flags: 0x0808, localSizes: [0, 0], central: {} }],
      { sentinels: false },
    ));
    const [entry] = await readZipDirectory(blob);
    expect(new TextDecoder().decode(await readZipEntry(blob, entry!))).toBe('hello');
  });

  it('reads more than 65,535 entries from the ZIP64 end record', async () => {
    const entries: Zip64Entry[] = Array.from({ length: 70_000 }, (_, i) => ({ name: `f${i}`, data: new Uint8Array(0) }));
    const blob = zipBlob(zip64Layout(entries));
    expect(await codeOf(readZipDirectory(blob))).toBe('limit');
    const dir = await readZipDirectory(blob, { ...DEFAULT_ZIP_READ_LIMITS, maxEntries: 70_000 });
    expect(dir).toHaveLength(70_000);
    expect(dir.at(-1)!.name).toBe('f69999');
  });

  it('refuses a locator that does not point at a ZIP64 end record', async () => {
    const blob = zipBlob(zip64Layout([{ name: 'a.txt', data: enc('x') }], { locator: { offset: 0 } }));
    expect(await codeOf(readZipDirectory(blob))).toBe('corrupt');
  });

  it('refuses a ZIP64 end record with the wrong signature', async () => {
    const blob = zipBlob(zip64Layout([{ name: 'a.txt', data: enc('x') }], { record: { signature: 0x12345678 } }));
    expect(await codeOf(readZipDirectory(blob))).toBe('corrupt');
  });

  it('refuses a ZIP64 central directory offset past the end of the file', async () => {
    const blob = zipBlob(zip64Layout([{ name: 'a.txt', data: enc('x') }], { record: { cdOffset: 2 ** 40 } }));
    expect(await codeOf(readZipDirectory(blob))).toBe('corrupt');
  });

  it.each([
    ['the end record', { record: { cdOffset: 2 ** 53 } }, {}],
    ['the locator', { locator: { offset: 2 ** 53 } }, {}],
    ['a central extra field', {}, { size: 2 ** 53, localSizes: [5, 5] as const }],
  ])('refuses a 64-bit value above Number.MAX_SAFE_INTEGER in %s as corrupt', async (_where, opts, entry) => {
    const e: Zip64Entry = { name: 'a.txt', data: enc('hello'), ...entry };
    expect(await codeOf(readZipDirectory(zipBlob(zip64Layout([e], opts))))).toBe('corrupt');
  });

  it('refuses a 0xFFFFFFFF central field with no ZIP64 extra field', async () => {
    const blob = zipBlob(zip64Layout([{ name: 'a.txt', data: enc('x'), centralExtra: new Uint8Array([0x75, 0x70, 0, 0]) }]));
    expect(await codeOf(readZipDirectory(blob))).toBe('corrupt');
  });

  it('refuses a ZIP64 extra field too short for the fields it must hold', async () => {
    const blob = zipBlob(zip64Layout([{ name: 'a.txt', data: enc('x'), centralExtra: zip64ExtraBlock([1]) }]));
    expect(await codeOf(readZipDirectory(blob))).toBe('corrupt');
  });

  it('refuses a classic end record value that disagrees with the ZIP64 record', async () => {
    const blob = zipBlob(zip64Layout([{ name: 'a.txt', data: enc('x') }], { classic: { count: 2 } }));
    expect(await codeOf(readZipDirectory(blob))).toBe('corrupt');
  });

  it('refuses local ZIP64 sizes that disagree with the directory', async () => {
    const blob = zipBlob(zip64Layout([{ name: 'a.txt', data: enc('hello'), localSizes: [4, 4] }]));
    const [entry] = await readZipDirectory(blob);
    expect(await codeOf(readZipEntry(blob, entry!))).toBe('corrupt');
    expect(await codeOf(zipEntryBlob(blob, entry!))).toBe('corrupt');
  });

  it('refuses a split ZIP64 archive', async () => {
    const blob = zipBlob(zip64Layout([{ name: 'a.txt', data: enc('x') }], { locator: { disks: 2 } }));
    expect(await codeOf(readZipDirectory(blob))).toBe('unsupported');
  });

  it('keeps the overlap, ratio, total, name and CRC checks', async () => {
    const overlap = zip64Layout([{ name: 'a.txt', data: enc('xxxx') }, { name: 'b.txt', data: enc('yyyy'), centralOffset: 0 }]);
    expect(await codeOf(readZipDirectory(zipBlob(overlap)))).toBe('corrupt');
    const bomb = zip64Layout([{ name: 'bomb', data: new Uint8Array(10), method: 8, size: 10_000_000 }]);
    expect(await codeOf(readZipDirectory(zipBlob(bomb)))).toBe('limit');
    const two = zip64Layout([{ name: 'a', data: new Uint8Array(100) }, { name: 'b', data: new Uint8Array(100) }]);
    expect(await codeOf(readZipDirectory(zipBlob(two), { ...DEFAULT_ZIP_READ_LIMITS, maxTotalBytes: 150 }))).toBe('limit');
    expect(await codeOf(readZipDirectory(zipBlob(zip64Layout([{ name: '../evil', data: enc('x') }]))))).toBe('name');
    expect(await codeOf(readZipDirectory(zipBlob(zip64Layout([{ name: 'a', data: enc('x') }, { name: 'a', data: enc('y') }]))))).toBe('duplicate');
    const bad = zipBlob(zip64Layout([{ name: 'a.txt', data: enc('hello'), crc: 1234 }]));
    const [entry] = await readZipDirectory(bad);
    expect(await codeOf(readZipEntry(bad, entry!))).toBe('crc');
  });
});

describe('ZIP64 archives over 4 GiB', () => {
  const marker = enc('LASF');
  const big = (): SparseBlob => SparseBlob.of(zip64Layout([
    { name: 'scan.las', length: 5 * GiB, head: marker },
    { name: 'after.txt', data: enc('past 4 GiB') },
  ]));

  it('hands on a stored entry over 4 GiB as a slice of the archive', async () => {
    const blob = big().asBlob();
    const dir = await readZipDirectory(blob, SCAN_LIMITS);
    expect(dir.map((e) => [e.name, e.size])).toEqual([['scan.las', 5 * GiB], ['after.txt', 10]]);
    expect(dir[1]!.headerOffset).toBeGreaterThan(0xffffffff);
    const part = await zipEntryBlob(blob, dir[0]!);
    expect(part.size).toBe(5 * GiB);
    expect(new Uint8Array(await part.slice(0, 4).arrayBuffer())).toEqual(marker);
    expect(new TextDecoder().decode(await readZipEntry(blob, dir[1]!))).toBe('past 4 GiB');
  });

  it('keeps the 4 GiB total under the default limits', async () => {
    expect(await codeOf(readZipDirectory(big().asBlob()))).toBe('limit');
  });

  it('refuses a stored entry over 4 GiB whose declared size runs into the central directory', async () => {
    const extra = zip64ExtraBlock([6 * GiB, 6 * GiB, 0]);
    const blob = SparseBlob.of(zip64Layout([{ name: 'scan.las', length: 5 * GiB, centralExtra: extra }])).asBlob();
    expect(await codeOf(readZipDirectory(blob, SCAN_LIMITS))).toBe('corrupt');
  });
});

/** `inner` as a Blob that records the start and end of every slice it serves. */
function sliceLog(inner: Blob): { blob: Blob; slices: [number, number][] } {
  const slices: [number, number][] = [];
  const blob = {
    size: inner.size,
    type: '',
    slice: (start = 0, end = inner.size) => {
      slices.push([start, end]);
      return inner.slice(start, end);
    },
  } as unknown as Blob;
  return { blob, slices };
}

describe('central directory size against the entry count', () => {
  /** Offset of the real central directory: the segment that ends where the ZIP64 end record starts. */
  const cdOffsetOf = (layout: ReturnType<typeof zip64Layout>): number => {
    const recordAt = layout.size - 98;
    return layout.segments.find((s) => s.bytes.length > 0 && s.offset + s.bytes.length === recordAt)!.offset;
  };

  it('refuses a directory larger than its entries could fill, before reading it', async () => {
    // One entry declares a directory spanning a 3 GiB archive from its first byte.
    const entries: Zip64Entry[] = [{ name: 'scan.las', length: 3 * GiB, head: enc('LASF') }];
    const recordAt = zip64Layout(entries).size - 98;
    const blob = SparseBlob.of(zip64Layout(entries, { record: { cdOffset: 0, cdSize: recordAt } })).asBlob();
    const err = await readZipDirectory(blob, SCAN_LIMITS).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ZipReadError);
    expect((err as ZipReadError).code).toBe('corrupt');
    expect((err as ZipReadError).message).toBe('The ZIP central directory is damaged.');
  });

  it('refuses a directory over 46 + 3 * 65,535 bytes per entry without reading it', async () => {
    const entries: Zip64Entry[] = [{ name: 'a.txt', data: new Uint8Array(300_000) }];
    const recordAt = zip64Layout(entries).size - 98;
    const { blob, slices } = sliceLog(zipBlob(zip64Layout(entries, { record: { cdOffset: 0, cdSize: recordAt } })));
    expect(await codeOf(readZipDirectory(blob))).toBe('corrupt');
    expect(slices.some(([start, end]) => start === 0 && end === recordAt)).toBe(false);
  });

  it('refuses a directory under 46 bytes per entry without reading it', async () => {
    const layout = zip64Layout([{ name: 'a.txt', data: enc('x') }, { name: 'b.txt', data: enc('y') }], { record: { cdSize: 46 } });
    const cdOffset = cdOffsetOf(layout);
    const { blob, slices } = sliceLog(zipBlob(layout));
    expect(await codeOf(readZipDirectory(blob))).toBe('corrupt');
    expect(slices.some(([start]) => start === cdOffset)).toBe(false);
  });
});

describe('a read the browser refuses', () => {
  it('is a ZipReadError when the central directory cannot be read', async () => {
    const blob = failingReads(blobOf(buildZip([{ name: 'a.txt', bytes: enc('hello') }])), 2);
    const err = await readZipDirectory(blob).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ZipReadError);
    expect((err as ZipReadError).message).toBe('Part of the archive could not be read from the file.');
  });

  it.each([
    ['local header', 3],
    ['stored data', 5],
  ])('is a ZipReadError when an entry\'s %s cannot be read', async (_part, failOn) => {
    const blob = failingReads(blobOf(buildZip([{ name: 'a.txt', bytes: enc('hello') }])), failOn);
    const [entry] = await readZipDirectory(blob);
    expect(await codeOf(readZipEntry(blob, entry!))).toBe('corrupt');
  });
});
