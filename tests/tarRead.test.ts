/**
 * A tar archive (ustar, pax or GNU) that holds exactly one LAS, LAZ or COPC
 * file opens as that file, named by the inner file name. A .tar.gz is read as
 * it decompresses, with the same checks, and only the scan is kept. Headers
 * are checked before they are trusted, and archives OLV does not read are
 * refused with the reason.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { LoadError } from '../src/io/loadErrors';
import { loadLas } from '../src/io/loadLas';
import { mergeGlobalPax, parsePax, readTarEntries, readTarStream, TarReadError, type GlobalPax } from '../src/io/tarRead';
import { scanFromTar, scanFromTarGz } from '../src/io/untarScan';
import { isTarHead } from '../src/io/gzipMagic';
import { gunzipIfGzip, gunzipLasOrTar, gzipInner, GZIP_NOT_LAS, GzipTarStream, gzipTooLargeMessage } from '../src/io/gunzipFile';
import { archiveNameOf } from '../src/io/archiveSource';
import { paxRecords, tarHeader, tarOf, tarPadded, type TarTestEntry } from './helpers/tarBuild';

const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))));
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

const tarFile = (entries: TarTestEntry[], name = 'site.tar', opts: { end?: boolean } = {}): File =>
  new File([tarOf(entries, opts) as BlobPart], name);

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function refusal(p: Promise<unknown>): Promise<LoadError> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(LoadError);
  return err as LoadError;
}

async function tarError(p: Promise<unknown>): Promise<TarReadError> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(TarReadError);
  return err as TarReadError;
}

describe('reading a tar archive', () => {
  it('recognises a tar by the ustar magic, never a LAS', () => {
    expect(isTarHead(tarOf([{ name: 'a.las', data: fixture('tiny.las') }]).slice().buffer)).toBe(true);
    expect(isTarHead(tarOf([{ name: 'a.las', gnu: true }]).slice().buffer)).toBe(true);
    expect(isTarHead(fixture('tiny.las').slice().buffer)).toBe(false);
    expect(isTarHead(new Uint8Array(100).buffer)).toBe(false);
  });

  it('opens the one LAS a tar holds as a slice of the archive, with the same points as the file itself', async () => {
    const las = fixture('tiny.las');
    const file = tarFile([{ name: 'survey/', type: '5' }, { name: 'survey/tiny.las', data: las }], 'Pier survey.tar');
    const out = await scanFromTar(file);
    expect(out.name).toBe('tiny.las');
    const bytes = new Uint8Array(await out.arrayBuffer());
    expect(bytes).toEqual(las);
    expect(archiveNameOf(out)).toBe('Pier survey.tar');
    const direct = await loadLas(las.slice().buffer, 'las', 'tiny.las');
    const viaTar = await loadLas(bytes.slice().buffer, 'las', out.name);
    expect(viaTar.pointCount).toBe(direct.pointCount);
    expect(Array.from(viaTar.positions)).toEqual(Array.from(direct.positions));
  });

  it('ignores directories, macOS metadata and a leading ./', async () => {
    const laz = fixture('tiny.laz');
    const out = await scanFromTar(tarFile([
      { name: './', type: '5' },
      { name: './._tiny.laz', data: enc('apple double') },
      { name: './.DS_Store', data: enc('finder') },
      { name: './tiny.laz', data: laz },
    ]));
    expect(out.name).toBe('tiny.laz');
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(laz);
  });

  it('joins the ustar prefix field to the name', async () => {
    const entries = await readTarEntries(tarFile([{ name: 'tile.las', prefix: 'jobs/2026/pier', data: enc('LASF') }]));
    expect(entries.map((e) => e.name)).toEqual(['jobs/2026/pier/tile.las']);
  });

  it('reads a GNU long name past 100 bytes', async () => {
    const long = `${'deep/'.repeat(30)}scan.laz`;
    const entries = await readTarEntries(tarFile([{ name: long.slice(0, 99), gnu: true, longName: long, data: fixture('tiny.laz') }]));
    expect(entries).toHaveLength(1);
    expect(entries[0]!.name).toBe(long);
  });

  it('reads a pax path and a pax size over the header fields', async () => {
    const las = fixture('tiny.las');
    const long = `${'folder/'.repeat(25)}tiny.las`;
    const out = await scanFromTar(tarFile([{ name: 'short', headerSize: 0, pax: { path: long, size: String(las.length), mtime: '1.5' }, data: las }]));
    expect(out.name).toBe('tiny.las');
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(las);
  });

  it('reads a GNU base-256 size field', async () => {
    const data = enc('LASF-and-more');
    const field = new Uint8Array(12);
    field[0] = 0x80;
    field[11] = data.length;
    const entries = await readTarEntries(tarFile([{ name: 'a.las', sizeField: field, data, gnu: true }]));
    expect(entries[0]!.size).toBe(data.length);
  });

  it('reads an archive cut at a block boundary after a whole entry', async () => {
    const entries = await readTarEntries(tarFile([{ name: 'a.las', data: enc('LASF') }], 'a.tar', { end: false }));
    expect(entries.map((e) => e.name)).toEqual(['a.las']);
  });

  it('refuses a header whose checksum does not match', async () => {
    const err = await refusal(scanFromTar(tarFile([{ name: 'a.las', data: fixture('tiny.las'), badChecksum: true }])));
    expect(err.message).toBe('This tar archive cannot be read: A tar header checksum does not match.');
    expect(err.category).toBe('malformed-file');
  });

  it('refuses a size field that is not octal', async () => {
    const field = enc('00000x00000\0');
    const err = await tarError(readTarEntries(tarFile([{ name: 'a.las', sizeField: field }])));
    expect(err.code).toBe('number');
  });

  it('refuses an entry whose size runs past the end of the file', async () => {
    const err = await refusal(scanFromTar(tarFile([{ name: 'a.las', data: enc('LASF'), headerSize: 1_000_000 }], 'a.tar', { end: false })));
    expect(err.message).toBe('This tar archive cannot be read: "a.las" runs past the end of the tar archive.');
  });

  it('refuses a name that climbs out of the archive or is absolute', async () => {
    let err = await refusal(scanFromTar(tarFile([{ name: '../evil.las', data: enc('LASF') }])));
    expect(err.message).toBe('This tar archive cannot be read: A file in the tar archive has an unsafe name: the name has an empty, "." or ".." path segment.');
    err = await refusal(scanFromTar(tarFile([{ name: '/etc/scan.las', data: enc('LASF') }])));
    expect(err.message).toBe('This tar archive cannot be read: A file in the tar archive has an unsafe name: the name is an absolute path.');
    err = await refusal(scanFromTar(tarFile([{ name: 'x', pax: { path: 'a/../../b.las' }, data: enc('LASF') }])));
    expect(err.message).toContain('path segment');
  });

  it('refuses a name that appears twice', async () => {
    const err = await tarError(readTarEntries(tarFile([{ name: 'a.las', data: enc('LASF') }, { name: './a.las', data: enc('LASF') }])));
    expect(err.code).toBe('duplicate');
  });

  it('refuses a link, device or FIFO named as a scan and a sparse file', async () => {
    const cases: Array<[TarTestEntry, string]> = [
      [{ name: 'a.las', type: '2' }, '"a.las" is a link. Only regular files are read from a tar archive. Extract the scan and open it.'],
      [{ name: 'a.las', type: '1' }, '"a.las" is a link. Only regular files are read from a tar archive. Extract the scan and open it.'],
      [{ name: 'dev.las', type: '3' }, '"dev.las" is a device or FIFO. Only regular files are read from a tar archive. Extract the scan and open it.'],
      [{ name: 'dev.laz', type: '4' }, '"dev.laz" is a device or FIFO. Only regular files are read from a tar archive. Extract the scan and open it.'],
      [{ name: 'fifo.las', type: '6' }, '"fifo.las" is a device or FIFO. Only regular files are read from a tar archive. Extract the scan and open it.'],
      [{ name: 'a.las', type: 'S', gnu: true }, '"a.las" is a sparse file, which OLV does not read. Extract the scan and open it.'],
      [{ name: 'a.las', pax: { 'GNU.sparse.major': '1', 'GNU.sparse.minor': '0' } }, '"a.las" is a sparse file, which OLV does not read. Extract the scan and open it.'],
      [{ name: 'vol', type: 'V', gnu: true }, '"vol" has the tar entry type "V", which OLV does not read. Extract the scan and open it.'],
    ];
    for (const [entry, message] of cases) {
      const err = await refusal(scanFromTar(tarFile([entry, { name: 'b.laz', data: fixture('tiny.laz') }])));
      expect(err.message).toBe(message);
      expect(err.category).toBe('unsupported-format');
    }
  });

  it('skips links, devices and FIFOs that are not named as scans', async () => {
    const laz = fixture('tiny.laz');
    const out = await scanFromTar(tarFile([
      { name: 'survey/tiny.laz', data: laz },
      { name: 'latest', type: '2' },
      { name: 'copy', type: '1' },
      { name: 'dev', type: '3' },
      { name: 'pipe', type: '6' },
      { name: 'deep', type: '2', gnu: true, longLink: `${'survey/'.repeat(20)}tiny.laz` },
    ]));
    expect(out.name).toBe('tiny.laz');
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(laz);
  });

  it('opens archives made by bsdtar with binary extended attributes', async () => {
    // pier/tiny.laz and pier/readme.txt with AppleDouble files and SCHILY.xattr records holding binary values.
    const laz = fixture('tiny.laz');
    let out = await scanFromTar(new File([fixture('tar/bsdtar-default.tar') as BlobPart], 'pier.tar'));
    expect(out.name).toBe('tiny.laz');
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(laz);

    out = await scanFromTarGz(new File([fixture('tar/bsdtar-default.tar.gz') as BlobPart], 'pier.tar.gz'));
    expect(out.name).toBe('tiny.laz');
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(laz);
    expect(archiveNameOf(out)).toBe('pier.tar.gz');

    // The same folder beside a symbolic link `latest -> pier/tiny.laz`.
    out = await scanFromTar(new File([fixture('tar/bsdtar-symlink.tar') as BlobPart], 'pier.tar'));
    expect(out.name).toBe('tiny.laz');
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(laz);
  });

  it('skips pax values that are not UTF-8 under keys it does not use, but not in a path', async () => {
    const binary = new Uint8Array([0x01, 0x02, 0x00, 0xd4, 0xff, 0xfe, 0x80]);
    const las = fixture('tiny.las');
    const out = await scanFromTar(tarFile([{ name: 'tiny.las', pax: { 'SCHILY.xattr.com.apple.provenance': binary, 'LIBARCHIVE.xattr.x': 'AQIA' }, data: las }]));
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(las);
    const err = await tarError(readTarEntries(tarFile([{ name: 'x', pax: { path: new Uint8Array([0x61, 0xff, 0x2e, 0x6c, 0x61, 0x73]) }, data: enc('LASF') }])));
    expect(err.code).toBe('name');
  });

  it('reads a last entry with no block padding', async () => {
    const tar = tarOf([{ name: 'a.las', data: enc('LASF') }], { end: false }).slice(0, 512 + 4);
    const entries = await readTarEntries(new Blob([tar as BlobPart]));
    expect(entries.map((e) => [e.name, e.size])).toEqual([['a.las', 4]]);
  });

  it('refuses an archive past the entry cap', async () => {
    const entries = Array.from({ length: 4 }, (_, i) => ({ name: `f${i}.txt`, data: enc('x') }));
    const err = await tarError(readTarEntries(tarFile(entries), { maxEntries: 3, maxMetaBytes: 1024 }));
    expect(err.code).toBe('limit');
    expect(err.message).toBe('The tar archive holds more than 3 entries.');
  });

  it('names headers, not entries, when the header cap is reached', async () => {
    const roots = Array.from({ length: 5 }, () => ({ name: './', type: '5' }));
    const err = await tarError(readTarEntries(tarFile(roots), { maxEntries: 1, maxMetaBytes: 1024 }));
    expect(err.message).toBe('The tar archive has more than 4 headers.');
  });

  it('refuses a pax header past the size cap', async () => {
    const err = await tarError(readTarEntries(tarFile([{ name: 'a.las', pax: { comment: 'x'.repeat(2000) } }]), { maxEntries: 10, maxMetaBytes: 1024 }));
    expect(err.code).toBe('limit');
  });

  it('refuses a malformed pax record', async () => {
    const bad = enc('99 path=a.las\n');
    const tar = new Uint8Array([...tarHeader({ name: 'PaxHeader', type: 'x' }, bad.length), ...tarPadded(bad), ...tarHeader({ name: 'a.las' }, 0), ...new Uint8Array(1024)]);
    const err = await tarError(readTarEntries(new Blob([tar as BlobPart])));
    expect(err.code).toBe('corrupt');
  });

  it('refuses a tar with two scans, naming them, in the ZIP wording', async () => {
    const err = await refusal(scanFromTar(tarFile([
      { name: 'a.las', data: fixture('tiny.las') },
      { name: 'b.laz', data: fixture('tiny.laz') },
    ])));
    expect(err.message).toBe('This tar archive holds 2 scans (a.las, b.laz). Only a tar archive with one LAS, LAZ or COPC file is opened; extract the scans and open them.');
  });

  it('refuses a tar with no scan, naming what it holds, and an empty tar', async () => {
    let err = await refusal(scanFromTar(tarFile([{ name: 'readme.txt', data: enc('hello') }])));
    expect(err.message).toBe('This tar archive holds no LAS, LAZ or COPC file. It holds: readme.txt.');
    err = await refusal(scanFromTar(tarFile([{ name: 'docs', type: '5' }])));
    expect(err.message).toBe('This tar archive holds no LAS, LAZ or COPC file. It is empty.');
  });
});

describe('reading global pax headers', () => {
  it('keeps a copy of each record, not a view that holds the whole header payload', () => {
    const payload = paxRecords({ comment: 'abc', filler: 'x'.repeat(5000) });
    const records = parsePax(payload);
    records.delete('filler');
    const global: GlobalPax = { records: new Map(), bytes: 0, sparseKeys: new Set() };
    mergeGlobalPax(global, records, 1024);
    const kept = global.records.get('comment')!;
    expect(new TextDecoder().decode(kept)).toBe('abc');
    expect(kept.buffer.byteLength).toBe(3);
  });

  const globalHeader = (records: Record<string, string | Uint8Array>): TarTestEntry =>
    ({ name: 'pax_global_header', type: 'g', data: paxRecords(records) });

  it('opens a tar written by git archive, whose global header holds the commit id', async () => {
    // pier/tiny.las committed to a one-file repository and written with `git archive --format=tar`.
    const tar = fixture('tar/git-archive.tar');
    expect(new TextDecoder().decode(tar.subarray(0, 17))).toBe('pax_global_header');
    expect(String.fromCharCode(tar[156]!)).toBe('g');
    const file = new File([tar as BlobPart], 'pier.tar');
    expect((await readTarEntries(file)).map((e) => [e.name, e.kind])).toEqual([['pier', 'directory'], ['pier/tiny.las', 'file']]);
    const out = await scanFromTar(file);
    expect(out.name).toBe('tiny.las');
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(fixture('tiny.las'));
    expect(archiveNameOf(out)).toBe('pier.tar');

    const viaGz = await scanFromTarGz(new File([await gzip(tar) as BlobPart], 'pier.tar.gz'));
    expect(new Uint8Array(await viaGz.arrayBuffer())).toEqual(fixture('tiny.las'));
    expect(archiveNameOf(viaGz)).toBe('pier.tar.gz');
  });

  it('applies global records to every later entry, with an x header path over a global comment', async () => {
    const las = fixture('tiny.las');
    const entries = await readTarEntries(tarFile([
      globalHeader({ comment: '15eeb995eb8e6a7c02f98354d2d2658f2d6b0fe5', mtime: '1767225600', 'SCHILY.xattr.a': new Uint8Array([0xff, 0x00]) }),
      { name: 'short', pax: { comment: 'entry', path: 'survey/2026/tiny.las' }, data: las },
      { name: 'readme.txt', data: enc('x') },
    ]));
    expect(entries.map((e) => [e.name, e.size])).toEqual([['survey/2026/tiny.las', las.length], ['readme.txt', 1]]);

    // A global sparse record marks every later entry until an x header or a later global header removes it.
    const sparse = globalHeader({ 'GNU.sparse.major': '1' });
    let err = await tarError(readTarEntries(tarFile([sparse, { name: 'a.txt', data: enc('a') }])));
    expect(err.message).toBe('"a.txt" is a sparse file, which OLV does not read.');
    err = await tarError(readTarEntries(tarFile([sparse, { name: 'a.txt', pax: { 'GNU.sparse.major': '' }, data: enc('a') }, { name: 'b.txt', data: enc('b') }])));
    expect(err.message).toBe('"b.txt" is a sparse file, which OLV does not read.');
  });

  it('removes a key given an empty value', async () => {
    const entries = await readTarEntries(tarFile([
      globalHeader({ 'GNU.sparse.major': '1', comment: 'abc' }),
      globalHeader({ 'GNU.sparse.major': '', size: '', path: '' }),
      { name: 'a.txt', data: enc('a') },
      // An empty path in an x header falls back to the header name.
      { name: 'b.txt', pax: { path: '' }, data: enc('b') },
    ]));
    expect(entries.map((e) => e.name)).toEqual(['a.txt', 'b.txt']);
  });

  it('refuses a global header that sets size, path or linkpath', async () => {
    for (const key of ['size', 'path', 'linkpath']) {
      const tar = tarFile([globalHeader({ comment: 'abc', [key]: '4' }), { name: 'b.laz', data: fixture('tiny.laz') }]);
      const err = await tarError(readTarEntries(tar));
      expect(err.code).toBe('unsupported');
      expect(err.message).toBe(`This tar archive has a global pax header that sets "${key}" for every entry, which OLV does not read.`);
      const refused = await refusal(scanFromTar(tar));
      expect(refused.message).toBe(`${err.message} Extract the scan and open it.`);
      expect(refused.category).toBe('unsupported-format');
    }
  });

  it('refuses a global header past the size cap, global records past it together, and a cut global header', async () => {
    const limits = { maxEntries: 10, maxMetaBytes: 1024 };
    let err = await tarError(readTarEntries(tarFile([globalHeader({ comment: 'x'.repeat(2000) }), { name: 'a.txt', data: enc('a') }]), limits));
    expect(err.code).toBe('limit');
    expect(err.message).toBe('A global pax header is larger than 1024 bytes.');
    err = await tarError(readTarEntries(tarFile([globalHeader({ a: 'x'.repeat(600) }), globalHeader({ b: 'x'.repeat(600) }), { name: 'a.txt', data: enc('a') }]), limits));
    expect(err.code).toBe('limit');
    expect(err.message).toBe('The global pax records in this tar archive are larger than 1024 bytes.');
    // A later global header that replaces a record stays under the cap.
    const replaced = await readTarEntries(tarFile([globalHeader({ a: 'x'.repeat(600) }), globalHeader({ a: 'y'.repeat(600) }), { name: 'a.txt', data: enc('a') }]), limits);
    expect(replaced.map((e) => e.name)).toEqual(['a.txt']);
    const cut = tarOf([globalHeader({ comment: 'x'.repeat(600) })], { end: false }).slice(0, 512 + 100);
    err = await tarError(readTarEntries(new Blob([cut as BlobPart])));
    expect(err.code).toBe('truncated');
  });

  it('reads many entries under many global records, each x header clearing the global sparse keys', async () => {
    const records: Record<string, string> = { 'GNU.sparse.major': '1', 'GNU.sparse.minor': '0' };
    for (let i = 0; i < 300; i++) records[`k${i}`] = 'v';
    const cleared = { 'GNU.sparse.major': '', 'GNU.sparse.minor': '' };
    const files: TarTestEntry[] = Array.from({ length: 300 }, (_, i) => ({ name: `f${i}.txt`, pax: cleared }));
    const entries = await readTarEntries(tarFile([globalHeader(records), ...files]), { maxEntries: 400, maxMetaBytes: 4096 });
    expect(entries.length).toBe(300);
    expect(entries[299]!.name).toBe('f299.txt');
    // Clearing one of the two global sparse keys leaves the entry sparse.
    const err = await tarError(readTarEntries(tarFile([globalHeader(records), { name: 'a.txt', pax: { 'GNU.sparse.major': '' } }])));
    expect(err.message).toBe('"a.txt" is a sparse file, which OLV does not read.');
  });

  it('reads an x header whose GNU.sparse records are all empty, and an empty x size as the header size', async () => {
    const entries = await readTarEntries(tarFile([
      { name: 'a.txt', pax: { 'GNU.sparse.major': '', 'GNU.sparse.minor': '' }, data: enc('a') },
      { name: 'b.txt', pax: { size: '' }, data: enc('abc') },
    ]));
    expect(entries.map((e) => [e.name, e.size])).toEqual([['a.txt', 1], ['b.txt', 3]]);
  });

  it('keeps a pending x header for its entry across a global header between them', async () => {
    const recs = paxRecords({ path: 'survey/long-name.txt' });
    const tar = new Uint8Array([
      ...tarHeader({ name: 'PaxHeader', type: 'x' }, recs.length), ...tarPadded(recs),
      ...tarOf([globalHeader({ comment: 'abc' }), { name: 'short', data: enc('a') }]),
    ]);
    const entries = await readTarEntries(new File([tar as BlobPart], 'site.tar'));
    expect(entries.map((e) => [e.name, e.size])).toEqual([['survey/long-name.txt', 1]]);
  });

  it('counts global headers toward the header cap', async () => {
    const globals = Array.from({ length: 5 }, () => globalHeader({ comment: 'abc' }));
    const err = await tarError(readTarEntries(tarFile([...globals, { name: 'a.txt', data: enc('a') }]), { maxEntries: 1, maxMetaBytes: 1024 }));
    expect(err.message).toBe('The tar archive has more than 4 headers.');
  });
});

describe('opening a .tar.gz', () => {
  const gzFile = async (tar: Uint8Array, name = 'job.tar.gz'): Promise<File> => new File([await gzip(tar) as BlobPart], name);

  it('opens the one scan its tar holds, holding only the scan\'s bytes, with the .tar.gz as its source', async () => {
    const laz = fixture('tiny.laz');
    const gz = await gzFile(tarOf([{ name: 'readme.txt', data: enc('survey notes') }, { name: 'job/tiny.laz', data: laz }]));
    expect(await gzipInner(gz)).toBe('tar');
    const out = await scanFromTarGz(gz);
    expect(out.name).toBe('tiny.laz');
    expect(out.size).toBe(laz.length);
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(laz);
    expect(archiveNameOf(out)).toBe('job.tar.gz');
    expect(archiveNameOf(await scanFromTarGz(gz, { archiveName: 'dropped.tgz' }))).toBe('dropped.tgz');
  });

  it('reads a tar inside a .tgz and inside a misnamed .las.gz, and a LAS inside a .las.gz', async () => {
    const tar = await gzip(tarOf([{ name: 'a.las', data: fixture('tiny.las') }]));
    expect(await gzipInner(new File([tar as BlobPart], 'job.tgz'))).toBe('tar');
    expect(await gzipInner(new File([tar as BlobPart], 'site.las.gz'))).toBe('tar');
    expect((await scanFromTarGz(new File([tar as BlobPart], 'site.las.gz'))).name).toBe('a.las');
    expect(await gzipInner(await gzFile(fixture('tiny.las'), 'tiny.las.gz'))).toBe('las');
  });

  it('builds no Blob or File larger than the scan', async () => {
    const las = fixture('tiny.las');
    const other = new Uint8Array(64 * 1024);
    for (let i = 0; i < other.length; i++) other[i] = (i * 2654435761) >>> 24;
    const gz = await gzFile(tarOf([{ name: 'ortho.tif', data: other }, { name: 'tiny.las', data: las }]));
    const built: number[] = [];
    const NativeBlob = globalThis.Blob;
    const NativeFile = globalThis.File;
    vi.stubGlobal('Blob', class extends NativeBlob {
      constructor(parts?: BlobPart[], opts?: BlobPropertyBag) {
        super(parts, opts);
        built.push(this.size);
      }
    });
    vi.stubGlobal('File', class extends NativeFile {
      constructor(parts: BlobPart[], name: string, opts?: FilePropertyBag) {
        super(parts, name, opts);
        built.push(this.size);
      }
    });
    let out: File;
    try {
      out = await scanFromTarGz(gz);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(built).toEqual([las.length]);
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(las);
  });

  it('keeps exactly the scan\'s bytes from the stream, and no other entry\'s', async () => {
    const scan = new Uint8Array(32 * 1024);
    scan.set(fixture('tiny.las'));
    const noise = (seed: number): Uint8Array => {
      const b = new Uint8Array(256 * 1024);
      for (let i = 0; i < b.length; i++) b[i] = ((i + seed) * 2654435761) >>> 24;
      return b;
    };
    const before = noise(1);
    const after = noise(2);
    const gz = await gzFile(tarOf([{ name: 'ortho.tif', data: before }, { name: 'scan.las', data: scan }, { name: 'dem.tif', data: after }]));
    const stream = new GzipTarStream(gz);
    const read = await readTarStream(stream, { keep: (e) => e.name === 'scan.las' });
    await stream.drain();
    expect(read.entries.map((e) => e.name)).toEqual(['ortho.tif', 'scan.las', 'dem.tif']);
    expect([...read.kept.keys()].map((e) => e.name)).toEqual(['scan.las']);
    const [entry, parts] = [...read.kept.entries()][0]!;
    expect(parts.reduce((n, p) => n + p.byteLength, 0)).toBe(entry.size);
    const joined = new Uint8Array(entry.size);
    let at = 0;
    for (const p of parts) {
      joined.set(p, at);
      at += p.byteLength;
    }
    expect(joined).toEqual(scan);
    // The kept parts are views of decompressed chunks: the chunks they hold
    // cover the scan and at most a chunk either side, never another member.
    const held = (bufs: Iterable<ArrayBufferLike>): number => [...new Set(bufs)].reduce((n, b) => n + b.byteLength, 0);
    expect(held(parts.map((p) => p.buffer))).toBeLessThan(before.length);
    // The stream itself holds no more than the chunk it is reading.
    const own: ArrayBufferLike[] = [];
    for (const v of Object.values(stream) as unknown[]) {
      if (v instanceof Uint8Array) own.push(v.buffer);
      else if (Array.isArray(v)) for (const x of v) if (x instanceof Uint8Array) own.push(x.buffer);
    }
    expect(held(own)).toBeLessThan(before.length);
  });

  it('reports a tar header error before a damaged gzip end that follows it', async () => {
    const las = fixture('tiny.las');
    const tar = tarOf([{ name: 'a.las', data: las }, { name: 'b.txt', data: enc('x'), badChecksum: true }]);
    const gz = await gzip(tar);
    const err = await refusal(scanFromTarGz(new File([gz.slice(0, gz.length - 4) as BlobPart], 'cut.tar.gz')));
    expect(err.message).toBe('This tar archive cannot be read: A tar header checksum does not match.');
    expect(err.category).toBe('malformed-file');
  });

  it('tells a LAS from a tar in the same read that decompresses the LAS', async () => {
    const las = fixture('tiny.las');
    const out = await gunzipLasOrTar(await gzFile(las, 'tiny.las.gz'));
    expect(out).toBeInstanceOf(File);
    expect((out as File).name).toBe('tiny.las');
    expect(new Uint8Array(await (out as File).arrayBuffer())).toEqual(las);
    expect(await gunzipLasOrTar(await gzFile(tarOf([{ name: 'a.las', data: las }])))).toBe('tar');
    // A tar is handed to the tar reader, which applies its own cap.
    const big = new Uint8Array(300_000);
    big.set(las);
    expect(await gunzipLasOrTar(await gzFile(tarOf([{ name: 'big.las', data: big }])), { maxBytes: 100_000 })).toBe('tar');
    const err = await refusal(gunzipLasOrTar(await gzFile(big, 'big.las.gz'), { maxBytes: 100_000 }));
    expect(err.message).toBe(gzipTooLargeMessage(100_000, 'las'));
  });

  it('makes the checks and refusals of a .tar on the same archive compressed', async () => {
    const las = fixture('tiny.las');
    const laz = fixture('tiny.laz');
    const long = `${'folder/'.repeat(25)}tiny.las`;
    const field = new Uint8Array(12);
    field[0] = 0x80;
    field[11] = las.length;
    const badPax = enc('99 path=a.las\n');
    const archives: Uint8Array[] = [
      tarOf([{ name: './', type: '5' }, { name: './._tiny.laz', data: enc('apple double') }, { name: './tiny.laz', data: laz }]),
      tarOf([{ name: 'tile.las', prefix: 'jobs/2026/pier', data: las }]),
      tarOf([{ name: long.slice(0, 99), gnu: true, longName: long, data: las }]),
      tarOf([{ name: 'short', headerSize: 0, pax: { path: long, size: String(las.length), mtime: '1.5' }, data: las }]),
      tarOf([{ name: 'a.las', sizeField: field, data: las, gnu: true }]),
      tarOf([{ name: 'a.las', data: las }], { end: false }),
      tarOf([{ name: 'a.las', data: enc('LASF') }], { end: false }).slice(0, 512 + 4),
      tarOf([{ name: 'survey/tiny.laz', data: laz }, { name: 'latest', type: '2' }, { name: 'copy', type: '1' }, { name: 'pipe', type: '6' }, { name: 'deep', type: '2', gnu: true, longLink: 'x'.repeat(200) }]),
      tarOf([{ name: 'tiny.las', pax: { 'SCHILY.xattr.com.apple.provenance': new Uint8Array([1, 2, 0, 0xd4, 0xff]) }, data: las }]),
      tarOf([{ name: 'a.las', data: las, badChecksum: true }]),
      tarOf([{ name: 'a.las', sizeField: enc('00000x00000\0') }]),
      tarOf([{ name: 'a.las', data: enc('LASF'), headerSize: 1_000_000 }], { end: false }),
      tarOf([{ name: '../evil.las', data: enc('LASF') }]),
      tarOf([{ name: '/etc/scan.las', data: enc('LASF') }]),
      tarOf([{ name: 'x', pax: { path: new Uint8Array([0x61, 0xff, 0x2e, 0x6c, 0x61, 0x73]) }, data: enc('LASF') }]),
      tarOf([{ name: 'a.las', data: las }, { name: './a.las', data: las }]),
      tarOf([{ name: 'a.las', type: '2' }, { name: 'b.laz', data: laz }]),
      tarOf([{ name: 'dev.las', type: '3' }, { name: 'b.laz', data: laz }]),
      tarOf([{ name: 'a.las', type: 'S', gnu: true }, { name: 'b.laz', data: laz }]),
      tarOf([{ name: 'a.las', pax: { 'GNU.sparse.major': '1' } }, { name: 'b.laz', data: laz }]),
      tarOf([{ name: 'pax_global_header', type: 'g' }, { name: 'b.laz', data: laz }]),
      tarOf([{ name: 'a.las', pax: { comment: 'x'.repeat(70 * 1024) } }]),
      new Uint8Array([...tarHeader({ name: 'PaxHeader', type: 'x' }, badPax.length), ...tarPadded(badPax), ...tarHeader({ name: 'a.las' }, 0), ...new Uint8Array(1024)]),
      tarOf([{ name: 'PaxHeader', type: 'x', data: enc('11 path=a\n') }]).slice(0, 1024),
      tarOf([{ name: 'a.las', data: las }, { name: 'b.laz', data: laz }]),
      tarOf([{ name: 'readme.txt', data: enc('hello') }]),
      tarOf([{ name: 'docs', type: '5' }]),
      tarOf([{ name: 'a.las', data: las }]).slice(0, 700),
      new Uint8Array(1024),
    ];
    const outcome = async (p: Promise<File>): Promise<unknown> => p.then(
      async (f) => ({ name: f.name, bytes: Array.from(new Uint8Array(await f.arrayBuffer())) }),
      (e: unknown) => (e instanceof LoadError ? { category: e.category, message: e.message } : { thrown: String(e) }),
    );
    for (const tar of archives) {
      const plain = await outcome(scanFromTar(new File([tar as BlobPart], 'job.tar')));
      const compressed = await outcome(scanFromTarGz(await gzFile(tar)));
      expect(compressed).toEqual(plain);
    }
    const entries = Array.from({ length: 4 }, (_, i) => ({ name: `f${i}.txt`, data: enc('x') }));
    const limits = { maxEntries: 3, maxMetaBytes: 1024 };
    expect(await outcome(scanFromTarGz(await gzFile(tarOf(entries)), { limits })))
      .toEqual(await outcome(scanFromTar(new File([tarOf(entries) as BlobPart], 'job.tar'), { limits })));
  });

  it('names the tar when the cap is reached before one whole tar header', async () => {
    const head = tarHeader({ name: 'a.las' }, 0).slice(0, 300);
    const err = await refusal(scanFromTarGz(await gzFile(head), { maxBytes: 299 }));
    expect(err.message).toBe(gzipTooLargeMessage(299, 'tar'));
  });

  it('refuses a .tar.gz past the gzip cap, naming the tar, whether the scan or another member crosses it', async () => {
    const big = new Uint8Array(300_000);
    big.set(fixture('tiny.las'));
    let err = await refusal(scanFromTarGz(await gzFile(tarOf([{ name: 'big.las', data: big }]), 'big.tar.gz'), { maxBytes: 100_000 }));
    expect(err.message).toBe(gzipTooLargeMessage(100_000, 'tar'));
    expect(err.category).toBe('memory-constraint');
    err = await refusal(scanFromTarGz(await gzFile(tarOf([{ name: 'a.las', data: fixture('tiny.las') }, { name: 'ortho.tif', data: big }])), { maxBytes: 100_000 }));
    expect(err.message).toBe(gzipTooLargeMessage(100_000, 'tar'));
  });

  it('refuses a .tar.gz whose gzip stream is cut, even after the end of the tar', async () => {
    const gz = await gzip(tarOf([{ name: 'a.las', data: fixture('tiny.las') }]));
    const err = await refusal(scanFromTarGz(new File([gz.slice(0, gz.length - 4) as BlobPart], 'cut.tar.gz')));
    expect(err.message).toBe('This gzip file is damaged and cannot be decompressed.');
    expect(err.category).toBe('malformed-file');
  });

  it('opens no tar through the whole-file gzip reader', async () => {
    const gz = await gzFile(tarOf([{ name: 'a.las', data: fixture('tiny.las') }]));
    const err = await refusal(gunzipIfGzip(gz));
    expect(err.userFacing).toBe(false);
  });

  it('still refuses a gzip that holds neither a scan nor a tar', async () => {
    const zipHead = new Uint8Array(1024);
    zipHead.set([0x50, 0x4b, 3, 4]);
    let err = await refusal(gzipInner(new File([await gzip(zipHead) as BlobPart], 'bundle.zip.gz')));
    expect(err.message).toBe(GZIP_NOT_LAS);
    err = await refusal(gzipInner(new File([await gzip(new Uint8Array(0)) as BlobPart], 'empty.gz')));
    expect(err.message).toBe(GZIP_NOT_LAS);
  });

  it('rejects with the signal\'s reason on Cancel, before or during the read, not with a tar refusal', async () => {
    const before = new AbortController();
    before.abort();
    const gz = await gzFile(tarOf([{ name: 'a.las', data: fixture('tiny.las') }]));
    let err = await scanFromTarGz(gz, { signal: before.signal }).then(() => null, (e: unknown) => e);
    expect(err).not.toBeInstanceOf(LoadError);
    expect((err as Error).name).toBe('AbortError');

    // The user cancels once the first compressed chunk has been read.
    const noise = new Uint8Array(128 * 1024);
    let x = 0x9e3779b9;
    for (let i = 0; i < noise.length; i++) {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      noise[i] = x & 0xff;
    }
    const bytes = await gzip(tarOf([{ name: 'ortho.tif', data: noise }, { name: 'a.las', data: fixture('tiny.las') }]));
    const controller = new AbortController();
    const reason = new DOMException('The user cancelled.', 'AbortError');
    const chunk = 1024;
    let pulls = 0;
    class CancelOnRead extends File {
      override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
        return new ReadableStream<Uint8Array<ArrayBuffer>>({
          pull: (c) => {
            if (pulls === 1) controller.abort(reason);
            const start = pulls++ * chunk;
            if (start >= bytes.length) c.close();
            else c.enqueue(bytes.slice(start, start + chunk));
          },
        });
      }
    }
    err = await scanFromTarGz(new CancelOnRead([bytes as BlobPart], 'job.tar.gz'), { signal: controller.signal }).then(() => null, (e: unknown) => e);
    expect(pulls).toBeGreaterThan(1);
    expect(err).toBe(reason);
    // Uncancelled, the same archive opens.
    expect((await scanFromTarGz(new File([bytes as BlobPart], 'job.tar.gz'))).name).toBe('a.las');
  });
});

describe('cancelling a tar header walk', () => {
  /** `inner` as a Blob that counts header-sized reads and runs `onRead` with the count before each one. */
  function countedReads(inner: Blob, onRead: (n: number) => void): { blob: Blob; reads: () => number } {
    let n = 0;
    const blob = {
      size: inner.size,
      type: '',
      slice: (start?: number, end?: number) => {
        const part = inner.slice(start, end);
        return { size: part.size, arrayBuffer: async () => { onRead(++n); return part.arrayBuffer(); } };
      },
    } as unknown as Blob;
    return { blob, reads: () => n };
  }
  const manyDirs = (): Blob => new Blob([tarOf(Array.from({ length: 20 }, (_, i) => ({ name: `d${i}/`, type: '5' }))) as BlobPart]);

  it('stops at the next header once the signal is aborted, with the signal\'s reason', async () => {
    const controller = new AbortController();
    const reason = new DOMException('The user cancelled.', 'AbortError');
    const { blob, reads } = countedReads(manyDirs(), (n) => { if (n === 3) controller.abort(reason); });
    const err = await readTarEntries(blob, undefined, controller.signal).then(() => null, (e: unknown) => e);
    expect(err).toBe(reason);
    expect(reads()).toBe(3);
  });

  it('reads nothing when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { blob, reads } = countedReads(manyDirs(), () => {});
    const err = await readTarEntries(blob, undefined, controller.signal).then(() => null, (e: unknown) => e);
    expect((err as Error).name).toBe('AbortError');
    expect(reads()).toBe(0);
  });

  it('passes the signal through scanFromTar and rejects with the abort, not a tar refusal', async () => {
    const controller = new AbortController();
    controller.abort();
    const err = await scanFromTar(tarFile([{ name: 'a.las', data: fixture('tiny.las') }]), { signal: controller.signal }).then(() => null, (e: unknown) => e);
    expect(err).not.toBeInstanceOf(LoadError);
    expect((err as Error).name).toBe('AbortError');
  });
});
