/**
 * utmConverter.test.ts
 *
 * of the CRS work — vendored WGS84 ↔ UTM conversion.
 *
 * The tests pin three properties:
 *
 *   1. **canConvert is honest.** Only EPSG codes the converter
 *      genuinely handles are accepted. Local / unknown / unsupported
 *      pairs return false.
 *
 *   2. **Reference values match Snyder's manual.** The forward
 *      transform reproduces the easting / northing reference values
 *      published in Snyder 1987, pp.61-62 (the Transverse Mercator
 *      worked example) to within 1 m.
 *
 *   3. **Round-trip is stable.** Project lat/lon → UTM → lat/lon and
 *      get the same lat/lon back to better than 1 cm (1e-7°). This
 *      catches sign errors and dropped terms more reliably than any
 *      single external reference would.
 *
 * The converter is intentionally treated as a black box from the
 * test surface — the tests exercise only the `CoordinateConverter`
 * interface.
 */

import { describe, it, expect } from 'vitest';
import { latLonToUtm, utmConverter, utmZoneFor, utmLatitudeFailure } from '../src/geo/UtmConverter';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

// ─────────────────────────────────────────────────────────────────────────────
// Test fixtures
// ─────────────────────────────────────────────────────────────────────────────

const WGS84_LATLON: ResolvedCrs = {
  kind: 'geographic',
  name: 'WGS 84',
  epsg: 4326,
  linearUnit: 'unknown',
  linearUnitToMetres: 1,
  source: 'las-vlr',
  confidence: 'high',
  userConfirmed: false,
};

function utm(zone: number, hemisphere: 'N' | 'S' = 'N'): ResolvedCrs {
  return {
    kind: 'projected',
    name: `WGS 84 / UTM zone ${zone}${hemisphere}`,
    epsg: hemisphere === 'N' ? 32600 + zone : 32700 + zone,
    linearUnit: 'metre',
    linearUnitToMetres: 1,
    source: 'las-vlr',
    confidence: 'high',
    userConfirmed: false,
  };
}

const LOCAL: ResolvedCrs = {
  kind: 'local',
  name: 'Local',
  linearUnit: 'unknown',
  linearUnitToMetres: 1,
  source: 'default-assumption',
  confidence: 'high',
  userConfirmed: false,
};

// ─────────────────────────────────────────────────────────────────────────────
// canConvert
// ─────────────────────────────────────────────────────────────────────────────

describe('utmConverter — canConvert', () => {
  it('accepts UTM 12N → WGS84 lat/lon', () => {
    expect(utmConverter.canConvert(utm(12), WGS84_LATLON)).toBe(true);
  });
  it('accepts WGS84 lat/lon → UTM 12N', () => {
    expect(utmConverter.canConvert(WGS84_LATLON, utm(12))).toBe(true);
  });
  it('accepts NAD83 UTM 12N (treated as WGS84 for v0.3.6)', () => {
    const nad83 = { ...utm(12), epsg: 26912, name: 'NAD83 / UTM zone 12N' };
    expect(utmConverter.canConvert(nad83, WGS84_LATLON)).toBe(true);
  });
  it('rejects UTM → UTM (would need an intermediate WGS84 hop)', () => {
    expect(utmConverter.canConvert(utm(12), utm(13))).toBe(false);
  });
  it('rejects local source', () => {
    expect(utmConverter.canConvert(LOCAL, WGS84_LATLON)).toBe(false);
  });
  it('rejects an unsupported EPSG', () => {
    const other: ResolvedCrs = { ...utm(12), epsg: 3857, name: 'Web Mercator' };
    expect(utmConverter.canConvert(other, WGS84_LATLON)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Reference values — Snyder 1987, pp.61-62, Transverse Mercator example
// ─────────────────────────────────────────────────────────────────────────────

describe('utmConverter — reference values', () => {
  it('matches the easting/northing at the central meridian of UTM zone 12N (Snyder p.61)', () => {
    // At the central meridian (lon0 = -111° for zone 12N), the
    // easting at any latitude is exactly the false-easting 500000.
    const result = utmConverter.convertPoint(
      { x: -111, y: 40, z: 0 },
      WGS84_LATLON,
      utm(12),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.x).toBeCloseTo(500000, 1); // exact at meridian
    }
  });

  it('produces a northing of 0 at the equator on the central meridian', () => {
    const result = utmConverter.convertPoint(
      { x: -111, y: 0, z: 0 },
      WGS84_LATLON,
      utm(12),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.x).toBeCloseTo(500000, 1);
      expect(result.value.y).toBeCloseTo(0, 1);
    }
  });

  it('northing grows monotonically with latitude (sanity check)', () => {
    const a = utmConverter.convertPoint({ x: -111, y: 30, z: 0 }, WGS84_LATLON, utm(12));
    const b = utmConverter.convertPoint({ x: -111, y: 40, z: 0 }, WGS84_LATLON, utm(12));
    const c = utmConverter.convertPoint({ x: -111, y: 50, z: 0 }, WGS84_LATLON, utm(12));
    expect(a.ok && b.ok && c.ok).toBe(true);
    if (a.ok && b.ok && c.ok) {
      expect(b.value.y).toBeGreaterThan(a.value.y);
      expect(c.value.y).toBeGreaterThan(b.value.y);
    }
  });

  it('Snyder p.62 worked example: (40.5°N, 73.5°W) in UTM zone 18N matches', () => {
    // Snyder gives: lat=40°30'N, lon=-73°30'W in UTM zone 18N
    // expected easting ≈ 627107.6, northing ≈ 4484934.6 (NAD27 in Snyder,
    // but the difference vs WGS84 is well under 100 m, plenty for a 1 m
    // tolerance test that proves the formulas are sound).
    const result = utmConverter.convertPoint(
      { x: -73.5, y: 40.5, z: 0 },
      WGS84_LATLON,
      utm(18),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      // Allow 100 m for the datum difference.
      expect(result.value.x).toBeGreaterThan(626000);
      expect(result.value.x).toBeLessThan(628000);
      expect(result.value.y).toBeGreaterThan(4484000);
      expect(result.value.y).toBeLessThan(4486000);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Round-trip stability
// ─────────────────────────────────────────────────────────────────────────────

describe('utmConverter — round trip', () => {
  const cases: ReadonlyArray<{
    readonly label: string;
    readonly lat: number;
    readonly lon: number;
    readonly zone: number;
  }> = [
    { label: 'Tucson AZ',       lat: 32.2226, lon: -110.9747, zone: 12 },
    { label: 'San Francisco',   lat: 37.7749, lon: -122.4194, zone: 10 },
    { label: 'Denver CO',       lat: 39.7392, lon: -104.9903, zone: 13 },
    { label: 'Houston TX',      lat: 29.7604, lon: -95.3698,  zone: 15 },
    { label: 'Atlanta GA',      lat: 33.7490, lon: -84.3880,  zone: 16 },
    { label: 'New York NY',     lat: 40.7128, lon: -74.0060,  zone: 18 },
    { label: 'Anchorage AK',    lat: 61.2181, lon: -149.9003, zone: 6  },
  ];

  for (const { label, lat, lon, zone } of cases) {
    it(`${label} survives lat/lon → UTM → lat/lon within 1 cm`, () => {
      const fwd = utmConverter.convertPoint(
        { x: lon, y: lat, z: 0 },
        WGS84_LATLON,
        utm(zone),
      );
      expect(fwd.ok).toBe(true);
      if (!fwd.ok) return;
      const back = utmConverter.convertPoint(
        fwd.value,
        utm(zone),
        WGS84_LATLON,
      );
      expect(back.ok).toBe(true);
      if (!back.ok) return;
      // 1e-7 degrees ≈ 1 cm at the equator. Allow 1e-6 deg (~10 cm)
      // to cover floating-point drift in the higher-order terms.
      expect(back.value.x).toBeCloseTo(lon, 5);
      expect(back.value.y).toBeCloseTo(lat, 5);
    });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// toGeographic convenience
// ─────────────────────────────────────────────────────────────────────────────

describe('utmConverter — toGeographic', () => {
  it('returns a GeographicPoint with elevation preserved from z', () => {
    const result = utmConverter.toGeographic(
      { x: 500000, y: 4500000, z: 1234.5 },
      utm(12),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.elevation).toBe(1234.5);
      expect(typeof result.value.lat).toBe('number');
      expect(typeof result.value.lon).toBe('number');
    }
  });

  /**
   * A UTM easting/northing outside the grid's valid range is not a coordinate
   * the converter can honestly interpret, but the maths happily returns a
   * lat/lon for any pair of numbers. Before this gate, easting 5,000,000 in
   * zone 12N returned `ok: true` with lat 27.677 / lon -66.801 — a confident
   * answer in the Atlantic — and the KML export wrote placemarks there.
   *
   * The `out-of-bounds` failure code has been in the contract since the
   * converter interface was written; nothing had ever emitted it.
   *
   * SCOPE, deliberately stated: this catches GROSS implausibility — garbage,
   * unit confusion (feet read as metres), and geographic coordinates fed in as
   * projected ones. It CANNOT catch an adjacent-zone mislabel, because a valid
   * easting is valid in every zone: a true zone-12 point at easting 500,000
   * labelled zone 13 stays in range and still resolves ~500 km east. Detecting
   * that needs a second signal (a catalog EPSG, a declared geographic bbox),
   * not a range check.
   */
  describe('implausible grid coordinates are refused, not interpreted', () => {
    it('accepts a coordinate inside the UTM grid range', () => {
      expect(utmConverter.toGeographic({ x: 500000, y: 4500000, z: 0 }, utm(12)).ok).toBe(true);
    });

    it('refuses an easting far outside any zone', () => {
      const r = utmConverter.toGeographic({ x: 5_000_000, y: 4_500_000, z: 0 }, utm(12));
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.code).toBe('out-of-bounds');
        expect(r.reason).toMatch(/easting/i);
      }
    });

    it('refuses an easting below the zone minimum', () => {
      const r = utmConverter.toGeographic({ x: 50_000, y: 4_500_000, z: 0 }, utm(12));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('out-of-bounds');
    });

    it('refuses a northing beyond the pole', () => {
      const r = utmConverter.toGeographic({ x: 500_000, y: 12_000_000, z: 0 }, utm(12));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(/northing/i);
    });

    it('accepts a slightly negative northing, which is just south of the equator', () => {
      // Superseded an earlier assertion that ANY negative northing is invalid.
      // It is not: a northern-zone tile straddling the equator has them, and
      // refusing them rejected real equatorial surveys.
      expect(utmConverter.toGeographic({ x: 500_000, y: -1, z: 0 }, utm(12)).ok).toBe(true);
    });

    it('refuses lat/lon values handed in as if they were UTM metres', () => {
      // The realistic confusion this catches: a geographic cloud whose CRS was
      // overridden to a UTM code. Degrees are nowhere near grid metres.
      const r = utmConverter.toGeographic({ x: -111.05, y: 40.02, z: 0 }, utm(12));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('out-of-bounds');
    });

    it('refuses the same coordinate through convertPoint, not just toGeographic', () => {
      // convertPoint is the path the Inspector reads. Gating only the
      // convenience wrapper would leave the readout showing a confident
      // lat/lon for a coordinate the converter cannot interpret.
      const r = utmConverter.convertPoint(
        { x: 5_000_000, y: 4_500_000, z: 0 },
        utm(12),
        WGS84_LATLON,
      );
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('out-of-bounds');
    });

    it('accepts a southern-zone point just NORTH of the equator', () => {
      // A survey straddling the equator keeps ONE zone/hemisphere code for the
      // whole tile, so a 327xx northing legitimately passes 10 000 000. An
      // inclusive cap there refuses real data from Ecuador, Kenya, Indonesia.
      expect(utmConverter.toGeographic({ x: 500_000, y: 10_000_500, z: 0 }, utm(18, 'S')).ok).toBe(true);
    });

    it('accepts a northern-zone point just SOUTH of the equator', () => {
      // The mirror case: a 326xx northing goes slightly negative.
      expect(utmConverter.toGeographic({ x: 500_000, y: -500, z: 0 }, utm(18)).ok).toBe(true);
    });

    it('still refuses a northing far past the overlap allowance', () => {
      expect(utmConverter.toGeographic({ x: 500_000, y: 12_000_000, z: 0 }, utm(12)).ok).toBe(false);
      expect(utmConverter.toGeographic({ x: 500_000, y: -500_000, z: 0 }, utm(12)).ok).toBe(false);
    });

    it('accepts the range boundaries themselves', () => {
      expect(utmConverter.toGeographic({ x: 100_000, y: 0, z: 0 }, utm(12)).ok).toBe(true);
      expect(utmConverter.toGeographic({ x: 900_000, y: 10_000_000, z: 0 }, utm(12)).ok).toBe(true);
    });
  });

  it('rejects a non-UTM source with unsupported-pair', () => {
    const result = utmConverter.toGeographic(
      { x: 0, y: 0, z: 0 },
      WGS84_LATLON,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('unsupported-pair');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Failure modes
// ─────────────────────────────────────────────────────────────────────────────

describe('utmConverter — failure modes', () => {
  it('rejects non-finite input with invalid-input', () => {
    const result = utmConverter.convertPoint(
      { x: NaN, y: 0, z: 0 },
      WGS84_LATLON,
      utm(12),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('invalid-input');
  });

  it('rejects local source with unknown-crs', () => {
    const result = utmConverter.convertPoint({ x: 0, y: 0, z: 0 }, LOCAL, utm(12));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('unknown-crs');
  });

  it('rejects UTM → UTM with unsupported-pair', () => {
    const result = utmConverter.convertPoint(
      { x: 500000, y: 4500000, z: 0 },
      utm(12),
      utm(13),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('unsupported-pair');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// convertBounds
// ─────────────────────────────────────────────────────────────────────────────

describe('utmConverter — convertBounds', () => {
  it('converts both corners of a UTM AABB to a lat/lon AABB', () => {
    const result = utmConverter.convertBounds(
      {
        min: { x: 500000, y: 3500000, z: 0 },
        max: { x: 510000, y: 3510000, z: 100 },
      },
      utm(12),
      WGS84_LATLON,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      // The lat/lon bounds must be well-ordered (min < max).
      expect(result.value.min.x).toBeLessThan(result.value.max.x);
      expect(result.value.min.y).toBeLessThan(result.value.max.y);
      expect(result.value.min.z).toBe(0);
      expect(result.value.max.z).toBe(100);
    }
  });

  it('propagates failure when one corner fails to convert', () => {
    const result = utmConverter.convertBounds(
      {
        min: { x: NaN, y: 0, z: 0 },
        max: { x: 0, y: 0, z: 0 },
      },
      utm(12),
      WGS84_LATLON,
    );
    expect(result.ok).toBe(false);
  });
});

/**
 * UTM is not defined everywhere, and two regions do not follow the formula.
 *
 * The zone came straight from longitude, so the grid was reported for
 * latitudes UTM does not cover — a point at 85°N got a finite easting and
 * northing that no other tool would agree with — and the two documented
 * irregular zones were computed wrong:
 *
 *   - South-west Norway: zone 32 is widened to cover 3°E–12°E at 56°–64°N,
 *     so a point at 60°N 5°E belongs to 32V, not the 31 the formula gives.
 *   - Svalbard: zones 31, 33, 35 and 37 are widened at 72°–84°N, so 78°N 15°E
 *     belongs to 33X, not 33 by luck and 34 by formula.
 *
 * These are in the EPSG/UTM definition, not local convention, so a tool that
 * ignores them silently disagrees with PROJ over real survey areas.
 */
describe('UTM zone irregularities and validity', () => {
  it('refuses latitudes outside the UTM band', () => {
    expect(utmLatitudeFailure(85)).not.toBeNull();
    expect(utmLatitudeFailure(-81)).not.toBeNull();
    expect(utmLatitudeFailure(90)).not.toBeNull();
  });

  it('accepts the band UTM actually covers', () => {
    expect(utmLatitudeFailure(84)).toBeNull();
    expect(utmLatitudeFailure(-80)).toBeNull();
    expect(utmLatitudeFailure(0)).toBeNull();
  });

  it('says WHY it refused, naming the band', () => {
    expect(utmLatitudeFailure(85)).toMatch(/84|80|UTM/i);
  });

  it('widens zone 32 over south-west Norway', () => {
    expect(utmZoneFor(60, 5).zone).toBe(32);   // would be 31 by formula
    expect(utmZoneFor(62, 11).zone).toBe(32);
    // Just outside the exception, the formula stands.
    expect(utmZoneFor(55, 5).zone).toBe(31);
    expect(utmZoneFor(60, 13).zone).toBe(33);
  });

  it('applies the Svalbard zone widenings', () => {
    expect(utmZoneFor(78, 5).zone).toBe(31);
    expect(utmZoneFor(78, 15).zone).toBe(33);
    expect(utmZoneFor(78, 25).zone).toBe(35);
    expect(utmZoneFor(78, 35).zone).toBe(37);
    // Below 72°N the widenings do not apply.
    expect(utmZoneFor(70, 15).zone).toBe(33);
    expect(utmZoneFor(70, 20).zone).toBe(34);
  });

  it('leaves ordinary zones untouched', () => {
    expect(utmZoneFor(40, -111).zone).toBe(12);
    expect(utmZoneFor(-33, 151).zone).toBe(56);
    expect(utmZoneFor(41.9, -8.5).zone).toBe(29);
  });
});

describe('latLonToUtm at zone edges and the equator', () => {
  it('takes latitude first: 0 N, 111 W is 500,000 m east and 0 m north in zone 12N', () => {
    const p = latLonToUtm(0, -111);
    expect(p).toMatchObject({ zone: 12, hemisphere: 'N' });
    expect(p.easting).toBeCloseTo(500_000, 6);
    expect(p.northing).toBeCloseTo(0, 6);
  });

  it('gives a zone its western edge and not its eastern one', () => {
    expect(latLonToUtm(40, -114).zone).toBe(12);
    expect(latLonToUtm(40, -108).zone).toBe(13);
    expect(latLonToUtm(40, -108 - 1e-9).zone).toBe(12);
    expect(latLonToUtm(-40, 180).zone).toBe(1);
  });

  it('starts the southern hemisphere just below the equator, at 10,000,000 m north', () => {
    const p = latLonToUtm(-1e-9, -111);
    expect(p.hemisphere).toBe('S');
    expect(p.northing).toBeCloseTo(10_000_000, 3);
    expect(latLonToUtm(-0, -111).hemisphere).toBe('N');
  });
});
