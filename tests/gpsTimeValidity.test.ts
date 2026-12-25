/**
 * A value the file flags as missing is absent from picks, ramps, legends,
 * profile details and the profile CSV, on a static and on a streamed layer.
 * A stored GPS time of zero that is not flagged is a time. The stored values
 * themselves are not changed.
 */
import { describe, expect, it } from 'vitest';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID, measuredTimeAt, PointCloud } from '../src/model/PointCloud';
import type { DecodedChunk } from '../src/io/copc/copcChunkDecode';
import { staticPickInfo, streamingPickInfo } from '../src/render/pickPointInfo';
import { pointInfoJson } from '../src/render/pointInfo';
import { colorForMode, rampRangeForMode, UNSTATED_COLOUR_GREY, type ColorMode } from '../src/render/colorModes';
import { computeScalarRange } from '../src/render/elevationRange';
import { buildColorLegend, type ColorLegendHost } from '../src/render/colorLegend';
import { StreamingRenderer } from '../src/render/streaming/StreamingRenderer';
import { StreamingScheduler } from '../src/render/streaming/StreamingScheduler';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { streamingBudgets } from '../src/render/streaming/streamingBudget';
import type { StreamingSource } from '../src/render/streaming/StreamingSource';
import type { StreamingNode } from '../src/render/streaming/StreamingNode';
import type { Viewer, PointMeshHandle } from '../src/render/Viewer';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import { ProfileSectionBuilder, type ProfileSourceChannels } from '../src/render/measure/profileSectionBuilder';
import { buildProfilePointDetail, profileDetailRow } from '../src/render/measure/profilePointDetail';
import { buildProfileReturnsCsv } from '../src/render/measure/profileReturnsCsv';
import { colourProfileSection, PROFILE_UNKNOWN_COLOUR } from '../src/render/measure/profileColour';

const T = ATTR_TIME_INVALID;
const BASE = 300_000_000;
const TIMES = [0, BASE + 1, BASE + 2, BASE + 3, BASE + 4];
const GREY = [UNSTATED_COLOUR_GREY, UNSTATED_COLOUR_GREY, UNSTATED_COLOUR_GREY];

function timeCloud(times: readonly number[], invalid: readonly number[] | null): PointCloud {
  return new PointCloud({
    name: 'line.las', sourceFormat: 'las', origin: [0, 0, 0],
    positions: new Float32Array(times.length * 3),
    gpsTime: Float64Array.from(times),
    ...(invalid ? { attributeInvalid: Uint8Array.from(invalid) } : {}),
  });
}
function timeChunk(times: readonly number[], invalid: readonly number[] | null): DecodedChunk {
  return {
    pointCount: times.length,
    positions: new Float32Array(times.length * 3),
    gpsTime: Float64Array.from(times),
    ...(invalid ? { attributeInvalid: Uint8Array.from(invalid) } : {}),
  };
}
const ctx = { distance: 1, geographicHorizontal: false };
const picks = (times: readonly number[], invalid: readonly number[] | null, i = 0) => [
  staticPickInfo(timeCloud(times, invalid), i, { ...ctx, layerId: 'line' }),
  streamingPickInfo(timeChunk(times, invalid), i, [0, 0, 0], false, { ...ctx, source: undefined }),
];
const rgbAt = (rgb: ArrayLike<number>, i: number): number[] => [rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!];
const legendOf = (mode: ColorMode, cloud: PointCloud | null, streaming: ReturnType<ColorLegendHost['streaming']> = null) => buildColorLegend({
  activeColorMode: () => mode, firstStaticCloud: () => cloud, streaming: () => streaming,
  heightPercentileTrim: () => 0, projectSharedElevationRange: () => null, elevationUnitLabel: () => null,
  worldUpIsZ: () => true, residentIntensityBuffers: () => [],
}).activeColorbar();

describe('one rule for a measured time', () => {
  it('holds for an in-range finite time that is not flagged, zero included', () => {
    const t = Float64Array.of(0, 5, Number.NaN, Infinity);
    expect(measuredTimeAt(t, undefined, 0)).toBe(0);
    expect(measuredTimeAt(t, Uint8Array.of(0, T, 0, 0), 1)).toBeUndefined();
    expect(measuredTimeAt(t, Uint8Array.of(0, ATTR_INTENSITY_INVALID, 0, 0), 1)).toBe(5);
    for (const i of [2, 3, 4, -1]) expect(measuredTimeAt(t, undefined, i)).toBeUndefined();
    expect(measuredTimeAt(undefined, undefined, 0)).toBeUndefined();
  });
});

describe('a pick', () => {
  it('leaves a flagged or non-finite time out of the card and the JSON on both paths', () => {
    for (const info of [...picks(TIMES, [T, 0, 0, 0, 0]), ...picks([Number.NaN], null)]) {
      expect(info.gpsTime).toBeUndefined();
      expect(pointInfoJson(info)).not.toHaveProperty('gpsTime');
    }
  });

  it('keeps a real time of zero, with and without a mask for another value', () => {
    for (const info of [...picks(TIMES, null), ...picks(TIMES, [ATTR_INTENSITY_INVALID, 0, 0, 0, 0])]) {
      expect(info.gpsTime).toBe(0);
      expect(pointInfoJson(info)).toHaveProperty('gpsTime', 0);
    }
  });
});

describe('the static GPS time ramp', () => {
  it('spans the measured times only and paints the flagged point grey', () => {
    const cloud = timeCloud(TIMES, [T, 0, 0, 0, 0]);
    expect(rampRangeForMode('gpsTime', cloud)).toMatchObject({ min: BASE + 1, max: BASE + 4 });
    const rgb = colorForMode('gpsTime', cloud);
    expect(rgbAt(rgb, 0)).toEqual(GREY);
    expect(new Set([1, 2, 3, 4].map((i) => rgbAt(rgb, i).join())).size).toBe(4);
    // The stored times are what an export of the source writes.
    expect([...cloud.gpsTime!]).toEqual(TIMES);
  });

  it('counts a real zero as a time', () => {
    const cloud = timeCloud([0, 1, 2, 3], null);
    expect(rampRangeForMode('gpsTime', cloud)).toMatchObject({ min: 0, max: 3 });
    expect(rgbAt(colorForMode('gpsTime', cloud), 0)).not.toEqual(GREY);
  });

  it.each([['flagged', TIMES, [T, T, T, T, T]], ['not finite', [Number.NaN, Number.NaN, Infinity], null]] as const)(
    'has one grey and no legend when every time is %s', (_label, times, invalid) => {
      const cloud = timeCloud(times, invalid);
      expect(rampRangeForMode('gpsTime', cloud)).toBeNull();
      expect(new Set(colorForMode('gpsTime', cloud))).toEqual(new Set([UNSTATED_COLOUR_GREY]));
      expect(legendOf('gpsTime', cloud)).toBeNull();
    });

  it('finds the measured values a strided sample steps over', () => {
    const n = 100_000; // a stride of 2 reads the even rows only
    const values = Float64Array.from({ length: n }, (_, i) => i);
    const invalid = Uint8Array.from({ length: n }, (_, i) => (i % 2 === 0 ? T : 0));
    const r = computeScalarRange(values, { invalid, invalidBit: T, lowerPercentile: 0, upperPercentile: 100 });
    expect(r).toMatchObject({ min: 1, max: n - 1, sampleCount: 50_000 });
    // Sparse measured rows late in the file are found across their whole span.
    const sparse = Uint8Array.from({ length: n }, (_, i) => (i === 7 || i === n - 1 ? 0 : T));
    expect(computeScalarRange(values, { invalid: sparse, invalidBit: T, lowerPercentile: 0, upperPercentile: 100 }))
      .toMatchObject({ trueMin: 7, trueMax: n - 1, sampleCount: 2 });
    expect(computeScalarRange(values, { invalid: new Uint8Array(n).fill(T), invalidBit: T }).sampleCount).toBe(0);
    // One measured row on the walk does not stand for the rows it steps over.
    const first = Uint8Array.from({ length: n }, (_, i) => (i % 2 === 0 && i > 0 ? T : 0));
    expect(computeScalarRange(values, { invalid: first, invalidBit: T, lowerPercentile: 0, upperPercentile: 100 }))
      .toMatchObject({ min: 0, max: n - 1 });
  });
});

it('a static layer with every intensity flagged has one grey and no legend', () => {
  const cloud = new PointCloud({
    name: 'a.las', sourceFormat: 'las', origin: [0, 0, 0], positions: new Float32Array(6),
    intensity: Uint16Array.of(5, 900), attributeInvalid: new Uint8Array(2).fill(ATTR_INTENSITY_INVALID),
  });
  expect(rampRangeForMode('intensity', cloud)).toBeNull();
  expect(new Set(colorForMode('intensity', cloud))).toEqual(new Set([UNSTATED_COLOUR_GREY]));
  expect(legendOf('intensity', cloud)).toBeNull();
});

describe('the streamed GPS time ramp', () => {
  function rig(mode: ColorMode) {
    const built: { first: Uint8Array; array: Float32Array }[] = [];
    const host = {
      buildPointMesh: (_p: Float32Array, colors: Uint8Array): PointMeshHandle => {
        const array = new Float32Array(colors.length);
        built.push({ first: colors.slice(), array });
        return { mesh: {}, material: {}, colorAttr: { array }, classAttr: null } as unknown as PointMeshHandle;
      },
      addStreamingMesh: () => undefined, removeStreamingMesh: () => undefined,
    } as unknown as Viewer;
    const source = { dataBounds: () => [0, 0, 0, 1, 1, 1] } as unknown as StreamingSource;
    const renderer = new StreamingRenderer(host, source, mode);
    const legend = () => legendOf(mode, null, { renderer, cloud: { renderOrigin: [0, 0, 0], dataBounds: () => [0, 0, 0, 1, 1, 1] } });
    return { renderer, built, legend };
  }
  const node = (depth: number, id: string) => ({ record: { id, key: { depth } } }) as unknown as StreamingNode;

  it('is not seeded by a node whose times are all flagged; a later, deeper node seeds it and repaints', () => {
    const { renderer, built, legend } = rig('gpsTime');
    renderer.onNodeReady(node(0, 'root'), timeChunk(TIMES, [T, T, T, T, T]));
    expect(renderer.colorRangesSeeded).toMatchObject({ elevation: true, gpsTime: false });
    expect(legend()).toBeNull();
    expect(new Set(built[0]!.first)).toEqual(new Set([UNSTATED_COLOUR_GREY]));

    renderer.onNodeReady(node(3, 'deep'), timeChunk([BASE, BASE + 10], null));
    expect(renderer.colorRanges).toMatchObject({ minGpsTime: BASE, maxGpsTime: BASE + 10 });
    expect(legend()!.spec.max).toBe(10);
    expect(rgbAt(built[1]!.first, 0)).not.toEqual(GREY);

    // A shallower node with times replaces the window, and the resident node is repainted.
    renderer.onNodeReady(node(1, 'mid'), timeChunk([BASE - 100, BASE + 100, 0], [0, 0, T]));
    expect(renderer.colorRanges).toMatchObject({ minGpsTime: BASE - 100, maxGpsTime: BASE + 100 });
    expect(legend()!.spec.max).toBe(200);
    expect(built[1]!.array.some((v) => v !== 0)).toBe(true);
    expect(rgbAt(built[2]!.first, 2)).toEqual(GREY);
    // Recolouring twice gives the same bytes, and nothing is left after a close.
    const cycle = (): number[][] => {
      renderer.setColorMode('elevation');
      renderer.setColorMode('gpsTime');
      return built.map((m) => [...m.array]);
    };
    expect(cycle()).toEqual(cycle());
    renderer.dispose();
    expect(renderer.residentMeshCount).toBe(0);
  });

  it('is seeded by a real zero', () => {
    const { renderer } = rig('gpsTime');
    renderer.onNodeReady(node(0, 'root'), timeChunk([0, 4], null));
    expect(renderer.colorRangesSeeded.gpsTime).toBe(true);
    expect(renderer.colorRanges).toMatchObject({ minGpsTime: 0, maxGpsTime: 4 });
  });

  it('holds the same rule for intensity', () => {
    const { renderer, legend } = rig('intensity');
    const I = ATTR_INTENSITY_INVALID;
    const chunk = (values: number[], invalid: number[]): DecodedChunk => ({
      pointCount: values.length, positions: new Float32Array(values.length * 3),
      intensity: Uint16Array.from(values), attributeInvalid: Uint8Array.from(invalid),
    });
    renderer.onNodeReady(node(0, 'root'), chunk([9, 9], [I, I]));
    expect(renderer.colorRangesSeeded.intensity).toBe(false);
    expect(legend()).toBeNull();
    renderer.onNodeReady(node(2, 'deep'), chunk([100, 300, 60000], [0, 0, I]));
    expect(renderer.colorRanges).toMatchObject({ minIntensity: 100, maxIntensity: 300 });
  });

  it('takes the window again from the seeding node when that node is decoded again', () => {
    const { renderer } = rig('gpsTime');
    const root = node(0, 'root');
    renderer.onNodeReady(root, timeChunk(TIMES, [T, 0, 0, T, T]));
    expect(renderer.colorRanges).toMatchObject({ minGpsTime: BASE + 1, maxGpsTime: BASE + 2 });
    renderer.onNodeEvicted(root);
    renderer.onNodeReady(root, timeChunk(TIMES, null));
    expect(renderer.colorRanges.maxGpsTime).toBe(BASE + 4);
  });
});

describe('a validity field that turns out not to be a flag', () => {
  async function run(notFlagIn: number | null) {
    const { buffer } = buildSyntheticCopc({
      center: [0, 0, 0], halfsize: 128,
      nodes: [{ key: [0, 0, 0, 0], pointCount: 4 }, { key: [1, 0, 0, 0], pointCount: 3 }, { key: [1, 1, 0, 0], pointCount: 2 }],
    });
    const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(buffer), 'flag.copc.laz');
    // Stands in for the Extra Bytes read: once a chunk reports the field, later ones are decoded without it.
    let dropped = 0;
    cloud.noteDecodedValidity = (_record, chunk) => { dropped |= chunk.validityNotFlag ?? 0; };
    Object.defineProperty(cloud, 'validityNotFlagBits', { get: () => dropped });
    const shown = new Map<number, DecodedChunk>();
    const decodes: number[] = [];
    const late: (() => void)[] = [];
    let asked = (): void => undefined;
    const thirdAsked = new Promise<void>((r) => { asked = r; });
    const scheduler = new StreamingScheduler(cloud, {
      decode: (_c, meta) => {
        const n = (meta as { pointCount: number }).pointCount;
        decodes.push(n);
        const chunk: DecodedChunk = {
          pointCount: n, positions: new Float32Array(n * 3), gpsTime: new Float64Array(n).fill(BASE),
          ...((dropped & T) === 0 && n !== notFlagIn ? { attributeInvalid: Uint8Array.from({ length: n }, (_, i) => (i === 0 ? T | ATTR_COLOUR_INVALID : 0)) } : {}),
          ...(n === notFlagIn ? { validityNotFlag: T } : {}),
        };
        // The third node is decoded before the finding and arrives after it.
        if (n === 2) return new Promise((r) => { late.push(() => r(chunk)); asked(); });
        return n === 3 ? thirdAsked.then(() => chunk) : Promise.resolve(chunk);
      },
    }, {
      onNodeReady: (node, d) => shown.set(node.record.pointCount, d),
      onNodeEvicted: (node) => shown.delete(node.record.pointCount),
    }, streamingBudgets('balanced', false));
    const view = { viewProjection: [1 / 256, 0, 0, 0, 0, 1 / 256, 0, 0, 0, 0, 1 / 256, 0, 0, 0, 0, 1], cameraPosition: [0, 0, 0] as [number, number, number] };
    for (let i = 0; i < 6; i++) { scheduler.update(view); await new Promise((r) => setTimeout(r, 0)); }
    late.splice(0).forEach((f) => f());
    for (let i = 0; i < 6; i++) { scheduler.update(view); await new Promise((r) => setTimeout(r, 0)); late.splice(0).forEach((f) => f()); }
    return { shown, decodes };
  }

  it('stops masking the nodes that were read before it was known', async () => {
    const { shown, decodes } = await run(3);
    expect([...shown.keys()].sort()).toEqual([2, 3, 4]);
    for (const [n, chunk] of shown) {
      for (let i = 0; i < n; i++) expect(measuredTimeAt(chunk.gpsTime, chunk.attributeInvalid, i)).toBe(BASE);
    }
    expect(decodes.filter((n) => n === 4)).toHaveLength(2); // read again once, from the kept bytes
    // The late node is corrected in place; its colour flag is untouched.
    expect(decodes.filter((n) => n === 2)).toHaveLength(1);
    expect(shown.get(2)!.attributeInvalid![0]).toBe(ATTR_COLOUR_INVALID);
  });

  it('keeps every mask and reads nothing again while the field holds flags only', async () => {
    const { shown, decodes } = await run(null);
    expect(decodes.sort()).toEqual([2, 3, 4]);
    for (const chunk of shown.values()) expect(measuredTimeAt(chunk.gpsTime, chunk.attributeInvalid, 0)).toBeUndefined();
  });
});

describe('a profile section', () => {
  const N = 10;
  const channels: ProfileSourceChannels = {
    gpsTime: Float64Array.from({ length: N }, (_, i) => (i < 2 ? 0 : BASE + i)),
    intensity: Uint16Array.from({ length: N }, (_, i) => (i === 0 ? 60000 : 100 + i)),
    rgb: new Uint8Array(N * 3).map((_, i) => i),
    // Row 0 has no time, intensity or colour; row 1 has a real time of zero.
    attributeInvalid: Uint8Array.from({ length: N }, (_, i) => (i === 0 ? 7 : 0)),
  };
  const section = (c: ProfileSourceChannels = channels) => {
    const b = new ProfileSectionBuilder();
    b.beginSource(0, c, N);
    for (let i = 0; i < N; i++) b.push(i, i, 100 + i, 0);
    return b.finish();
  };
  const row = (points: ReturnType<typeof section>, i: number, id: 'gpsTime' | 'intensity' | 'rgb') =>
    profileDetailRow(buildProfilePointDetail(points, i, { sources: [], verticalReference: 'orthometric' } as never)!, id)!;
  const csvColumn = (points: ReturnType<typeof section>, name: string): string[] => {
    const { csv } = buildProfileReturnsCsv(points, {
      measurementId: 'm', measurementName: 'A', a: [0, 0, 0], b: [10, 0, 0], up: [0, 0, 1], corridorHalfWidth: 1,
      verticalReference: 'orthometric', generatedAt: '2026-08-23T00:00:00.000Z', unitToMetres: 1, unitName: 'metre',
      sources: [{ slot: 0, layerId: 'node', layerName: 'node', classificationSource: 'none' }],
    });
    const lines = csv.trim().split('\n').map((l) => l.split(','));
    return lines.slice(1).map((l) => l[lines[0]!.indexOf(name)]!);
  };

  it('shows a flagged value as unknown in the point detail and keeps a real zero', () => {
    const points = section();
    for (const id of ['gpsTime', 'intensity', 'rgb'] as const) {
      expect(row(points, 0, id).known, id).toBe(false);
      expect(row(points, 1, id).known, id).toBe(true);
    }
    expect(Number(row(points, 1, 'gpsTime').value)).toBe(0);
  });

  it('leaves the cell blank in the CSV of a streamed node, and writes a real zero', () => {
    const points = section();
    expect(csvColumn(points, 'gps_time').slice(0, 3)).toEqual(['', '0', String(BASE + 2)]);
    expect(csvColumn(points, 'intensity').slice(0, 2)).toEqual(['', '101']);
    expect(csvColumn(points, 'r').slice(0, 2)).toEqual(['', '3']);
  });

  it('leaves the flagged values out of the ramp', () => {
    const out = new Uint8Array(N * 3);
    const r = colourProfileSection({ points: section(), mode: 'intensity', indices: Array.from({ length: N }, (_, i) => i) }, out);
    expect(r.legend.range!.trueMax).toBe(109);
    expect(rgbAt(out, 0)).toEqual([...PROFILE_UNKNOWN_COLOUR]);
  });

  it('reads every value when there is no mask, and ignores a mask of the wrong length', () => {
    for (const mask of [undefined, new Uint8Array(3).fill(7)]) {
      const points = section({ ...channels, attributeInvalid: mask });
      expect(row(points, 0, 'intensity').known).toBe(true);
      expect(csvColumn(points, 'gps_time')[0]).toBe('0');
    }
  });
});
