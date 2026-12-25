/**
 * editableCopyMemory.ts: the peak memory of making an editable copy of a clip
 * and opening it, for one size of generated COPC scan.
 *
 * Runs the app's own steps in one process: `buildEditableCopy` (read every
 * point of the clip, write LAS 1.4, wrap it in a File), then `loadLas` on the
 * bytes of that File, with the first cloud and the file bytes free to be
 * collected when the app lets go of them. The figure is the growth of the
 * process's high-water resident size, so memory waiting for collection counts.
 *
 * The scan is generated node by node inside the decoder, so the source file
 * takes no memory of its own. A browser adds what this leaves out: the graphics
 * buffers of the copy and the parts of the streamed scan still on screen.
 */
import { StreamingPointCloud } from '../../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../../src/io/range/ArrayBufferRangeSource';
import { CopcSource } from '../../src/io/copc/CopcSource';
import { decodeRecords, type ChunkDecoder } from '../../src/io/copc/copcChunkDecode';
import { decodeRecordsInArea } from '../../src/io/copc/copcAreaFilter';
import { buildEditableCopy } from '../../src/app/editableClipCopy';
import { crsFromEpsg } from '../../src/io/crs';
import { loadLas } from '../../src/io/loadLas';
import { buildSyntheticCopc, type SynthNode } from '../../tests/fixtures/copc/synthCopc';
export { captureEnvironment } from '../framework/env';

const NODE_POINTS = 50_000;
const DEPTH = 5;
const SIDE = 2 ** DEPTH;
const HALF = 512;
const CENTER: [number, number, number] = [500_512, 4_649_512, 512];
const CELL = (2 * HALF) / SIDE;

/** Record layouts measured: the plain one, colour with near infrared, and colour with 62 extra bytes. */
export const COPY_MEMORY_LAYOUTS = [
  { format: 6, recordLength: 30 },
  { format: 8, recordLength: 38 },
  { format: 8, recordLength: 100 },
] as const;
export const COPY_MEMORY_SIZES = [250_000, 1_000_000, 2_000_000, 4_000_000] as const;

export interface EditableCopyMemoryRecord {
  readonly points: number;
  readonly recordLength: number;
  readonly fileBytes: number;
  /** High-water resident size before the copy, after the scan was opened. */
  readonly baselineBytes: number;
  /** Growth of the high-water resident size while the copy was read and written. */
  readonly madeBytes: number;
  /** The same growth once the copy was also loaded. */
  readonly peakBytes: number;
}

/** `maxRSS` is in KiB on every platform Node reports it on. */
const highWater = (): number => process.resourceUsage().maxRSS * 1024;

function extraBytesDescriptors(width: number): Uint8Array {
  // One undocumented field of `width` bytes: data type 0, its size in the options byte.
  const d = new Uint8Array(192);
  d[3] = width;
  'padding'.split('').forEach((c, k) => { d[4 + k] = c.charCodeAt(0); });
  return d;
}

async function generatedScan(points: number, format: number, recordLength: number): Promise<{ stream: StreamingPointCloud; decoder: ChunkDecoder }> {
  const nodes: SynthNode[] = [];
  for (let left = points, i = 0; left > 0; left -= NODE_POINTS, i++) {
    nodes.push({ key: [DEPTH, i % SIDE, Math.floor(i / SIDE) % SIDE, Math.floor(i / (SIDE * SIDE))], pointCount: Math.min(left, NODE_POINTS) });
  }
  const min = format === 8 ? 38 : 30;
  const { buffer } = buildSyntheticCopc({
    pointFormat: format, pointRecordLength: recordLength, scale: [0.001, 0.001, 0.001], offset: [500_000, 4_649_000, 0], center: CENTER, halfsize: HALF, nodes,
    ...(recordLength > min ? { extraBytesVlr: extraBytesDescriptors(recordLength - min) } : {}),
  });
  // Each placeholder chunk starts with its node's position in the list.
  const view = new DataView(buffer);
  const listed = (await CopcSource.open(new ArrayBufferRangeSource(buffer))).rootPage.nodes;
  listed.forEach((n) => nodes.forEach((s, i) => { if (s.key.join('-') === n.id) view.setUint32(n.byteOffset, i, true); }));
  const decoder: ChunkDecoder = {
    decode(chunk, meta) {
      const key = nodes[new DataView(chunk).getUint32(0, true)]!.key;
      const raw = new Uint8Array(meta.pointCount * recordLength);
      const v = new DataView(raw.buffer);
      for (let i = 0; i < meta.pointCount; i++) {
        const p = i * recordLength;
        for (let a = 0; a < 3; a++) v.setInt32(p + a * 4, Math.round((key[a + 1]! * CELL + ((i * (37 + a * 24)) % 999) / 1000 * CELL) * 1000), true);
        v.setUint16(p + 12, i % 65536, true);
        v.setUint8(p + 14, 0x11);
        v.setUint8(p + 16, 2);
        v.setFloat64(p + 22, 1e5 + i, true);
        if (format === 8) for (let c = 0; c < 4; c++) v.setUint16(p + 30 + c * 2, (i * (101 + c)) % 65536, true);
      }
      return Promise.resolve(meta.area ? decodeRecordsInArea(raw, meta, meta.area) : decodeRecords(raw, meta));
    },
  };
  return { stream: await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer), 'generated.copc.laz'), decoder };
}

export async function measureEditableCopyMemory(points: number, format: number, recordLength: number): Promise<EditableCopyMemoryRecord> {
  const { stream, decoder } = await generatedScan(points, format, recordLength);
  const baselineBytes = highWater();
  const wide = 1e6;
  const copy = await buildEditableCopy(
    { streamingCloud: stream, streamingDecoder: decoder, clouds: () => [] },
    { box: { min: [-wide, -wide, -wide], max: [wide, wide, wide] }, mode: 'keep-inside', enabled: true },
    crsFromEpsg(32610), points, new AbortController().signal, () => {},
  );
  if ('refusal' in copy) throw new Error(copy.refusal);
  if (copy.points !== points) throw new Error(`The copy holds ${copy.points} of ${points} points`);
  const madeBytes = highWater() - baselineBytes;
  const loaded = await loadLas(await copy.file.arrayBuffer(), 'las', copy.file.name, 1);
  if (loaded.pointCount !== points) throw new Error(`The copy loaded ${loaded.pointCount} of ${points} points`);
  return { points, recordLength, fileBytes: copy.file.size, baselineBytes, madeBytes, peakBytes: highWater() - baselineBytes };
}
