/**
 * A strided LAZ load keeps a sample, but laz-perf reads every record at any
 * stride, so the decode checks every record's validity bytes on the way. A
 * sampled LAZ then gets the flags and masks a full load gets: a genuine
 * `intensity_valid` masks the same points, and a `gps_time_valid` that holds
 * a value other than a flag only outside the sample is still reported as not
 * a flag. Checked on the single reader, the sequential and parallel chunk
 * decoders, the pooled load and the load from a File.
 *
 * `validity-flags-pdrf7.laz`: 2 000 points in four 500-point chunks. Point i
 * has intensity 100 + i, `intensity_valid` 0 where i % 5 is 0, and
 * `gps_time_valid` 7 at five points of the third chunk (see FIXTURES.md).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { loadLas, loadLazFromFile } from '../src/io/loadLas';
import { decodeLaz, getLazPerf } from '../src/io/lazDecode';
import { parseLasHeader } from '../src/io/lasHeader';
import { NOT_FLAG_TIME } from '../src/io/lasDecodeShared';
import {
  decodeLazChunkedSequential,
  decodeLazChunkLocal,
  decodeLazParallel,
  partitionSample,
  type LazChunkJob,
} from '../src/io/heavy/decodeLazChunked';
import { readLazChunkTable } from '../src/io/heavy/lazChunkTable';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { parseOlvDeclaration } from '../src/io/olvDeclaration';
import { primeDevFlags, resetDevFlagsForTest } from '../src/perf/devFlags';
import { ATTR_INTENSITY_INVALID, type PointCloud } from '../src/model/PointCloud';

const I = ATTR_INTENSITY_INVALID;
const STRIDE = 8;
const SEVENS = [1020, 1117, 1214, 1311, 1408];

function fixture(): ArrayBuffer {
  const b = readFileSync(resolve(__dirname, 'fixtures', 'validity-flags-pdrf7.laz'));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

const load = (stride: number): Promise<PointCloud> => loadLas(fixture(), 'laz', 'flags.laz', stride, undefined, true);

/** The record index of each point a load kept, from its intensity. */
const recordsOf = (pc: PointCloud): number[] => Array.from(pc.intensity!, (v) => v - 100);

/** The records whose intensity a load masks. */
const maskedRecords = (pc: PointCloud): number[] =>
  recordsOf(pc).filter((_, k) => ((pc.attributeInvalid?.[k] ?? 0) & I) !== 0);

class FakeLazWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  postMessage(message: unknown): void {
    const msg = message as { type: string; requestId: number; job: LazChunkJob };
    if (msg.type !== 'decode') return;
    void getLazPerf().then((lazPerf) => {
      const decoded = structuredClone(decodeLazChunkLocal(lazPerf, msg.job));
      this.onmessage?.({ data: { type: 'decoded', requestId: msg.requestId, decoded } } as MessageEvent);
    });
  }
  terminate(): void { /* nothing to release */ }
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetDevFlagsForTest();
});

/** Same validity meaning, and the same intensity mask on the records both kept. */
function sameValidity(sampled: PointCloud, full: PointCloud): void {
  const kept = new Set(recordsOf(sampled));
  expect(maskedRecords(sampled)).toEqual(maskedRecords(full).filter((i) => kept.has(i)));
  expect(sampled.metadata?.spectral?.validityNotFlag).toEqual(full.metadata?.spectral?.validityNotFlag);
  expect(sampled.metadata?.spectral?.validityUnconfirmed).toEqual(full.metadata?.spectral?.validityUnconfirmed);
}

describe('a strided LAZ load', () => {
  it('samples none of the records that hold the non-flag value', async () => {
    const pc = await load(STRIDE);
    expect(pc.pointCount).toBeLessThan(2000);
    expect(recordsOf(pc).filter((i) => SEVENS.includes(i))).toEqual([]);
  });

  it('masks intensity-0 points exactly as a full load does, and reads the time field as not a flag', async () => {
    const full = await load(1);
    expect(maskedRecords(full)).toEqual(recordsOf(full).filter((i) => i % 5 === 0));
    expect(full.metadata?.spectral?.validityNotFlag).toEqual(['gps_time_valid']);
    expect(full.metadata?.spectral?.validityUnconfirmed).toBeUndefined();

    const pc = await load(STRIDE);
    const want = recordsOf(pc).filter((i) => i % 5 === 0);
    expect(want.length).toBeGreaterThan(0);
    expect(maskedRecords(pc)).toEqual(want);
    sameValidity(pc, full);
  });

  it('gives the same answer on the pooled path', async () => {
    const full = await load(1);
    let built = 0;
    vi.stubGlobal('Worker', class extends FakeLazWorker { constructor() { super(); built++; } });
    primeDevFlags('?decodePool=on');
    const pc = await load(STRIDE);
    expect(built).toBeGreaterThan(0);
    sameValidity(pc, full);
  });

  it('gives the same answer loaded from a File, pooled or read whole', async () => {
    const full = await load(1);
    const whole = await loadLazFromFile(new File([fixture()], 'flags.laz'), 'flags.laz', STRIDE, undefined, undefined, undefined, undefined, undefined, true);
    sameValidity(whole, full);
    vi.stubGlobal('Worker', FakeLazWorker);
    primeDevFlags('?decodePool=on');
    let path: string | undefined;
    const pooled = await loadLazFromFile(
      new File([fixture()], 'flags.laz'), 'flags.laz', STRIDE, undefined, undefined, (s) => { path = s.decodePath; }, undefined, undefined, true,
    );
    expect(path).toBe('pooled');
    sameValidity(pooled, full);
  });

  it('exports declare the same validity as a full load', async () => {
    const declarationOf = (pc: PointCloud): ReturnType<typeof parseOlvDeclaration> => {
      const { file, report } = convertCloud(pc, { format: 'las14' });
      expect(report.ok, JSON.stringify(report.log)).toBe(true);
      const line = /OpenLiDARViewer declaration v1:[^\n\0]*/.exec(new TextDecoder().decode(file!.bytes));
      return line ? parseOlvDeclaration(line[0]) : null;
    };
    const sampled = await load(STRIDE);
    const full = await load(1);
    const a = declarationOf(sampled);
    const b = declarationOf(full);
    expect(a?.validityNotFlag).toEqual(['gps_time_valid']);
    expect(a?.validityNotFlag).toEqual(b?.validityNotFlag);
    expect(a?.validityUnconfirmed).toEqual(b?.validityUnconfirmed);
    expect(a?.validityUnconfirmed).toBeUndefined();
    // The reopened sample keeps its intensity mask, point for point.
    const { file } = convertCloud(sampled, { format: 'las14' });
    const back = await loadLas(file!.bytes.slice().buffer as ArrayBuffer, 'las', 'again.las');
    const maskedAt = (pc: PointCloud): number[] => Array.from(pc.attributeInvalid ?? [], (b, k) => ((b & I) !== 0 ? k : -1)).filter((k) => k >= 0);
    expect(maskedAt(sampled).length).toBeGreaterThan(0);
    expect(maskedAt(back)).toEqual(maskedAt(sampled));
    expect(back.metadata?.spectral?.validityNotFlag).toEqual(['gps_time_valid']);
  });
});

describe('the decoders gather the evidence from every record', () => {
  const origin = (): [number, number, number] => {
    const h = parseLasHeader(fixture());
    return [h.min[0], h.min[1], h.min[2]];
  };

  it('the single reader, and a full decode leaves it unset', async () => {
    const buffer = fixture();
    const header = parseLasHeader(buffer);
    expect((await decodeLaz(buffer, header, origin(), STRIDE)).recordsNotFlag).toBe(NOT_FLAG_TIME);
    expect((await decodeLaz(fixture(), header, origin(), 1)).recordsNotFlag).toBeUndefined();
  });

  it('the chunk decoders, including a chunk the sample skips entirely', async () => {
    const buffer = fixture();
    const header = parseLasHeader(buffer);
    // At this stride the third chunk, which alone holds the non-flag values, keeps no record.
    const wide = 700;
    const table = await readLazChunkTable(new ArrayBufferRangeSource(buffer));
    if (!table.supported) throw new Error('fixture has no chunk table');
    expect(table.chunks.length).toBe(4);
    expect(partitionSample(table.chunks, header.pointCount, wide)[2].keep?.length).toBe(0);
    const lazPerf = await getLazPerf();
    const local = (job: LazChunkJob): Promise<ReturnType<typeof decodeLazChunkLocal>> => Promise.resolve(decodeLazChunkLocal(lazPerf, job));
    for (const stride of [STRIDE, wide]) {
      const seq = await decodeLazChunkedSequential(buffer, header, origin(), { stride });
      expect(seq?.recordsNotFlag).toBe(NOT_FLAG_TIME);
      const par = await decodeLazParallel(buffer, header, origin(), local, { stride });
      expect(par?.recordsNotFlag).toBe(NOT_FLAG_TIME);
    }
    const full = await decodeLazChunkedSequential(buffer, header, origin(), { stride: 1 });
    expect(full?.recordsNotFlag).toBeUndefined();
  });

  it('a chunk decode that brings no evidence leaves the whole-file evidence unset', async () => {
    const buffer = fixture();
    const header = parseLasHeader(buffer);
    const lazPerf = await getLazPerf();
    let n = 0;
    const lossy = (job: LazChunkJob): Promise<ReturnType<typeof decodeLazChunkLocal>> => {
      const out = decodeLazChunkLocal(lazPerf, job);
      if (n++ === 1) delete out.recordsNotFlag;
      return Promise.resolve(out);
    };
    const par = await decodeLazParallel(buffer, header, origin(), lossy, { stride: STRIDE, maxInFlight: 1 });
    expect(par?.recordsNotFlag).toBeUndefined();
  });
});
