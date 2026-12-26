/**
 * lasClassLookupLength.test.ts: a LASF_Spec record 0 that is not 256
 * entries of 16 bytes, or the 255 of LAS 1.2, gives no class names. The scan opens, the written
 * file says the record could not be read, and none of its bytes are written.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { buildLas, readLas, type RawPoint, type RawRecord } from './helpers/rawLas';
import { FakeEl } from './helpers/exportPanelPillDomFake';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';
import { readStreamCrop } from '../src/app/streamCropExport';
import { convertCloud } from '../src/convert/convertCloud';
import { lasToLaz } from '../src/convert/lazWrite';
import { CopcSource } from '../src/io/copc/CopcSource';
import { encodeClassLookup, parseClassLookup } from '../src/io/lasClassLookup';
import { readLasFileCrop } from '../src/io/lasFileCrop';
import { loadLas, loadLasFromFile } from '../src/io/loadLas';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import type { PointCloud } from '../src/model/PointCloud';
import { clipCloud } from '../src/render/clip/clipCloud';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';

const SAID = 'The source has a class description record that could not be read (it is not the standard 4,096 bytes, or the 4,080 of LAS 1.2), so its class names are not written';

/**
 * 492 bytes of "number, tab, name" lines. The tab before "Building" sits at a
 * multiple of 16, so an entry read there is class 9 (the tab) named "Building".
 */
const TEXT = ((): Uint8Array => {
  let text = '1\tDefault\n2\tGround\n';
  while (text.length % 16 !== 15) text += '\n';
  text += '6\tBuilding\n';
  return new TextEncoder().encode(text.padEnd(492, '\n'));
})();
const NAMES = [{ code: 64, description: 'Rail ballast' }];
const FIELD = [{ code: 9, description: 'Reservoir' }];
const record = (data: Uint8Array): RawRecord => ({ userId: 'LASF_Spec', recordId: 0, description: 'Classification', data });
const POINTS: RawPoint[] = Array.from({ length: 12 }, (_, i) => ({ cls: [2, 6, 9][i % 3] }));
const las = (vlrs: readonly RawRecord[], version: '1.2' | '1.4' = '1.4'): Uint8Array =>
  buildLas({ version, pdrf: version === '1.4' ? 6 : 0, points: POINTS, vlrs });
const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;
const load = (vlrs: readonly RawRecord[], version?: '1.2' | '1.4'): Promise<PointCloud> => loadLas(buf(las(vlrs, version)), 'las', 'survey.las');

/** The export's lookup record, if it has one, and whether its text states the record was not read. */
function exported(cloud: PointCloud, format: 'las' | 'las14' | 'xyz' = 'las14', omitClassification = false) {
  const { file, report } = convertCloud(cloud, { format, omitClassification, crsMode: 'keep', allowLegacyClassReinterpretation: true, allowSpectralLoss: true });
  expect(file, JSON.stringify(report.log)).not.toBeNull();
  const text = new TextDecoder('latin1').decode(file!.bytes);
  const vlr = format === 'xyz' ? undefined : readLas(file!.bytes).vlrs.find((v) => v.userId === 'LASF_Spec' && v.recordId === 0);
  return { vlr, says: text.includes(SAID), holdsText: text.includes('Default') || text.includes('Building') };
}

describe('the length of a class description record', () => {
  it('only 4,096 bytes, or the 4,080 of LAS 1.2, are read as entries', () => {
    expect(TEXT).toHaveLength(492);
    expect(TEXT[TEXT.indexOf(66) - 1]).toBe(9);
    expect((TEXT.indexOf(66) - 1) % 16).toBe(0);
    const sound = encodeClassLookup(NAMES);
    expect(parseClassLookup(sound)).toEqual(NAMES);
    expect(parseClassLookup(sound.subarray(0, 4080))).toEqual(NAMES);
    for (const bad of [TEXT, sound.subarray(0, 1024), sound.subarray(0, 4095), sound.subarray(0, 4064), sound.subarray(0, 4081), new Uint8Array([...sound, ...new Uint8Array(16)]), new Uint8Array(0)]) {
      expect(parseClassLookup(bad)).toBeNull();
    }
  });
});

describe('a LAS or LAZ whose record is text', () => {
  it.each(['1.2', '1.4'] as const)('LAS %s: no names are read or written, and the file says so', async (version) => {
    const cloud = await load([record(TEXT)], version);
    expect(cloud.metadata?.classLookup).toBeUndefined();
    expect(cloud.metadata?.spectral?.recordsNotRead).toEqual(['class-record']);
    for (const format of ['las14', 'las'] as const) expect(exported(cloud, format)).toEqual({ vlr: undefined, says: true, holdsText: false });
  });

  it('LAZ: the same', async () => {
    const cloud = await loadLas(buf(lasToLaz(las([record(TEXT)]))), 'laz', 'survey.laz');
    expect(cloud.metadata?.classLookup).toBeUndefined();
    expect(exported(cloud)).toEqual({ vlr: undefined, says: true, holdsText: false });
  });

  it('a clip, a crop read from the file and a ranged load keep the note', async () => {
    const cloud = await load([record(TEXT)]);
    const [x] = cloud.positions;
    const clip = clipCloud(cloud, { box: { min: [x - 0.1, -1e9, -1e9], max: [x + 3.1, 1e9, 1e9] }, mode: 'keep-inside', enabled: true });
    const file = new File([buf(las([record(TEXT)]))], 'survey.las');
    const crop = await readLasFileCrop({ file, name: 'survey.las', origin: [0, 0, 0], keep: () => true, maxKept: 100 });
    const ranged = await loadLasFromFile(file, 'survey.las');
    expect(clip.pointCount).toBe(4);
    for (const c of [clip, crop.cloud, ranged]) expect(exported(c)).toEqual({ vlr: undefined, says: true, holdsText: false });
  });

  it('an output without class codes does not mention class names', async () => {
    const cloud = await load([record(TEXT)]);
    expect(exported(cloud, 'xyz').says).toBe(false);
    expect(exported(cloud, 'las14', true).says).toBe(false);
  });

  it('a standard record beside it is read', async () => {
    const cloud = await load([record(TEXT), record(encodeClassLookup(NAMES))]);
    expect(cloud.metadata?.classLookup).toEqual(NAMES);
    expect(exported(cloud)).toMatchObject({ says: false, holdsText: false });
  });

  it.each(['1.2', '1.4'] as const)('LAS %s: the 255 entries of a LAS 1.2 record are read, and written as 256', async (version) => {
    const cloud = await load([record(encodeClassLookup(FIELD).subarray(0, 4080))], version);
    expect(cloud.metadata?.classLookup).toEqual(FIELD);
    for (const format of ['las14', 'las'] as const) {
      const out = exported(cloud, format);
      expect(out.vlr?.data).toEqual(encodeClassLookup(FIELD));
      expect(out.says).toBe(false);
    }
  });

  it('a standard record, a blank one and none at all are not reported', async () => {
    const named = exported(await load([record(encodeClassLookup(NAMES))]));
    expect(named.vlr?.data).toEqual(encodeClassLookup(NAMES));
    expect(named.says).toBe(false);
    for (const vlrs of [[record(new Uint8Array(4096))], []]) {
      expect(exported(await load(vlrs))).toEqual({ vlr: undefined, says: false, holdsText: false });
    }
  });
});

describe('a COPC whose record is text', () => {
  const copc = (data: Uint8Array): ArrayBuffer => buildSyntheticCopc({
    nodes: [{ key: [0, 0, 0, 0], pointCount: 4, byteSize: 120 }], extraBytesVlr: data, extraVlrRecordId: 0, extraVlrDescription: 'Classification',
  }).buffer;

  it('no names are read, and a crop written from the file says so', async () => {
    const source = await CopcSource.open(new ArrayBufferRangeSource(copc(TEXT)));
    expect(source.classLookup).toBeNull();
    expect(source.recordsNotRead).toEqual(['class-record']);
    const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(copc(TEXT)), 'a.copc.laz');
    const viewer = { streamingCloud: cloud as object | null, streamingDecoder: rawChunkDecoder, clouds: () => [] as string[] };
    const crop = await readStreamCrop(viewer, { box: { min: [-1e4, -1e4, -1e4], max: [1e4, 1e4, 1e4] }, mode: 'keep-inside', enabled: true }, new AbortController().signal, () => {});
    if ('refusal' in crop) throw new Error(crop.refusal);
    expect(exported(crop.cloud)).toEqual({ vlr: undefined, says: true, holdsText: false });
  });

  it.each([4096, 4080])('a record of %i bytes is read and not reported', async (length) => {
    const source = await CopcSource.open(new ArrayBufferRangeSource(copc(encodeClassLookup(NAMES).subarray(0, length))));
    expect(source.classLookup).toEqual(NAMES);
    expect(source.recordsNotRead).toEqual([]);
  });
});

describe('the Export panel', () => {
  beforeAll(() => {
    const g = globalThis as unknown as Record<string, unknown>;
    g.document = { createElement: (tag: string) => new FakeEl(tag), createElementNS: (_ns: string, tag: string) => new FakeEl(tag) };
    g.HTMLInputElement = class {};
    g.HTMLAnchorElement = class {};
  });

  it('shows the same sentence for a loaded LAS, and not for a standard record', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const lines = async (data: Uint8Array): Promise<string[]> => {
      const cloud = await load([record(data)]);
      const panel = new ExportPanel({
        getCloud: () => cloud, hasFullSource: () => false, isReduced: () => false, getFullCloud: async () => null, exportMeasurements: async () => {}, measurementCount: () => 0,
      } as never) as unknown as { _summary: FakeEl; _format: string; refreshSummary(): void };
      panel._format = 'las14';
      panel.refreshSummary();
      return panel._summary.findByClass('olv-export-summary-line').map((l) => l.textContent);
    };
    expect(await lines(TEXT)).toContain(`${SAID}.`);
    expect(await lines(encodeClassLookup(NAMES))).not.toContain(`${SAID}.`);
  });

  it('says no CRS is recorded only when the header records were all read', async () => {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const note = (recordsNotRead: readonly string[]): string => {
      const panel = new ExportPanel({
        getCloud: () => null, hasFullSource: () => false, isReduced: () => true, getFullCloud: async () => null, exportMeasurements: async () => {}, measurementCount: () => 0,
        summaryInfo: () => ({ pointCount: 1, hasRgb: false, hasGpsTime: false, crsName: null, hasWkt: false, classProvenance: 'source', spectral: { recordsNotRead } }),
      } as never);
      panel.setCrsKnown(false);
      return (panel as unknown as { _crsLocalNote: FakeEl })._crsLocalNote.textContent;
    };
    expect(note(['crs'])).toContain('No CRS was found in the header records that could be read.');
    expect(note(['class-record'])).toContain('No CRS recorded in the file.');
  });
});
