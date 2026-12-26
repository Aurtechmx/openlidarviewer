/**
 * A COPC whose VLR block runs past the 16,384 bytes the open reads first. The
 * Extra Bytes and class description records further on are found with one more
 * bounded read, and a block that is not read is said to be missing in the
 * Export panel and in the written file.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readStreamCrop, type StreamCrop } from '../src/app/streamCropExport';
import { convertCloud } from '../src/convert/convertCloud';
import { CopcSource } from '../src/io/copc/CopcSource';
import { encodeClassLookup } from '../src/io/lasClassLookup';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { fingerprintParts } from '../src/io/sourceFingerprint';
import { ATTR_INTENSITY_INVALID } from '../src/model/PointCloud';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import { FakeEl } from './helpers/exportPanelPillDomFake';

const HEAD = 16_384;
const N = 24;
const REC = 31; // PDRF 6 and one extra byte.
const NAMES = [{ code: 64, description: 'Rail ballast' }];

interface Vlr { readonly id: number; readonly data: Uint8Array }
const padding = (bytes: number): Vlr => ({ id: 99, data: new Uint8Array(bytes) });
const extraBytes: Vlr = (() => {
  const d = new Uint8Array(192);
  d[2] = 1;
  d.set(new TextEncoder().encode('intensity_valid'), 4);
  return { id: 4, data: d };
})();
const classNames: Vlr = { id: 0, data: encodeClassLookup(NAMES) };

/** A COPC of one node whose every third point has no intensity, with `vlrs` after the COPC info record. */
function copc(vlrs: readonly Vlr[]): ArrayBuffer {
  const f = buildSyntheticCopc({ pointRecordLength: REC, nodes: [{ key: [0, 0, 0, 0], pointCount: N, byteSize: N * REC }] });
  const old = new Uint8Array(f.buffer);
  const at = new DataView(f.buffer).getUint32(96, true);
  const grown = vlrs.reduce((n, v) => n + 54 + v.data.length, 0);
  const out = new Uint8Array(old.length + grown);
  out.set(old.subarray(0, at));
  out.set(old.subarray(at), at + grown);
  const view = new DataView(out.buffer);
  let p = at;
  for (const v of vlrs) {
    out.set(new TextEncoder().encode('LASF_Spec'), p + 2);
    view.setUint16(p + 18, v.id, true);
    view.setUint16(p + 20, v.data.length, true);
    out.set(v.data, p + 54);
    p += 54 + v.data.length;
  }
  const move = (pos: number): void => view.setBigUint64(pos, view.getBigUint64(pos, true) + BigInt(grown), true);
  view.setUint32(96, at + grown, true);
  view.setUint32(100, view.getUint32(100, true) + vlrs.length, true);
  move(235); // first EVLR
  move(375 + 54 + 40); // root hierarchy page
  move(f.rootHierOffset + grown + 16); // the node's chunk
  for (let i = 0; i < N; i++) {
    const r = at + grown + i * REC;
    view.setInt32(r, (500 + i) * 100, true);
    view.setInt32(r + 4, 50_000, true);
    view.setInt32(r + 8, 5_000, true);
    view.setUint16(r + 12, 100 + i, true);
    view.setUint8(r + 14, 0x11);
    view.setUint8(r + 16, 64);
    view.setUint8(r + 30, i % 3 === 0 ? 0 : 1);
  }
  return out.buffer;
}

/** A source that notes its reads and fails those `fails` picks. */
function watched(buffer: ArrayBuffer, fails: (offset: number, length: number) => boolean = () => false) {
  const range = new ArrayBufferRangeSource(buffer);
  const read = range.readRange.bind(range);
  const reads: Array<[number, number]> = [];
  range.readRange = (offset, length, signal) => {
    reads.push([offset, length]);
    return fails(offset, length) ? Promise.reject(new Error('read failed')) : read(offset, length, signal);
  };
  return { range, reads };
}
const blockEnd = (b: ArrayBuffer): number => new DataView(b).getUint32(96, true);
const early = copc([extraBytes, classNames]);
const late = copc([padding(16_000), extraBytes, classNames]);
const pastHead = (offset: number, length: number): boolean => offset < blockEnd(late) && offset + length > HEAD;

async function crop(cloud: StreamingPointCloud): Promise<StreamCrop> {
  const viewer = { streamingCloud: cloud as object | null, streamingDecoder: rawChunkDecoder, clouds: () => [] as string[] };
  const box = { min: [-1e4, -1e4, -1e4], max: [1e4, 1e4, 1e4] } as const;
  const out = await readStreamCrop(viewer, { box: { min: [...box.min], max: [...box.max] }, mode: 'keep-inside', enabled: true }, new AbortController().signal, () => {});
  expect('refusal' in out, 'refusal' in out ? out.refusal : '').toBe(false);
  return out as StreamCrop;
}
const written = (c: StreamCrop, format: 'las14' | 'xyz' = 'las14', omitClassification = false): string =>
  new TextDecoder('latin1').decode(convertCloud(c.cloud, { format, omitClassification, allowSpectralLoss: true }).file!.bytes);

describe('records past the first read', () => {
  it('are found, with one read of the rest of the block', async () => {
    const { range, reads } = watched(late);
    const source = await CopcSource.open(range);
    expect(source.extraBytesRecord).toEqual(extraBytes.data);
    expect(source.classLookup).toEqual(NAMES);
    expect(source.recordsNotRead).toEqual([]);
    expect(reads.filter(([at]) => at < blockEnd(late))).toEqual([[0, HEAD], [HEAD, blockEnd(late) - HEAD]]);
  });

  it('give the same crop as the records at the front of the file', async () => {
    const [a, b] = await Promise.all([early, late].map(async (f) => crop(await StreamingPointCloud.open(new ArrayBufferRangeSource(f), 'a.copc.laz'))));
    expect(b!.cloud.attributeInvalid).toEqual(Uint8Array.from({ length: N }, (_, i) => (i % 3 === 0 ? ATTR_INTENSITY_INVALID : 0)));
    expect(b!.cloud.attributeInvalid).toEqual(a!.cloud.attributeInvalid);
    expect(b!.cloud.metadata).toEqual(a!.cloud.metadata);
    expect(written(b!)).toContain('Rail ballast');
    expect(written(b!)).not.toContain('could not be read');
  });

  it('a block that fits takes no extra read, and so does one whose padding alone runs on', async () => {
    const { range, reads } = watched(early);
    expect((await CopcSource.open(range)).recordsNotRead).toEqual([]);
    expect(reads.filter(([at]) => at < blockEnd(early))).toEqual([[0, early.byteLength]]);
    // The records end in the first read; the point data starts much later.
    const gap = late.slice(0);
    new DataView(gap).setUint32(100, 1, true);
    const g = watched(gap);
    const source = await CopcSource.open(g.range);
    expect(source.recordsNotRead).toEqual([]);
    expect(source.extraBytesRecord).toBeNull();
    expect(g.reads.filter(([at]) => at < blockEnd(late))).toEqual([[0, HEAD]]);
  });

  it('do not change the fingerprint, which covers the first 16,384 bytes and the root page', async () => {
    const source = await CopcSource.open(new ArrayBufferRangeSource(late));
    const { rootHierOffset, rootHierSize } = source.metadata.info;
    const stated = await fingerprintParts('copc', late.byteLength, [new Uint8Array(late, 0, HEAD), new Uint8Array(late, rootHierOffset, rootHierSize)]);
    expect(source.sourceDigest).toBe(stated);
    expect(await source.rereadDigest()).toBe(stated);
  });

  it('a cancel during the read ends the open with its reason', async () => {
    const abort = new AbortController();
    const reason = new DOMException('stop', 'AbortError');
    const { range } = watched(late);
    const read = range.readRange;
    range.readRange = async (at, length, signal) => {
      if (!pastHead(at, length)) return read(at, length, signal);
      // The root page is in by the time the cancel comes.
      await new Promise((r) => { setTimeout(r, 0); });
      abort.abort(reason);
      throw new Error('cut off');
    };
    await expect(CopcSource.open(range, abort.signal)).rejects.toBe(reason);
  });
});

describe('a block that is not read', () => {
  const EXTRA = "The source's Extra Bytes record could not be read: its field names are not known, and missing-sample flags, if it has any, are not applied";
  const CLASSES = "The source's class descriptions, if it has any, could not be read and are not written";
  const over = copc([...Array.from({ length: 17 }, () => padding(65_000)), extraBytes, classNames]);
  const short = late.slice(0);
  new DataView(short).setUint32(96, late.byteLength + 1000, true);
  const overrun = late.slice(0);
  new DataView(overrun).setUint32(96, 8_000, true);

  it.each<[string, ArrayBuffer, typeof pastHead | undefined, number]>([
    ['the read fails', late, pastHead, 1],
    ['the block is over 1 MiB', over, undefined, 0],
    ['the header places the point data past the end of the file', short, undefined, 0],
    ['the records run past the start of the point data', overrun, undefined, 0],
  ])('%s: the scan opens and names both records', async (_name, file, fails, extraReads) => {
    const { range, reads } = watched(file, fails);
    const source = await CopcSource.open(range);
    expect(source.rootPage.nodes).toHaveLength(1);
    expect(source.recordsNotRead).toEqual(['crs', 'extra-bytes', 'class-descriptions']);
    expect(reads.filter(([at]) => at === HEAD)).toHaveLength(extraReads);
  });

  it('names only what is missing', async () => {
    // The Extra Bytes record is in the first read, the class descriptions are not.
    const f = copc([extraBytes, padding(16_000), classNames]);
    const source = await CopcSource.open(watched(f, (at, n) => at < blockEnd(f) && at + n > HEAD).range);
    expect(source.extraBytesRecord).toEqual(extraBytes.data);
    expect(source.recordsNotRead).toEqual(['crs', 'class-descriptions']);
  });

  it('the written file says so, and leaves the class line out where no classes are written', async () => {
    const c = await crop(await StreamingPointCloud.open(watched(late, pastHead).range, 'late.copc.laz'));
    expect(c.cloud.attributeInvalid).toBeUndefined();
    expect(written(c)).toContain(EXTRA);
    expect(written(c)).toContain(CLASSES);
    expect(written(c, 'las14', true)).not.toContain(CLASSES);
    expect(written(c, 'xyz')).toContain(EXTRA);
    expect(written(c, 'xyz')).not.toContain(CLASSES);
  });

  describe('in the Export panel', () => {
    beforeAll(() => {
      const g = globalThis as unknown as Record<string, unknown>;
      g.document = { createElement: (tag: string) => new FakeEl(tag), createElementNS: (_ns: string, tag: string) => new FakeEl(tag) };
      g.HTMLInputElement = class {};
      g.HTMLAnchorElement = class {};
    });
    async function lines(range: ArrayBufferRangeSource, format: string): Promise<string[]> {
      const { ExportPanel, streamedExportFacts } = await import('../src/ui/ExportPanel');
      const cloud = await StreamingPointCloud.open(range, 'late.copc.laz');
      const panel = new ExportPanel({
        getCloud: () => null,
        summaryInfo: () => ({ pointCount: 3, hasRgb: false, hasGpsTime: true, crsName: null, hasWkt: false, classProvenance: 'source', ...streamedExportFacts(cloud) }),
        hasFullSource: () => false, isReduced: () => true, getFullCloud: async () => null, exportMeasurements: async () => {}, measurementCount: () => 0,
      } as never) as unknown as { _summary: FakeEl; _format: string; refreshSummary(): void };
      panel._format = format;
      panel.refreshSummary();
      return panel._summary.findByClass('olv-export-summary-line').map((l) => l.textContent);
    }
    it('the same lines show, and none for a file that was read', async () => {
      const unread = watched(late, pastHead).range;
      expect((await lines(unread, 'las14')).slice(-2)).toEqual([`${EXTRA}.`, `${CLASSES}.`]);
      expect((await lines(unread, 'xyz')).join(' ')).not.toContain(CLASSES);
      expect((await lines(new ArrayBufferRangeSource(late), 'las14')).join(' ')).not.toContain('could not be read');
    });
  });
});
