/**
 * A corridor read from the file keeps each return's missing-value flags. The
 * profile returns CSV leaves blank exactly the samples the file's validity
 * fields mark as not measured, and writes a stored zero whose flag is set.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createChunkCompressor } from 'las-laz-js/src/laz/compressChunk.js';
import { lazVlrFor } from 'las-laz-js/src/laz/LazVlr.js';
import { installFakeDom } from './support/measurePanelDom';
import { fileReadRig, HALF_WIDTH } from './helpers/fileReadRig';
import { applyFileRead, readProfileFromFile } from '../src/app/profileFileRead';
import { beginReturnsSection, exportProfileReturns, finishReturnsSection } from '../src/app/profileReturnsExport';
import { sectionOnDatum } from '../src/app/profileWorkbenchSection';
import { decodeRecordsInArea } from '../src/io/copc/copcAreaFilter';
import { decodeRecords, type ChunkDecoder } from '../src/io/copc/copcChunkDecode';
import { decompressChunk } from '../src/io/copc/copcChunkDecompress';
import { getLazPerf } from '../src/io/lazDecode';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID } from '../src/model/PointCloud';
import { profileSectionHas } from '../src/render/measure/profileSectionBuilder';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { buildSyntheticCopc, type SynthKey } from './fixtures/copc/synthCopc';
import { rawChunkDecoder } from './fixtures/copc/stockpileCopc';

beforeAll(() => {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});

const FLAG_FIELDS = ['intensity_valid', 'rgb_valid', 'gps_time_valid'];
const CORE = 36;

/** One return on the line: its stored samples and the byte of each Extra Bytes field. */
interface Ret {
  readonly intensity: number;
  readonly time: number;
  readonly rgb: number;
  readonly extra: readonly number[];
  /** Metres to the side of the line; past the corridor when large. */
  readonly aside?: number;
}

async function unzipCsv(blob: Blob): Promise<string[]> {
  const b = await blob.arrayBuffer(), v = new DataView(b);
  for (let at = 0; v.getUint32(at, true) === 0x04034b50;) {
    const size = v.getUint32(at + 18, true), name = v.getUint16(at + 26, true), start = at + 30 + name + v.getUint16(at + 28, true);
    if (new TextDecoder().decode(b.slice(at + 30, at + 30 + name)).endsWith('.csv')) {
      return new TextDecoder().decode(b.slice(start, start + size)).split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
    }
    at = start + size;
  }
  throw new Error('no CSV member');
}

/**
 * Write `rets` along the rig's profile line as a point format 7 COPC with the
 * Extra Bytes `fields`, read the corridor from it and export the returns.
 * Return `j` has point source id `j + 1`. With `split`, the returns lie in the
 * root and in the depth-1 node of their own octant, alternating.
 */
async function exportOf(rets: readonly Ret[], opts: { fields?: readonly string[]; compressed?: boolean; split?: boolean } = {}) {
  const fields = opts.fields ?? FLAG_FIELDS;
  const r = await fileReadRig();
  const center: [number, number, number] = [r.origin[0], r.origin[1], r.origin[2]];
  const len = CORE + fields.length;
  const vlr = new Uint8Array(fields.length * 192);
  fields.forEach((name, j) => {
    vlr[192 * j + 2] = 1;
    vlr.set(new TextEncoder().encode(name), 192 * j + 4);
  });
  const n = rets.length;
  const local = rets.map((ret, j): [number, number, number] => {
    const t = j / n;
    return [r.a[0] + t * (r.b[0] - r.a[0]), r.a[1] + t * (r.b[1] - r.a[1]) + (ret.aside ?? 0), r.a[2]];
  });
  const keyOf = (j: number): SynthKey =>
    opts.split && j % 2 === 1 ? [1, local[j]![0] >= 0 ? 1 : 0, local[j]![1] >= 0 ? 1 : 0, local[j]![2] >= 0 ? 1 : 0] : [0, 0, 0, 0];
  const groups = new Map<string, { key: SynthKey; rows: number[] }>();
  rets.forEach((_, j) => {
    const key = keyOf(j);
    const g = groups.get(key.join('-')) ?? { key, rows: [] };
    g.rows.push(j);
    groups.set(key.join('-'), g);
  });
  // A node holds its returns last to first, so its rows are not in line order.
  const nodes = [...groups.values()].map((g) => ({ ...g, rows: opts.split ? [...g.rows].reverse() : g.rows }));
  const f = buildSyntheticCopc({
    center, offset: center, scale: [0.001, 0.001, 0.001], halfsize: 1024, pointFormat: 7, pointRecordLength: len,
    ...(fields.length > 0 ? { extraBytesVlr: vlr } : {}),
    nodes: nodes.map((g) => ({ key: g.key, pointCount: g.rows.length, byteSize: g.rows.length * len })),
  });
  const v = new DataView(f.buffer);
  nodes.forEach((g, k) => {
    const entry = f.rootHierOffset + 32 * k;
    const begin = Number(v.getBigUint64(entry + 16, true));
    g.rows.forEach((j, row) => {
      const at = begin + row * len, ret = rets[j]!;
      for (let a = 0; a < 3; a++) v.setInt32(at + a * 4, Math.round(1000 * local[j]![a]!), true);
      v.setUint16(at + 12, ret.intensity, true);
      v.setUint8(at + 14, 0x11);
      v.setUint8(at + 16, 2);
      v.setUint16(at + 20, j + 1, true);
      v.setFloat64(at + 22, ret.time, true);
      for (let a = 0; a < 3; a++) v.setUint16(at + 30 + 2 * a, ret.rgb, true);
      ret.extra.forEach((byte, a) => v.setUint8(at + CORE + a, byte));
    });
    if (opts.compressed) {
      const packed = createChunkCompressor(lazVlrFor(7, len, 50000).vlr, len)(new Uint8Array(f.buffer), begin, g.rows.length);
      expect(packed.length).toBeLessThan(g.rows.length * len);
      new Uint8Array(f.buffer).set(packed, begin);
      v.setInt32(entry + 24, packed.length, true);
    }
  });
  let decoder: ChunkDecoder = rawChunkDecoder;
  if (opts.compressed) {
    const perf = await getLazPerf();
    decoder = {
      decode: async (chunk, meta) => {
        const raw = decompressChunk(perf, chunk, meta);
        return meta.area ? decodeRecordsInArea(raw, meta, meta.area) : decodeRecords(raw, meta);
      },
    };
  }
  const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(f.buffer), 'flags.copc.laz');
  r.state.stream = { ...r.state.stream!, cloud, decoder };
  const held = (await readProfileFromFile(r.ports, { id: 'p1', signal: new AbortController().signal }))!;
  expect(applyFileRead(r.ports, 'p1', held)).toBe(true);
  const before = beginReturnsSection(r.returns, 'p1');
  const section = sectionOnDatum(r.seam.section({ a: r.a, b: r.b, corridorWidth: HALF_WIDTH })!, r.origin[2]);
  const snapshot = finishReturnsSection(r.returns, 'p1', before, '2026-01-02T03:05:00.000Z');
  const indices = Uint32Array.from({ length: section.points.count }, (_, i) => i);
  let blob: Blob | null = null;
  await exportProfileReturns(r.returns, { id: 'p1', plot: { section, indices, filter: null, groundComparison: null } as never, snapshot, download: (b) => { blob = b; } });
  const rows = await unzipCsv(blob!);
  const names = rows[0]!.split(',');
  /** The exported intensity, time and colour cells of return `j`, found by its point source id. */
  const cells = (j: number): string[] => {
    const row = rows.slice(1).map((l) => l.split(',')).find((c) => c[names.indexOf('point_source_id')] === String(j + 1))!;
    return ['intensity', 'gps_time', 'r', 'g', 'b'].map((col) => row[names.indexOf(col)]!);
  };
  return { r, cloud, decoder, held, section, cells, rowCount: rows.length - 1 };
}

const measured = (j: number, extra: readonly number[]): Ret => ({ intensity: 100 + j, time: 5000 + j, rgb: 2570, extra });
const whole = (j: number): string[] => [String(100 + j), String(5000 + j), '10', '10', '10'];

describe('validity flags in a corridor read from the file', () => {
  it.each([false, true])('blanks the samples of a return whose three flags are clear (LAZ chunk: %s)', async (compressed) => {
    const rets = Array.from({ length: 24 }, (_, j): Ret => (j === 0 ? { intensity: 60000, time: 0, rgb: 2570, extra: [0, 0, 0] } : measured(j, [1, 1, 1])));
    const x = await exportOf(rets, { compressed });
    // The display decode of the same node and the held read agree on the mask.
    const record = x.cloud.octree.nodes()[0]!.record;
    const onScreen = await x.decoder.decode(await x.cloud.readNodeChunk(record), x.cloud.decodeMeta(record));
    expect(Array.from(onScreen.attributeInvalid!.subarray(0, 2))).toEqual([7, 0]);
    expect(Array.from(x.held.nodes[0]!.channels!.attributeInvalid!.subarray(0, 2))).toEqual([7, 0]);
    expect(x.held.record.inCorridor).toBe(24);
    expect(x.cells(0)).toEqual(['', '', '', '', '']);
    expect(x.cells(1)).toEqual(whole(1));
  });

  it('blanks one channel at a time', async () => {
    const rets = [measured(0, [0, 1, 1]), measured(1, [1, 0, 1]), measured(2, [1, 1, 0]), measured(3, [1, 1, 1])];
    const x = await exportOf(rets);
    expect(x.cells(0)).toEqual(['', '5000', '10', '10', '10']);
    expect(x.cells(1)).toEqual(['101', '5001', '', '', '']);
    expect(x.cells(2)).toEqual(['102', '', '10', '10', '10']);
    expect(x.cells(3)).toEqual(whole(3));
    expect(Array.from(x.held.nodes[0]!.channels!.attributeInvalid!)).toEqual([ATTR_INTENSITY_INVALID, ATTR_COLOUR_INVALID, ATTR_TIME_INVALID, 0]);
  });

  it('writes a stored zero whose flag is set, beside a flagged one left blank', async () => {
    const zero: Ret = { intensity: 0, time: 0, rgb: 0, extra: [1, 1, 1] };
    const x = await exportOf([zero, { ...zero, extra: [0, 0, 0] }, measured(2, [1, 1, 1])]);
    expect(x.cells(0)).toEqual(['0', '0', '0', '0', '0']);
    expect(x.cells(1)).toEqual(['', '', '', '', '']);
  });

  it('marks a flagged sample as not carried in the section the chart and its point detail read', async () => {
    const x = await exportOf([measured(0, [0, 1, 0]), measured(1, [1, 1, 1])]);
    const points = x.section.points;
    const at = (j: number): number => Array.from(points.pointSourceId!.subarray(0, points.count)).indexOf(j + 1);
    const has = (j: number): boolean[] => (['intensity', 'rgb', 'gpsTime', 'classification'] as const).map((a) => profileSectionHas(points, at(j), a));
    expect(has(0)).toEqual([false, true, false, true]);
    expect(has(1)).toEqual([true, true, true, true]);
  });

  it('writes every stored value of a file that declares no validity field', async () => {
    const x = await exportOf([{ intensity: 0, time: 0, rgb: 0, extra: [] }, measured(1, [])], { fields: [] });
    expect(x.held.nodes[0]!.channels!.attributeInvalid).toBeUndefined();
    expect(x.cells(0)).toEqual(['0', '0', '0', '0', '0']);
    expect(x.cells(1)).toEqual(whole(1));
  });

  it('does not read an Extra Bytes field with another name as a flag', async () => {
    const x = await exportOf([measured(0, [0]), measured(1, [1])], { fields: ['quality'] });
    expect(x.held.nodes[0]!.channels!.attributeInvalid).toBeUndefined();
    expect(x.cells(0)).toEqual(whole(0));
  });

  it('does not mask by a validity field that holds a value other than 0 or 1, in the corridor or beside it', async () => {
    // intensity_valid holds 7 in a return 200 m off the line: it is a code, so it masks nothing. The other two stay flags.
    const x = await exportOf([measured(0, [0, 0, 1]), measured(1, [1, 1, 0]), { ...measured(2, [7, 1, 1]), aside: 200 }]);
    expect(x.rowCount).toBe(2);
    expect(x.cells(0)).toEqual(['100', '5000', '', '', '']);
    expect(x.cells(1)).toEqual(['101', '', '10', '10', '10']);
    expect(x.cloud.validityNotFlagBits).toBe(ATTR_INTENSITY_INVALID);
  });

  it('lets a held read go once one of the fields it masks by shows a value that is not a flag', async () => {
    const x = await exportOf([measured(0, [0, 1, 1]), measured(1, [1, 1, 1])]);
    expect(x.held.current()).toBe(true);
    x.cloud.validityEvidence.noteNode('9-9-9-9', 0, ATTR_TIME_INVALID);
    expect(x.held.current()).toBe(true);
    x.cloud.validityEvidence.noteNode('9-9-9-8', 0, ATTR_INTENSITY_INVALID);
    expect(x.held.current()).toBe(false);
  });

  it('keeps each flag with its own return across nodes whose rows are not in line order', async () => {
    const rets = Array.from({ length: 24 }, (_, j) => measured(j, [j % 2, (j >> 1) % 2, j % 3 === 0 ? 0 : 1]));
    const x = await exportOf(rets, { split: true });
    expect(x.held.nodes.length).toBeGreaterThan(1);
    expect(x.rowCount).toBe(24);
    for (let j = 0; j < 24; j++) {
      const [i, t, c] = whole(j);
      const e = rets[j]!.extra;
      expect(x.cells(j), `return ${j}`).toEqual([e[0] ? i : '', e[2] ? t : '', ...(e[1] ? [c, c, c] : ['', '', ''])]);
    }
  });
});
