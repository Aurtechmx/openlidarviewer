/**
 * profileStationView.test.ts: a station picked in the Profile Workbench, from
 * the pointer and the keyboard to the words and the marks, over a real section
 * of a real seam.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { presentWorkbenchSection, type WorkbenchPointerHandlers, type WorkbenchSectionScene } from '../src/app/profileWorkbenchSection';
import { stationText, type StationUnits } from '../src/app/profileStationView';
import { COMPARISON_WATCH_MS } from '../src/app/groundComparisonWatch';
import { createProfileSectionSeam, type ProfileSeamLayer } from '../src/render/measure/profileSectionSeam';
import type { ProfileWorkbenchStations } from '../src/ui/ProfileWorkbench';
import type { ProfileChartSample, Vec3 } from '../src/render/measure/types';

const W = 640, H = 320;

/** A canvas that keeps its listeners and counts its filled boxes. */
function canvas() {
  const rects: { x: number; y: number; w: number; h: number; colour: string }[] = [];
  const keys: ((ev: unknown) => void)[] = [];
  const ctx = new Proxy({ fillStyle: '' } as Record<string, unknown>, {
    get: (t, k: string) => {
      if (k === 'fillRect') return (x: number, y: number, w: number, h: number) => { rects.push({ x, y, w, h, colour: String(t.fillStyle) }); };
      if (k === 'clearRect') return () => { rects.length = 0; };
      if (k === 'measureText') return () => ({ width: 10 });
      return k in t ? t[k] : () => {};
    },
    set: (t, k: string, v) => { t[k] = v; return true; },
  });
  return {
    width: 0, height: 0, clientWidth: W, clientHeight: H, getContext: () => ctx, rects, keys,
    addEventListener: (type: string, fn: (ev: unknown) => void) => { if (type === 'keydown') keys.push(fn); },
    removeEventListener: (_t: string, fn: (ev: unknown) => void) => { const i = keys.indexOf(fn); if (i >= 0) keys.splice(i, 1); },
  };
}

const A: Vec3 = [0, 0, 0];

/**
 * A 30 m line with four stations. Station 2 (at 10 m) holds heights 2, 4, 10
 * and 16, a vegetation return and a Withheld one; station 3 holds nothing used.
 */
function dock(over: { scale?: number; metres?: number | null; datum?: number; noClasses?: boolean; second?: boolean; end?: Vec3; streamed?: boolean; fileRead?: boolean; far?: boolean } = {}) {
  const k = over.scale ?? 1;
  const pts: [number, number, number, number][] = [ // x, z, class, flags
    [0, 5, 2, 0], [-0.4, 1, 2, 0],
    [9.8, 16, 2, 0], [10, 2, 2, 0], [10.1, 10, 2, 0], [10.3, 4, 1, 0], [10, 30, 5, 0], [10, 1, 2, 4],
    [20, 25, 5, 0],
    [30, 8, 2, 0], [30.4, 1, 2, 0],
  ];
  const layerOf = (id: string, rows: typeof pts): ProfileSeamLayer => ({
    id, bounds: null, mesh: { visible: true }, locked: false, compatibility: 'verified', mounted: true, placement: null,
    positions: Float32Array.from(rows.flatMap(([x, z]) => [x * k, 0, z * k])),
    channels: {
      ...(over.noClasses ? {} : { classification: Uint8Array.from(rows, (r) => r[2]) }),
      classificationFlags: Uint8Array.from(rows, (r) => r[3]),
    },
  } as unknown as ProfileSeamLayer);
  const layers = [layerOf('one', pts)];
  if (over.second) layers.push(layerOf('two', [[over.far ? 500 : 10, 3, 2, 0]]));
  const node = over.streamed ? layers.splice(0, 1).map((l) => ({ key: '0-0-0-0', positions: l.positions, channels: l.channels })) as never[] : [];
  const seam = createProfileSectionSeam({ layers: () => layers, residentNodes: () => node, streamingMayCombine: (n) => over.streamed === true && n === 0, worldUp: () => [0, 0, 1], streamingCoverage: () => null });
  const state = {
    line: { a: A, b: over.end ?? [30 * k, 0, 0] as Vec3, corridorWidth: 1 * k },
    samples: [] as ProfileChartSample[], percentile: 25 as number | null, system: 'metric' as 'metric' | 'imperial',
  };
  const sample = () => { state.samples = seam.sampleSeries(state.line.a, state.line.b, { corridorWidth: state.line.corridorWidth, sampleCount: 4, groundPercentile: state.percentile })!.samples; };
  sample();
  const said: (string | null)[] = [];
  let bound: Parameters<ProfileWorkbenchStations['bind']>[0] = null;
  const plot = canvas(), marks = canvas();
  const panel = { canvas: marks, bind: (h: typeof bound) => { bound = h; h?.toggle(true); }, say: (t: string | null) => { said.push(t); } } as unknown as ProfileWorkbenchStations;
  const pointers: WorkbenchPointerHandlers[] = [];
  let resized = (): void => {};
  const metres = over.metres === undefined ? 1 : over.metres;
  const scene: WorkbenchSectionScene = {
    profile: () => state.line,
    sectionChunks: (r) => seam.sectionChunks(r),
    stations: () => ({ samples: state.samples, percentile: state.percentile }),
    sourcesKey: () => seam.sourcesKey(), sourceHidden: (id) => seam.sourceHidden(id),
    ...(over.fileRead === undefined ? {} : { fileReadOffered: () => over.fileRead! }),
    metresPerUnit: () => metres, unitSystem: () => state.system,
    verticalScale: () => ({ toMetres: metres, assumed: false }),
    devicePixelRatio: () => 1, scheduleSlice: (run) => run(), now: () => 0,
    observeCanvasSize: (_c, on) => { resized = on; return () => {}; },
    observePointer: (_c, h) => { pointers.push(h); return () => { pointers.splice(pointers.indexOf(h), 1); }; },
    heightDatum: () => over.datum ?? 0,
  };
  let controls!: Parameters<NonNullable<NonNullable<Parameters<typeof presentWorkbenchSection>[3]>['onControls']>>[0];
  const dispose = presentWorkbenchSection({
    canvas: plot as unknown as HTMLCanvasElement, stations: panel, setScope: () => {}, setGroundBasis: () => {}, setStatus: () => {}, setDetail: () => {},
  }, 'p1', scene, { onControls: (c) => { controls = c; } });
  return {
    state, layers, sample, marks, plot, dispose, controls, resize: () => resized(), pointers,
    last: () => said[said.length - 1], said,
    step: (by: 1 | -1) => bound!.step(by), toggle: (on: boolean) => bound!.toggle(on), bound: () => bound,
    click: (x: number, y = H / 2) => pointers.forEach((p) => p.click(x, y)),
    move: (x: number) => pointers.forEach((p) => p.move(x, 10)),
    key: (key: string) => { let stopped = false; plot.keys.slice().forEach((f) => f({ key, preventDefault: () => { stopped = true; } })); return stopped; },
    returnMarks: () => marks.rects.filter((r) => r.w === 4 && r.h === 4),
  };
}

const SECOND = 'Station 2 of 4 at 0+010.00. Height (datum unknown) 3.500 m: percentile 25 of 4 returns, between 2.000 (rank 1) and 4.000 (rank 2), ranked from the smallest height. Left out: 1 by class, 1 Withheld.';

describe('a picked station', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('is stated and marked from a click at its chainage', () => {
    const d = dock();
    d.click(W * (10.4 / 30.8)); // the plot spans -0.4 to 30.4 m, less its margins
    expect(d.last()).toBe(SECOND);
    expect(d.returnMarks()).toHaveLength(4);
    d.dispose();
  });

  it('is stepped to with the buttons and with Page Down and Page Up, and stops at the ends', () => {
    const d = dock();
    d.step(1);
    // The return before the line start is in the corridor and feeds no station.
    expect(d.last()).toBe('Station 1 of 4 at 0+000.00. Height (datum unknown) 5.000 m: percentile 25 of 1 return, the height at rank 1, ranked from the smallest height. Left out: 0 by class, 0 Withheld.');
    expect(d.key('PageDown')).toBe(true);
    expect(d.last()).toBe(SECOND);
    d.step(1);
    expect(d.last()).toBe('Station 3 of 4 at 0+020.00. It has no returns. Left out: 1 by class, 0 Withheld.');
    expect(d.returnMarks()).toHaveLength(0);
    d.step(1);
    d.step(1);
    expect(d.last()).toMatch(/^Station 4 of 4 at 0\+030\.00\. .*8\.000 m: percentile 25 of 1 return/);
    d.key('PageUp');
    d.key('PageUp');
    expect(d.last()).toBe(SECOND);
    d.dispose();
  });

  it('starts from the last station on Previous, and takes no pick while it is off', () => {
    const d = dock();
    d.step(-1);
    expect(d.last()).toMatch(/^Station 4 of 4/);
    d.toggle(false);
    expect(d.last()).toBeNull();
    expect(d.marks.rects).toHaveLength(0);
    const n = d.said.length;
    d.click(100);
    expect(d.key('PageDown')).toBe(false);
    expect(d.said).toHaveLength(n);
    d.dispose();
  });

  it('reads the same station with the class rule and with the percentile alone', () => {
    const d = dock({ noClasses: true });
    d.step(1);
    d.step(1);
    // The vegetation return counts here: 2, 4, 10, 16, 30 at 25 % is the second height.
    expect(d.last()).toMatch(/4\.000 m: percentile 25 of 5 returns, the height at rank 2, .* Left out: 0 by class, 1 Withheld\.$/);
    d.dispose();
  });

  it('takes the returns of every visible scan', () => {
    const d = dock({ second: true });
    d.click(W * (10.4 / 30.8));
    expect(d.last()).toMatch(/3\.000 m: percentile 25 of 5 returns, the height at rank 2/);
    expect(d.returnMarks()).toHaveLength(5);
    d.dispose();
  });

  it('names a scan hidden after the section was read when its returns are in it', () => {
    const d = dock({ second: true });
    const at = (): void => d.click(W * (10.4 / 30.8));
    at();
    expect(d.last(), 'control: both are shown').not.toMatch(/hidden/);
    d.layers[1]!.mesh.visible = false;
    at();
    expect(d.last()).toMatch(/percentile 25 of 5 returns, .* 1 Withheld\. This section includes returns of a hidden scan: two\.$/);
    expect(d.returnMarks(), 'the chart keeps them too').toHaveLength(5);
    d.layers[0]!.mesh.visible = false;
    at();
    expect(d.last()).toMatch(/This section includes returns of hidden scans: one, two\.$/);
    d.layers[0]!.mesh.visible = d.layers[1]!.mesh.visible = true;
    at();
    expect(d.last()).toMatch(/1 Withheld\.$/);
    d.dispose();
  });

  it('does not name a hidden scan that has no return in the section', () => {
    const d = dock({ second: true, far: true });
    d.layers[1]!.mesh.visible = false;
    d.click(W * (10.4 / 30.8));
    expect(d.last()).toBe(SECOND);
    d.dispose();
  });

  it('writes a foot frame in its own feet, with the datum the plot adds, and follows the unit system', () => {
    const FT = 0.3048;
    const d = dock({ metres: FT, datum: 100 });
    d.step(1);
    d.step(1);
    expect(d.last()).toMatch(/^Station 2 of 4 at 0\+003\.05\. .*103\.500 ft: percentile 25 of 4 returns, between 102\.000 \(rank 1\) and 104\.000 \(rank 2\)/);
    d.state.system = 'imperial';
    d.controls.refreshUnits();
    expect(d.last()).toMatch(/^Station 2 of 4 at 0\+10\.00\./);
    expect(d.returnMarks()).toHaveLength(4);
    const bare = dock({ metres: null });
    bare.step(1);
    expect(bare.last()).toMatch(/^Station 1 of 4 at chainage 0\.000\./);
    bare.dispose();
    d.dispose();
  });

  it('says so when the returns read do not give the station', () => {
    const d = dock();
    d.state.samples = d.state.samples.map((s, i) => (i === 1 ? { ...s, height: s.height + 0.001 } : s));
    d.step(1);
    d.step(1);
    expect(d.last()).toBe('Station 2 of 4 at 0+010.00. Height (datum unknown) 3.501 m. Its returns cannot be stated: the returns read for this section do not give exactly this height and count.');
    expect(d.returnMarks()).toHaveLength(0);
    d.dispose();
  });

  it('points to Read from the file for loaded streamed points it can be read for', () => {
    const MISMATCH = 'Its returns cannot be stated: the returns read for this section do not give exactly this height and count.';
    const said = (over: Parameters<typeof dock>[0]): string => {
      const d = dock(over);
      d.state.samples = d.state.samples.map((s, i) => (i === 1 ? { ...s, height: s.height + 0.001 } : s));
      d.step(1);
      expect(d.last(), 'control: a station that comes back exactly').toMatch(/^Station 1 of 4 .* 0 Withheld\.$/);
      d.step(1);
      const text = d.last()!;
      d.dispose();
      return text.slice(text.indexOf('Its returns'));
    };
    expect(said({ streamed: true, fileRead: true })).toBe(`${MISMATCH} Read from the file gives the returns of every station.`);
    expect(said({ streamed: true, fileRead: false }), 'it would be refused').toBe(MISMATCH);
    expect(said({ streamed: true }), 'no such control').toBe(MISMATCH);
    expect(said({ fileRead: true }), 'not a streamed section').toBe(MISMATCH);
  });

  it('names what a saved profile does not record, in place of a height or count that differs', () => {
    const d = dock();
    const sampled = d.state.samples;
    d.state.percentile = null;
    d.step(1);
    expect(d.last()).toBe('Station 1 of 4 at 0+000.00. Height (datum unknown) 5.000 m. Its returns cannot be stated: this profile records no percentile.');
    d.state.percentile = 25;
    d.state.samples = sampled.map(({ distance, height }) => ({ distance, height }));
    d.click(0);
    expect(d.last()).toBe('Station 1 of 4 at 0+000.00. Height (datum unknown) 5.000 m. Its returns cannot be stated: this profile records no return count for the station.');
    d.state.samples = sampled;
    d.click(0);
    expect(d.last(), 'control').toMatch(/^Station 1 of 4 .* percentile 25 of 1 return/);
    d.dispose();
  });

  it('has no stations to pick on a line with no horizontal length', () => {
    const d = dock({ end: [0, 0, 5] });
    expect(d.state.samples).toHaveLength(2);
    for (const act of [() => d.click(W / 2), () => d.click(0), () => d.step(1), () => d.step(-1)]) {
      act();
      expect(d.last()).toBe('This profile has no stations.');
    }
    expect(d.marks.rects).toHaveLength(0);
    d.dispose();
  });

  it('leaves no marks behind when the section goes while the plot has no box', () => {
    const d = dock();
    d.step(1);
    expect(d.marks.rects.length).toBeGreaterThan(0);
    // Collapsed: the plot composed again has never been drawn.
    d.plot.clientHeight = 0;
    d.controls.setGroundComparison(null);
    d.dispose();
    expect(d.marks.rects).toHaveLength(0);
  });

  it.each([
    ['the profile is sampled again', (d: ReturnType<typeof dock>) => d.sample(), /was let go/],
    ['the percentile changes', (d: ReturnType<typeof dock>) => { d.state.percentile = 50; }, /was let go/],
    ['the corridor width changes', (d: ReturnType<typeof dock>) => { d.state.line = { ...d.state.line, corridorWidth: 2 }; }, /was let go/],
    ['the line changes', (d: ReturnType<typeof dock>) => { d.state.line = { ...d.state.line, b: [29, 0, 0] }; }, /was let go/],
    ['a scan is hidden', (d: ReturnType<typeof dock>) => { d.layers[0]!.mesh.visible = false; }, /was let go/],
  ])('ends when %s', (_name, change, text) => {
    const d = dock();
    d.step(1);
    vi.advanceTimersByTime(COMPARISON_WATCH_MS * 3);
    expect(d.last(), 'control: nothing changed').toMatch(/^Station 1 of 4/);
    expect(d.returnMarks()).toHaveLength(1);
    change(d);
    vi.advanceTimersByTime(COMPARISON_WATCH_MS);
    expect(d.last()).toMatch(text);
    expect(d.marks.rects).toHaveLength(0);
    d.dispose();
  });

  it('is not picked over a line that changed after the section was read', () => {
    const d = dock();
    d.state.line = { ...d.state.line, b: [29, 0, 0] };
    d.sample();
    d.step(1);
    expect(d.last()).toMatch(/^The line or corridor changed after this section was read\. Re-read the section/);
    d.dispose();
  });

  it('ends when the filter changes, and stays when only the picture is composed again', () => {
    const d = dock();
    d.step(1);
    d.controls.setGroundComparison(null);
    d.controls.setRawFilter({ filter: { kind: 'all' } });
    d.resize();
    expect(d.last()).toMatch(/^Station 1 of 4/);
    d.controls.setRawFilter({ filter: { kind: 'ground' } });
    expect(d.last()).toBeNull();
    expect(d.marks.rects).toHaveLength(0);
    d.dispose();
  });

  it('goes with the section, and leaves no listener behind', () => {
    const d = dock();
    d.step(1);
    d.dispose();
    expect(d.bound()).toBeNull();
    expect(d.marks.rects).toHaveLength(0);
    expect(d.pointers).toHaveLength(0);
    expect(d.plot.keys).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('stationText', () => {
  const units: StationUnits = { unitToMetres: 1, system: 'metric', foot: 'intl', heightUnit: 'm', reference: 'orthometric', datum: 0 };
  const series = { samples: [{ distance: 0, height: 1, count: 1200 }, { distance: 1, height: Number.NaN, count: 0 }], percentile: 25 };

  it('says when a source does not name its Withheld returns', () => {
    const one = { rank: 300, height: 1 };
    expect(stationText(series, 0, { state: 'used', members: Array.from({ length: 1200 }, (_, i) => i), between: [one, one], leftByClass: 1500, withheld: null }, units))
      .toBe('Station 1 of 2 at 0+000.00. Elevation 1.000 m: percentile 25 of 1,200 returns, the height at rank 300, ranked from the smallest height. Left out: 1,500 by class, Withheld not known.');
  });
  it('states no height for a gap that cannot be accounted for', () => {
    expect(stationText(series, 1, { state: 'unstated', members: [], between: null, leftByClass: 0, withheld: null }, units))
      .toBe('Station 2 of 2 at 0+001.00. Its returns cannot be stated: the returns read for this section do not give exactly this height and count.');
  });
});
