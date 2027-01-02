import { describe, expect, it } from 'vitest';
import { createLevelClip } from '../src/app/levelClip';
import type { ClipBox } from '../src/render/clip/clipBox';
import type { BoxBounds } from '../src/render/measure/geometry';
import { levelRanges } from '../src/terrain/space/levels';
import { spaceMetrics, type SpaceMetricsParams } from '../src/terrain/spaceMetrics';

/** A z-up room shell in metres, sampled every 10 cm. */
function room(w: number, d: number, base: number, h: number): number[] {
  const out: number[] = [];
  const nx = Math.round(w * 10), ny = Math.round(d * 10), nz = Math.round(h * 10);
  for (let i = 0; i <= nx; i++) for (let j = 0; j <= ny; j++) out.push(i / 10, j / 10, base, i / 10, j / 10, base + h);
  for (let k = 1; k < nz; k++) {
    for (let i = 0; i <= nx; i++) out.push(i / 10, 0, base + k / 10, i / 10, d, base + k / 10);
    for (let j = 1; j < ny; j++) out.push(0, j / 10, base + k / 10, w, j / 10, base + k / 10);
  }
  return out;
}

const heightsOf = (xyz: readonly number[]): number[] => xyz.filter((_, i) => i % 3 === 2);
const settings: SpaceMetricsParams = { upAxis: 'z', spaceKind: 'interior', unitKnown: true, unitToMetres: 1 };
const house = [...room(14, 8, 0, 3), ...room(8, 5, 3.3, 2.5), ...room(8, 5, 6.1, 2.4)];

function inside(xyz: readonly number[], b: BoxBounds): Float32Array {
  const out: number[] = [];
  for (let i = 0; i < xyz.length; i += 3) {
    if ([0, 1, 2].every((a) => xyz[i + a] >= b.min[a] && xyz[i + a] <= b.max[a])) out.push(xyz[i], xyz[i + 1], xyz[i + 2]);
  }
  return Float32Array.from(out);
}

function setup(over: { start?: ClipBox; bounds?: BoxBounds } = {}) {
  let state: ClipBox = over.start ?? { box: { min: [0, 0, 0], max: [1, 1, 1] }, mode: 'keep-inside', enabled: false };
  let key = 'a@1';
  const clip = {
    get enabled() { return state.enabled; },
    get mode() { return state.mode; },
    get box() { return state.box; },
    adoptBounds: (c: ClipBox) => { state = c; },
    clear: () => { state = { ...state, enabled: false }; },
  };
  const ctl = createLevelClip({
    clip, scanKey: () => key,
    bounds: () => over.bounds ?? { min: [-1, -1, -1], max: [15, 9, 9] },
  });
  return { ctl, clip, state: () => state, setKey: (k: string) => { key = k; } };
}

describe('level ranges', () => {
  it('cuts in the slab between a ceiling and the floor above it', () => {
    const levels = spaceMetrics(Float32Array.from(house), settings).levels!;
    expect(levels).toHaveLength(3);
    expect(levels[0].lowM).toBeNull();
    expect(levels[2].highM).toBeNull();
    expect(levels[0].highM).toBeGreaterThan(3.02);
    expect(levels[0].highM).toBeLessThan(3.28);
    expect(levels[1].highM).toBeGreaterThan(5.82);
    expect(levels[1].highM).toBeLessThan(6.08);
    expect(levels[1].lowM).toBe(levels[0].highM);
    // The larger ceiling below must not be reported as the upper floor.
    expect(levels[1].floorM).toBeCloseTo(3.3, 1);
    expect(levels[2].floorM).toBeCloseTo(6.1, 1);
  });

  it('keeps a surface that is the only one scanned in both levels', () => {
    const heights = [...Array(500).fill(0), ...Array(500).fill(3), ...Array(500).fill(6)];
    const [lower, upper] = levelRanges(heights, [0, 3]);
    expect(lower.highM).toBeGreaterThan(3.05);
    expect(upper.lowM).toBeLessThan(2.95);
  });

  it('gives none for one storey, and file units when the unit is unknown', () => {
    expect(levelRanges(heightsOf(house), [0])).toEqual([]);
    expect(spaceMetrics(Float32Array.from(room(8, 5, 0, 2.5)), settings).levels).toBeUndefined();
    expect(spaceMetrics(Float32Array.from(house), { ...settings, unitKnown: false }).levels).toHaveLength(3);
  });
});

describe('showing one level', () => {
  it('measures each level with its own height, then goes back to the whole interior', () => {
    const { ctl, state } = setup();
    const whole = spaceMetrics(Float32Array.from(house), settings);
    expect(whole.ceilingHeightM).toBeNull();
    expect(ctl.choiceFor(whole)).toMatchObject({ active: null });
    for (const [i, h] of [3, 2.5, 2.4].entries()) {
      ctl.pick(i);
      expect(state()).toMatchObject({ enabled: true, mode: 'keep-inside' });
      const one = spaceMetrics(inside(house, state().box), settings);
      expect(one.storyCount).toBe(1);
      expect(Math.abs(one.ceilingHeightM! - h)).toBeLessThan(0.05);
      expect(ctl.choiceFor(one)).toMatchObject({ active: i, levels: { length: 3 } });
      expect(ctl.nameFor('house')).toBe(`house-level-${i + 1}`);
    }
    ctl.pick(null);
    expect(ctl.nameFor('house')).toBe('house');
    expect(state().enabled).toBe(false);
    expect(ctl.choiceFor(whole)).toMatchObject({ active: null });
  });

  it('stays within a clip that was on, and puts it back', () => {
    const start: ClipBox = { box: { min: [1, 1, -1], max: [7, 4, 9] }, mode: 'keep-inside', enabled: true };
    const { ctl, state } = setup({ start });
    ctl.choiceFor(spaceMetrics(Float32Array.from(house), settings));
    ctl.pick(1);
    expect(state().box.min.slice(0, 2)).toEqual([1, 1]);
    expect(state().box.max.slice(0, 2)).toEqual([7, 4]);
    ctl.pick(null);
    expect(state()).toEqual(start);
  });

  it('names the exports of a clipped part after the clip, with a level found inside it', () => {
    const start: ClipBox = { box: { min: [-1, -1, 3.15], max: [15, 9, 9] }, mode: 'keep-inside', enabled: true };
    const { ctl, clip, state } = setup({ start });
    expect(ctl.nameFor('house')).toBe('house-clip');
    // The two upper storeys: the lowest of them is not the building's first level.
    expect(ctl.choiceFor(spaceMetrics(inside(house, start.box), settings))?.levels).toHaveLength(2);
    expect(ctl.nameFor('house')).toBe('house-clip');
    ctl.pick(0);
    expect(ctl.nameFor('house')).toBe('house-clip-level-1');
    ctl.pick(null);
    expect(ctl.nameFor('house')).toBe('house-clip');
    clip.adoptBounds({ ...state(), mode: 'keep-outside' });
    expect(ctl.nameFor('house')).toBe('house-clip');
    clip.clear();
    expect(ctl.nameFor('house')).toBe('house');
  });

  it('cuts a scan stored Y-up along its stored Y, in file units', () => {
    const ft = 0.3048;
    // The levels are measured on Z-up points; the box and the scan keep the stored axes.
    const whole = spaceMetrics(Float32Array.from(house.map((v) => v / ft)), { ...settings, unitToMetres: ft });
    expect(whole.up).toBe('z');
    const stored = house.map((_, i) => (i % 3 === 0 ? house[i] : i % 3 === 1 ? house[i + 1] : -house[i - 1]) / ft);
    const { ctl, state } = setup({ bounds: { min: [-9, -9, -99], max: [99, 99, 9] } });
    ctl.choiceFor(whole);
    ctl.pick(0, ft, 'y');
    expect(state().box.max[1] * ft).toBeCloseTo(whole.levels![0].highM!, 6);
    expect([state().box.max[0], state().box.min[2], state().box.max[2]]).toEqual([99, -99, 9]);
    const heights = [...inside(stored, state().box)].filter((_, i) => i % 3 === 1).map((v) => v * ft);
    expect(Math.min(...heights)).toBeCloseTo(0, 5);
    expect(Math.max(...heights)).toBeCloseTo(3, 5);
  });

  it('drops the list when the clip is moved, turned off, or another scan is active', () => {
    const whole = spaceMetrics(Float32Array.from(house), settings);
    for (const change of ['move', 'off', 'scan']) {
      const { ctl, clip, state, setKey } = setup();
      ctl.choiceFor(whole);
      ctl.pick(0);
      const one = spaceMetrics(inside(house, state().box), settings);
      if (change === 'move') clip.adoptBounds({ ...state(), box: { min: [0, 0, 0], max: [2, 2, 2] } });
      if (change === 'off') clip.clear();
      if (change === 'scan') setKey('b@1');
      expect(ctl.choiceFor(one)).toBeNull();
      const before = state();
      ctl.pick(1);
      expect(state()).toBe(before);
    }
  });

  it('offers no level while the clip hides what is inside it', () => {
    const { ctl } = setup({ start: { box: { min: [0, 0, 0], max: [1, 1, 1] }, mode: 'keep-outside', enabled: true } });
    expect(ctl.choiceFor(spaceMetrics(Float32Array.from(house), settings))).toBeNull();
  });
});
