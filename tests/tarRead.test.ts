/**
 * A tar archive (ustar, pax or GNU) that holds exactly one LAS, LAZ or COPC
 * file opens as that file, named by the inner file name. A .tar.gz unpacks
 * through the gzip reader first. Headers are checked before they are trusted,
 * and archives OLV does not read are refused with the reason.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LoadError } from '../src/io/loadErrors';
import { loadLas } from '../src/io/loadLas';
import { readTarEntries, TarReadError } from '../src/io/tarRead';
import { scanFromTar } from '../src/io/untarScan';
import { isTarHead } from '../src/io/gzipMagic';
import { gunzipIfGzip, GZIP_NOT_LAS, gzipTooLargeMessage } from '../src/io/gunzipFile';
import { archiveNameOf } from '../src/io/archiveSource';
import { tarHeader, tarOf, tarPadded, type TarTestEntry } from './helpers/tarBuild';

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
    expect(err.message).toBe('This tar archive cannot be read: "../evil.las" cannot be read: the name has an empty, "." or ".." path segment.');
    err = await refusal(scanFromTar(tarFile([{ name: '/etc/scan.las', data: enc('LASF') }])));
    expect(err.message).toBe('This tar archive cannot be read: "/etc/scan.las" cannot be read: the name is an absolute path.');
    err = await refusal(scanFromTar(tarFile([{ name: 'x', pax: { path: 'a/../../b.las' }, data: enc('LASF') }])));
    expect(err.message).toContain('path segment');
  });

  it('refuses a name that appears twice', async () => {
    const err = await tarError(readTarEntries(tarFile([{ name: 'a.las', data: enc('LASF') }, { name: './a.las', data: enc('LASF') }])));
    expect(err.code).toBe('duplicate');
  });

  it('refuses a link, device or FIFO named as a scan, a sparse file and a global pax header', async () => {
    const cases: Array<[TarTestEntry, string]> = [
      [{ name: 'a.las', type: '2' }, '"a.las" is a link. Only regular files are read from a tar archive. Extract the scan and open it.'],
      [{ name: 'a.las', type: '1' }, '"a.las" is a link. Only regular files are read from a tar archive. Extract the scan and open it.'],
      [{ name: 'dev.las', type: '3' }, '"dev.las" is a device or FIFO. Only regular files are read from a tar archive. Extract the scan and open it.'],
      [{ name: 'dev.laz', type: '4' }, '"dev.laz" is a device or FIFO. Only regular files are read from a tar archive. Extract the scan and open it.'],
      [{ name: 'fifo.las', type: '6' }, '"fifo.las" is a device or FIFO. Only regular files are read from a tar archive. Extract the scan and open it.'],
      [{ name: 'a.las', type: 'S', gnu: true }, '"a.las" is a sparse file, which OLV does not read. Extract the scan and open it.'],
      [{ name: 'a.las', pax: { 'GNU.sparse.major': '1', 'GNU.sparse.minor': '0' } }, '"a.las" is a sparse file, which OLV does not read. Extract the scan and open it.'],
      [{ name: 'pax_global_header', type: 'g' }, 'This tar archive has a global pax header, which OLV does not read. Extract the scan and open it.'],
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

    const tar = await gunzipIfGzip(new File([fixture('tar/bsdtar-default.tar.gz') as BlobPart], 'pier.tar.gz'));
    expect(tar.name).toBe('pier.tar');
    out = await scanFromTar(tar, { archiveName: 'pier.tar.gz' });
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(laz);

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

describe('opening a .tar.gz', () => {
  it('unpacks to the tar under a .tar name, which opens as its one scan', async () => {
    const laz = fixture('tiny.laz');
    const gz = new File([await gzip(tarOf([{ name: 'tiny.laz', data: laz }])) as BlobPart], 'job.tar.gz');
    const tar = await gunzipIfGzip(gz);
    expect(tar.name).toBe('job.tar');
    expect(isTarHead(await tar.slice(0, 1024).arrayBuffer())).toBe(true);
    const out = await scanFromTar(tar, { archiveName: gz.name });
    expect(out.name).toBe('tiny.laz');
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(laz);
    expect(archiveNameOf(out)).toBe('job.tar.gz');
  });

  it('names the tar inside a .tgz, and inside a misnamed .las.gz', async () => {
    const tar = await gzip(tarOf([{ name: 'a.las', data: fixture('tiny.las') }]));
    expect((await gunzipIfGzip(new File([tar as BlobPart], 'job.tgz'))).name).toBe('job.tar');
    expect((await gunzipIfGzip(new File([tar as BlobPart], 'site.las.gz'))).name).toBe('site.tar');
  });

  it('names the tar when the cap is reached before one whole tar header', async () => {
    const head = tarHeader({ name: 'a.las' }, 0).slice(0, 300);
    const gz = new File([await gzip(head) as BlobPart], 'job.tar.gz');
    const err = await refusal(gunzipIfGzip(gz, { maxBytes: 299 }));
    expect(err.message).toBe(gzipTooLargeMessage(299, 'tar'));
  });

  it('refuses a .tar.gz past the gzip cap, naming the tar', async () => {
    const big = new Uint8Array(300_000);
    big.set(fixture('tiny.las'));
    const gz = new File([await gzip(tarOf([{ name: 'big.las', data: big }])) as BlobPart], 'big.tar.gz');
    const err = await refusal(gunzipIfGzip(gz, { maxBytes: 100_000 }));
    expect(err.message).toBe(gzipTooLargeMessage(100_000, 'tar'));
    expect(err.category).toBe('memory-constraint');
  });

  it('still refuses a gzip that holds neither a scan nor a tar', async () => {
    const zipHead = new Uint8Array(1024);
    zipHead.set([0x50, 0x4b, 3, 4]);
    const err = await refusal(gunzipIfGzip(new File([await gzip(zipHead) as BlobPart], 'bundle.zip.gz')));
    expect(err.message).toBe(GZIP_NOT_LAS);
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
