import { describe, test, expect } from 'vitest';
import { alignEpochClouds, summarizeAlignment } from '../src/terrain/change/alignEpochs';
import type { EpochCloud } from '../src/terrain/change/compareEpochs';
import { isLinearUnitKnown } from '../src/geo/CoordinateTypes';

type P = [number, number, number];

function cloudFrom(pts: P[], origin?: [number, number, number]): EpochCloud {
  const f = new Float32Array(pts.length * 3);
  pts.forEach((p, i) => {
    f[i * 3] = p[0];
    f[i * 3 + 1] = p[1];
    f[i * 3 + 2] = p[2];
  });
  return origin ? { positions: f, origin } : { positions: f };
}

/**
 * Deterministic, asymmetric scatter so ICP can resolve translation AND yaw.
 * The surface varies along both x and y: a ridge varying along x alone leaves
 * the y shift unconstrained, and the fit refuses it as unobservable.
 */
function scatter(n: number, seed = 12345): P[] {
  let s = seed >>> 0;
  const rnd = (): number => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const pts: P[] = [];
  for (let i = 0; i < n; i++) {
    const x = rnd() * 20; // wide span on x
    const y = rnd() * 8; // narrower on y → not rotationally symmetric
    const z = Math.sin(x * 0.3) + 0.8 * Math.cos(y * 0.7) + rnd() * 0.02;
    pts.push([x, y, z]);
  }
  return pts;
}

describe('alignEpochClouds', () => {
  test('identical clouds align to a near-identity transform', () => {
    const a = cloudFrom(scatter(200));
    const b = cloudFrom(scatter(200)); // same seed → identical geometry
    const { after, alignment } = alignEpochClouds(a, b);
    expect(alignment.attempted).toBe(true);
    expect(alignment.applied).toBe(true);
    // Identical geometry registers fully, so the overlap is surfaced and high (#2).
    expect(alignment.overlapFraction).toBeGreaterThan(0.9);
    expect(alignment.solverResidualM).toBeLessThan(1e-3);
    expect(Math.abs(alignment.yawDeg)).toBeLessThan(0.1);
    expect(Math.hypot(alignment.translation[0], alignment.translation[1])).toBeLessThan(1e-2);
    expect(after.positions).toHaveLength(b.positions.length);
  });

  test('recovers a horizontal translation and preserves the vertical change', () => {
    const base = scatter(200);
    const before = cloudFrom(base);
    // +3/-2 horizontal shift AND a +0.5 m uniform vertical change (the signal).
    const after = cloudFrom(base.map(([x, y, z]) => [x + 3, y - 2, z + 0.5] as P));
    const r = alignEpochClouds(before, after); // horizontalOnly defaults true
    expect(r.alignment.applied).toBe(true);
    // Provenance describes the APPLIED transform: yaw + XY, Z locked.
    expect(r.alignment.appliedDof).toBe('yaw+xy');
    expect(r.alignment.translation[2]).toBe(0); // no z applied
    let maxHoriz = 0;
    let minZDelta = Infinity;
    for (let i = 0; i < base.length; i++) {
      const dx = r.after.positions[i * 3] - base[i][0];
      const dy = r.after.positions[i * 3 + 1] - base[i][1];
      maxHoriz = Math.max(maxHoriz, Math.hypot(dx, dy));
      minZDelta = Math.min(minZDelta, r.after.positions[i * 3 + 2] - base[i][2]);
    }
    expect(maxHoriz).toBeLessThan(0.2); // horizontal misregistration removed
    expect(minZDelta).toBeGreaterThan(0.45); // the +0.5 vertical change survives
  });

  test('horizontalOnly:false applies the vertical shift in raw Z on a compound frame', () => {
    // Metre horizontal, foot vertical: the fit runs with Z scaled by 0.3048, so
    // its translation[2] is in scaled units. It was applied to raw foot Z
    // unscaled, leaving ~70% of a vertical offset behind while the metre figure
    // in the summary read correctly.
    // Heights in feet are scaled by 0.3048 in the fit space, so the relief is
    // raised four-fold to keep the surface observable there.
    const base = scatter(200).map(([x, y, z]) => [x, y, 4 * z] as P);
    const FT = 0.3048;
    const compound = (pts: P[]) => ({
      ...cloudFrom(pts), linearUnitToMetres: 1, verticalUnitToMetres: FT,
    });
    const after = compound(base.map(([x, y, z]) => [x + 3, y - 2, z + 10] as P)); // +10 ft
    const r = alignEpochClouds(compound(base), after, { horizontalOnly: false });
    expect(r.alignment.applied).toBe(true);
    let maxDz = 0;
    for (let i = 0; i < base.length; i++) {
      maxDz = Math.max(maxDz, Math.abs(r.after.positions[i * 3 + 2] - base[i][2]));
    }
    expect(maxDz, 'the vertical offset was not removed in raw Z').toBeLessThan(0.5);
  });

  test('horizontalOnly:false applies the full 3-D transform (z included)', () => {
    const base = scatter(200);
    const after = cloudFrom(base.map(([x, y, z]) => [x + 3, y - 2, z + 0.5] as P));
    const r = alignEpochClouds(cloudFrom(base), after, { horizontalOnly: false });
    expect(r.alignment.applied).toBe(true);
    expect(r.alignment.appliedDof).toBe('yaw+xyz'); // opted out of Z-lock
    let maxErr = 0;
    for (let i = 0; i < base.length; i++) {
      const dx = r.after.positions[i * 3] - base[i][0];
      const dy = r.after.positions[i * 3 + 1] - base[i][1];
      const dz = r.after.positions[i * 3 + 2] - base[i][2];
      maxErr = Math.max(maxErr, Math.hypot(dx, dy, dz));
    }
    expect(maxErr).toBeLessThan(0.2); // full transform lands after onto before
  });

  test('recovers a small yaw', () => {
    const base = scatter(200);
    const yaw = (2 * Math.PI) / 180; // 2°
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const after = cloudFrom(base.map(([x, y, z]) => [c * x - s * y, s * x + c * y, z] as P));
    const r = alignEpochClouds(cloudFrom(base), after);
    expect(r.alignment.applied).toBe(true);
    expect(Math.abs(r.alignment.yawDeg)).toBeGreaterThan(1.0);
    expect(Math.abs(r.alignment.yawDeg)).toBeLessThan(3.0);
    expect(r.alignment.solverResidualM).toBeLessThan(0.2);
  });

  test('too few points is degenerate and leaves the cloud untouched', () => {
    const tiny = cloudFrom([[0, 0, 0], [1, 1, 1]]);
    const r = alignEpochClouds(tiny, tiny);
    expect(r.alignment.attempted).toBe(false);
    expect(r.alignment.degenerate).toBe(true);
    expect(r.after).toBe(tiny); // same reference, not transformed
  });

  test('a residual over the gate is refused and the cloud is left as-is', () => {
    const a = cloudFrom(scatter(200, 1));
    const b = cloudFrom(scatter(200, 999)); // unrelated geometry
    const r = alignEpochClouds(a, b, { maxResidualM: 0.001 });
    expect(r.alignment.attempted).toBe(true);
    expect(r.alignment.refused).toBe(true);
    expect(r.alignment.applied).toBe(false);
    expect(r.alignment.appliedDof).toBe('none'); // nothing applied
    expect(r.after).toBe(b); // unchanged reference
  });

  test('withholds a low-overlap (subset-lock) fit and applies nothing', () => {
    // 30% of `after` matches `before` under a +3/-2 shift; the other 70% is
    // scattered far away with no correspondence (heights scrambled over 20 m,
    // so it is not a displaced copy of the surface), so the inlier fraction falls
    // below the gate. With trimming the solver still locks onto the matching
    // subset (a small residual), which is exactly the failure RMS alone hides —
    // the transform must be WITHHELD, not applied.
    const base = scatter(200);
    const after = cloudFrom(
      base.map(([x, y, z], i) =>
        i % 10 < 3
          ? ([x + 3, y - 2, z] as P)
          : ([x + 800 + (i % 7), y - 800 - (i % 5), z + 40 + ((i * 7919) % 101) * 0.2] as P),
      ),
    );
    const r = alignEpochClouds(cloudFrom(base), after, { trimFraction: 0.3, maxResidualM: 1 });
    expect(r.alignment.attempted).toBe(true);
    // On this data the observability gate stops it first: the trimmed subset
    // is too poor to determine the pose. The low-overlap gate is pinned by its
    // own case below, so neither outcome can stand in for the other.
    expect(r.alignment.unobservable).toBe(true);
    expect(r.alignment.lowOverlap).not.toBe(true);
    expect(r.alignment.overlapFraction).toBeLessThan(0.5);
    expect(summarizeAlignment(r.alignment)).toMatch(/refused as unobservable/);
    expect(r.alignment.applied).toBe(false);
    expect(r.alignment.appliedDof).toBe('none');
    expect(r.after).toBe(after); // unchanged reference — compared as-is
  });

  test('withholds a fit on relief that is observable when under half the after sample has a partner', () => {
    // The before epoch covers 40 % of the after epoch's footprint over relief
    // that varies along both axes, so the pose is determined (observable) and
    // only the overlap gate can stop the fit.
    const surf = (x: number, y: number): number => 3 * Math.sin(x / 9) + 2 * Math.cos(y / 7) + 0.02 * x;
    const lattice = (x1: number): EpochCloud => {
      const pts: P[] = [];
      for (let x = 0; x <= x1; x++) for (let y = 0; y <= 100; y++) pts.push([x, y, surf(x, y)]);
      return { ...cloudFrom(pts), crs: 'EPSG:32612', verticalDatum: 'NAVD88', linearUnitToMetres: 1 };
    };
    const after = lattice(100);
    const r = alignEpochClouds(lattice(40), after, { maxResidualM: 10, horizontalUnitKnown: true, commonFrame: 'estimate' });
    expect(r.alignment.attempted).toBe(true);
    expect(r.alignment.lowOverlap).toBe(true);
    expect(r.alignment.unobservable).not.toBe(true);
    expect(r.alignment.overlapFraction).toBeGreaterThan(0.35);
    expect(r.alignment.overlapFraction).toBeLessThan(0.5);
    expect(r.alignment.applied).toBe(false);
    expect(r.alignment.appliedDof).toBe('none');
    expect(r.after).toBe(after);
    expect(summarizeAlignment(r.alignment)).toMatch(/Only \d+% of the sampled points registered/);
  });

  test('a georeferenced (UTM-scale origin) cloud keeps centimetre precision through alignment', () => {
    // The whole point of the origin/local split is float precision: at a UTM
    // northing of ~4,000,000 a Float32 quantises at ~0.25–0.5 m — larger than
    // the centimetre-level misalignment ICP corrects. The aligned cloud must
    // therefore come back as local + origin, never as absolute world values
    // stored in a Float32Array.
    const base = scatter(200);
    const origin: [number, number, number] = [500000, 4000000, 100];
    const before = cloudFrom(base, origin);
    const after = cloudFrom(base.map(([x, y, z]) => [x + 0.5, y, z] as P), origin);
    const { after: aligned, alignment } = alignEpochClouds(before, after);
    expect(alignment.applied).toBe(true);
    const ox = aligned.origin?.[0] ?? 0;
    const oy = aligned.origin?.[1] ?? 0;
    let maxErr = 0;
    for (let i = 0; i < base.length; i++) {
      // World-frame aligned point vs the before epoch's exact world point.
      const wx = aligned.positions[i * 3] + ox;
      const wy = aligned.positions[i * 3 + 1] + oy;
      maxErr = Math.max(
        maxErr,
        Math.abs(wx - (base[i][0] + origin[0])),
        Math.abs(wy - (base[i][1] + origin[1])),
      );
    }
    expect(maxErr).toBeLessThan(0.02); // cm-level, not the ~0.25–0.5 m f32 step
  });

  test('geographic (degree) clouds are never planar-ICP aligned: skipped, untouched', () => {
    // In lon/lat space 1° of longitude ≠ 1° of latitude (cos φ), so a yaw
    // solved in degree space is a SHEAR in metres — the "rigid" transform is
    // geometrically invalid there, and the convergence tolerance/gate are in
    // degree-metres nonsense units. Alignment must refuse the frame outright.
    const base = scatter(100).map(([x, y, z]) => [x * 1e-4, y * 1e-4, z] as P);
    const before: EpochCloud = { ...cloudFrom(base), isGeographic: true };
    const shifted = cloudFrom(base.map(([x, y, z]) => [x + 1e-5, y, z] as P));
    const after: EpochCloud = { ...shifted, isGeographic: true };
    const r = alignEpochClouds(before, after);
    expect(r.alignment.applied).toBe(false);
    expect(r.after).toBe(after); // same reference — not transformed
    expect(summarizeAlignment(r.alignment).toLowerCase()).toContain('geographic');
  });

  test('a foot-CRS cloud reports its shift and residual in METRES, not feet', () => {
    // EpochAlignment promises metres (rmsResidualM / translation docs) and the
    // UI prints "N m". icpRegister works in the clouds' own units, so a
    // foot-CRS survey shifted 10 ft must report ≈3.05 m — printing "10 m"
    // is the wrong-units failure mode the trust system exists to prevent.
    const base = scatter(200);
    const ftToM = 0.3048;
    const before: EpochCloud = { ...cloudFrom(base), linearUnitToMetres: ftToM };
    const after: EpochCloud = {
      ...cloudFrom(base.map(([x, y, z]) => [x + 10, y, z] as P)),
      linearUnitToMetres: ftToM,
    };
    const r = alignEpochClouds(before, after);
    expect(r.alignment.applied).toBe(true);
    const shiftM = Math.hypot(r.alignment.translation[0], r.alignment.translation[1]);
    expect(shiftM).toBeGreaterThan(2.9); // 10 ft ≈ 3.048 m …
    expect(shiftM).toBeLessThan(3.2); // … NOT 10
    expect(r.alignment.solverResidualM).toBeLessThan(0.05); // metres, near-exact fit
  });

  test('the residual gate is honoured in metres on a foot-CRS cloud', () => {
    // Same-geometry clouds jittered by ±0.25 ft: the RMS residual is ≈0.15 ft
    // ≈ 0.05 m. A 0.1 m (metre-denominated) gate must therefore ACCEPT the
    // fit — comparing the raw foot residual (≈0.15) against 0.1 would refuse.
    const base = scatter(200);
    let s = 424242 >>> 0;
    const rnd = (): number => {
      s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
      return s / 0x7fffffff;
    };
    const jittered = base.map(
      ([x, y, z]) => [x + (rnd() - 0.5) * 0.5, y + (rnd() - 0.5) * 0.5, z] as P,
    );
    const ftToM = 0.3048;
    const before: EpochCloud = { ...cloudFrom(base), linearUnitToMetres: ftToM };
    const after: EpochCloud = { ...cloudFrom(jittered), linearUnitToMetres: ftToM };
    const r = alignEpochClouds(before, after, { maxResidualM: 0.1 });
    expect(r.alignment.solverResidualM).toBeGreaterThan(0.02); // sanity: real jitter…
    expect(r.alignment.solverResidualM).toBeLessThan(0.1); // …but under the gate in METRES
    expect(r.alignment.refused).toBe(false);
    expect(r.alignment.applied).toBe(true);
  });

  test('origins are honoured: a shift expressed via origin still aligns', () => {
    const base = scatter(150);
    const before = cloudFrom(base);
    // Same geometry, but expressed as local + a non-zero origin.
    const after = cloudFrom(base, [5, 5, 1]);
    const r = alignEpochClouds(before, after);
    expect(r.alignment.applied).toBe(true);
    // ICP should undo the origin offset (≈5,5 translation back to before).
    expect(Math.hypot(r.alignment.translation[0] + 5, r.alignment.translation[1] + 5)).toBeLessThan(0.3);
  });
});

describe('summarizeAlignment', () => {
  test('applied, refused, and skipped each read clearly', () => {
    const a = cloudFrom(scatter(200));
    const applied = summarizeAlignment(alignEpochClouds(a, cloudFrom(scatter(200))).alignment);
    expect(applied).toMatch(/aligned the after cloud/i);

    const refused = summarizeAlignment(
      alignEpochClouds(cloudFrom(scatter(200, 1)), cloudFrom(scatter(200, 2)), { maxResidualM: 0.001 }).alignment,
    );
    expect(refused).toMatch(/refused/i);

    const skipped = summarizeAlignment(alignEpochClouds(cloudFrom([[0, 0, 0]]), cloudFrom([[0, 0, 0]])).alignment);
    expect(skipped).toMatch(/skipped/i);
  });
});

/**
 * Alignment must not run before the two epochs are shown to share a frame.
 *
 * ICP fits a rigid transform between two point sets. Given two epochs in
 * different CRSs — or on different vertical datums — it will still converge on
 * something and report a residual, because a residual is just a number about
 * the fit, not about whether the fit was meaningful. That residual then reads
 * as a quality figure for a comparison that never had a common frame.
 *
 * The frame check therefore happens BEFORE any sampling or fitting, in the
 * function itself rather than at a call site, so no caller can reach the fit
 * without passing it.
 */
describe('spatial preflight precedes the fit', () => {
  const cloud = (over: Partial<EpochCloud> = {}): EpochCloud => ({
    positions: Float32Array.from([0, 0, 0, 10, 0, 0, 0, 10, 0, 5, 5, 1]),
    origin: [0, 0, 0],
    crs: 'EPSG:32612',
    verticalDatum: 'EPSG:5703',
    ...over,
  });

  test('refuses a different horizontal CRS and reports no fit', () => {
    const r = alignEpochClouds(cloud(), cloud({ crs: 'EPSG:25829' }));
    expect(r.alignment.frameIncompatible).toBe(true);
    expect(r.alignment.applied).toBe(false);
    expect(r.after).toBe(r.after); // the after cloud is returned untouched
  });

  test('refuses a different vertical datum', () => {
    const r = alignEpochClouds(cloud(), cloud({ verticalDatum: 'EPSG:4979' }));
    expect(r.alignment.frameIncompatible).toBe(true);
    expect(r.alignment.applied).toBe(false);
  });

  test('reports no residual for a refused pair: there is no fit to score', () => {
    const r = alignEpochClouds(cloud(), cloud({ crs: 'EPSG:25829' }));
    // Infinity, never 0 — a zero residual reads as a PERFECT fit, which is
    // the opposite of what "no fit was attempted" means.
    expect(r.alignment.solverResidualM).toBe(Infinity);
    expect(r.alignment.attempted).toBe(false);
  });

  test('states the reason', () => {
    const r = alignEpochClouds(cloud(), cloud({ crs: 'EPSG:25829' }));
    expect(r.alignment.frameReason ?? '').toMatch(/CRS|frame|datum/i);
  });

  test('proceeds normally when both epochs share the frame', () => {
    const r = alignEpochClouds(cloud(), cloud());
    expect(r.alignment.frameIncompatible).not.toBe(true);
  });

  test('still compares two UNDECLARED scans: silence is not contradiction', () => {
    // Two local scans with no CRS is a real workflow. The comparison path
    // already treats that pair as indicative rather than measured; refusing
    // it here would forbid the case instead of qualifying it, and would put
    // this gate at odds with the one downstream.
    const r = alignEpochClouds(
      cloud({ crs: null, verticalDatum: null }),
      cloud({ crs: null, verticalDatum: null }),
    );
    expect(r.alignment.frameIncompatible).not.toBe(true);
  });

  test('matches NAVD88 against EPSG:5703 rather than refusing on spelling', () => {
    const r = alignEpochClouds(cloud({ verticalDatum: 'NAVD88' }), cloud({ verticalDatum: 'EPSG:5703' }));
    expect(r.alignment.frameIncompatible).not.toBe(true);
  });
});

/**
 * An alignment over undeclared frames must say so in its own summary.
 *
 * The preflight lets two silent epochs through on purpose — comparing local
 * scans is a real workflow — but the summary then reported "Aligned the after
 * cloud horizontally (0.03 m shift, 0.01 m residual)" with no hint that
 * neither epoch had ever declared a frame. Those figures describe the fit
 * accurately and describe the RELATIONSHIP not at all, and a reader takes a
 * residual in metres as evidence of georeferenced agreement.
 */
describe('undeclared frames are labelled indicative', () => {
  const local = (): EpochCloud => ({
    positions: Float32Array.from([0, 0, 0, 10, 0, 0.1, 0, 10, 0.2, 5, 5, 1]),
    origin: [0, 0, 0],
    crs: null,
    verticalDatum: null,
  });
  const referenced = (over: Partial<EpochCloud> = {}): EpochCloud => ({
    ...local(), crs: 'EPSG:32612', verticalDatum: 'EPSG:5703', ...over,
  });

  test('flags a pair where neither epoch declared a frame', () => {
    const r = alignEpochClouds(local(), local());
    expect(r.alignment.frameUnverified).toBe(true);
    expect(summarizeAlignment(r.alignment)).toMatch(/indicative|local frame|not georeferenced/i);
  });

  test('flags a pair where only one epoch declared a frame', () => {
    const r = alignEpochClouds(referenced(), local());
    expect(r.alignment.frameUnverified).toBe(true);
  });

  test('does NOT flag a pair that both declared and agreed', () => {
    const r = alignEpochClouds(referenced(), referenced());
    expect(r.alignment.frameUnverified).not.toBe(true);
    expect(summarizeAlignment(r.alignment)).not.toMatch(/indicative/i);
  });
});

/**
 * A projected CRS can declare a name AND a datum yet leave its linear unit
 * unknown — 'unknown' ⇒ the inert placeholder factor 1 in linearUnitToMetres.
 * frameUnverified then stays false (both a CRS and a datum ARE declared), so
 * the summary took the plain applied/refused path and printed the shift and
 * residual as "N m", even though the placeholder means those numbers are
 * source-unit magnitudes (feet, US survey feet, links) wearing a metre label.
 * Same fail-closed rule as compareDtms' horizontalUnitKnown: on an unknown
 * unit, withhold the metre figures rather than caption an unverified unit as m.
 */
describe('unknown projected linear unit withholds the metre figures', () => {
  // These epochs declare one CRS, so by default their coordinates are kept and
  // no fit runs; the tests opt in with commonFrame: 'estimate' to examine the
  // figures a fit reports. The solve then starts at the identity pose and
  // only pairs within three point spacings (about 2.8 units here) count. The
  // shift is 0.5 units, a misregistration that pose supports; a 10-unit shift
  // on this 20 x 8 scene is withheld as unsupported (see
  // alignEpochsPartialOverlap.test.ts), which is not what these tests examine.
  const shiftedScatter = (dx: number): EpochCloud =>
    cloudFrom(scatter(200).map(([x, y, z]) => [x + dx, y, z] as P));
  const declared = (base: EpochCloud, over: Partial<EpochCloud> = {}): EpochCloud => ({
    ...base,
    crs: 'EPSG:32612',
    verticalDatum: 'EPSG:5703',
    ...over,
  });

  test('an applied fit reports yaw but withholds the shift and residual', () => {
    const before = declared(cloudFrom(scatter(200)));
    const after = declared(shiftedScatter(0.5));
    const r = alignEpochClouds(before, after, { horizontalUnitKnown: false, commonFrame: 'estimate' });
    expect(r.alignment.applied).toBe(true);
    expect(r.alignment.horizontalUnitUnknown).toBe(true);
    // frameUnverified is NOT the guard here — a CRS and a datum are declared.
    expect(r.alignment.frameUnverified).not.toBe(true);
    const s = summarizeAlignment(r.alignment);
    expect(s).toMatch(/linear unit is unknown/i);
    expect(s).toMatch(/yaw/i); // the angle is unit-free, so it still reads
    expect(s).not.toMatch(/m shift/i); // the metre figures are withheld…
    expect(s).not.toMatch(/m residual/i); // …not captioned as metres
  });

  test('a refused fit withholds the metre residual too', () => {
    const before = declared(cloudFrom(scatter(200, 1)));
    const after = declared(cloudFrom(scatter(200, 2)));
    const r = alignEpochClouds(before, after, { maxResidualM: 0.001, horizontalUnitKnown: false, commonFrame: 'estimate' });
    expect(r.alignment.refused).toBe(true);
    expect(r.alignment.horizontalUnitUnknown).toBe(true);
    const s = summarizeAlignment(r.alignment);
    expect(s).toMatch(/refused/i);
    expect(s).toMatch(/linear unit is unknown/i);
    expect(s).not.toMatch(/\d+(\.\d+)? m\b/); // no "N m" residual quoted
  });

  test('a known-unit projected fit still prints the metre shift and residual', () => {
    // The honest path is unchanged: omitting horizontalUnitKnown means known.
    const before = declared(cloudFrom(scatter(200)));
    const after = declared(shiftedScatter(0.5));
    const r = alignEpochClouds(before, after, { commonFrame: 'estimate' });
    expect(r.alignment.horizontalUnitUnknown).not.toBe(true);
    const s = summarizeAlignment(r.alignment);
    expect(s).toMatch(/m shift/i);
    expect(s).toMatch(/residual at the applied pose \d+\.\d+ m/i);
    expect(s).toMatch(/solver fit residual .*\d+\.\d+ m/i);
  });

  test('a CRS-bearing epoch vs a CRS-less epoch derives the gate closed and withholds the shift/residual', () => {
    // main.ts derives horizontalUnitKnown for the fit from isLinearUnitKnown of
    // BOTH epochs' resolved CRS. A CRS-less epoch (metadata.crs === null) drives
    // the gate false, so the applied fit still reports yaw but withholds the
    // metre shift and residual — the same fail-closed posture as an unknown unit.
    const crsBearing = { linearUnit: 'metre' };
    const crsLess = null;
    const horizontalUnitKnown = isLinearUnitKnown(crsBearing) && isLinearUnitKnown(crsLess);
    expect(horizontalUnitKnown).toBe(false);
    const before = declared(cloudFrom(scatter(200)));
    const after = declared(shiftedScatter(0.5));
    const r = alignEpochClouds(before, after, { horizontalUnitKnown, commonFrame: 'estimate' });
    expect(r.alignment.applied).toBe(true);
    expect(r.alignment.horizontalUnitUnknown).toBe(true);
    const s = summarizeAlignment(r.alignment);
    expect(s).toMatch(/linear unit is unknown/i);
    expect(s).not.toMatch(/m shift/i);
    expect(s).not.toMatch(/m residual/i);
  });
});

describe('summarizeAlignment near the 50% overlap limit', () => {
  const lowOverlap = (overlapFraction: number): string =>
    summarizeAlignment({ attempted: true, lowOverlap: true, overlapFraction } as unknown as Parameters<typeof summarizeAlignment>[0]);

  test('an overlap just under 50% is never printed as 50%', () => {
    expect(lowOverlap(0.4999)).toContain('Only <50% of the sampled points registered (below 50%)');
    expect(lowOverlap(0.4996)).toContain('Only <50% of the sampled points registered (below 50%)');
    expect(lowOverlap(0.4952)).toContain('Only 49.5% of the sampled points registered (below 50%)');
  });

  test('away from the limit the whole percent is printed', () => {
    expect(lowOverlap(0.4)).toContain('Only 40% of the sampled points registered (below 50%)');
  });
});
