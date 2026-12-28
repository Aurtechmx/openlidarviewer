/**
 * heavyLasAsLoaded.test.ts: a LAS or LAZ streamed from its index on disk
 * states for every point what the same file states when it is loaded whole.
 * What these tests would catch:
 *
 *  - A GPS time of 0 on the points of a file that has no GPS time.
 *  - An intensity, colour or GPS time the file marks as not measured, stated as
 *    a measured one, or a measured one stated as missing because a field only
 *    has the name of a validity flag.
 *  - A dark part of a 16-bit file drawn in the colours of an 8-bit one.
 *  - A header whose bounds do not hold the points, a file that is cut short, or
 *    a coarse source coordinate step, with nothing said.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openLocalHeavyLas } from '../src/app/openLocalHeavyLas';
import type { AnalysisRow } from '../src/analysis/ModuleApi';
import { scanReport } from '../src/analysis/modules/scanReport';
import type { StreamingReportInput } from '../src/app/openStreaming';
import { runStreamingModules } from '../src/app/streamingScanReport';
import { writeLas, writeLas14 } from '../src/convert/writeLas';
import { lasToLaz } from '../src/convert/lazWrite';
import type { GlobalPoints } from '../src/convert/globalPoints';
import { withIntensityExtraBytes } from '../src/convert/intensityExtraBytes';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { recordValidityColumns } from '../src/io/lasDecodeShared';
import { parseLasHeader } from '../src/io/lasHeader';
import { buildPreviewSample } from '../src/io/heavy/previewSampler';
import { TileChunkDecoder } from '../src/io/heavy/tileChunkDecoder';
import { readTileRecord } from '../src/io/heavy/tileRecord';
import { olvDeclarationLine } from '../src/io/olvDeclaration';
import { parseBuffer } from '../src/io/parseBuffer';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID } from '../src/model/PointCloud';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { fakeOpfs } from './support/fakeOpfs';
import { makeDeps, makeEnv, spyFile } from './support/heavyLasFakes';
import { indexedFile } from './support/tileStoreFile';

const SIDE = 50;
const EAST = 400_000;
const NORTH = 5_200_000;
const KINDS = ['las', 'laz'] as const;
type Kind = (typeof KINDS)[number];

const bufferOf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const as = (las: Uint8Array, kind: Kind, chunk?: number): ArrayBuffer => bufferOf(kind === 'las' ? las : lasToLaz(las, chunk));

/** `n` points on a grid, each with its own easting and northing. */
function grid(n: number, more: Partial<GlobalPoints> = {}): GlobalPoints {
  const side = Math.ceil(Math.sqrt(n));
  return {
    count: n,
    x: Float64Array.from({ length: n }, (_, i) => EAST + (i % side) * 0.5),
    y: Float64Array.from({ length: n }, (_, i) => NORTH + Math.floor(i / side) * 0.5),
    z: Float64Array.from({ length: n }, (_, i) => 50 + (i % 7) * 0.1),
    intensity: Uint16Array.from({ length: n }, (_, i) => 100 + (i % 400)),
    classification: new Uint8Array(n).fill(2),
    ...more,
  };
}

/** The per-point values a loaded cloud and a decoded node both hold. */
interface Points {
  readonly positions: Float32Array;
  readonly intensity?: Uint16Array;
  readonly gpsTime?: Float64Array;
  readonly returnNumber?: Uint8Array;
  readonly returnCount?: Uint8Array;
  readonly attributeInvalid?: Uint8Array;
  readonly rgb?: Uint8Array;
}

/** What each point states, by place: `-` for a value the file does not measure there. */
function statedBy(parts: readonly Points[], origin: readonly number[]): string[] {
  const out: string[] = [];
  for (const p of parts) {
    for (let i = 0; i < p.positions.length / 3; i++) {
      const missing = p.attributeInvalid?.[i] ?? 0;
      const at = [0, 1].map((a) => (p.positions[i * 3 + a]! + origin[a]!).toFixed(1)).join(' ');
      const intensity = (missing & ATTR_INTENSITY_INVALID) !== 0 ? '-' : p.intensity?.[i];
      const time = !p.gpsTime || (missing & ATTR_TIME_INVALID) !== 0 ? '-' : p.gpsTime[i];
      const colour = !p.rgb || (missing & ATTR_COLOUR_INVALID) !== 0 ? '-' : [...p.rgb.subarray(i * 3, i * 3 + 3)].join(',');
      out.push(`${at} intensity ${intensity} time ${time} colour ${colour} return ${p.returnNumber?.[i]} of ${p.returnCount?.[i]}`);
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

async function loadedWhole(buffer: ArrayBuffer, kind: Kind): Promise<{ stated: string[]; warnings: readonly string[] }> {
  const { cloud } = await parseBuffer(buffer.slice(0), kind, `whole.${kind}`);
  return { stated: statedBy([{ ...cloud, positions: cloud.positions, rgb: cloud.colors } as unknown as Points], cloud.origin), warnings: cloud.metadata?.loadWarnings ?? [] };
}
async function fromIndex(buffer: ArrayBuffer, kind: Kind, batchPoints?: number): Promise<string[]> {
  const { source, chunks } = await indexedFile(buffer, kind, { pointsPerLeaf: 600, ...(batchPoints ? { las: { batchPoints } } : {}) });
  expect(chunks.length).toBeGreaterThan(1);
  return statedBy(chunks as unknown as Points[], source.renderOrigin);
}
const count = (rows: readonly string[], what: string): number => rows.filter((r) => r.includes(what)).length;

const N = SIDE * SIDE;
const colours = (n: number): Uint8Array => Uint8Array.from({ length: n * 3 }, (_, i) => 1 + (i % 250));
const returns = (n: number): Partial<GlobalPoints> => ({
  returnNumber: Uint8Array.from({ length: n }, (_, i) => 1 + (i % 5)),
  returnCount: new Uint8Array(n).fill(5),
});

describe('the GPS time of a file streamed from its index', () => {
  it.each(KINDS.flatMap((kind) => ([0, 2] as const).map((format) => [kind, format] as const)))('%s of point format %i, which has none: no point states one', async (kind, format) => {
    const las = writeLas(grid(N, { ...returns(N), ...(format === 2 ? { colors: colours(N) } : {}) }));
    expect(parseLasHeader(bufferOf(las)).pointFormat).toBe(format);
    const buffer = as(las, kind);
    const stated = await fromIndex(buffer, kind);
    expect(count(stated, 'time - ')).toBe(N);
    expect(stated).toEqual((await loadedWhole(buffer, kind)).stated);
  });

  it('is not in the preview either', async () => {
    const n = 60_000;
    const buffer = bufferOf(writeLas(grid(n)));
    const { offsetToPointData } = parseLasHeader(buffer.slice(0));
    const sample = (await buildPreviewSample(new ArrayBufferRangeSource(buffer), { format: 'las', offsetToPointData }, { targetPoints: 5_000 }))!;
    const chunk = await new TileChunkDecoder(sample.schema, sample.recordBytes).decode(bufferOf(sample.records), { pointCount: sample.pointCount } as never);
    expect(chunk.gpsTime).toBeUndefined();
  });
});

describe('values a file marks as not measured', () => {
  /** Every ninth intensity, thirteenth colour and seventeenth GPS time is not measured. */
  const marks = (n: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) =>
    (i % 9 === 3 ? ATTR_INTENSITY_INVALID : 0) | (i % 13 === 5 ? ATTR_COLOUR_INVALID : 0) | (i % 17 === 7 ? ATTR_TIME_INVALID : 0));
  const partly = (n: number, colour = true): GlobalPoints => withIntensityExtraBytes(grid(n, {
    ...returns(n),
    gpsTime: Float64Array.from({ length: n }, (_, i) => 3e8 + i),
    ...(colour ? { colors: colours(n) } : {}),
    attributeInvalid: marks(n),
  })).points;
  /** Where record `i` holds each validity flag. */
  const flagAt = (buffer: ArrayBuffer): ((i: number, field: 'intensity' | 'rgb' | 'time') => number) => {
    const h = parseLasHeader(buffer.slice(0));
    const at = recordValidityColumns(h.extraBytesRecord, h.pointFormat, h.pointDataRecordLength)!;
    return (i, field) => h.offsetToPointData + i * h.pointDataRecordLength + at[field]!;
  };

  it.each(KINDS.flatMap((kind) => ([6, 7] as const).map((format) => [kind, format] as const)))('%s of point format %i: the index states them as missing, as the loaded file does', async (kind, format) => {
    const las = writeLas14(partly(N, format === 7));
    expect(parseLasHeader(bufferOf(las)).pointFormat).toBe(format);
    const buffer = as(las, kind);
    const stated = await fromIndex(buffer, kind);
    expect([count(stated, 'intensity - '), count(stated, 'time - '), count(stated, 'colour - ')]).toEqual([278, 147, format === 7 ? 192 : N]);
    expect(stated).toEqual((await loadedWhole(buffer, kind)).stated);
  });

  it.each(['intensity', 'rgb', 'time'] as const)('the last record holds a 7 in the %s field: it is no flag, in any part of the file', async (field) => {
    const buffer = bufferOf(writeLas14(partly(N)));
    new Uint8Array(buffer)[flagAt(buffer)(N - 1, field)] = 7;
    const stated = await fromIndex(buffer, 'las', 250);
    const word = field === 'rgb' ? 'colour' : field;
    expect(count(stated, `${word} - `)).toBe(0);
    expect(stated).toEqual((await loadedWhole(buffer, 'las')).stated);
  });

  it.each(KINDS.flatMap((kind) => (['validityNotFlag', 'validityUnconfirmed'] as const).map((key) => [kind, key] as const)))('a %s that declares a field %s: its values are stated', async (kind, key) => {
    const buffer = as(writeLas14(partly(N), { provenance: [olvDeclarationLine({ [key]: ['intensity_valid'] })!] }), kind);
    const stated = await fromIndex(buffer, kind);
    expect([count(stated, 'intensity - '), count(stated, 'colour - ')]).toEqual([0, 192]);
    expect(stated).toEqual((await loadedWhole(buffer, kind)).stated);
  });

  it.each(KINDS)('are missing in the preview of a %s', async (kind) => {
    const n = 60_000;
    const buffer = as(writeLas14(partly(n)), kind, 5_000);
    const { offsetToPointData } = parseLasHeader(buffer.slice(0));
    const sample = (await buildPreviewSample(new ArrayBufferRangeSource(buffer), { format: kind, offsetToPointData }, { targetPoints: 10_000 }))!;
    const chunk = await new TileChunkDecoder(sample.schema, sample.recordBytes).decode(bufferOf(sample.records), { pointCount: sample.pointCount } as never);
    const stated = statedBy([chunk as unknown as Points], sample.origin);
    const whole = new Set((await loadedWhole(buffer, kind)).stated);
    expect(count(stated, 'intensity - ')).toBeGreaterThan(500);
    expect(stated.filter((row) => !whole.has(row))).toEqual([]);
    // The one-record reader takes the marks off the return count too.
    const view = new DataView(sample.records.buffer, sample.records.byteOffset, sample.records.byteLength);
    const one = Array.from({ length: sample.pointCount }, (_, i) => readTileRecord(view, i * sample.recordBytes, sample.schema).returnCount);
    expect(one).toEqual([...chunk.returnCount!]);
  });
});

describe('the colours of a 16-bit file with a dark part', () => {
  /** Channels of 255 or less out of 65,535 between `from` and `to`, bright ones elsewhere. */
  const dark = (n: number, from: number, to: number, bright = (k: number): number => 20_000 + (k % 1000)): GlobalPoints => grid(n, {
    colors: new Uint8Array(n * 3),
    rgb16: Uint16Array.from({ length: n * 3 }, (_, k) => (k >= from * 3 && k < to * 3 ? 40 + (k % 3) * 80 : bright(k))),
  });

  it.each(KINDS.flatMap((kind) => [
    [kind, 'any 16-bit value', undefined] as const,
    [kind, '8-bit values times 257', (k: number): number => (1 + (k % 250)) * 257] as const,
  ]))('%s, bright points of %s: a batch of dark points only is as dark as in the loaded file', async (kind, _of, bright) => {
    const buffer = as(writeLas14(dark(N, 500, 1000, bright)), kind, 500);
    const stated = await fromIndex(buffer, kind, 500);
    expect(count(stated, 'colour 0,0,0 ')).toBe(500);
    expect(stated).toEqual((await loadedWhole(buffer, kind)).stated);
  });

  it.each(KINDS)('%s of 8-bit values in every record, with a black part: they stay as they are stored', async (kind) => {
    const n = N;
    const buffer = as(writeLas14(grid(n, { colors: new Uint8Array(n * 3), rgb16: Uint16Array.from({ length: n * 3 }, (_, k) => (k >= 1500 && k < 3000 ? 0 : k % 256)) })), kind, 500);
    const stated = await fromIndex(buffer, kind, 500);
    expect(count(stated, 'colour 0,1,2 ')).toBeGreaterThan(0);
    expect(count(stated, 'colour 0,0,0 ')).toBe(500);
    expect(stated).toEqual((await loadedWhole(buffer, kind)).stated);
  });

  it.each(KINDS)('the preview of a %s reads one depth for all its points', async (kind) => {
    const n = 60_000;
    const buffer = as(writeLas14(dark(n, 20_000, 30_000)), kind, 5_000);
    const { offsetToPointData } = parseLasHeader(buffer.slice(0));
    const sample = (await buildPreviewSample(new ArrayBufferRangeSource(buffer), { format: kind, offsetToPointData }, { targetPoints: 10_000 }))!;
    const chunk = await new TileChunkDecoder(sample.schema, sample.recordBytes).decode(bufferOf(sample.records), { pointCount: sample.pointCount } as never);
    const stated = statedBy([chunk as unknown as Points], sample.origin);
    const whole = new Set((await loadedWhole(buffer, kind)).stated);
    expect(count(stated, 'colour 0,0,0 ')).toBeGreaterThan(500);
    expect(stated.filter((row) => !whole.has(row))).toEqual([]);
  });
});

describe('what the Scan Report of a file streamed from disk says of the file', () => {
  const LOAD_WARNING = 'Header bounds do not describe the data; origin taken from the points.';
  afterEach(() => vi.unstubAllGlobals());

  /** The rows of the Scan Report shown when the file is opened from disk as a stream. */
  async function rowsOf(buffer: ArrayBuffer, kind: Kind): Promise<AnalysisRow[]> {
    vi.stubGlobal('navigator', {});
    const { deps } = makeDeps();
    const report = vi.fn((cloud: StreamingReportInput) => runStreamingModules(cloud, spatialContextFrom(null)));
    Object.assign(deps.streaming, { runStreamingModules: report });
    const opened = await openLocalHeavyLas(
      spyFile(`disk.${kind}`, buffer.byteLength), new AbortController().signal, deps,
      makeEnv(new ArrayBufferRangeSource(buffer), fakeOpfs({ syncAccess: true, fileMove: true })),
    );
    expect(opened.status).toBe('attached');
    expect(report).toHaveBeenCalled();
    return report.mock.results.at(-1)!.value;
  }
  const warningsOf = async (buffer: ArrayBuffer, kind: Kind): Promise<string[]> => (await rowsOf(buffer, kind)).filter((r) => r.label === 'Load Warning').map((r) => r.value);
  function wrongBounds(las: Uint8Array): Uint8Array {
    const out = las.slice(), v = new DataView(out.buffer);
    for (let a = 0; a < 3; a++) { v.setFloat64(179 + a * 16, 10, true); v.setFloat64(187 + a * 16, 1, true); }
    return out;
  }

  it.each(KINDS)('%s: bounds in the header that do not hold the points are named, as for the loaded file', async (kind) => {
    const buffer = as(wrongBounds(writeLas(grid(60_000))), kind);
    expect((await loadedWhole(buffer, kind)).warnings).toEqual([LOAD_WARNING]);
    expect(await warningsOf(buffer, kind)).toEqual([LOAD_WARNING]);
  });

  it.each(['right', 'wrong'] as const)('a LAS that is cut short, with %s bounds, is named with the points read and declared, as for the loaded file', async (bounds) => {
    const las = writeLas(grid(60_000));
    const cut = (bounds === 'wrong' ? wrongBounds(las) : las).slice(0, las.length - 10_000 * parseLasHeader(bufferOf(las)).pointDataRecordLength);
    const said = [...(bounds === 'wrong' ? [LOAD_WARNING] : []), 'Truncated: 50,000 of 60,000 points read'];
    expect((await loadedWhole(bufferOf(cut), 'las')).warnings).toEqual(said);
    expect(await warningsOf(bufferOf(cut), 'las')).toEqual(said);
  });

  it.each(KINDS)('%s: a coarse coordinate step that the file states is named, as for the loaded file', async (kind) => {
    const buffer = as(writeLas14(grid(60_000), { provenance: ['Source coordinate step: up to 0.5 m on the source Y axis (32-bit source coordinates). The points are no more precise than this step.'] }), kind);
    const { cloud } = await parseBuffer(buffer.slice(0), kind, `whole.${kind}`);
    const step = (rows: readonly AnalysisRow[]): AnalysisRow[] => rows.filter((r) => r.label === 'Stored position step');
    const whole = step((await scanReport.run(cloud, { spatialContext: spatialContextFrom(cloud.metadata?.crs ?? null) } as never)).rows);
    expect(whole).toHaveLength(1);
    expect(whole[0]).toMatchObject({ status: 'warn', value: expect.stringContaining('0.500') });
    expect(step(await rowsOf(buffer, kind))).toEqual(whole);
  });

  it('nothing is said of a whole file with bounds that hold the points', async () => {
    expect(await warningsOf(bufferOf(writeLas(grid(60_000))), 'las')).toEqual([]);
  });
});
