import { describe, expect, it } from 'vitest';
import { spaceMetrics, type SpaceMetricsParams } from '../src/terrain/spaceMetrics';

const frame = { upAxis: 'z', spaceKind: 'interior', unitToMetres: 1, unitKnown: true } as const;
const rad = Math.PI / 180;
type Room = {
  height?: number;
  tilt?: number;
  yaw?: number;
  roof?: 'missing' | 'pitched' | 'partial' | 'split';
  third?: boolean;
  seed?: number;
  shear?: boolean;
};

/** Scan-frame XYZ only. No true plane labels or rotation reach the estimator. */
function room({ height = 3, tilt = 0, yaw = 0, roof, third, seed = 1702, shear }: Room = {}): Float32Array {
  const c = Math.cos(tilt * rad), s = Math.sin(tilt * rad);
  const u = Math.cos(yaw * rad), v = Math.sin(yaw * rad);
  const out: number[] = [];
  const noise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return 0.006 * (seed / 4294967296 - 0.5);
  };
  const add = (a: number, b: number, d: number) => {
    const x = a + noise(), y = b + noise(), z = d + noise();
    const north = shear ? y : c * y - s * z;
    out.push(u * x - v * north, v * x + u * north, shear ? z + y * (s / c) : s * y + c * z);
  };
  for (let i = 0; i <= 160; i++) for (let j = 0; j <= 100; j++) {
    const x = i / 20, y = j / 20;
    add(x, y, 0);
    if (roof !== 'missing' && !(roof === 'partial' && x > 2)) {
      const rise = roof === 'pitched' ? x * 0.04 : roof === 'split' && x > 4 ? 0.3 : 0;
      add(x, y, height + rise);
    }
    if (third) add(x, y, 1.35);
  }
  for (let k = 0; k <= Math.round(height * 20); k++) {
    const z = k / 20;
    for (let j = 0; j <= 100; j++) { add(0, j / 20, z); add(8, j / 20, z); }
    for (let i = 0; i <= 160; i++) { add(i / 20, 5, z); add(i / 20, 0, z); }
  }
  return Float32Array.from(out);
}

describe('broad parallel floor and ceiling, scan up distinct from normal spacing', () => {
  for (const [tilt, height, seed, yaw] of [
    [0, 3, 1702, 0], [1, 3, 1702, 0], [3, 3, 1702, 0], [5, 3, 1702, 0],
    [-5, 3, 1702, 0], [2, 2.65, 13, 0], [-4, 3.15, 912, 0], [6, 3.75, 2702, 0],
    [4, 2.8, 951, 37],
  ]) it('recovers ' + height + ' m at ' + tilt + '° and yaw ' + yaw + '°', () => {
    const xyz = room({ tilt, height, seed, yaw });
    const data = spaceMetrics(xyz, frame);
    const pair = data.indoorPlanePair;
    expect(pair?.method).toBe('parallel-planes-v1');
    if (!pair) return;
    expect(pair.tiltDeg).toBeCloseTo(Math.abs(tilt), 2);
    expect(Math.abs(pair.separationM - height)).toBeLessThan(0.002);
    expect(Math.abs(pair.upAxisHeightM - height / Math.cos(tilt * rad))).toBeLessThan(0.002);
    expect(data.ceilingHeightM).toBe(pair.upAxisHeightM);
    expect(pair.residualRmsM).toBeLessThan(0.004);
    expect(pair.supportFraction).toBeGreaterThanOrEqual(0.55);
    expect(data.enclosedVolumeM3).toBe(data.floorAreaM2 * pair.upAxisHeightM);
    if (tilt === 5) expect(pair.histogramHeightM).toBeCloseTo(2.626493, 5);
  });

  it('preserves the vertical height of a genuinely sloped room', () => {
    const data = spaceMetrics(room({ tilt: 5, shear: true }), frame);
    expect(data.ceilingHeightM).toBeCloseTo(3, 3);
    expect(data.indoorPlanePair?.separationM).toBeCloseTo(3 * Math.cos(5 * rad), 3);
  });

  it('honours Y up, separate height units and local offsets without modifying the source', () => {
    const zUp = room({ tilt: 5 });
    const yUp = new Float32Array(zUp.length);
    const ft = 1200 / 3937;
    for (let i = 0; i < zUp.length; i += 3) {
      yUp[i] = zUp[i] + 80;
      yUp[i + 1] = (zUp[i + 2] + 10) / ft;
      yUp[i + 2] = -zUp[i + 1] - 50;
    }
    const original = yUp.slice();
    const options = { ...frame, upAxis: 'y', verticalUnitToMetres: ft } as const;
    const result = spaceMetrics(yUp, options);
    expect(result.indoorPlanePair?.separationM).toBeCloseTo(3, 3);
    expect(result.ceilingHeightM).toBeCloseTo(3 / Math.cos(5 * rad), 3);
    expect(result).toEqual(spaceMetrics(yUp, options));
    expect(yUp.every((x, i) => x === original[i])).toBe(true);
  });
});

describe('ambiguous surface pairs preserve the legacy estimate', () => {
  for (const options of [
    { roof: 'missing', tilt: 5 }, { roof: 'pitched' }, { roof: 'partial' },
    { roof: 'split' }, { third: true }, { tilt: 16 },
  ] as const) it('declines ' + JSON.stringify(options), () => {
    const xyz = room(options);
    const data = spaceMetrics(xyz, frame);
    expect(data.indoorPlanePair).toBeUndefined();
    expect(data.ceilingHeightM).toBe(spaceMetrics(xyz, { ...frame, unitKnown: false }).ceilingHeightM);
  });

  const unsupported: Partial<SpaceMetricsParams>[] = [
    { unitKnown: false }, { unitKnown: undefined }, { spaceKind: 'object' }, { maxSamples: 300 },
    { groundGrid: 'distorted' }, { heightUnitAssumed: true },
    { residentOnly: true }, { verticalUnitToMetres: -1 },
  ];
  const tilted = room({ tilt: 5 });
  for (const flags of unsupported) it('declines ' + Object.keys(flags).join(', ') + ' ' + Object.values(flags).join(', '), () => {
    expect(spaceMetrics(tilted, { ...frame, ...flags }).indoorPlanePair).toBeUndefined();
  });
});
