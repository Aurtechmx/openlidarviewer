/**
 * profileStationReads.test.ts: one station rebuilt from the returns it was
 * made from. The rebuild is checked against the sampler itself, station by
 * station, on the seam both read the scene through.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { accountForStation, StationReadsBuilder, type ProfileStationReads } from '../src/render/measure/profileStationReads';
import { createProfileSectionSeam, type ProfileSectionResult } from '../src/render/measure/profileSectionSeam';
import { buildProfileFrame } from '../src/render/measure/profileGeometry';
import { sampleProfile } from '../src/render/measure/profileSampler';
import { applyFileRead, readProfileFromFile } from '../src/app/profileFileRead';
import { fileReadRig } from './helpers/fileReadRig';
import { installFakeDom } from './support/measurePanelDom';
import type { ProfileChartSample, Vec3 } from '../src/render/measure/types';

type Seam = ReturnType<typeof createProfileSectionSeam>;
type Layer = ReturnType<Parameters<typeof createProfileSectionSeam>[0]['layers']> extends Iterable<infer L> ? L : never;

const A: Vec3 = [0, 0, 0], B: Vec3 = [30, 0, 0];
const FRAME = buildProfileFrame(A, B, [0, 0, 1]);

/** Reads with every return at one chainage, station 1 of 4 on a 30 m line. */
function reads(heights: number[], at = 10, extra: { cls?: number[]; withheld?: number[] | null } = {}): ProfileStationReads {
  const b = new StationReadsBuilder(FRAME);
  heights.forEach((h) => b.push(at, h, null));
  (extra.cls ?? []).forEach((c) => b.push(c, 99, 'class'));
  (extra.withheld ?? []).forEach((c) => b.push(c, 99, 'withheld'));
  return b.finish(extra.withheld !== null);
}
const chart = (height: number, count: number | undefined, index = 1): ProfileChartSample[] =>
  [0, 10, 20, 30].map((distance, i) => (i === index ? { distance, height, ...(count === undefined ? {} : { count }) } : { distance, height: Number.NaN, count: 0 }));

describe('accountForStation', () => {
  it('gives 3.5 for heights 2, 4, 10 and 16 at percentile 25, between 2 and 4', () => {
    // By hand: 0.25 x 3 = 0.75, so 2 + 0.75 x (4 - 2) = 3.5.
    const positions = Float32Array.from([10, 0, 16, 10, 0, 2, 10, 0, 10, 10, 0, 4]);
    const sampled = sampleProfile({ a: A, b: B, up: [0, 0, 1], positions, samples: 4, bandWidth: 1, groundPercentile: 25 });
    expect(sampled[1]).toEqual({ distance: 10, height: 3.5, count: 4 });
    const got = accountForStation(sampled, 1, 25, FRAME, reads([16, 2, 10, 4], 10, { cls: [10, 11, 20], withheld: [9] }));
    expect(got).toEqual({ state: 'used', members: [0, 1, 2, 3], between: [{ rank: 1, height: 2 }, { rank: 2, height: 4 }], leftByClass: 2, withheld: 1 });
  });

  it('names one return when the percentile lands on it', () => {
    expect(accountForStation(chart(4, 5), 1, 25, FRAME, reads([10, 2, 4, 16, 20])).between).toEqual([{ rank: 2, height: 4 }, { rank: 2, height: 4 }]);
    expect(accountForStation(chart(7, 1), 1, 25, FRAME, reads([7])).between).toEqual([{ rank: 1, height: 7 }, { rank: 1, height: 7 }]);
  });

  it('says a station has no returns, with what was left out of it', () => {
    expect(accountForStation(chart(Number.NaN, 0), 1, 25, FRAME, reads([], 10, { cls: [10], withheld: null })))
      .toEqual({ state: 'empty', members: [], between: null, leftByClass: 1, withheld: null });
  });

  it('does not state a station whose height, count or percentile does not come back exactly', () => {
    const four = reads([2, 4, 10, 16]);
    for (const [why, samples, percentile, of] of [
      ['another height', chart(3.5 + 1e-9, 4), 25, four],
      ['another count', chart(3.5, 5), 25, four],
      ['no recorded count', chart(3.5, undefined), 25, four],
      ['another percentile', chart(3.5, 4), 50, four],
      ['no recorded percentile', chart(3.5, 4), null, four],
      ['a height with no returns', chart(3.5, 0), 25, reads([])],
      ['returns where the station has none', chart(Number.NaN, 0), 25, four],
    ] as const) expect(accountForStation(samples, 1, percentile, FRAME, of).state, why).toBe('unstated');
    expect(accountForStation(chart(3.5, 4), 1, 25, FRAME, four).state, 'control').toBe('used');
  });

  it('leaves the returns past the line ends out of the end stations', () => {
    for (const [index, on, past] of [[0, 0, -0.5], [3, 30, 30.5]] as const) {
      const b = new StationReadsBuilder(FRAME);
      for (const h of [2, 4, 10, 16]) b.push(on, h, null);
      b.push(past, 1, null);
      b.push(past, 1, 'class');
      expect(accountForStation(chart(3.5, 4, index), index, 25, FRAME, b.finish(true))).toMatchObject({ state: 'used', leftByClass: 0 });
    }
  });
});

/** Every station of a series accounted for from the section over the same corridor. */
function accounts(samples: readonly ProfileChartSample[], percentile: number, section: ProfileSectionResult) {
  return samples.map((_, i) => accountForStation(samples, i, percentile, section.frame, section.stationReads!));
}

function layer(id: string, seed: number, opts: { classes?: boolean; flags?: boolean; placement?: Vec3; scale?: number } = {}): Layer {
  const n = 4000, positions = new Float32Array(n * 3), k = opts.scale ?? 1;
  let s = seed;
  const rnd = (): number => ((s = (s * 16807) % 2147483647) / 2147483647);
  const p = opts.placement ?? [0, 0, 0];
  for (let i = 0; i < n; i++) positions.set([(rnd() * 34 - 2) * k - p[0], (rnd() * 4 - 2) * k - p[1], (rnd() * 3 + 100) * k - p[2]], i * 3);
  const classification = Uint8Array.from({ length: n }, () => [2, 1, 5, 7][Math.floor(rnd() * 4)]!);
  const classificationFlags = Uint8Array.from({ length: n }, () => (rnd() < 0.1 ? 4 : 0));
  return {
    id, positions, bounds: null, mesh: { visible: true }, locked: false, compatibility: 'verified', mounted: true,
    channels: { ...(opts.classes === false ? {} : { classification }), ...(opts.flags === false ? {} : { classificationFlags }) },
    placement: opts.placement ? { sourceToProject: opts.placement } : null,
  } as unknown as Layer;
}

function scene(layers: Layer[]): Seam {
  return createProfileSectionSeam({ layers: () => layers, residentNodes: () => [], streamingMayCombine: () => false, worldUp: () => [0, 0, 1], streamingCoverage: () => null });
}

describe('stations read through the seam', () => {
  const OFF: Vec3 = [1234.5678901, -987.6543211, 55.0123457];
  for (const [name, layers, a, b] of [
    ['one classed layer', () => [layer('one', 11)], [0.1, 0.05, 100], [30.3, 0.4, 100]],
    ['one layer without classes', () => [layer('one', 12, { classes: false })], [0.1, 0.05, 100], [30.3, 0.4, 100]],
    ['three layers, one placed and one without classes', () => [layer('one', 13), layer('two', 14, { placement: OFF }), layer('three', 15, { classes: false })], [0.1, 0.05, 100], [30.3, 0.4, 100]],
    ['coordinates in feet', () => [layer('one', 16, { scale: 1 / 0.3048 })], [0.3, 0.2, 328], [99.1, 1.2, 328]],
  ] as const) {
    it(`accounts for every station exactly: ${name}`, () => {
      const seam = scene(layers());
      const series = seam.sampleSeries([...a], [...b], { corridorWidth: 1.5, sampleCount: 64 })!;
      const section = seam.section({ a: [...a], b: [...b], corridorWidth: 1.5, stationReads: true })!;
      const got = accounts(series.samples, series.groundPercentile, section);
      expect(got.map((g) => g.state)).toEqual(series.samples.map((s) => (s.count! > 0 ? 'used' : 'empty')));
      expect(got.map((g) => g.members.length)).toEqual(series.samples.map((s) => s.count));
      expect(got.reduce((t, g) => t + g.withheld!, 0)).toBe(section.stationReads!.withheld!.length);
      expect(got.reduce((t, g) => t + g.withheld!, 0)).toBeGreaterThan(0);
      expect(got.some((g) => g.leftByClass > 0)).toBe(name !== 'one layer without classes');
    });
  }

  it('does not know the Withheld count when a source carries no flags, and refuses after a layer is hidden', () => {
    const layers = [layer('one', 21), layer('two', 22, { flags: false })];
    const seam = scene(layers);
    const series = seam.sampleSeries(A, B, { corridorWidth: 1.5 })!;
    const both = seam.section({ a: A, b: B, corridorWidth: 1.5, stationReads: true })!;
    expect(accounts(series.samples, 25, both)[5]).toMatchObject({ state: 'used', withheld: null });
    const key = seam.sourcesKey();
    layers[1]!.mesh.visible = false;
    expect(seam.sourcesKey()).not.toBe(key);
    const one = seam.section({ a: A, b: B, corridorWidth: 1.5, stationReads: true })!;
    expect(accounts(series.samples, 25, one)[5]!.state).toBe('unstated');
  });

  it('holds no station reads unless asked, and the section is the same either way', () => {
    const seam = scene([layer('one', 31, { placement: OFF })]);
    const plain = seam.section({ a: A, b: B, corridorWidth: 1.5, independent: true })!;
    const { stationReads, ...rest } = seam.section({ a: A, b: B, corridorWidth: 1.5, independent: true, stationReads: true })!;
    expect(plain.stationReads).toBeUndefined();
    expect(stationReads).toBeDefined();
    expect(rest).toEqual(plain);
  });
});

describe('stations of a profile read from the file', () => {
  beforeAll(() => { installFakeDom({ ns: true }); });

  it('accounts for every station of the read, with the Withheld records the file holds there', async () => {
    const r = await fileReadRig();
    const held = (await readProfileFromFile(r.ports, { id: 'p1', signal: new AbortController().signal }))!;
    expect(applyFileRead(r.ports, 'p1', held)).toBe(true);
    const ask = { a: r.a, b: r.b, corridorWidth: r.measure.profileCorridorOf(r.m()), stationReads: true };
    const section = r.seam.section(ask)!;
    const samples = r.m().profileChart!;
    const got = accounts(samples, r.m().profileGroundPercentile!, section);
    expect(got.map((g) => g.state)).toEqual(samples.map((s) => (s.count! > 0 ? 'used' : 'empty')));
    expect(held.record.withheld).toBeGreaterThan(0);
    expect(held.withheldChainage).toHaveLength(held.record.withheld);
    expect(got.reduce((t, g) => t + g.withheld!, 0)).toBe(section.stationReads!.withheld!.length);
    // Nothing of it reaches the record a session or a receipt carries.
    expect(Object.keys(held.record).sort()).toEqual(['inCorridor', 'nodes', 'readAt', 'sourceName', 'tested', 'withheld']);
    // A read that did not note them all says so.
    const { withheldChainage: _w, ...without } = held;
    r.seam.holdFileRead(without);
    expect(r.seam.section(ask)!.stationReads!.withheld).toBeNull();
  });
});
