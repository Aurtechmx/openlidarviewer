/**
 * Reading the stored record of a picked point on demand. Each record holds
 * values no other record holds, so a wrong record gives a wrong value. LAS and
 * LAZ files are opened by the application's loaders; the LAZ chunks are decoded
 * with laz-perf through the same chunk decode the worker runs.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createLazPerf } from 'laz-perf';
import { loadLas } from '../src/io/loadLas';
import { lasToLaz } from '../src/convert/lazWrite';
import { decodeLazChunkLocal } from '../src/io/heavy/decodeLazChunked';
import { rememberCloudFile } from '../src/io/sourceFiles';
import { voxelDownsample } from '../src/process/voxelDownsample';
import { sampledRecordIndex, stratifiedSampleIndices } from '../src/io/strideSample';
import { PointCloud } from '../src/model/PointCloud';
import { FIELD_REASONS, readCopcPointFields, readStaticPointFields } from '../src/io/pointFieldRead';
import { staticFieldsRequest, streamingFieldsRequest, streamingPickInfo } from '../src/render/pickPointInfo';
import { pointInfoCopyText } from '../src/render/pointInfo';
import type { PointFieldsAnswer } from '../src/io/lasScalarFields';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { RangeReadError } from '../src/io/range/RangeSource';
import { CopcSource } from '../src/io/copc/CopcSource';
import type { DecodedChunk } from '../src/io/copc/copcChunkDecode';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';
import { SURVEY_FIELDS, SURVEY_WIDTH, descriptors, surveyExtra, surveyLas } from './helpers/scalarFieldsLas';

let lazPerf: Awaited<ReturnType<typeof createLazPerf>>;
beforeAll(async () => { lazPerf = await createLazPerf(); });

const live = (): AbortSignal => new AbortController().signal;
const decodeLaz = vi.fn((job: Parameters<typeof decodeLazChunkLocal>[1]) => Promise.resolve(decodeLazChunkLocal(lazPerf, job)));
const values = (a: PointFieldsAnswer): string[] => ('fields' in a ? a.fields.map((f) => f.value) : [a.reason]);
/** What record `i` of the survey holds. */
const expected = (i: number): string[] => [String(i / 100), String(i / 4)];

async function open(bytes: Uint8Array, format: 'las' | 'laz', stride = 1, hold = true): Promise<PointCloud> {
  const cloud = await loadLas(Uint8Array.from(bytes).buffer, format, `survey.${format}`, stride);
  if (hold) rememberCloudFile(cloud, new File([Uint8Array.from(bytes)], `survey.${format}`));
  return cloud;
}

describe('the record a sampled point came from', () => {
  it('is the one the stratified sample picked', () => {
    for (const [count, step] of [[1003, 7], [100, 1], [55, 60]] as const) {
      expect(stratifiedSampleIndices(count, step).map((_, b) => sampledRecordIndex(b, step, count))).toEqual(stratifiedSampleIndices(count, step));
    }
  });
});

describe('a local LAS', () => {
  it('shows the fields of the picked record', async () => {
    const cloud = await open(surveyLas(700), 'las');
    for (const i of [0, 5, 699]) expect(values(await readStaticPointFields(cloud, i, live()))).toEqual(expected(i));
  });

  it('shows the fields of the record a sampled point came from', async () => {
    const cloud = await open(surveyLas(700), 'las', 9);
    const kept = stratifiedSampleIndices(700, 9);
    expect(cloud.pointCount).toBe(kept.length);
    for (const b of [0, 13, kept.length - 1]) expect(values(await readStaticPointFields(cloud, b, live()))).toEqual(expected(kept[b]!));
  });

  it('reads a truncated file\'s sample from the records it holds', async () => {
    const whole = surveyLas(700);
    const cut = whole.subarray(0, whole.length - 36 * 100 - 5);
    const cloud = await open(cut, 'las', 9);
    const kept = stratifiedSampleIndices(599, 9);
    expect(values(await readStaticPointFields(cloud, kept.length - 1, live()))).toEqual(expected(kept[kept.length - 1]!));
  });

  it('refuses with the reason when the file is not held', async () => {
    const cloud = await open(surveyLas(50), 'las', 1, false);
    expect(await readStaticPointFields(cloud, 3, live())).toEqual({ reason: FIELD_REASONS.notHeld });
  });

  it('refuses an averaged point', async () => {
    const cloud = await open(surveyLas(700), 'las', 1, false);
    const reduced = voxelDownsample(cloud, 2);
    rememberCloudFile(reduced, new File([surveyLas(700).slice()], 'survey.las'));
    expect(await readStaticPointFields(reduced, 0, live())).toEqual({ reason: FIELD_REASONS.reduced });
  });

  it('refuses when the loaded points are not the file\'s records in order', async () => {
    const cloud = await open(surveyLas(700), 'las', 1, false);
    // A file with one more record than the load read.
    rememberCloudFile(cloud, new File([surveyLas(701).slice()], 'survey.las'));
    expect(await readStaticPointFields(cloud, 0, live())).toEqual({ reason: FIELD_REASONS.orderUnknown });
    // A load that left a record out.
    const short = new PointCloud({ positions: cloud.positions.slice(0, 699 * 3), origin: [...cloud.sourceOrigin], sourceFormat: 'las', name: 's', decodedPointCount: 700, metadata: cloud.metadata });
    rememberCloudFile(short, new File([surveyLas(700).slice()], 'survey.las'));
    expect(await readStaticPointFields(short, 0, live())).toEqual({ reason: FIELD_REASONS.orderUnknown });
  });

  it('refuses a record whose coordinates are one step off', async () => {
    const cloud = await open(surveyLas(700), 'las', 1, false);
    rememberCloudFile(cloud, new File([surveyLas(700, { xyz: (i) => [1000 + (i % 100) * 50, 2000 + Math.floor(i / 100) * 50, 301 + (i % 7)] }).slice()], 'survey.las'));
    expect(await readStaticPointFields(cloud, 4, live())).toEqual({ reason: FIELD_REASONS.otherRecord });
  });

  it('reports a file that cannot be read', async () => {
    const cloud = await open(surveyLas(50), 'las', 1, false);
    const bad = { size: 1000, name: 'gone.las', slice: () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }) };
    rememberCloudFile(cloud, bad as unknown as File);
    expect(await readStaticPointFields(cloud, 3, live())).toEqual({ reason: FIELD_REASONS.unreadable });
  });

  it('rejects when the pick was given up', async () => {
    const cloud = await open(surveyLas(50), 'las');
    const c = new AbortController();
    c.abort();
    await expect(readStaticPointFields(cloud, 3, c.signal)).rejects.toThrow();
  });
});

describe('a local LAZ', () => {
  it('shows the fields of the picked record in any chunk, decoding one chunk', async () => {
    const cloud = await open(lasToLaz(surveyLas(700), 200), 'laz');
    for (const i of [0, 199, 200, 699]) {
      decodeLaz.mockClear();
      expect(values(await readStaticPointFields(cloud, i, live(), decodeLaz))).toEqual(expected(i));
      expect(decodeLaz).toHaveBeenCalledTimes(1);
      expect(decodeLaz.mock.calls[0]![0].pointCount).toBeLessThanOrEqual(200);
    }
  });

  it('shows the fields of the record a sampled point came from', async () => {
    const cloud = await open(lasToLaz(surveyLas(700), 200), 'laz', 9);
    const kept = stratifiedSampleIndices(700, 9);
    for (const b of [1, 40, kept.length - 1]) expect(values(await readStaticPointFields(cloud, b, live(), decodeLaz))).toEqual(expected(kept[b]!));
  });

  it('reads a file written elsewhere, with chunks of variable size', async () => {
    // Point i: intensity 100 + i, intensity_valid 0 where i % 5 is 0 (tests/fixtures/FIXTURES.md).
    const cloud = await open(readFileSync(new URL('./fixtures/validity-flags-pdrf7.laz', import.meta.url)), 'laz');
    for (const i of [0, 499, 500, 1020, 1999]) {
      expect(values(await readStaticPointFields(cloud, i, live(), decodeLaz))).toEqual([i % 5 === 0 ? '0' : '1', i === 1020 ? '7' : i % 17 === 7 ? '0' : '1']);
    }
  });

  it('refuses a file without a chunk table', async () => {
    const laz = lasToLaz(surveyLas(300), 200);
    const cloud = await open(laz, 'laz', 1, false);
    const bad = laz.slice();
    const v = new DataView(bad.buffer);
    v.setBigInt64(v.getUint32(96, true), -1n, true);
    rememberCloudFile(cloud, new File([bad.slice()], 'survey.laz'));
    expect(await readStaticPointFields(cloud, 3, live(), decodeLaz)).toEqual({ reason: FIELD_REASONS.noAccess });
  });

  it('gives a reason when the chunk does not decode', async () => {
    const cloud = await open(lasToLaz(surveyLas(300), 200), 'laz');
    expect(await readStaticPointFields(cloud, 3, live(), () => Promise.reject(new Error('x')))).toEqual({ reason: FIELD_REASONS.decode });
  });
});

const CORE = 30;
/** One COPC node of 40 records holding the survey's fields. */
async function copc(record: Uint8Array | null = descriptors(SURVEY_FIELDS)): Promise<{ cloud: StreamingPointCloud; decoded: DecodedChunk; id: string }> {
  const len = CORE + SURVEY_WIDTH;
  const { buffer } = buildSyntheticCopc({
    pointFormat: 6, pointRecordLength: len, scale: [0.01, 0.01, 0.01], offset: [0, 0, 0], center: [500, 500, 50], halfsize: 64,
    nodes: [{ key: [0, 0, 0, 0], pointCount: 40, byteSize: 40 * len }], ...(record ? { extraBytesVlr: record } : {}),
  });
  const node = (await CopcSource.open(new ArrayBufferRangeSource(buffer))).rootPage.nodes[0]!;
  const v = new DataView(buffer);
  for (let i = 0; i < 40; i++) {
    const p = node.byteOffset + i * len;
    [48_000 + i * 11, 48_000 + i * 7, 5_000 + i].forEach((n, k) => v.setInt32(p + k * 4, n, true));
    new Uint8Array(buffer).set(surveyExtra(i), p + CORE);
  }
  const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer), 'survey.copc.laz');
  const rec = cloud.octree.store.get(node.id)!.record;
  const decoded = await rawChunkDecoder.decode(await cloud.readNodeChunk(rec), cloud.decodeMeta(rec));
  return { cloud, decoded, id: node.id };
}

describe('a COPC node', () => {
  it('shows the fields of the picked record', async () => {
    const { cloud, decoded, id } = await copc();
    expect(decoded.extraBytes).toBeUndefined();
    for (const i of [0, 17, 39]) expect(values(await readCopcPointFields(cloud, rawChunkDecoder, id, decoded, i, live()))).toEqual(expected(i));
  });

  it('refuses a node whose stored coordinates differ from the picked point', async () => {
    const { cloud, decoded, id } = await copc();
    const moved = { ...decoded, positions: decoded.positions.map((v, k) => (k === 3 * 5 + 2 ? v + 0.01 : v)) };
    expect(await readCopcPointFields(cloud, rawChunkDecoder, id, moved, 5, live())).toEqual({ reason: FIELD_REASONS.otherRecord });
    expect(await readCopcPointFields(cloud, rawChunkDecoder, '3-0-0-0', decoded, 5, live())).toEqual({ reason: FIELD_REASONS.orderUnknown });
  });

  it('states a remote refusal', async () => {
    const { cloud, decoded, id } = await copc();
    const read = vi.spyOn(cloud, 'readNodeChunk');
    read.mockRejectedValue(new RangeReadError('http-status', 'no', 403));
    expect(await readCopcPointFields(cloud, rawChunkDecoder, id, decoded, 5, live())).toEqual({ reason: 'Not read: the server refused the request (HTTP 403).' });
    read.mockRejectedValue(new RangeReadError('resource-changed', 'no'));
    expect(await readCopcPointFields(cloud, rawChunkDecoder, id, decoded, 5, live())).toEqual({ reason: FIELD_REASONS.remoteChanged });
    read.mockRejectedValue(new RangeReadError('timeout', 'no'));
    expect(await readCopcPointFields(cloud, rawChunkDecoder, id, decoded, 5, live())).toEqual({ reason: FIELD_REASONS.remoteFailed });
  });
});

describe('when a pick asks for the fields', () => {
  it('asks only for a LAS or LAZ whose file declares fields', async () => {
    const held = (): boolean => true;
    const cloud = await open(surveyLas(50), 'las');
    expect(staticFieldsRequest(cloud, 3, held)).toBeDefined();
    const plain = await open(surveyLas(50, { record: null, width: 0, extra: () => new Uint8Array(0) }), 'las');
    expect(staticFieldsRequest(plain, 3, held)).toBeUndefined();
    const undescribed = await open(surveyLas(50, { record: null }), 'las');
    expect(staticFieldsRequest(undescribed, 3, held)).toBeUndefined();
    const other = new PointCloud({ positions: new Float32Array(3), origin: [0, 0, 0], sourceFormat: 'e57', name: 'x', metadata: cloud.metadata });
    expect(staticFieldsRequest(other, 0, held)).toBeUndefined();
  });

  it('asks for a file whose fields all have blank names', async () => {
    const record = descriptors(SURVEY_FIELDS.map((f) => ({ ...f, name: '' })));
    const cloud = await open(surveyLas(50, { record }), 'las');
    const answer = await staticFieldsRequest(cloud, 3, () => true)!.read(live());
    expect('fields' in answer && answer.fields.map((f) => f.label)).toEqual(['Field 1 (no name)', 'Field 2 (no name)']);
  });

  it('ties a streamed pick to its node and to the open scan', async () => {
    const { cloud, decoded, id } = await copc();
    let session: { cloud: typeof cloud; decoder: typeof rawChunkDecoder } | null = { cloud, decoder: rawChunkDecoder };
    const read = vi.spyOn(cloud, 'readNodeChunk');
    const request = streamingFieldsRequest(() => session, [{ decoded, key: id }], { decoded, index: 8 })!;
    expect(read).not.toHaveBeenCalled();
    expect(values(await request.read(live()))).toEqual(expected(8));
    expect(request.held()).toBe(true);
    session = null;
    expect(request.held()).toBe(false);
    const none = await copc(null);
    expect(streamingFieldsRequest(() => ({ cloud: none.cloud, decoder: rawChunkDecoder }), [{ decoded: none.decoded, key: none.id }], { decoded: none.decoded, index: 8 })).toBeUndefined();
  });

  it('says in the card and the copied text that the records of the extra fields were not read', async () => {
    const { cloud, decoded, id } = await copc(null);
    const ask = (): ReturnType<typeof streamingFieldsRequest> =>
      streamingFieldsRequest(() => ({ cloud, decoder: rawChunkDecoder }), [{ decoded, key: id }], { decoded, index: 8 });
    // Another record that was not read says nothing of the extra fields.
    const unread = vi.spyOn(cloud, 'recordsNotRead', 'get').mockReturnValue(['crs']);
    expect(ask()).toBeUndefined();
    unread.mockReturnValue(['crs', 'extra-bytes']);
    const read = vi.spyOn(cloud, 'readNodeChunk');
    const answer = await ask()!.read(live());
    const said = 'Not read: no header record that describes the extra fields of this file could be read, so it is not known whether the file flags the intensity, colour or GPS time of this point as not measured.';
    expect(answer).toEqual({ reason: said });
    expect(read).not.toHaveBeenCalled();
    const info = streamingPickInfo(decoded, 8, [0, 0, 0], false, { geographicHorizontal: false, source: undefined, distance: 1 });
    expect(pointInfoCopyText(info, undefined, undefined, answer).split('\n')).toContain(`Extra Bytes: ${said}`);
  });
});
