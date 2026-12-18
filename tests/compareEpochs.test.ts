/**
 * compareEpochs.test.ts — the two-epoch end-to-end path: ground-filter +
 * rasterise both clouds onto ONE shared grid, then diff. Exercises the real
 * terrain leaves (not mocks), so it proves the shared-grid wiring co-registers.
 */

import { describe, it, expect } from 'vitest';
import { buildSharedEpochDtms, compareEpochClouds } from '../src/terrain/change/compareEpochs';
import { summarizeChange } from '../src/terrain/change/compareDtms';
import { METRES_PER_DEGREE } from '../src/terrain/ground/horizontalScale';

/** A flat-ish ground plane of points at height `z` over an `n×n` grid, `step` apart. */
function plane(n: number, z: number, x0 = 0, y0 = 0, step = 1): Float32Array {
  const pts: number[] = [];
  const k = Math.round(n / step);
  for (let i = 0; i <= k; i++) {
    for (let j = 0; j <= k; j++) {
      pts.push(x0 + i * step, y0 + j * step, z);
    }
  }
  return new Float32Array(pts);
}

describe('buildSharedEpochDtms', () => {
  it('puts both epochs on the same grid (same dims, cell size, origin)', () => {
    const a = plane(30, 0);
    const b = plane(30, 1);
    const dtms = buildSharedEpochDtms({ positions: a }, { positions: b });
    expect(dtms).not.toBeNull();
    expect(dtms!.before.cols).toBe(dtms!.after.cols);
    expect(dtms!.before.rows).toBe(dtms!.after.rows);
    expect(dtms!.before.cellSizeM).toBe(dtms!.after.cellSizeM);
    expect(dtms!.before.originH1).toBe(dtms!.after.originH1);
    expect(dtms!.before.originH2).toBe(dtms!.after.originH2);
  });

  it('returns null when an epoch has no points', () => {
    expect(buildSharedEpochDtms({ positions: new Float32Array() }, { positions: plane(10, 0) })).toBeNull();
  });

  it('unit-aware cell floor: a geographic site no longer collapses to 0.25° cells', () => {
    // Two co-located 1e-4°-square epochs (an ~11 m site at the equator).
    // Old floor: max(0.25, 1e-4/256) = 0.25° ≈ 28 km cells → a 1-cell grid
    // (cols = floor(1e-4/0.25) + 1 = 1). New floor: 0.25 m in degrees =
    // 0.25/111320 ≈ 2.24578e-6°, which beats the resolution target
    // 1e-4/256 = 3.90625e-7° → cols = floor(1e-4/2.24578e-6) + 1 =
    // floor(44.53) + 1 = 45 (hand-computed; the grid stays small enough
    // for the surface build to be test-fast).
    // Points 1e-6° (about 0.11 m) apart, dense enough that the spacing rule
    // (twice the mean spacing) stays under the 0.25 m floor.
    const step = 1e-4 / 100;
    const geo = (z: number): Float32Array => {
      const pts: number[] = [];
      for (let i = 0; i <= 100; i++)
        for (let j = 0; j <= 100; j++) pts.push(i * step, j * step, z);
      return new Float32Array(pts);
    };
    const dtms = buildSharedEpochDtms(
      { positions: geo(0), isGeographic: true },
      { positions: geo(1), isGeographic: true },
    );
    expect(dtms).not.toBeNull();
    expect(dtms!.cellSizeM).toBeCloseTo(0.25 / METRES_PER_DEGREE, 12);
    expect(dtms!.cols).toBe(45);
  });

  it('unit-aware cell floor: a US-feet site floors at 0.25 m worth of feet', () => {
    // A 30 ft site: resolution target 30/256 ≈ 0.1172 ft < the floor
    // 0.25/0.3048 ≈ 0.8202 ft — the floor wins, expressed in FEET.
    // Points 0.25 ft apart, so twice the spacing stays under the floor.
    const dtms = buildSharedEpochDtms(
      { positions: plane(30, 0, 0, 0, 0.25), linearUnitToMetres: 0.3048 },
      { positions: plane(30, 1, 0, 0, 0.25), linearUnitToMetres: 0.3048 },
    );
    expect(dtms).not.toBeNull();
    expect(dtms!.cellSizeM).toBeCloseTo(0.25 / 0.3048, 9);
  });

  it('projected metres keep the historical 0.25 m floor (no unit info = factor 1)', () => {
    const dtms = buildSharedEpochDtms({ positions: plane(30, 0, 0, 0, 0.1) }, { positions: plane(30, 1, 0, 0, 0.1) });
    expect(dtms).not.toBeNull();
    expect(dtms!.cellSizeM).toBeCloseTo(0.25, 9);
  });
});

describe('shared grid cell and point spacing', () => {
  it('a 1 m point spacing gets a cell of about twice that, not the 0.25 m floor', () => {
    const dtms = buildSharedEpochDtms({ positions: plane(30, 0) }, { positions: plane(30, 1, 0, 0, 0.5) });
    // The sparser epoch (1 m) sets the cell.
    expect(dtms!.cellSizeM).toBeGreaterThan(1.9);
    expect(dtms!.cellSizeM).toBeLessThan(2.2);
  });

  it('a dense pair keeps the fine extent-based grid', () => {
    const dtms = buildSharedEpochDtms({ positions: plane(30, 0, 0, 0, 0.1) }, { positions: plane(30, 1, 0, 0, 0.1) });
    expect(dtms!.cellSizeM).toBeCloseTo(0.25, 9);
    expect(dtms!.cols).toBe(121);
  });
});

describe('compareEpochClouds', () => {
  it('a +1 m raised surface reads as accretion; unverified without CRS/datum', () => {
    const a = plane(30, 0);
    const b = plane(30, 1); // same footprint, lifted 1 m
    const cmp = compareEpochClouds({ positions: a }, { positions: b });
    expect(cmp).not.toBeNull();
    // The difference math is correct and the rasters align cell-for-cell…
    expect(cmp!.result.stats.netVolumeM3).toBeGreaterThan(0);
    expect(cmp!.result.stats.gainVolumeM3).toBeGreaterThan(cmp!.result.stats.lossVolumeM3);
    expect(cmp!.result.aligned).toBe(true);
    // …but with no CRS or vertical datum we cannot VERIFY co-registration, so it
    // is honestly flagged unverified rather than asserted co-registered.
    expect(cmp!.coregistered).toBe(false);
    expect(cmp!.coregistrationNotes.join(' ')).toMatch(/unknown/i);
  });

  it('identical epochs read as no net change', () => {
    const a = plane(30, 5);
    const cmp = compareEpochClouds({ positions: a }, { positions: plane(30, 5) });
    expect(cmp).not.toBeNull();
    expect(Math.abs(cmp!.result.stats.netVolumeM3)).toBeLessThan(1e-3);
  });

  it('aligns two clouds by their origins (different origins, same world footprint)', () => {
    // A is recentred by origin (1000,2000): its local 0..30 is world 1000..1030.
    // B already sits at world 1000..1030 with origin 0. Differencing raw LOCAL
    // coordinates would find zero overlap (all NaN); aligning by origin makes the
    // two epochs fully comparable. This guards the world-frame fix.
    const a = plane(30, 0);
    const b = plane(30, 1, 1000, 2000); // local already at world 1000..1030, +1 m
    const cmp = compareEpochClouds(
      { positions: a, origin: [1000, 2000, 0] },
      { positions: b, origin: [0, 0, 0] },
    );
    expect(cmp).not.toBeNull();
    expect(cmp!.result.stats.comparable).toBeGreaterThan(0);
    expect(cmp!.result.stats.netVolumeM3).toBeGreaterThan(0);
  });

  it('geographic epochs refuse cut/fill volumes (degree² cell areas are not m²)', () => {
    // A degree-denominated grid has cell areas in degrees² (~2.2e-6² at this
    // scale) — no scalar converts that to m², so any 'N m³' figure would be
    // wrong by ~10 orders of magnitude. Worst case pre-fix: two epochs both
    // declaring the same geographic CRS + datum on the shared grid passed
    // every co-registration check and the bogus volume shipped unflagged.
    // Points 1e-6° (about 0.11 m) apart, dense enough that the spacing rule
    // (twice the mean spacing) stays under the 0.25 m floor.
    const step = 1e-4 / 100;
    const geo = (z: number): Float32Array => {
      const pts: number[] = [];
      for (let i = 0; i <= 100; i++)
        for (let j = 0; j <= 100; j++) pts.push(i * step, j * step, z);
      return new Float32Array(pts);
    };
    const cmp = compareEpochClouds(
      { positions: geo(0), isGeographic: true, crs: 'EPSG:4326', verticalDatum: 'EPSG:5703' },
      { positions: geo(1), isGeographic: true, crs: 'EPSG:4326', verticalDatum: 'EPSG:5703' },
    );
    expect(cmp).not.toBeNull();
    expect(cmp!.volumesComputable).toBe(false);
    // Co-registration is not in doubt for two EPSG:4326 epochs on one grid; the
    // degree note withholds the VOLUME and the summary keeps the Δz figures.
    expect(cmp!.coregistered).toBe(true);
    expect(cmp!.coregistrationNotes.join(' ')).toMatch(/degree/i);
    const text = summarizeChange(cmp!).join('\n');
    expect(text).not.toContain('Net volume change'); // no m³ figure at all
    expect(text.toLowerCase()).toContain('volumes'); // …replaced by the refusal line
  });

  it('flags a CRS mismatch between the two epochs', () => {
    const a = plane(20, 0);
    const cmp = compareEpochClouds(
      { positions: a, crs: 'EPSG:32612' },
      { positions: plane(20, 1), crs: 'EPSG:32613' },
    );
    expect(cmp).not.toBeNull();
    expect(cmp!.coregistered).toBe(false);
    expect(cmp!.coregistrationNotes.join(' ')).toContain('CRS differs');
  });
});

describe('dtmOnGrid — geographic ground-filter unit parity', () => {
  // Rolling ridge terrain the morphological opening cannot reproduce exactly,
  // so the SMRF slope-growth term actually bites (a bare plane opens to itself
  // and hides the bug). In a geographic frame the horizontal cell is degrees
  // while z is metric; without rescaling the run into z's unit the growth term
  // is starved by ~1/111,320, the threshold stays at its base, and ridge ground
  // is wrongly rejected. The change path must reach the same ground coverage as
  // the metre frame — mirroring groundFilterUnitFrame for the two-epoch runner.
  function ridge(scale: number): Float32Array {
    // 48×48 samples at 0.4 m spacing: a ~2.4 m ridge period (wider than the
    // 8-cell SMRF window) over a small enough extent to grid quickly.
    const pts: number[] = [];
    for (let i = 0; i <= 48; i++) {
      for (let j = 0; j <= 48; j++) {
        const s = 0.4 * scale;
        pts.push(i * s, j * s, 1.5 * Math.sin((i * Math.PI) / 3) * Math.cos((j * Math.PI) / 3));
      }
    }
    return new Float32Array(pts);
  }
  /** Fraction of DTM cells that hold a measured ground return. */
  function measuredFraction(counts: Uint32Array): number {
    let m = 0;
    for (const c of counts) if (c > 0) m++;
    return m / counts.length;
  }

  it('retains as much ridge ground in a degree frame as in a metre frame', () => {
    const metre = buildSharedEpochDtms({ positions: ridge(1) }, { positions: ridge(1) });
    const K = METRES_PER_DEGREE;
    const geo = buildSharedEpochDtms(
      { positions: ridge(1 / K), isGeographic: true },
      { positions: ridge(1 / K), isGeographic: true },
    );
    expect(metre).not.toBeNull();
    expect(geo).not.toBeNull();
    const metreFrac = measuredFraction(metre!.before.counts);
    const geoFrac = measuredFraction(geo!.before.counts);
    expect(metreFrac).toBeGreaterThan(0.01);
    // The degree frame sees the identical surface, so it retains the same ground
    // (parity ≈ 1.0× here). A starved growth term rejects ridge ground and drops
    // this to ~0.40× — well under the 0.6× floor.
    expect(geoFrac).toBeGreaterThan(metreFrac * 0.6);
  });
});

describe('summarizeChange level of detection wording', () => {
  it('states the detection floor to three decimals, as the rest of the summary does', () => {
    const epoch = (z: number) => ({ positions: plane(20, z), crs: 'EPSG:32612', verticalDatum: 'EPSG:5703' });
    const cmp = compareEpochClouds(epoch(0), epoch(0.5));
    expect(cmp).not.toBeNull();
    const text = summarizeChange({ ...cmp!, levelOfDetectionM: 0.13231588034967906 }).join('\n');
    expect(text).toContain('detection floor of 0.132 m');
    expect(text).not.toContain('0.13231588');
  });
});
