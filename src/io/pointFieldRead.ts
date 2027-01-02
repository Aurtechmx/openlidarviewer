/**
 * pointFieldRead.ts: the Extra Bytes fields of one picked point, read from the
 * source on demand. The display load does not decode them.
 *
 *   - A local LAS: the one record, by its place in the file.
 *   - A local LAZ: the chunk that holds the record, through the LAZ decode worker.
 *   - A COPC scan: the picked node's chunk, through the stream's own decoder.
 *
 * A point is tied to a record only when the loaded points are the file's
 * records in order (or a stride sample of them, whose picks are reproducible).
 * The stored X, Y, Z then have to decode to exactly the loaded position, with
 * the same arithmetic the load used. Otherwise the answer is a reason, never
 * another record's values.
 *
 * Loaded through `loadPointFieldRead` (lazyChunks.ts) on the first such pick.
 */
import { boundLasRecords, lasRecordsToRead } from './lasRecordsPastCount';
import { minimumRecordLength } from '../lasSemantics';
import { sourcePositions, renderLocalPositions } from '../model/pointFrames';
import type { PointCloud } from '../model/PointCloud';
import type { StreamingPointCloud } from '../render/streaming/StreamingPointCloud';
import type { ChunkDecoder, DecodedChunk } from './copc/copcChunkDecode';
import { CHUNK_DECODE_FORMATS, jobFor, type LazChunkDecoder } from './heavy/decodeLazChunked';
import { readLazChunkTable } from './heavy/lazChunkTable';
import { LazChunkWorkerClient } from './heavy/worker/lazChunkWorkerClient';
import { decodeContext } from './lasDecodeShared';
import { parseLasHeader, type LasHeader } from './lasHeader';
import { decodeScalarFields, scalarFieldLayout, type PointFieldsAnswer, type ScalarFieldLayout } from './lasScalarFields';
import { readLasHead } from './loadLas';
import { LocalFileRangeSource } from './range/LocalFileRangeSource';
import { RangeReadError } from './range/RangeSource';
import { cloudFileOf } from './sourceFiles';
import { sampledRecordIndex } from './strideSample';

/** Why no field values are shown. */
export const FIELD_REASONS = {
  reduced: 'Not read: this point is an average of several records, so it has no single stored record.',
  notHeld: 'Not read: the source file is not held.',
  orderUnknown: 'Not read: the place of this point in the file is not known.',
  otherRecord: 'Not shown: the stored record has other coordinates than this point.',
  unreadable: 'Not read: the source file could not be read.',
  noAccess: 'Not read: one record of this LAZ file cannot be read on its own.',
  decode: 'Not read: this part of the file could not be decoded.',
  remoteChanged: 'Not read: the remote file changed after it was opened.',
  remoteFailed: 'Not read: the remote file could not be read.',
} as const;

const refuse = (reason: string): PointFieldsAnswer => ({ reason });

function answer(layout: ScalarFieldLayout, extra: Uint8Array): PointFieldsAnswer {
  return { fields: decodeScalarFields(layout, extra), skipped: layout.skipped, reservedAt: layout.reservedAt };
}

/** Whether point `i` of `a` and point `j` of `b` are the same three stored floats. */
function samePoint(a: Float32Array, i: number, b: Float32Array, j: number): boolean {
  for (let k = 0; k < 3; k++) if (!(a[i * 3 + k] === b[j * 3 + k])) return false;
  return true;
}

/** The fields of point `index` of a cloud loaded from a local LAS or LAZ. */
export async function readStaticPointFields(cloud: PointCloud, index: number, signal: AbortSignal, decode?: LazChunkDecoder): Promise<PointFieldsAnswer> {
  signal.throwIfAborted();
  if (cloud.pointReduction) return refuse(FIELD_REASONS.reduced);
  const file = cloudFileOf(cloud);
  if (!file) return refuse(FIELD_REASONS.notHeld);
  // A load that left records out shifted every point after them.
  if (cloud.decodedPointCount !== cloud.pointCount) return refuse(FIELD_REASONS.orderUnknown);
  try {
    const header = parseLasHeader(await readLasHead(file, file.name));
    signal.throwIfAborted();
    const length = header.pointDataRecordLength;
    const core = minimumRecordLength(header.pointFormat) ?? length;
    const layout = scalarFieldLayout(header.extraBytesRecord, length - core);
    if ('problem' in layout) return refuse(layout.problem);
    const laz = cloud.sourceFormat === 'laz';
    if (!laz) await boundLasRecords(header, file.size, async (offset, bytes) => file.slice(offset, offset + bytes).arrayBuffer());
    const held = laz ? header.pointCount : lasRecordsToRead(header, file.size);
    const step = Math.max(1, Math.floor(cloud.loadStride ?? 1));
    if (Math.ceil(held / step) !== cloud.pointCount) return refuse(FIELD_REASONS.orderUnknown);
    const record = step > 1 ? sampledRecordIndex(index, step, held) : index;
    return laz
      ? await readLazRecord(cloud, index, file, header, record, layout, signal, decode)
      : await readLasRecord(cloud, index, file, header, record, layout, signal);
  } catch (err) {
    if (signal.aborted) throw err;
    return refuse(FIELD_REASONS.unreadable);
  }
}

async function readLasRecord(cloud: PointCloud, index: number, file: File, header: LasHeader, record: number, layout: ScalarFieldLayout, signal: AbortSignal): Promise<PointFieldsAnswer> {
  const length = header.pointDataRecordLength;
  const from = header.offsetToPointData + record * length;
  const bytes = await file.slice(from, from + length).arrayBuffer();
  signal.throwIfAborted();
  if (bytes.byteLength !== length) return refuse(FIELD_REASONS.unreadable);
  const view = new DataView(bytes);
  // The arithmetic of `decodeRecord`: float64, then one 32-bit store.
  const at = Float32Array.from([0, 1, 2], (k) => view.getInt32(k * 4, true) * header.scale[k] + header.offset[k] - cloud.sourceOrigin[k]);
  if (!samePoint(at, 0, sourcePositions(cloud), index)) return refuse(FIELD_REASONS.otherRecord);
  return answer(layout, new Uint8Array(bytes, minimumRecordLength(header.pointFormat) ?? length));
}

async function readLazRecord(cloud: PointCloud, index: number, file: File, header: LasHeader, record: number, layout: ScalarFieldLayout, signal: AbortSignal, decode?: LazChunkDecoder): Promise<PointFieldsAnswer> {
  if (!CHUNK_DECODE_FORMATS.has(header.pointFormat)) return refuse(FIELD_REASONS.noAccess);
  const source = new LocalFileRangeSource(file);
  const table = await readLazChunkTable(source, signal, header.offsetToPointData, true);
  const range = table.supported ? table.chunks.find((c) => record >= c.firstPointIndex && record < c.firstPointIndex + c.pointCount) : undefined;
  if (!range) return refuse(FIELD_REASONS.noAccess);
  const [x, y, z] = cloud.sourceOrigin;
  const planned = { range, keep: Uint32Array.of(record - range.firstPointIndex), outIndex: 0 };
  const job = await jobFor(source, header, decodeContext(header, [x, y, z]), planned, signal, true);
  const client = decode ? null : new LazChunkWorkerClient({ poolSize: 1 });
  try {
    const one = await (decode ?? client!.decode)(job, signal);
    signal.throwIfAborted();
    if (!samePoint(one.positions, 0, sourcePositions(cloud), index)) return refuse(FIELD_REASONS.otherRecord);
    return one.extraBytes ? answer(layout, one.extraBytes) : refuse(FIELD_REASONS.decode);
  } catch (err) {
    if (signal.aborted) throw err;
    return refuse(FIELD_REASONS.decode);
  } finally {
    client?.dispose();
  }
}

/** The fields of point `index` of the COPC node `id`, picked in its `loaded` display chunk. */
export async function readCopcPointFields(cloud: StreamingPointCloud, decoder: ChunkDecoder, id: string, loaded: DecodedChunk, index: number, signal: AbortSignal): Promise<PointFieldsAnswer> {
  signal.throwIfAborted();
  const node = cloud.octree.store.get(id)?.record;
  if (!node) return refuse(FIELD_REASONS.orderUnknown);
  const header = cloud.metadata.header;
  const width = header.pointRecordLength - (minimumRecordLength(header.pointDataRecordFormat) ?? header.pointRecordLength);
  const layout = scalarFieldLayout(cloud.extraBytesRecord, width);
  if ('problem' in layout) return refuse(layout.problem);
  let chunk: ArrayBuffer;
  try {
    chunk = await cloud.readNodeChunk(node, signal);
  } catch (err) {
    if (signal.aborted) throw err;
    return refuse(sourceReason(err));
  }
  try {
    const stored = await decoder.decode(chunk, { ...cloud.decodeMeta(node), storedValues: true }, signal);
    signal.throwIfAborted();
    if (stored.pointCount !== loaded.pointCount) return refuse(FIELD_REASONS.orderUnknown);
    if (!samePoint(renderLocalPositions(stored), index, renderLocalPositions(loaded), index)) return refuse(FIELD_REASONS.otherRecord);
    return stored.extraBytes ? answer(layout, stored.extraBytes.subarray(index * width, (index + 1) * width)) : refuse(FIELD_REASONS.decode);
  } catch (err) {
    if (signal.aborted) throw err;
    return refuse(FIELD_REASONS.decode);
  }
}

/** Why a node's bytes could not be read. */
function sourceReason(err: unknown): string {
  if (!(err instanceof RangeReadError) || err.code === 'out-of-range') return FIELD_REASONS.unreadable;
  if (err.code === 'http-status' || err.code === 'server-error') {
    return `Not read: the server refused the request${err.status === undefined ? '' : ` (HTTP ${err.status})`}.`;
  }
  return err.code === 'resource-changed' ? FIELD_REASONS.remoteChanged : FIELD_REASONS.remoteFailed;
}
