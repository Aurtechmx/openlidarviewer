/**
 * A .zip that holds exactly one LAS, LAZ or COPC file opens as that file,
 * named by the inner file name. Anything else in a ZIP is refused with a
 * reason naming what was found.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { crc32 } from '../src/convert/zipStore';
import { LoadError } from '../src/io/loadErrors';
import { loadLas } from '../src/io/loadLas';
import { scanFromZip, zipScanReadLimits, zipScanTooLargeMessage } from '../src/io/unzipScan';
import { MAX_WHOLE_FILE_BYTES } from '../src/io/loadPlan';
import { readZipDirectory, zipEntryBlob } from '../src/io/zipRead';
import { failingReads, SparseBlob, zip64Layout, zipBytes } from './helpers/zip64Writer';
import { isZipScanCandidate } from '../src/io/gzipMagic';
import { archiveNameOf, readFromArchiveText } from '../src/io/archiveSource';
import { buildDatasetSummary } from '../src/report/ReportMetadataSection';
import { parseSession, serializeSession, type InspectionSession } from '../src/io/session';

const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))));
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

interface Entry { name: string; data: Uint8Array; deflate?: boolean; flags?: number; method?: number }

/** A ZIP built in memory: stored or deflated entries, optional general-purpose flags. */
async function zipOf(entries: Entry[], opts: { count?: number } = {}): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc(e.name);
    const packed = e.deflate ? await deflateRaw(e.data) : e.data;
    const method = e.method ?? (e.deflate ? 8 : 0);
    const crc = crc32(e.data);
    const lfh = new Uint8Array(30 + name.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, e.flags ?? 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, packed.length, true);
    lv.setUint32(22, e.data.length, true);
    lv.setUint16(26, name.length, true);
    lfh.set(name, 30);
    const cdh = new Uint8Array(46 + name.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, e.flags ?? 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, packed.length, true);
    cv.setUint32(24, e.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cdh.set(name, 46);
    parts.push(lfh, packed);
    central.push(cdh);
    offset += lfh.length + packed.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, opts.count ?? entries.length, true);
  ev.setUint16(10, opts.count ?? entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  return new Uint8Array(await new Blob([...parts, ...central, eocd] as BlobPart[]).arrayBuffer());
}

const zipFile = async (entries: Entry[], name = 'site.zip', opts: { count?: number } = {}): Promise<File> =>
  new File([(await zipOf(entries, opts)) as BlobPart], name);

async function refusal(p: Promise<unknown>): Promise<LoadError> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(LoadError);
  return err as LoadError;
}

async function sha256(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('opening a scan inside a .zip', () => {
  it('recognises a ZIP by its name and signature', async () => {
    const zip = (await zipOf([{ name: 'a.las', data: fixture('tiny.las') }])).slice().buffer;
    expect(isZipScanCandidate('site.ZIP', zip)).toBe(true);
    expect(isZipScanCandidate('empty.zip', (await zipOf([])).slice().buffer)).toBe(true);
    expect(isZipScanCandidate('site.zip', fixture('tiny.las').slice().buffer)).toBe(false);
    expect(isZipScanCandidate('site.kmz', zip)).toBe(false);
  });

  it('opens a stored LAZ as a slice of the archive, with the same points as the file itself', async () => {
    const laz = fixture('tiny.laz');
    const out = await scanFromZip(await zipFile([{ name: 'survey/tiny.laz', data: laz }]));
    expect(out.name).toBe('tiny.laz');
    const bytes = new Uint8Array(await out.arrayBuffer());
    expect(bytes).toEqual(laz);
    const direct = await loadLas(laz.slice().buffer, 'laz', 'tiny.laz');
    const viaZip = await loadLas(bytes.slice().buffer, 'laz', out.name);
    expect(viaZip.pointCount).toBe(direct.pointCount);
    expect(Array.from(viaZip.positions)).toEqual(Array.from(direct.positions));
  });

  it('opens a deflated LAS, with the same points as the file itself', async () => {
    const las = fixture('tiny.las');
    const out = await scanFromZip(await zipFile([{ name: 'tiny.las', data: las, deflate: true }]));
    expect(out.name).toBe('tiny.las');
    const bytes = new Uint8Array(await out.arrayBuffer());
    expect(bytes).toEqual(las);
    const direct = await loadLas(las.slice().buffer, 'las', 'tiny.las');
    const viaZip = await loadLas(bytes.slice().buffer, 'las', out.name);
    expect(viaZip.pointCount).toBe(direct.pointCount);
    expect(Array.from(viaZip.positions)).toEqual(Array.from(direct.positions));
  });

  it('opens a .copc.laz under its own name', async () => {
    const out = await scanFromZip(await zipFile([{ name: 'tile.copc.laz', data: fixture('tiny.laz') }]));
    expect(out.name).toBe('tile.copc.laz');
  });

  it.each([['stored', false], ['deflated', true]])('ignores %s directory entries and macOS metadata', async (_how, deflate) => {
    const las = fixture('tiny.las');
    const out = await scanFromZip(await zipFile([
      { name: 'survey/', data: new Uint8Array(0), deflate },
      { name: '__MACOSX/survey/._tiny.las', data: enc('apple double') },
      { name: 'survey/._tiny.las', data: enc('apple double') },
      { name: '.DS_Store', data: enc('finder') },
      { name: 'survey/tiny.las', data: las },
    ]));
    expect(out.name).toBe('tiny.las');
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(las);
  });

  it('records the ZIP the scan was read from; the digest is the inner file\'s', async () => {
    const las = fixture('tiny.las');
    const zip = await zipFile([{ name: 'tiny.las', data: las, deflate: true }], 'Pier survey.zip');
    const out = await scanFromZip(zip);
    expect(archiveNameOf(out)).toBe('Pier survey.zip');
    expect(archiveNameOf(zip)).toBeUndefined();
    expect(await sha256(await out.arrayBuffer())).toBe(await sha256(las));
    expect(await sha256(await out.arrayBuffer())).not.toBe(await sha256(await zip.arrayBuffer()));
    expect(readFromArchiveText('tiny.las', 'Pier survey.zip')).toBe('tiny.las, read from inside Pier survey.zip');
  });

  it('names the ZIP in the scan report File row', () => {
    const rows = buildDatasetSummary({
      fileName: 'tiny.las', sourceArchive: 'site.zip', format: 'LAS', sourcePointCount: 1, width: 1, depth: 1, height: 1,
      density: 1, hasRgb: false, hasIntensity: false, hasClassification: false,
    });
    expect(rows.find((r) => r.label === 'File')?.value).toBe('tiny.las, read from inside site.zip');
  });

  it('keeps the ZIP name in a saved session beside the inner file name and digest', () => {
    const sha = 'ab'.repeat(32);
    const json = serializeSession({
      upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [], colorMode: 'intensity',
      scanSummary: { fileName: 'tiny.las', sourceArchive: 'site.zip', sha256: sha, sourcePoints: 1, width: 1, depth: 1, height: 1 },
    } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>);
    const back = parseSession(json);
    expect(back.scanSummary).toMatchObject({ fileName: 'tiny.las', sourceArchive: 'site.zip', sha256: sha });
  });

  it('refuses a ZIP with two scans, naming them', async () => {
    const err = await refusal(scanFromZip(await zipFile([
      { name: 'a.las', data: fixture('tiny.las') },
      { name: 'b.laz', data: fixture('tiny.laz') },
    ])));
    expect(err.message).toBe('This ZIP holds 2 scans (a.las, b.laz). Only a ZIP with one LAS, LAZ or COPC file is opened; extract the scans and open them.');
  });

  it('refuses a ZIP with no scan, naming what it holds', async () => {
    const err = await refusal(scanFromZip(await zipFile([{ name: 'readme.txt', data: enc('hello') }])));
    expect(err.message).toBe('This ZIP holds no LAS, LAZ or COPC file. It holds: readme.txt.');
  });

  it('refuses an empty ZIP', async () => {
    const err = await refusal(scanFromZip(await zipFile([])));
    expect(err.message).toBe('This ZIP holds no LAS, LAZ or COPC file. It is empty.');
  });

  it('refuses a review package saved as .zip and points to the .olvreview name', async () => {
    const err = await refusal(scanFromZip(await zipFile([
      { name: 'review.json', data: enc('{}') },
      { name: 'scans/a.las', data: fixture('tiny.las') },
    ])));
    expect(err.message).toBe('This ZIP is a review package. Rename it to end in .olvreview and open it.');
  });

  it('refuses a deflated scan larger than the in-memory cap, with the cap', async () => {
    const big = new Uint8Array(300_000);
    big.set(fixture('tiny.las'));
    const err = await refusal(scanFromZip(await zipFile([{ name: 'big.las', data: big, deflate: true }]), { maxBytes: 100_000 }));
    expect(err.message).toBe(zipScanTooLargeMessage('big.las', 100_000));
    expect(err.category).toBe('memory-constraint');
  });

  it('opens a stored scan above the cap, since it is read in place', async () => {
    const big = new Uint8Array(300_000);
    big.set(fixture('tiny.las'));
    const out = await scanFromZip(await zipFile([{ name: 'big.las', data: big }]), { maxBytes: 100_000 });
    expect(out.size).toBe(300_000);
  });

  it('refuses an encrypted scan', async () => {
    const err = await refusal(scanFromZip(await zipFile([{ name: 'a.las', data: fixture('tiny.las'), flags: 0x0801 }])));
    expect(err.message).toBe('"a.las" in this ZIP is encrypted. Extract it and open the file.');
  });

  it('refuses a scan packed with a compression method other than store or deflate', async () => {
    const err = await refusal(scanFromZip(await zipFile([{ name: 'a.laz', data: fixture('tiny.laz'), method: 12 }])));
    expect(err.message).toBe('"a.laz" in this ZIP uses a compression method OLV does not read. Only stored and deflated files are opened; extract it and open the file.');
  });

  it('opens a stored scan from a ZIP64 archive', async () => {
    const las = fixture('tiny.las');
    const zip = new File([zipBytes(zip64Layout([{ name: 'survey/a.las', data: las }])) as BlobPart], 'site.zip');
    const out = await scanFromZip(zip);
    expect(out.name).toBe('a.las');
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(las);
  });

  it('opens a deflated scan from a ZIP64 archive', async () => {
    const las = fixture('tiny.las');
    const packed = await deflateRaw(las);
    const zip = new File([zipBytes(zip64Layout([{ name: 'a.las', data: packed, method: 8, size: las.length, crc: crc32(las) }])) as BlobPart], 'site.zip');
    expect(new Uint8Array(await (await scanFromZip(zip)).arrayBuffer())).toEqual(las);
  });

  it('still refuses a deflated scan over 1 GiB in a ZIP64 archive', async () => {
    // A tool that compresses a large LAS writes a deflated entry; it is
    // unpacked in memory, so the 1 GiB cap holds whatever the archive format.
    const size = 5 * 1024 ** 3;
    const layout = zip64Layout([{ name: 'big.las', length: Math.ceil(size / 1000), method: 8, size }]);
    const err = await refusal(scanFromZip(SparseBlob.of(layout).asBlob() as File));
    expect(err.message).toBe(zipScanTooLargeMessage('big.las', MAX_WHOLE_FILE_BYTES));
    expect(err.category).toBe('memory-constraint');
  });

  it('refuses a 3 GiB archive whose one entry declares a directory spanning the file, without reading it', async () => {
    const entries = [{ name: 'big.las', length: 3 * 1024 ** 3, head: enc('LASF') }];
    const recordAt = zip64Layout(entries).size - 98;
    const blob = SparseBlob.of(zip64Layout(entries, { record: { cdOffset: 0, cdSize: recordAt } })).asBlob();
    const err = await refusal(scanFromZip(blob as File));
    expect(err.message).toBe('This ZIP cannot be read: The ZIP central directory is damaged.');
    expect(err.category).toBe('malformed-file');
  });

  it('refuses a ZIP the browser cannot read with the plain reason', async () => {
    const file = failingReads(await zipFile([{ name: 'scan.las', data: fixture('tiny.las') }]), 2) as File;
    const err = await refusal(scanFromZip(file));
    expect(err.message).toBe('This ZIP cannot be read: Part of the archive could not be read from the file.');
    expect(err.category).toBe('malformed-file');
  });

  it('reads a stored scan over 4 GiB with the zipped-scan limits, as a slice of the archive', async () => {
    const size = 5 * 1024 ** 3;
    const blob = SparseBlob.of(zip64Layout([{ name: 'big.las', length: size, head: enc('LASF') }])).asBlob();
    const [entry] = await readZipDirectory(blob, zipScanReadLimits(MAX_WHOLE_FILE_BYTES));
    const part = await zipEntryBlob(blob, entry!);
    expect(part.size).toBe(size);
    expect(new TextDecoder().decode(await part.slice(0, 4).arrayBuffer())).toBe('LASF');
  });
});
