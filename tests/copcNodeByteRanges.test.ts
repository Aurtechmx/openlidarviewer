/**
 * A COPC node whose byte range cannot hold its chunk is not readable: one that
 * starts before the point data, lies past the end of the file, or is smaller
 * than any LAZ chunk of the file's point format. A file with no readable node
 * is refused at open. Beside a readable node the file opens, is not complete,
 * and keeps the reason.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CopcSource } from '../src/io/copc/CopcSource';
import { decodeRecords } from '../src/io/copc/copcChunkDecode';
import { decompressChunk } from '../src/io/copc/copcChunkDecompress';
import { getLazPerf } from '../src/io/lazDecode';
import { LoadError } from '../src/io/loadErrors';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import type { RangeSource } from '../src/io/range/RangeSource';
import { minLazChunkBytes } from '../src/io/validateCount';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';

const NAME = 'terrain-access-utm.copc.laz';
/** LAS header: offset to point data, and the point format byte with its compression bit. */
const POINT_DATA_START = 96, FORMAT_BYTE = 104;

/** The LAZ fixture, with the offset and size of its one node set by `edit`. */
function terrain(edit: (v: DataView, entry: number) => void = () => {}): ArrayBuffer {
  const b = new Uint8Array(readFileSync(`tests/fixtures/copc/${NAME}`)).buffer;
  const v = new DataView(b);
  edit(v, Number(v.getBigUint64(469, true)));
  return b;
}

const open = (b: ArrayBuffer, range: RangeSource = new ArrayBufferRangeSource(b)) => StreamingPointCloud.open(range, NAME);

async function refusal(b: ArrayBuffer): Promise<LoadError> {
  try { await open(b); } catch (err) { return err as LoadError; }
  throw new Error('expected the open to be refused');
}

function expectNoReadableData(err: LoadError): void {
  expect(err).toBeInstanceOf(LoadError);
  expect(err.category).toBe('malformed-file');
  expect(err.message).toBe(`${NAME} declares 900 points, but its index leads to no point data that can be read. It may be damaged or incomplete. Try another copy.`);
}

describe('the only node of a LAZ-compressed COPC', () => {
  it('opens and decodes when its range is the one the file states', async () => {
    const cloud = await open(terrain());
    const record = cloud.octree.nodes()[0]!.record;
    expect(cloud.source.canReadNode(record)).toBe(true);
    expect(cloud.octree.isComplete).toBe(true);
    expect(cloud.octree.indexGap()).toBeNull();
    const meta = cloud.decodeMeta(record);
    expect(decodeRecords(decompressChunk(await getLazPerf(), await cloud.readNodeChunk(record), meta), meta).pointCount).toBe(900);
  });

  it('is refused at open when its range starts inside the LAS header', async () => {
    expectNoReadableData(await refusal(terrain((v, entry) => v.setBigUint64(entry + 16, 1n, true))));
  });

  it('is refused at open when its range starts one byte before the point data', async () => {
    expectNoReadableData(await refusal(terrain((v, entry) => v.setBigUint64(entry + 16, BigInt(v.getUint32(POINT_DATA_START, true) - 1), true))));
  });

  it('is refused at open when 900 points are declared for a chunk of one byte', async () => {
    expectNoReadableData(await refusal(terrain((v, entry) => v.setInt32(entry + 24, 1, true))));
  });

  it('is refused one byte under the least chunk of its format, and addressable at it', async () => {
    const least = minLazChunkBytes(6, 30);
    expectNoReadableData(await refusal(terrain((v, entry) => v.setInt32(entry + 24, least - 1, true))));
    // The least size passes the range check; whether the bytes decode is a later, separate question.
    const cloud = await open(terrain((v, entry) => v.setInt32(entry + 24, least, true)));
    expect(cloud.source.canReadNode(cloud.octree.nodes()[0]!.record)).toBe(true);
  });

  it('is refused when its range ends one byte past the end of the file, and the range source is closed', async () => {
    const b = terrain((v, entry) => v.setInt32(entry + 24, v.byteLength - Number(v.getBigUint64(entry + 16, true)) + 1, true));
    let closes = 0;
    const inner = new ArrayBufferRangeSource(b);
    const range: RangeSource = { id: () => inner.id(), kind: () => inner.kind(), size: () => inner.size(), readRange: (o, l, s) => inner.readRange(o, l, s), close: async () => { closes++; } };
    await expect(open(b, range)).rejects.toBeInstanceOf(LoadError);
    expect(closes).toBe(1);
  });

  it('the lower-level reader opens the file and names the fault of the node', async () => {
    const source = await CopcSource.open(new ArrayBufferRangeSource(terrain((v, entry) => v.setBigUint64(entry + 16, 1n, true))));
    const node = source.rootPage.nodes[0]!;
    expect(source.canReadNode(node)).toBe(false);
    expect(source.nodeRangeFault(node)).toMatch(/starts before the point data \(offset 1336\)/);
    await expect(source.readNodeChunk(node)).rejects.toThrow(/starts before the point data/);
  });
});

describe('the least chunk size applies only to a file whose header states LAZ compression', () => {
  it('a small chunk of a file without the compression bit stays readable', async () => {
    const f = buildSyntheticCopc({ nodes: [{ key: [0, 0, 0, 0], pointCount: 900, byteSize: 1 }] });
    expect(new DataView(f.buffer).getUint8(FORMAT_BYTE) & 0x80).toBe(0);
    const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(f.buffer), 'raw.copc.laz');
    expect(cloud.source.canReadNode(cloud.octree.nodes()[0]!.record)).toBe(true);
    expect(cloud.octree.isComplete).toBe(true);
  });

  it('the same chunk is not readable once the header states it', async () => {
    const f = buildSyntheticCopc({ nodes: [{ key: [0, 0, 0, 0], pointCount: 900, byteSize: 1 }] });
    const v = new DataView(f.buffer);
    v.setUint8(FORMAT_BYTE, v.getUint8(FORMAT_BYTE) | 0x80);
    await expect(StreamingPointCloud.open(new ArrayBufferRangeSource(f.buffer), 'raw.copc.laz')).rejects.toThrow(/leads to no point data that can be read/);
  });
});

describe('a readable node beside one whose range cannot be read', () => {
  const twoNodes = () => buildSyntheticCopc({ nodes: [{ key: [0, 0, 0, 0], pointCount: 10, byteSize: 120 }, { key: [1, 1, 1, 1], pointCount: 10, byteSize: 120 }] });

  it('opens, is not complete, and keeps the reason, when the other lies past the end of the file', async () => {
    const f = twoNodes();
    new DataView(f.buffer).setBigUint64(f.rootHierOffset + 32 + 16, BigInt(f.buffer.byteLength + 1), true);
    const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(f.buffer), 'missing-child.copc.laz');
    const nodes = cloud.octree.nodes();
    expect(nodes.map((n) => cloud.source.canReadNode(n.record))).toEqual([true, false]);
    // Every node is listed, so the totals agree; the index is still not complete.
    expect(cloud.octree.pointTotals.status).toBe('EXACT');
    expect(cloud.octree.fullyLoaded).toBe(true);
    expect(cloud.octree.isComplete).toBe(false);
    const gap = cloud.octree.indexGap();
    expect(gap?.cause).toBe('fault');
    expect(gap?.error).toMatch(/node 1-1-1-1 .*points past the end of the file/);
    // The readable node is read as before, and the reason does not go away.
    expect((await cloud.readNodeChunk(nodes[0]!.record)).byteLength).toBe(120);
    await expect(cloud.readNodeChunk(nodes[1]!.record)).rejects.toThrow(/points past the end of the file/);
    expect(cloud.octree.indexGap()?.cause).toBe('fault');
    expect(cloud.octree.isComplete).toBe(false);
  });

  it('is not complete when the other starts before the point data', async () => {
    const f = twoNodes();
    new DataView(f.buffer).setBigUint64(f.rootHierOffset + 32 + 16, 1n, true);
    const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(f.buffer), 'header-child.copc.laz');
    expect(cloud.octree.isComplete).toBe(false);
    expect(cloud.octree.indexGap()?.error).toMatch(/node 1-1-1-1 .*starts before the point data/);
  });

  it('many such nodes in one page are one reason', async () => {
    const keys: [number, number, number, number][] = [[1, 0, 0, 0], [1, 1, 0, 0], [1, 0, 1, 0], [1, 1, 1, 0]];
    const f = buildSyntheticCopc({ nodes: [{ key: [0, 0, 0, 0], pointCount: 10, byteSize: 120 }, ...keys.map((key) => ({ key, pointCount: 10, byteSize: 120 }))] });
    for (let i = 1; i <= keys.length; i++) new DataView(f.buffer).setBigUint64(f.rootHierOffset + 32 * i + 16, 1n, true);
    const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(f.buffer), 'header-children.copc.laz');
    expect(cloud.octree.errors.filter((e) => /starts before the point data/.test(e))).toHaveLength(1);
    expect(cloud.octree.errors.join('\n')).toMatch(/This page lists 3 more nodes that cannot be read\./);
  });

  it('a file whose nodes are all readable stays complete', async () => {
    const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(twoNodes().buffer), 'sound.copc.laz');
    expect(cloud.octree.isComplete).toBe(true);
    expect(cloud.octree.indexGap()).toBeNull();
  });
});
