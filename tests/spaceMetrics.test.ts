/**
 * spaceMetrics.test.ts — interior / object measurements for non-terrain scans.
 */

import { describe, it, expect } from 'vitest';
import {
  spaceMetrics,
  metresToFeet,
  sqMetresToSqFeet,
  cubicMetresToCubicFeet,
} from '../src/terrain/spaceMetrics';
import { classifyScanShape } from '../src/terrain/scanShape';

function pts(triples: Array<[number, number, number]>): Float32Array {
  const a = new Float32Array(triples.length * 3);
  triples.forEach(([x, y, z], i) => { a[i * 3] = x; a[i * 3 + 1] = y; a[i * 3 + 2] = z; });
  return a;
}

/** Single room: floor + ceiling grids over W×D, plus perimeter walls. */
function room(W = 14, D = 29, H = 5, step = 0.5): Float32Array {
  const t: Array<[number, number, number]> = [];
  for (let x = 0; x <= W; x += step)
    for (let y = 0; y <= D; y += step) { t.push([x, y, 0]); t.push([x, y, H]); }
  for (let z = 0; z <= H; z += step)
    for (let x = 0; x <= W; x += step) { t.push([x, 0, z]); t.push([x, D, z]); }
  for (let z = 0; z <= H; z += step)
    for (let y = 0; y <= D; y += step) { t.push([0, y, z]); t.push([W, y, z]); }
  return pts(t);
}

/** One enclosed storey at vertical offset `base` with height `H`. */
function storey(out: Array<[number, number, number]>, base: number, W = 10, D = 10, H = 2.8, step = 0.5): void {
  for (let x = 0; x <= W; x += step)
    for (let y = 0; y <= D; y += step) { out.push([x, y, base]); out.push([x, y, base + H]); }
  for (let z = 0; z <= H; z += step)
    for (let x = 0; x <= W; x += step) { out.push([x, 0, base + z]); out.push([x, D, base + z]); }
  for (let z = 0; z <= H; z += step)
    for (let y = 0; y <= D; y += step) { out.push([0, y, base + z]); out.push([W, y, base + z]); }
}

/** Open dome (single surface, no ceiling): cone of height 15 over footprint 20. */
function dome(): Float32Array {
  const t: Array<[number, number, number]> = [];
  for (let x = -10; x <= 10; x += 0.4)
    for (let y = -10; y <= 10; y += 0.4) {
      const r = Math.hypot(x, y);
      if (r <= 10) t.push([x, y, 15 * (1 - r / 10)]);
    }
  return pts(t);
}

describe('spaceMetrics: interior', () => {
  const m = spaceMetrics(room(), { upAxis: 'z', spaceKind: 'interior' });

  it('recovers ceiling height ≈ constructed height', () => {
    expect(m.ceilingHeightM).not.toBeNull();
    expect(m.ceilingHeightM as number).toBeGreaterThan(4.4);
    expect(m.ceilingHeightM as number).toBeLessThan(5.6);
  });

  it('floor area ≈ footprint and dims ≈ 29 × 14 × 5', () => {
    expect(m.floorAreaM2).toBeGreaterThan(14 * 29 * 0.85);
    expect(m.floorAreaM2).toBeLessThan(14 * 29 * 1.15);
    expect(m.dims.lengthM).toBeGreaterThan(26);
    expect(m.dims.widthM).toBeGreaterThan(12);
    expect(m.dims.heightM).toBeCloseTo(5, 0);
  });

  it('enclosed volume ≈ floor area × ceiling height', () => {
    expect(m.enclosedVolumeM3).not.toBeNull();
    expect(m.enclosedVolumeM3 as number).toBeCloseTo(m.floorAreaM2 * (m.ceilingHeightM as number), 3);
  });

  it('detects floor, ceiling and walls; one storey', () => {
    expect(m.planes.floorPresent).toBe(true);
    expect(m.planes.ceilingPresent).toBe(true);
    expect(m.planes.floorAreaM2).not.toBeNull();
    expect(m.planes.ceilingAreaM2).not.toBeNull();
    expect(m.planes.wallCoveragePct).toBeGreaterThan(0);
    expect(m.planes.dominantWallDirections).toBeGreaterThanOrEqual(2);
    expect(m.storyCount).toBe(1);
  });

  it('reports honest capture quality with the basis it was read from', () => {
    expect(m.quality.sampledPointCount).toBeGreaterThan(0);
    expect(m.quality.densityPerM2).toBeGreaterThan(0);
    expect(m.quality.meanSpacingM).toBeGreaterThan(0);
    expect(m.quality.coveragePct).toBeGreaterThan(50);
    expect(m.quality.hasRgb).toBe(false);
    expect(m.reasons.some((r) => r === 'Based on the points loaded in the viewer.')).toBe(true);
  });

  it('leads with a "Preliminary: partial stream" caveat when residentOnly', () => {
    const partial = spaceMetrics(room(), { upAxis: 'z', spaceKind: 'interior', residentOnly: true });
    // The partial-stream caveat is the FIRST reason (the panel leads with it).
    expect(partial.reasons[0]).toMatch(/^Preliminary:/);
    expect(partial.reasons[0]).toMatch(/will change as more loads/);
    // The generic "currently loaded" caveat is replaced, not stacked.
    expect(partial.reasons.some((r) => /loaded in the viewer/.test(r))).toBe(false);
    // A full (non-resident) gather keeps the milder caveat, not "Preliminary".
    expect(m.reasons[0]).not.toMatch(/^Preliminary:/);
  });
});

describe('spaceMetrics: storeys & units & objects', () => {
  it('two stacked storeys → storyCount 2', () => {
    const out: Array<[number, number, number]> = [];
    storey(out, 0);   // storey 1: 0 → 2.8
    storey(out, 3.0); // storey 2: 3.0 → 5.8
    const m = spaceMetrics(pts(out), { upAxis: 'z', spaceKind: 'interior' });
    expect(m.storyCount).toBe(2);
    expect(m.planes.ceilingPresent).toBe(true);
    expect(m.ceilingHeightM).toBeNull();
    expect(m.enclosedVolumeM3).toBeNull();
    expect(m.notes?.some((n) => n.code === 'multiple-levels')).toBe(true);
    expect(m.notes?.some((n) => n.code === 'ceiling-missing')).toBe(false);
  });

  /** Two storeys of walls and slabs. The top ceiling covers a strip, so the storeys below outweigh it. */
  const house = (top: 'ceiling' | 'open'): [number, number, number][] => {
    const p: [number, number, number][] = [];
    const slab = (z: number, depth = 100): void => {
      for (let x = 0; x <= 100; x += 2) for (let y = 0; y <= depth; y += 2) p.push([x / 10, y / 10, z]);
    };
    slab(0); slab(2.6); slab(3);
    if (top === 'ceiling') slab(5.4, 24);
    for (let k = 1; k < 60; k++) for (let x = 0; x <= 100; x++) {
      const [a, z] = [x / 10, k / 10];
      if (z < 5.6) p.push([a, 0, z], [a, 10, z], [0, a, z], [10, a, z]);
    }
    return p;
  };
  const inside = { upAxis: 'z', spaceKind: 'interior' } as const;
  const codes = (p: [number, number, number][]): string[] => (spaceMetrics(pts(p), inside).notes ?? []).map((n) => n.code);

  it('finds the levels when the top ceiling is a small share of all points', () => {
    const m = spaceMetrics(pts(house('ceiling')), inside);
    expect([m.storyCount, m.levels?.length, m.ceilingHeightM]).toEqual([2, 2, null]);
    expect(m.levels![1].floorM).toBeCloseTo(3, 1);
  });

  it('counts one storey when the top one has walls and no ceiling', () => {
    const m = spaceMetrics(pts(house('open')), inside);
    expect([m.storyCount, m.levels]).toEqual([1, undefined]);
  });

  it('says when a ground floor lies a short way above outside ground', () => {
    const outside: [number, number, number][] = [];
    for (let x = -20; x <= 120; x += 2) for (let y = -20; y <= 120; y += 2) outside.push([x / 10, y / 10, -1.8]);
    expect(codes(house('ceiling'))).not.toContain('close-surface');
    expect(codes([...house('ceiling'), ...outside])).toContain('close-surface');
  });

  it('gives a tall hall its ceiling height, and withholds it when racks fill a level of their own', () => {
    const hall: [number, number, number][] = [];
    const slab = (y0: number, y1: number, z: number): void => {
      for (let x = 0; x <= 100; x++) for (let y = y0; y <= y1; y++) hall.push([x / 10, y / 10, z]);
    };
    slab(0, 100, 0);
    slab(0, 100, 8);
    for (let k = 1; k < 80; k++) {
      for (let x = 0; x <= 100; x++) {
        const [a, z] = [x / 10, k / 10];
        hall.push([a, 0, z], [a, 10, z], [0, a, z], [10, a, z]);
      }
    }
    const settings = { upAxis: 'z', spaceKind: 'interior' } as const;
    expect(spaceMetrics(pts(hall), settings).ceilingHeightM).toBeCloseTo(8, 0);
    for (let row = 0; row < 3; row++) slab(10 + row * 30, 25 + row * 30, 5);
    const racks = spaceMetrics(pts(hall), settings);
    expect([racks.storyCount, racks.ceilingHeightM, racks.enclosedVolumeM3]).toEqual([2, null, null]);
    expect(racks.reasons.join(' ')).toContain('high racks');
  });

  it('unitKnown=false discloses an unverified-unit caveat instead of a bare metre claim', () => {
    // An unknown-unit CRS (linearUnit "unknown") reaches the space report with a
    // placeholder factor of 1, so every figure is labelled "m" without a real
    // scale. The caveat must appear so the panel / PDF disclose the assumption.
    const withCaveat = spaceMetrics(room(), {
      upAxis: 'z',
      spaceKind: 'interior',
      unitToMetres: 1,
      unitKnown: false,
    });
    expect(withCaveat.reasons.some((r) => /^Coordinate units are unverified/.test(r))).toBe(true);
    // The unverified-unit caveat never displaces the stream-caveat lead contract.
    expect(withCaveat.reasons[0]).not.toMatch(/^Coordinate units are unverified/);
  });

  it('a KNOWN unit (or an omitted flag) makes no unverified-unit claim', () => {
    // A resolved CRS (unitKnown true) genuinely IS metres/feet — no caveat.
    const known = spaceMetrics(room(), {
      upAxis: 'z',
      spaceKind: 'interior',
      unitToMetres: 1,
      unitKnown: true,
    });
    expect(known.reasons.some((r) => /Coordinate units are unverified/.test(r))).toBe(false);
    // Legacy callers that never pass the flag keep the prior behaviour (no caveat).
    const legacy = spaceMetrics(room(), { upAxis: 'z', spaceKind: 'interior' });
    expect(legacy.reasons.some((r) => /Coordinate units are unverified/.test(r))).toBe(false);
  });

  it('the unverified-unit caveat rides through the object route too', () => {
    const obj = spaceMetrics(dome(), {
      upAxis: 'z',
      spaceKind: 'object',
      unitToMetres: 1,
      unitKnown: false,
    });
    expect(obj.reasons.some((r) => /^Coordinate units are unverified/.test(r))).toBe(true);
  });

  it('object metrics scale foot-unit positions into metres before measuring (unit invariance)', () => {
    // The object route measures a scaled COPY of its positions when the source
    // units are not metres. A dome stored in feet, declared unitToMetres=0.3048,
    // must yield the same metric floor area as the metre-native dome. If the
    // conversion did NOT run, the foot dome (coordinates ~3.28× larger) would
    // report ~10.8× the area — so a near-1 ratio proves the scaling happened.
    const domeM = dome();
    const domeFt = new Float32Array(domeM.length);
    for (let i = 0; i < domeM.length; i++) domeFt[i] = domeM[i] / 0.3048; // stored in feet
    const inM = spaceMetrics(domeM, { upAxis: 'z', spaceKind: 'object', unitToMetres: 1 });
    const inFt = spaceMetrics(domeFt, { upAxis: 'z', spaceKind: 'object', unitToMetres: 0.3048 });
    expect(inM.floorAreaM2).toBeGreaterThan(0);
    expect(inFt.floorAreaM2).toBeGreaterThan(0);
    const ratio = inFt.floorAreaM2 / inM.floorAreaM2;
    expect(ratio).toBeGreaterThan(0.7);
    expect(ratio).toBeLessThan(1.3);
  });

  it('unit conversions m↔ft are correct', () => {
    expect(metresToFeet(1)).toBeCloseTo(3.280839895, 6);
    expect(metresToFeet(3.048)).toBeCloseTo(10, 6);
    expect(sqMetresToSqFeet(1)).toBeCloseTo(10.7639104, 5);
    expect(cubicMetresToCubicFeet(1)).toBeCloseTo(35.3146667, 4);
  });

  it('unitToMetres scales source units into metres', () => {
    // Same room built in feet-like units, converted to metres.
    const r = room(14, 29, 5);
    const scaled = new Float32Array(r.length);
    for (let i = 0; i < r.length; i++) scaled[i] = r[i] / 0.3048; // pretend stored in feet
    const m = spaceMetrics(scaled, { upAxis: 'z', spaceKind: 'interior', unitToMetres: 0.3048 });
    expect(m.ceilingHeightM as number).toBeGreaterThan(4.4);
    expect(m.ceilingHeightM as number).toBeLessThan(5.6);
  });

  it('unitToMetres scales length, area AND volume consistently before the m→ft conversion', () => {
    // A foot-based capture (US survey-foot-ish): the SAME geometry stored once in
    // metres and once in feet must produce identical metric dimensions/area/volume
    // when the foot copy carries unitToMetres = 0.3048. This proves the factor is
    // applied to EVERY length/area/volume path, not just height.
    const FT = 0.3048;
    const rM = room(4, 6, 3, 0.25); // small dense room, in metres
    const rFt = new Float32Array(rM.length);
    for (let i = 0; i < rM.length; i++) rFt[i] = rM[i] / FT; // same room expressed in feet

    const inMetres = spaceMetrics(rM, { upAxis: 'z', spaceKind: 'interior', gridN: 24 });
    const inFeet = spaceMetrics(rFt, { upAxis: 'z', spaceKind: 'interior', gridN: 24, unitToMetres: FT });

    // Linear, areal and cubic measures all land back on the metre values.
    expect(inFeet.dims.lengthM).toBeCloseTo(inMetres.dims.lengthM, 6);
    expect(inFeet.dims.widthM).toBeCloseTo(inMetres.dims.widthM, 6);
    expect(inFeet.dims.heightM).toBeCloseTo(inMetres.dims.heightM, 6);
    expect(inFeet.floorAreaM2).toBeCloseTo(inMetres.floorAreaM2, 5);
    expect(inFeet.ceilingHeightM as number).toBeCloseTo(inMetres.ceilingHeightM as number, 6);
    // Cubic measure amplifies float32 storage rounding, so allow 4 places.
    expect(inFeet.enclosedVolumeM3 as number).toBeCloseTo(inMetres.enclosedVolumeM3 as number, 4);
  });

  it('a 10 ft extent reads ~3.05 m and ~10 ft after the m↔ft round-trip', () => {
    // A foot-stored extent: 10 ft along the room length. With unitToMetres=0.3048
    // the metric height reads ~3.05 m, and converting back to feet reads ~10 ft.
    const FT = 0.3048;
    const tenFtRoomMetres = room(3, 4, 10 * FT, 0.2); // 10 ft tall, in metres
    const tenFtRoomFeet = new Float32Array(tenFtRoomMetres.length);
    for (let i = 0; i < tenFtRoomMetres.length; i++) tenFtRoomFeet[i] = tenFtRoomMetres[i] / FT;
    const m = spaceMetrics(tenFtRoomFeet, { upAxis: 'z', spaceKind: 'interior', unitToMetres: FT });
    const h = m.ceilingHeightM as number;
    expect(h).toBeGreaterThan(10 * FT - 0.4); // ≈ 3.05 m
    expect(h).toBeLessThan(10 * FT + 0.4);
    expect(metresToFeet(h)).toBeGreaterThan(9.5);
    expect(metresToFeet(h)).toBeLessThan(10.5);
  });

  it('a single tall room is one storey, not two (a ceiling is not a second floor)', () => {
    // One enclosed room 0 → 4 m. The ceiling is a strong height peak, but it is
    // NOT a floor: there is no room (point mass) above it, and no real
    // floor-to-floor gap. Storey detection must read 1, never 2.
    const m = spaceMetrics(room(8, 8, 4, 0.3), { upAxis: 'z', spaceKind: 'interior' });
    expect(m.storyCount).toBe(1);
  });

  it('still detects the floor in a cluttered room (furniture mass above the floor band)', () => {
    // A room whose floor is partly occluded by clutter: the bare floor plane is
    // present, but a slab of "furniture" points sits 0.4–0.9 m above it across
    // much of the footprint, so a naive band-coverage test (does each cell have a
    // return near the floor?) is depressed. The density-weighted height peak still
    // finds the floor, so floorPresent stays true and a ceiling height is read.
    const t: Array<[number, number, number]> = [];
    const W = 12, D = 12, H = 4, step = 0.5;
    // Floor + ceiling, but the central footprint's floor is OCCLUDED — no bare
    // floor return there, only clutter sitting 0.4–0.9 m up. Ceiling stays full.
    const central = (x: number, y: number): boolean => x >= 2 && x <= W - 2 && y >= 2 && y <= D - 2;
    for (let x = 0; x <= W; x += step)
      for (let y = 0; y <= D; y += step) {
        if (!central(x, y)) t.push([x, y, 0]); // floor only at the perimeter ring
        t.push([x, y, H]); // ceiling everywhere
      }
    for (let z = 0; z <= H; z += step)
      for (let x = 0; x <= W; x += step) { t.push([x, 0, z]); t.push([x, D, z]); }
    for (let z = 0; z <= H; z += step)
      for (let y = 0; y <= D; y += step) { t.push([0, y, z]); t.push([W, y, z]); }
    // Clutter: a dense low slab over the central footprint, 0.4–0.9 m up — this
    // is the lowest return in those cells, so a raw band test misses the floor.
    for (let x = 2; x <= W - 2; x += step)
      for (let y = 2; y <= D - 2; y += step)
        for (let z = 0.4; z <= 0.9; z += 0.25) t.push([x, y, z]);
    const m = spaceMetrics(pts(t), { upAxis: 'z', spaceKind: 'interior' });
    expect(m.planes.floorPresent).toBe(true);
    expect(m.ceilingHeightM).not.toBeNull();
    expect(m.ceilingHeightM as number).toBeGreaterThan(3.4);
    expect(m.ceilingHeightM as number).toBeLessThan(4.6);
    expect(m.storyCount).toBe(1);
  });

  it('open object → no ceiling height, envelope-volume fallback', () => {
    const m = spaceMetrics(dome(), { upAxis: 'z', spaceKind: 'object' });
    expect(m.ceilingHeightM).toBeNull();
    expect(m.planes.ceilingPresent).toBe(false);
    expect(m.enclosedVolumeM3).not.toBeNull();
    expect(m.enclosedVolumeM3 as number).toBeGreaterThan(0);
  });

  it('density describes the SCAN: a 4×4 m-grid plane with sourcePointCount 10× reads 10× denser', () => {
    // Hand-computed: 16 points on a 4×4 grid over 3×3 m, all z = 0.
    // Footprint grid: floor-band points = 16, bbox area = 9 → target cell
    // 2·√(9/16) = 1.5 → cols = rows = max(4, round(3/1.5)) = 4, cell 0.75 m,
    // all 16 cells occupied → floorArea = 16 · 0.5625 = 9 m². With
    // sourcePointCount = 160 (a stride-10 gather) the scan density is
    // 160 / 9 ≈ 17.78 pts/m² — NOT the sample's 16 / 9.
    const t: Array<[number, number, number]> = [];
    for (let x = 0; x <= 3; x++) for (let y = 0; y <= 3; y++) t.push([x, y, 0]);
    const sampled = spaceMetrics(pts(t), {
      upAxis: 'z', spaceKind: 'interior', sourcePointCount: 160,
    });
    expect(sampled.quality.sampledPointCount).toBe(16);
    expect(sampled.quality.sourcePointCount).toBe(160);
    expect(sampled.quality.densityPerM2).toBeCloseTo(160 / 9, 6);
    expect(sampled.quality.meanSpacingM).toBeCloseTo(Math.sqrt(9 / 160), 6);
    expect(sampled.reasons.some((r) => /scaled from a/.test(r))).toBe(true);

    // Without a larger source count the figures describe the points given.
    const full = spaceMetrics(pts(t), { upAxis: 'z', spaceKind: 'interior' });
    expect(full.quality.densityPerM2).toBeCloseTo(16 / 9, 6);
    expect(full.reasons.some((r) => /scaled from a/.test(r))).toBe(false);
  });

  it('magnitude: a strided room sample with sourcePointCount lands near the full-cloud density', () => {
    // The full room is the truth; a stride-5 gather + the honest source count
    // must report a density close to the full run (same scan, same area), and
    // ~5× the dishonest unscaled figure.
    const full = room();
    const fullCount = full.length / 3;
    const strided: number[] = [];
    for (let i = 0; i < fullCount; i += 5) {
      strided.push(full[i * 3], full[i * 3 + 1], full[i * 3 + 2]);
    }
    const truth = spaceMetrics(full, { upAxis: 'z', spaceKind: 'interior' });
    const scaled = spaceMetrics(Float32Array.from(strided), {
      upAxis: 'z', spaceKind: 'interior', sourcePointCount: fullCount,
    });
    const unscaled = spaceMetrics(Float32Array.from(strided), {
      upAxis: 'z', spaceKind: 'interior',
    });
    // Within 25% of the truth (the sparser cloud re-sizes the footprint grid
    // slightly), where the unscaled figure was ~5× off.
    expect(scaled.quality.densityPerM2).toBeGreaterThan(truth.quality.densityPerM2 * 0.75);
    expect(scaled.quality.densityPerM2).toBeLessThan(truth.quality.densityPerM2 * 1.25);
    expect(scaled.quality.densityPerM2 / unscaled.quality.densityPerM2).toBeCloseTo(5, 1);
  });

  it('too few points → graceful unknowns', () => {
    const m = spaceMetrics(pts([[0, 0, 0], [1, 1, 1], [2, 0, 1]]), { upAxis: 'z', spaceKind: 'interior' });
    expect(m.ceilingHeightM).toBeNull();
    expect(m.enclosedVolumeM3).toBeNull();
    expect(m.storyCount).toBe(0);
    expect(m.floorAreaM2).toBe(0);
  });
});

/**
 * Reported L × W: the sides of the minimum-area rectangle around the clipped
 * horizontal footprint, the rectangle `classifyScanShape` measures `aspect`
 * against.
 *
 * Until v0.6.6 the pair came from a local 2-D PCA over the same sample: the
 * covariance eigenvectors set the rectangle's direction, the projections onto
 * them set its sides. A square room's covariance is c*I and a circular scan's
 * is too, so on those the direction came from sampling noise and the rectangle
 * drifted toward the footprint's diagonal: up to sqrt(2) times the true side,
 * and different for two scans of the same room.
 */
describe('spaceMetrics: reported dimensions', () => {
  /** `Math.random()` is banned in this repo; mulberry32 at a fixed seed gives
   *  the same scene on every run and on every machine. */
  function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** A square room scanned point by point rather than on a lattice: walls,
   *  floor and ceiling. Isotropic covariance, so the eigenvectors of the
   *  horizontal projection carry no direction. */
  function scannedSquareRoom(seed: number, side = 8, H = 2.6): Float32Array {
    const rnd = mulberry32(seed);
    const t: Array<[number, number, number]> = [];
    for (let i = 0; i < 12000; i++) {
      const s = rnd() * 4 * side;
      let x: number, y: number;
      if (s < side) { x = s; y = 0; }
      else if (s < 2 * side) { x = side; y = s - side; }
      else if (s < 3 * side) { x = 3 * side - s; y = side; }
      else { x = 0; y = 4 * side - s; }
      t.push([x, y, rnd() * H]);
    }
    for (let i = 0; i < 8000; i++) t.push([rnd() * side, rnd() * side, 0]);
    for (let i = 0; i < 8000; i++) t.push([rnd() * side, rnd() * side, H]);
    return pts(t);
  }

  function turned(p: Float32Array, deg: number): Float32Array {
    const rad = (deg * Math.PI) / 180, c = Math.cos(rad), s = Math.sin(rad);
    const out = new Float32Array(p.length);
    for (let i = 0; i < p.length; i += 3) {
      out[i] = p[i] * c - p[i + 1] * s;
      out[i + 1] = p[i] * s + p[i + 1] * c;
      out[i + 2] = p[i + 2];
    }
    return out;
  }

  it('reads a square room as its side, not its diagonal', () => {
    // The 8 x 8 x 4 m fixture already in this suite. It reported 11.31 x 11.17,
    // which is its 11.31 m diagonal, on a panel labelled "Dimensions (L×W×H)".
    const m = spaceMetrics(room(8, 8, 4, 0.3), { upAxis: 'z', spaceKind: 'interior' });
    expect(m.dims.lengthM).toBeCloseTo(8, 6);
    expect(m.dims.widthM).toBeCloseTo(8, 6);
  });

  it('reports one room the same way however it was sampled', () => {
    // Ten samplings of the same 8.00 m room. The eigenvector pair returned
    // 9.5351 to 11.3127 m across them, so two scans of one room disagreed by
    // 1.8 m with nothing in the room having changed.
    for (const seed of [1, 2, 3, 5, 8, 13, 21, 34, 55, 89]) {
      const m = spaceMetrics(scannedSquareRoom(seed), { upAxis: 'z', spaceKind: 'interior' });
      expect(m.dims.lengthM).toBeCloseTo(8, 3);
      expect(m.dims.widthM).toBeCloseTo(8, 3);
    }
  });

  it('holds L and W under rotation about the up axis', () => {
    // A space's dimensions are a property of the space, not of how the scan
    // happens to be oriented in its source CRS.
    const base = spaceMetrics(room(), { upAxis: 'z', spaceKind: 'interior' });
    for (const deg of [17, 45, 90, 123]) {
      const m = spaceMetrics(turned(room(), deg), { upAxis: 'z', spaceKind: 'interior' });
      expect(m.dims.lengthM).toBeCloseTo(base.dims.lengthM, 4);
      expect(m.dims.widthM).toBeCloseTo(base.dims.widthM, 4);
    }
  });

  it('prints the rectangle the router measured, not a second one', () => {
    // `aspect` divides the vertical extent by the long side of this same
    // rectangle, so on a metre scan with nothing clipped the panel's L is
    // recoverable from the routing verdict. Two figures describing one scan
    // must not imply two different footprints.
    const pos = room();
    const shape = classifyScanShape(pos, { verticalAxis: 'z' });
    const m = spaceMetrics(pos, { upAxis: 'z', spaceKind: 'interior' });
    expect(m.reasons.some((r) => /outside the dense footprint/.test(r))).toBe(false);
    expect(m.dims.lengthM).toBeCloseTo(shape.extent[2] / shape.aspect, 6);
  });
});

// ── The resolved linear-unit scale rides ON the metrics ─────────────────────
// A factor of exactly 1 cannot tell a DECLARED metre CRS from an unknown local
// scan, so consumers that only saw the factor read a real EPSG:6339 tile as
// unverified. The CRS authority already knows the difference (`unitKnown`,
// taken from SpatialContext.linearUnitKnown), so the verdict is resolved once
// here and carried on the result instead of being re-inferred downstream.
describe('spaceMetrics: the authoritative linear-unit scale', () => {
  it('a DECLARED metre CRS (factor 1, unitKnown true) is KNOWN', () => {
    const m = spaceMetrics(room(), {
      upAxis: 'z', spaceKind: 'interior', unitToMetres: 1, unitKnown: true,
    });
    expect(m.linearUnit).toEqual({ known: true, metresPerUnit: 1 });
  });

  it('an explicitly unresolved unit stays UNKNOWN (fail closed)', () => {
    const m = spaceMetrics(room(), {
      upAxis: 'z', spaceKind: 'interior', unitToMetres: 1, unitKnown: false,
    });
    expect(m.linearUnit.known).toBe(false);
  });

  it('a legacy caller with no flag still fails closed at factor 1', () => {
    expect(spaceMetrics(room(), { upAxis: 'z', spaceKind: 'interior' }).linearUnit.known)
      .toBe(false);
  });

  it('a legacy caller with a foot factor stays KNOWN', () => {
    const m = spaceMetrics(room(), {
      upAxis: 'z', spaceKind: 'interior', unitToMetres: 0.3048,
    });
    expect(m.linearUnit).toEqual({ known: true, metresPerUnit: 0.3048 });
  });

  it('the too-few-points blank result carries the same verdict', () => {
    const m = spaceMetrics(new Float32Array([0, 0, 0]), {
      upAxis: 'z', spaceKind: 'interior', unitToMetres: 1, unitKnown: true,
    });
    expect(m.linearUnit).toEqual({ known: true, metresPerUnit: 1 });
  });
});

// ── The stride caveat named the LOADED sample "the full scan" ───────────────
describe('spaceMetrics: the stride caveat names the loaded sample', () => {
  const m = spaceMetrics(room(), {
    upAxis: 'z', spaceKind: 'interior', sourcePointCount: 1_888_921,
  });
  const caveat = m.reasons.find((r) => /scaled from a/.test(r))!;

  it('calls the larger population the loaded sample, not the full scan', () => {
    expect(caveat).toBeDefined();
    expect(caveat).toContain('loaded sample');
    expect(caveat).not.toMatch(/full [\d,]+-point scan/);
  });

  it('names the measured subset for what it is', () => {
    expect(caveat).toContain('measured subset');
  });

  it('says the loaded sample may itself be a subset of the file', () => {
    expect(caveat).toMatch(/subset of the file/);
  });
});
