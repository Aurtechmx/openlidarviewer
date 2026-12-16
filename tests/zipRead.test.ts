/**
 * zipRead.test.ts: the bounded ZIP reader used to open review packages.
 */
import { describe, it, expect } from 'vitest';
import { buildZip, crc32 } from '../src/convert/zipStore';
import { readZipDirectory, readZipEntry, zipEntryBlob, ZipReadError, DEFAULT_ZIP_READ_LIMITS } from '../src/io/zipRead';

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

  it('refuses a file that is not a ZIP', async () => {
    expect(await codeOf(readZipDirectory(blobOf(enc('not a zip at all, just text'))))).toBe('not-zip');
  });

  it('refuses ZIP64 archives', async () => {
    const zip = rawZip([{ name: 'a', data: enc('x') }], { count: 0xffff });
    expect(await codeOf(readZipDirectory(blobOf(zip)))).toBe('zip64');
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
