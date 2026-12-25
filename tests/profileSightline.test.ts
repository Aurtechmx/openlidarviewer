/** The line-of-sight tool on a terrain result: when it runs, which surface it reads, and what makes a result stale. */
import { describe, expect, it, vi } from 'vitest';
import { readSightline, sightlineRefusal, type SightlineChoices } from '../src/app/profileSightline';
import type { ProfileTerrainRef } from '../src/app/profileSheetExtras';
import { resolvedFromCrsInfo, type ResolvedCrs } from '../src/geo/CoordinateTypes';
import type { CrsInfo } from '../src/io/crs';
import type { AnalysedBasis } from '../src/terrain/export/analysedBasis';
import { traceVisibility, type VisibilityRequest } from '../src/terrain/profileVisibility';
import { sightlineHeadline } from '../src/render/measure/profileSightlineDisplay';
import { analyseContours } from '../src/terrain/contour/analyseContours';
import { noiseScene, OPEN_NOISE, sceneReturns, type SceneReturn } from './helpers/noiseSurfaceScene';

const utm = (over: Partial<CrsInfo> = {}): ResolvedCrs => resolvedFromCrsInfo({
  source: 'wkt', name: 'WGS 84 / UTM zone 10N', epsg: 32610, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false, verticalUnitToMetres: 1, ...over,
}, 'las-vlr')!;

interface World { a: [number, number, number]; b: [number, number, number]; terrain: ProfileTerrainRef | null; crs: ResolvedCrs | undefined; datum: number | null }

function world(over: Partial<World> = {}, extra: readonly SceneReturn[] = [], opts: Parameters<typeof noiseScene>[1] = {}): World {
  return { a: [2.5, 4.5, 100], b: [17.5, 4.5, 100], terrain: { result: noiseScene(extra, opts), sceneUpAxis: 'z' }, crs: utm(), datum: 0, ...over };
}
const sceneOf = (w: World) => ({
  profile: () => ({ a: w.a, b: w.b, corridorWidth: 1 }),
  terrain: () => w.terrain,
  crs: () => w.crs,
  heightDatum: () => w.datum,
});
const CHOICES: SightlineChoices = { observerOffsetM: 2, targetOffsetM: 2, observerSurface: 'bare-earth', targetSurface: 'bare-earth', obstruction: 'bare-earth' };
const TOP: SightlineChoices = { ...CHOICES, obstruction: 'top' };
const direct = (r: VisibilityRequest) => Promise.resolve(traceVisibility(r));

async function read(w: World, choices = CHOICES) {
  const r = await readSightline(sceneOf(w), 'p', choices, new AbortController().signal, direct);
  if (!r || 'refusal' in r) throw new Error(r ? r.refusal : 'cancelled');
  return r;
}
async function refused(w: World, choices = CHOICES): Promise<string> {
  const r = await readSightline(sceneOf(w), 'p', choices, new AbortController().signal, direct);
  if (!r || !('refusal' in r)) throw new Error('not refused');
  return r.refusal;
}
/** A line over the 3 m roof, which starts at x = 8.5: the grid's cells run from half to half. */
const OVER_ROOF: Partial<World> = { a: [2.5, 10.5, 100], b: [17.5, 10.5, 100] };

describe('the surface read', () => {
  it('open ground clears by 2 m on bare earth and on the top surface', async () => {
    for (const choices of [CHOICES, TOP]) {
      const { sightline } = await read(world(), choices);
      expect(sightline.trace.status).toBe('clear');
      expect(sightline.trace.lengthM).toBe(15);
      expect(sightline.trace.minClearanceM).toBe(2);
      expect(sightline.observer).toEqual({ surface: 'bare-earth', baseM: 100, offsetM: 2 });
      expect(sightline.cellM).toBe(1);
    }
  });

  it('a roof blocks by 1 m on the top surface and leaves bare earth clear', async () => {
    const top = await read(world(OVER_ROOF), TOP);
    expect(top.sightline.trace.status).toBe('blocked');
    expect(top.sightline.trace.firstBlocker).toMatchObject({ clearanceM: -1, obstructionM: 103, enterM: 6 });
    const bare = await read(world(OVER_ROOF));
    expect(bare.sightline.trace).toMatchObject({ status: 'clear', minClearanceM: 2 });
  });

  it('a cell with no ground return is unknown, not clear', async () => {
    const { sightline } = await read(world({ a: [2.5, 15.9, 100], b: [18.5, 15.9, 100] }));
    expect(sightline.trace.status).toBe('unknown');
    expect(sightline.trace.intervals.map((i) => [i.fromM, i.toM, i.state, i.gaps])).toEqual([[0, 13, 'clear', []], [13, 14, 'unknown', ['interpolated']], [14, 16, 'clear', []]]);
  });

  it('a noise return does not block the top surface, and the note counts it', async () => {
    const w = world({ a: [0.5, 2.5, 100], b: [17.5, 2.5, 100] }, [OPEN_NOISE]);
    const { sightline } = await read(w, TOP);
    expect(sightline.trace.status).toBe('clear');
    expect(sightline.notes).toEqual(['top surface: 1 return classed as noise (7, 18) left out']);
  });

  it('without classes every return is kept and the note says so', async () => {
    const w = world({ a: [0.5, 2.5, 100], b: [17.5, 2.5, 100] }, [OPEN_NOISE], { classes: false });
    const { sightline } = await read(w, TOP);
    expect(sightline.trace.status).toBe('blocked');
    expect(sightline.notes[0]).toBe('top surface: every return is kept. The points read have no classes, so noise cannot be told apart.');
  });

  it('a result with no record of noise refuses the top surface and still reads bare earth', async () => {
    const w = world();
    const { surface: _gone, ...rest } = w.terrain!.result;
    w.terrain = { ...w.terrain!, result: rest as unknown as ProfileTerrainRef['result'] };
    expect(await refused(w, TOP)).toBe('The top surface cannot be used. This result does not record whether noise returns were read. Run the analysis again.');
    expect((await read(w)).sightline.trace.status).toBe('clear');
  });

  it('an end can stand on the top surface', async () => {
    const { sightline } = await read(world({ a: [10.5, 10.5, 103], b: [17.5, 10.5, 100] }), { ...TOP, observerSurface: 'top' });
    expect(sightline.observer).toEqual({ surface: 'top', baseM: 103, offsetM: 2 });
    expect(sightline.trace.startZM).toBe(105);
    expect(sightline.target).toEqual({ surface: 'bare-earth', baseM: 100, offsetM: 2 });
  });

  it('each end stands on its own surface', async () => {
    const { sightline } = await read(world({ a: [17.5, 10.5, 100], b: [10.5, 10.5, 103] }), { ...TOP, targetSurface: 'top' });
    expect(sightline.observer).toEqual({ surface: 'bare-earth', baseM: 100, offsetM: 2 });
    expect(sightline.target).toEqual({ surface: 'top', baseM: 103, offsetM: 2 });
    expect([sightline.trace.startZM, sightline.trace.endZM]).toEqual([102, 105]);
  });

  it('an end over a cell with no measured ground is unknown', async () => {
    const { sightline } = await read(world({ a: [15.9, 15.9, 100] }));
    expect(sightline.trace).toMatchObject({ status: 'unknown', reason: 'start-base' });
    expect(sightline.observer.baseM).toBeNull();
  });

  it('cells outside a drawn area are masked', async () => {
    const w = world();
    const { dtm } = w.terrain!.result;
    const selection = new Uint8Array(dtm.cols * dtm.rows).fill(1);
    for (let r = 0; r < dtm.rows; r++) selection[r * dtm.cols + 9] = 0;
    w.terrain = { ...w.terrain!, result: { ...w.terrain!.result, dtm: { ...dtm, selection } } };
    for (const choices of [CHOICES, TOP]) {
      const { trace } = (await read(w, choices)).sightline;
      expect(trace.status).toBe('unknown');
      expect(trace.intervals.find((i) => i.state === 'unknown')!.gaps).toEqual(['masked']);
    }
  });

  it('reads only the part of the grid round the line', async () => {
    const trace = vi.fn(direct);
    await readSightline(sceneOf(world({ a: [2.5, 4.5, 0], b: [5.5, 4.5, 0] })), 'p', CHOICES, new AbortController().signal, trace);
    const { surface } = trace.mock.calls[0]![0];
    expect([surface.cols, surface.rows]).toEqual([6, 3]);
    expect([surface.originX, surface.originY]).toEqual([1.5, 3.5]);
  });
});

describe('surfaces that leave returns out', () => {
  const basis = (over: Partial<AnalysedBasis>): AnalysedBasis => ({ analysedPointCount: 1, declaredPointCount: 1, coverage: 'full', ...over } as AnalysedBasis);
  const cases: [string, Partial<AnalysedBasis>, RegExp][] = [
    ['a clip box', { clip: { kept: 1, total: 2, mode: 'keep-inside' } }, /clip box/],
    ['a height range', { area: { complete: true, heightRange: [0, 1] } as never }, /height limit/],
    ['an unfinished area read', { area: { complete: false } as never }, /could not be read/],
    ['a truncated file', { coverage: 'partial' }, /truncated/],
    ['a stream still loading', { coverage: 'resident-only' }, /stream was not loaded/],
  ];
  it.each(cases)('%s never reads clear on either surface', async (_name, over, why) => {
    for (const choices of [CHOICES, TOP]) {
      const w = world();
      w.terrain = { ...w.terrain!, basis: basis(over) };
      const { sightline } = await read(w, choices);
      expect(sightline.trace).toMatchObject({ status: 'unknown', reason: 'surface-limited' });
      expect(sightline.limit).toMatch(why);
    }
  });

  it('a sample of the points leaves the top surface unknown and bare earth noted', async () => {
    const w = world();
    w.terrain = { ...w.terrain!, basis: basis({ coverage: 'sampled' }) };
    expect((await read(w, TOP)).sightline.trace.reason).toBe('surface-limited');
    const bare = (await read(w)).sightline;
    expect(bare.trace.status).toBe('clear');
    expect(bare.notes).toEqual(['bare earth comes from a sample of the points']);
  });

  it('a drawn area read in full is not a sample: the top surface can be clear and bare earth has no note', async () => {
    // What a drawn-area run records: coverage 'sampled', no height range, every point inside read.
    const area = { complete: true, pointsInside: 415, pointsUsed: 415 } as never;
    const w = world();
    w.terrain = { ...w.terrain!, basis: basis({ coverage: 'sampled', area }) };
    const top = (await read(w, TOP)).sightline;
    expect(top.trace).toMatchObject({ status: 'clear', reason: null, minClearanceM: 2 });
    expect(top.limit).toBeNull();
    const bare = (await read(w)).sightline;
    expect(bare.trace.status).toBe('clear');
    expect(bare.notes).toEqual([]);
    expect((await read(w, { ...TOP, observerOffsetM: 0, targetOffsetM: 0 })).sightline.trace.status).toBe('grazing');
    w.terrain = { ...w.terrain!, basis: basis({ coverage: 'sampled', area: { complete: false, pointsInside: 415, pointsUsed: 300 } as never }) };
    expect((await read(w, TOP)).sightline.trace.reason).toBe('surface-limited');
  });

  it('an end on a sampled top surface leaves a blocker unconfirmed and states the sample', async () => {
    // A 102.5 m bank stands on the line. The observer's cell holds a roof at 103 m that a sample can miss.
    const bank = (roof: boolean): ProfileTerrainRef['result'] => {
      const pts = sceneReturns([]).filter((p) => roof || p[3] !== 6).map(([x, y, z, c]) => [x, y, x === 14.5 ? 102.5 : z, c] as const);
      return analyseContours(pts.map(([x, y, z]) => ({ x, y, z })), { cellSizeM: 1, crs: 'EPSG:32610', verticalUnitToMetres: 1, classification: Uint8Array.from(pts, (p) => p[3]) });
    };
    const line: Partial<World> = { a: [10.6, 10.6, 103], b: [17.6, 10.6, 100] };
    for (const [choices, ends] of [[{ ...CHOICES, observerSurface: 'top' }, line], [{ ...CHOICES, targetSurface: 'top' }, { a: line.b!, b: line.a! }]] as const) {
      const full = (await read(world({ ...ends, terrain: { result: bank(true), sceneUpAxis: 'z' } }), choices)).sightline;
      expect(full.trace.status).toBe('clear');
      expect(full.endLimits).toEqual([]);
      const { sightline } = await read(world({ ...ends, terrain: { result: bank(false), sceneUpAxis: 'z', basis: basis({ coverage: 'sampled' }) } }), choices);
      expect(sightline.trace).toMatchObject({ status: 'unknown', reason: 'base-limited' });
      expect(sightline.trace.firstBlocker!.clearanceM).toBeCloseTo(-0.5, 6);
      expect(sightline.limit).toBeNull();
      expect(sightline.endLimits).toEqual(['the top surface was built from a sample of the points, so a higher return may be missing']);
      expect(sightlineHeadline(sightline)).toMatch(/^Unknown\. A cell read is above the ray, but an end of the line stands on the top surface/);
    }
  });

  it('a blocked result and a gap both state what the grid leaves out', async () => {
    const clip = { clip: { kept: 1, total: 2, mode: 'keep-inside' } } as Partial<AnalysedBasis>;
    const roof = world(OVER_ROOF);
    roof.terrain = { ...roof.terrain!, basis: basis(clip) };
    const blocked = (await read(roof, TOP)).sightline;
    expect(blocked.trace.status).toBe('blocked');
    expect(blocked.endLimits).toEqual([]); // the same reason is not listed twice
    expect(sightlineHeadline(blocked)).toMatch(/The terrain was analysed under a clip box, which leaves returns out\.$/);
    const gap = world({ a: [2.5, 15.9, 100], b: [18.5, 15.9, 100] });
    gap.terrain = { ...gap.terrain!, basis: basis({ coverage: 'resident-only' }) };
    const unknown = (await read(gap)).sightline;
    expect(unknown.trace.reason).toBe('gap');
    expect(sightlineHeadline(unknown)).toMatch(/The terrain was analysed while part of the stream was not loaded\.$/);
  });

  it('a limited surface can still block', async () => {
    const w = world(OVER_ROOF);
    w.terrain = { ...w.terrain!, basis: basis({ coverage: 'resident-only' }) };
    expect((await read(w, TOP)).sightline.trace.status).toBe('blocked');
  });
});

describe('refusals', () => {
  it('states each reason, and the same one before the run', async () => {
    const cases: [Partial<World>, RegExp][] = [
      [{ terrain: null }, /Run terrain analysis/],
      [{ crs: undefined }, /no confirmed projected/],
      [{ crs: utm({ isGeographic: true, linearUnit: 'unknown', epsg: 4326, name: 'WGS 84' }) }, /no confirmed projected/],
      [{ crs: utm({ epsg: 3857, name: 'WGS 84 / Pseudo-Mercator' }) }, /Mercator/],
      [{ crs: { ...utm(), verticalAxisDown: true } }, /depth|down/i],
      [{ b: [2.5, 4.5, 130] }, /same place in plan/],
      [{ b: [60, 4.5, 100] }, /outside the terrain grid/],
    ];
    for (const [over, why] of cases) {
      const w = world(over);
      expect(sightlineRefusal(sceneOf(w), 'p')).toMatch(why);
      expect(await refused(w)).toMatch(why);
    }
    expect(sightlineRefusal(sceneOf(world()), 'p')).toBeNull();
    expect(sightlineRefusal({ ...sceneOf(world()), profile: () => null }, 'p')).toMatch(/no two endpoints/);
  });

  it('a height that is empty, negative or not finite', async () => {
    for (const v of [Number.NaN, -1, Infinity]) {
      expect(await refused(world(), { ...CHOICES, observerOffsetM: v })).toBe('Heights must be numbers of 0 m or more.');
      expect(await refused(world(), { ...CHOICES, targetOffsetM: v })).toBe('Heights must be numbers of 0 m or more.');
    }
  });
});

describe('units and frames', () => {
  it('a scan in feet is read in metres, and an unnamed height unit is stated', async () => {
    const ft = 0.3048;
    const { verticalUnitToMetres: _none, ...info } = { ...utm({ linearUnit: 'foot', linearUnitToMetres: ft }) } as ResolvedCrs & { verticalUnitToMetres?: number };
    const { sightline } = await read(world({ crs: info }));
    expect(sightline.trace.lengthM).toBeCloseTo(15 * ft, 12);
    expect(sightline.observer.baseM).toBeCloseTo(100 * ft, 9);
    expect(sightline.notes).toContain('the scan names no height unit, so heights are read in the horizontal unit');
  });

  it('a Y-up scene is read in the plan frame of its grid', async () => {
    // Plan (x, y) = (scene x, minus scene z).
    const w = world({ a: [2.5, 100, -4.5], b: [17.5, 100, -4.5] });
    w.terrain = { ...w.terrain!, sceneUpAxis: 'y' };
    expect((await read(w)).sightline.trace).toMatchObject({ status: 'clear', lengthM: 15 });
  });

  it('with no shared vertical origin the elevations are marked', async () => {
    expect((await read(world({ datum: null }))).sightline).toMatchObject({ datum: 0, onDatum: false });
    expect((await read(world({ datum: 7 }))).sightline).toMatchObject({ datum: 7, onDatum: true });
  });
});

describe('a result holds only while its inputs do', () => {
  it('is stale once the line, the grid, the frame or the scan changes', async () => {
    const changes: [(w: World) => void, RegExp][] = [
      [(w) => { w.b = [16.5, 4.5, 100]; }, /line changed/],
      [(w) => { w.terrain = { ...w.terrain!, result: noiseScene([]) }; }, /grid changed/],
      [(w) => { w.terrain = null; }, /Run terrain analysis/],
      [(w) => { w.datum = 3; }, /coordinate system or height/],
      [(w) => { w.crs = utm({ linearUnit: 'foot', linearUnitToMetres: 0.3048 }); }, /coordinate system or height/],
      [(w) => { w.crs = undefined; }, /no confirmed projected/],
    ];
    for (const [change, why] of changes) {
      const w = world();
      const run = await read(w);
      expect(run.stale()).toBeNull();
      change(w);
      expect(run.stale()).toMatch(why);
    }
  });

  it('a change while the worker runs gives no result', async () => {
    const w = world();
    const r = await readSightline(sceneOf(w), 'p', CHOICES, new AbortController().signal, (q) => { w.b = [9.5, 4.5, 100]; return direct(q); });
    expect(r).toEqual({ refusal: 'No result: the inputs changed while the line was read. The line changed.' });
  });

  it('a cancelled run gives no result', async () => {
    const stop = new AbortController();
    expect(await readSightline(sceneOf(world()), 'p', CHOICES, stop.signal, (q) => { stop.abort(); return direct(q); })).toBeNull();
    expect(await readSightline(sceneOf(world()), 'p', CHOICES, new AbortController().signal, () => Promise.resolve(null))).toBeNull();
  });
});
