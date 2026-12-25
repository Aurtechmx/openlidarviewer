/**
 * A COPC whose coordinate system records end past the 16,384 bytes the open
 * reads first. The CRS is the one the same records give at the front of the
 * file, and it reaches the app the same way. When the records are not read,
 * the Coordinate system section and the exports say so.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createCrsCoordinator } from '../src/app/crsCoordinator';
import { publishStreamingCrs } from '../src/app/openStreaming';
import { readStreamCrop } from '../src/app/streamCropExport';
import { convertCloud } from '../src/convert/convertCloud';
import { CrsService } from '../src/geo/CrsService';
import { CopcSource } from '../src/io/copc/CopcSource';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { crsLocalNoteText } from '../src/ui/ExportPanel';
import { renderCrs } from '../src/ui/inspector/renderCrs';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import { withVlrs, type AddedVlr } from './helpers/copcVlrs';
import { memoryPort } from './helpers/crsTestKit';
import { installInspectorFakeDom } from './helpers/inspectorLazyHarness';
import { FakeEl } from './support/measurePanelDom';

const HEAD = 16_384;
const NOT_READ = "The source file's header counts more records than could be read, so a coordinate system record may be missing unless that count is too high";

const text = (s: string): Uint8Array => new TextEncoder().encode(`${s}\0`);
const shorts = (...v: number[]): Uint8Array => new Uint8Array(Uint16Array.from(v).buffer);
const crsVlr = (id: number, data: Uint8Array): AddedVlr => ({ id, data, user: 'LASF_Projection' });
const padding = (bytes: number): AddedVlr => ({ id: 99, data: new Uint8Array(bytes) });

const UTM = 'PROJCS["NAD83(2011) / UTM zone 15N",GEOGCS["NAD83(2011)",DATUM["NAD83_National_Spatial_Reference_System_2011",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],UNIT["metre",1],AUTHORITY["EPSG","6344"]]';
const COMPOUND = `COMPD_CS["NAD83(2011) / UTM zone 15N + NAVD88 height (ftUS)",${UTM},VERT_CS["NAVD88 height (ftUS)",VERT_DATUM["North American Vertical Datum 1988",2005],UNIT["US survey foot",0.304800609601219],AUTHORITY["EPSG","6360"]]]`;
const wkt = crsVlr(2112, text(COMPOUND));
/** US survey foot state plane, its citation in the ASCII record and its unit size in the double record. */
const CITATION = 'NAD83(2011) / Oregon GIC Lambert (ft)|';
const keys = crsVlr(34735, shorts(1, 1, 0, 6, 1024, 0, 1, 1, 1026, 34737, CITATION.length, 0, 3072, 0, 1, 6557, 3076, 0, 1, 9002, 3077, 34736, 1, 0, 4099, 0, 1, 9002));
const doubles = crsVlr(34736, new Uint8Array(Float64Array.of(0.3048).buffer));
const ascii = crsVlr(34737, text(CITATION));

/** The synthetic COPC with `vlrs` after its info record, and `evlrs` after the hierarchy. */
const copc = (vlrs: readonly AddedVlr[], evlrs: readonly AddedVlr[] = []): ArrayBuffer =>
  withVlrs(buildSyntheticCopc({ nodes: [{ key: [0, 0, 0, 0], pointCount: 4, byteSize: 120 }] }).buffer, vlrs, evlrs);

const pointsAt = (b: ArrayBuffer): number => new DataView(b).getUint32(96, true);

/** A source whose read of the rest of the VLR block fails when `down`; `reads` lists every read. */
function source(buffer: ArrayBuffer, down = false) {
  const range = new ArrayBufferRangeSource(buffer);
  const read = range.readRange.bind(range);
  const reads: Array<[number, number]> = [];
  range.readRange = (offset, length, signal) => {
    reads.push([offset, length]);
    return down && offset === HEAD ? Promise.reject(new Error('read failed')) : read(offset, length, signal);
  };
  return { range, reads };
}
const open = (b: ArrayBuffer, down = false): Promise<StreamingPointCloud> => StreamingPointCloud.open(source(b, down).range, 'long.copc.laz');

/** The scan's CRS as the app holds it after an open. */
function published(cloud: StreamingPointCloud): CrsService {
  const service = new CrsService(memoryPort());
  const crsCoordinator = createCrsCoordinator({
    crsService: service, getViewer: () => ({ setInspectCoordinateContext: () => {} }) as never, isViewerReady: () => true, getActiveId: () => null, debug: false,
  });
  publishStreamingCrs(cloud, { crsCoordinator, debug: false });
  return service;
}

const gap = padding(16_000);

describe('coordinate system records past the first read', () => {
  it.each<[string, AddedVlr[], AddedVlr[]]>([
    ['WKT', [wkt], [gap, wkt]],
    ['GeoKeys with their double and ASCII records', [keys, doubles, ascii], [gap, keys, doubles, ascii]],
    ['GeoKeys in the first read, their double and ASCII records past it', [keys, doubles, ascii], [keys, gap, doubles, ascii]],
    ['GeoKeys in the first read, WKT past it', [keys, wkt], [keys, gap, wkt]],
  ])('%s: the CRS is the one the records give at the front of the file', async (_name, front, back) => {
    const [a, b] = await Promise.all([copc(front), copc(back)].map((f) => CopcSource.open(new ArrayBufferRangeSource(f))));
    expect(pointsAt(copc(back))).toBeGreaterThan(HEAD);
    expect(a!.metadata.header.crs).not.toBeNull();
    expect(b!.metadata.header.crs).toEqual(a!.metadata.header.crs);
    expect(b!.metadata.header.crs?.record).toBeUndefined();
    expect(b!.recordsNotRead).toEqual([]);
  });

  it('the ASCII and double records are used, not the directory alone', async () => {
    const whole = await CopcSource.open(new ArrayBufferRangeSource(copc([keys, gap, doubles, ascii])));
    const alone = await CopcSource.open(new ArrayBufferRangeSource(copc([keys])));
    expect(whole.metadata.header.crs).not.toEqual(alone.metadata.header.crs);
  });

  it('reach the app with the units and the vertical reference', async () => {
    const crs = published(await open(copc([gap, wkt]))).current();
    expect(crs).toMatchObject({ kind: 'projected', epsg: 6344, source: 'copc-meta', linearUnit: 'metre', verticalEpsg: 6360, verticalLinearUnit: 'us-survey-foot' });
    expect(crs).toEqual(published(await open(copc([wkt]))).current());
  });

  it('take one read of the rest of the block, and a WKT found there ends the search', async () => {
    const other = crsVlr(2112, text(UTM.replace('6344', '6343')));
    const file = copc([gap, wkt], [other]);
    const { range, reads } = source(file);
    expect((await CopcSource.open(range)).metadata.header.crs?.epsg).toBe(6344);
    expect(reads.filter(([at]) => at < pointsAt(file))).toEqual([[0, HEAD], [HEAD, pointsAt(file) - HEAD]]);
    // The record after the points is not read.
    const text2112 = file.byteLength - other.data.length;
    expect(reads.some(([at, n]) => at <= text2112 && at + n > text2112)).toBe(false);
  });

  it('without a WKT there, a WKT after the points still outranks the GeoKeys', async () => {
    const found = (await CopcSource.open(new ArrayBufferRangeSource(copc([gap, keys, doubles, ascii], [wkt])))).metadata.header.crs;
    expect(found).toMatchObject({ epsg: 6344, record: 'evlr' });
  });

  it('a file with no such records has no CRS and says nothing', async () => {
    const cloud = await open(copc([gap, padding(2_000)]));
    expect(cloud.crs()).toBeNull();
    expect(cloud.recordsNotRead).toEqual([]);
    expect(published(cloud).recordsNotRead()).toBe(false);
  });
});

describe('coordinate system records that are not read', () => {
  beforeAll(() => installInspectorFakeDom());
  const section = (service: CrsService): string => {
    const body = new FakeEl('div');
    renderCrs(body as unknown as HTMLElement, service.current()!, () => {}, null, service.recordsNotRead());
    return body.children.filter((c) => c.className.split(' ').includes('olv-crs-unread')).map((c) => c.textContent).join('|');
  };

  it.each<[string, ArrayBuffer, boolean]>([
    ['the read fails', copc([gap, wkt]), true],
    ['the block is over 1 MiB', copc([...Array.from({ length: 17 }, () => padding(65_000)), wkt]), false],
  ])('%s: the scan opens and the Coordinate system section says so', async (_name, file, down) => {
    const cloud = await open(file, down);
    expect(cloud.crs()).toBeNull();
    const service = published(cloud);
    expect(service.current()?.kind).toBe('unknown');
    expect(section(service)).toBe(`${NOT_READ}.`);
  });

  it('a CRS found in the part that was read keeps the note', async () => {
    const service = published(await open(copc([keys, gap, wkt]), true));
    expect(service.current()?.kind).toBe('projected');
    expect(section(service)).toBe(`${NOT_READ}.`);
  });

  it('a header that counts a record the file does not hold keeps its CRS, with the same note', async () => {
    const file = copc([wkt]);
    const view = new DataView(file);
    view.setUint32(100, view.getUint32(100, true) + 1, true);
    const service = published(await open(file));
    expect(service.current()?.epsg).toBe(6344);
    expect(section(service)).toBe(`${NOT_READ}.`);
    expect(section(published(await open(copc([wkt]))))).toBe('');
  });

  it('the note goes with the scan', async () => {
    const service = published(await open(copc([gap, wkt]), true));
    expect(service.recordsNotRead()).toBe(true);
    service.resolveForScan({ name: 'next.las', detected: undefined, source: 'las-vlr' });
    expect(section(service)).toBe('');
    expect(section(published(await open(copc([gap, wkt]))))).toBe('');
    service.resolveForScan({ name: 'next.copc.laz', detected: undefined, source: 'copc-meta', recordsNotRead: true });
    service.clear();
    expect(service.recordsNotRead()).toBe(false);
  });

  it('a written crop says so, and one from a block that was read does not', async () => {
    const written = async (down: boolean): Promise<string> => {
      const cloud = await open(copc([gap, wkt]), down);
      const viewer = { streamingCloud: cloud as object | null, streamingDecoder: rawChunkDecoder, clouds: () => [] as string[] };
      const crop = await readStreamCrop(viewer, { box: { min: [-1e4, -1e4, -1e4], max: [1e4, 1e4, 1e4] }, mode: 'keep-inside', enabled: true }, new AbortController().signal, () => {});
      if ('refusal' in crop) throw new Error(crop.refusal);
      return new TextDecoder('latin1').decode(convertCloud(crop.cloud, { format: 'las', allowSpectralLoss: true, allowLegacyClassReinterpretation: true }).file!.bytes);
    };
    expect(await written(true)).toContain(NOT_READ);
    expect(await written(false)).not.toContain(NOT_READ);
  });

  it('the conversion report says the records were not read, and only then', async () => {
    const note = async (file: ArrayBuffer, down: boolean): Promise<string> => {
      const cloud = await open(file, down);
      const viewer = { streamingCloud: cloud as object | null, streamingDecoder: rawChunkDecoder, clouds: () => [] as string[] };
      const crop = await readStreamCrop(viewer, { box: { min: [-1e4, -1e4, -1e4], max: [1e4, 1e4, 1e4] }, mode: 'keep-inside', enabled: true }, new AbortController().signal, () => {});
      if ('refusal' in crop) throw new Error(crop.refusal);
      return convertCloud(crop.cloud, { format: 'xyz', allowSpectralLoss: true }).report.crsNote;
    };
    expect(await note(copc([gap, wkt]), true)).toBe('no CRS found, and the header counts more records than could be read (coordinates unchanged)');
    expect(await note(copc([wkt, gap, padding(10)]), true)).toMatch(/^kept .*6344/);
    expect(await note(copc([gap, padding(2_000)]), false)).toBe('no CRS recorded (coordinates unchanged)');
  });

  it('the Export panel does not say the file records no CRS', () => {
    expect(crsLocalNoteText(false, null, true)).toMatch(/^No CRS was found in the header records that could be read\./);
    expect(crsLocalNoteText(false)).toMatch(/^No CRS recorded in the file\./);
  });
});
