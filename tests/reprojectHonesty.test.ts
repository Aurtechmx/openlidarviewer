/**
 * reprojectHonesty.test.ts — datum-shift honesty for the converter.
 *
 * Two checks:
 *
 *   1. "Reprojected ✓" on transforms whose datum leg is missing/degenerate:
 *      GDA94→GDA2020 resolves to an IDENTITY shift (true difference ≈ 1.8 m),
 *      and NAD27 has no NADCON grids in proj4js. Neither may log a clean
 *      success: both carry an explicit caveat/warning, and the report's CRS
 *      status says "approximate".
 *
 *   2. The metre GeoKey (9001) is not stamped just because the MODE is
 *      'reproject': when the transform is SKIPPED (unresolvable CRS) the file
 *      stays in its source (possibly foot) CRS and keeps the source linear
 *      unit.
 */

import { describe, it, expect } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { datumShiftCaveat, epsgDatumFamily } from '../src/convert/epsg';
import { reprojectGlobal } from '../src/convert/reproject';
import { convertCloud } from '../src/convert/convertCloud';
import type { CrsInfo } from '../src/io/crs';

function cloudWith(crs: CrsInfo | null, origin: [number, number, number]): PointCloud {
  return new PointCloud({
    positions: Float32Array.from([0, 0, 0, 10, 20, 1, 30, 40, 2]),
    origin,
    sourceFormat: 'las',
    name: 'survey.las',
    metadata: crs !== undefined ? { crs } : undefined,
  });
}

/** Parse the GeoKeyDirectory of a LAS 1.2 file into keyId → value. */
function geoKeysOf(las: Uint8Array): Map<number, number> {
  const view = new DataView(las.buffer, las.byteOffset, las.byteLength);
  const keys = new Map<number, number>();
  if (view.getUint32(100, true) === 0) return keys; // no VLR
  const payload = 227 + 54; // header + VLR header
  const numKeys = view.getUint16(payload + 6, true);
  for (let k = 0; k < numKeys; k++) {
    const eo = payload + 8 + k * 8;
    keys.set(view.getUint16(eo, true), view.getUint16(eo + 6, true));
  }
  return keys;
}

describe('epsgDatumFamily / datumShiftCaveat', () => {
  it('classifies the registry codes into datum families', () => {
    expect(epsgDatumFamily(32611)).toBe('WGS84');
    expect(epsgDatumFamily(26915)).toBe('NAD83');
    expect(epsgDatumFamily(26715)).toBe('NAD27');
    expect(epsgDatumFamily(4267)).toBe('NAD27');
    expect(epsgDatumFamily(28355)).toBe('GDA94');
    expect(epsgDatumFamily(7855)).toBe('GDA2020');
    expect(epsgDatumFamily(25831)).toBe('ETRS89');
    expect(epsgDatumFamily(999999)).toBeNull();
  });

  it('caveats GDA94↔GDA2020 (identity shift vs the real ~1.8 m difference)', () => {
    expect(datumShiftCaveat(28355, 7855)).toMatch(/GDA94/);
    expect(datumShiftCaveat(7844, 4283)).toMatch(/1\.8 m/);
  });

  it('caveats every cross-datum NAD27 leg (no grids bundled)', () => {
    expect(datumShiftCaveat(26715, 26915)).toMatch(/NAD27/i); // NAD27→NAD83 UTM 15
    expect(datumShiftCaveat(4326, 4267)).toMatch(/grids/i); // WGS84→NAD27 geographic
  });

  it('caveats NAD83 ↔ the WGS84-coincident cluster (identity applied, ~1–2 m offset)', () => {
    expect(datumShiftCaveat(26915, 32615)).toMatch(/NAD83/); // NAD83 UTM 15 → WGS84 UTM 15
    expect(datumShiftCaveat(4269, 4326)).toMatch(/1 to 2 m/); // NAD83 geographic → WGS84
    expect(datumShiftCaveat(4269, 4258)).toMatch(/NAD83/); // NAD83 → ETRS89 (both identity-to-WGS84)
  });

  it('stays quiet within one datum and on conventionally-coincident pairs', () => {
    expect(datumShiftCaveat(26715, 4267)).toBeNull(); // NAD27 UTM → NAD27 geographic
    expect(datumShiftCaveat(32611, 4326)).toBeNull(); // WGS84 → WGS84
    expect(datumShiftCaveat(25831, 4326)).toBeNull(); // ETRS89 → WGS84 (sub-metre)
    expect(datumShiftCaveat(4258, 7844)).toBeNull(); // ETRS89 → GDA2020 (both in cluster)
    expect(datumShiftCaveat(999999, 4326)).toBeNull(); // unknown → no claim
  });
});

describe('reprojectGlobal datum caveat', () => {
  it('flags the GDA94→GDA2020 identity transform while still "succeeding"', () => {
    const g = {
      count: 1,
      x: Float64Array.from([500000]),
      y: Float64Array.from([6000000]),
      z: Float64Array.from([10]),
    };
    const r = reprojectGlobal(g, 28355, 7855); // GDA94 MGA55 → GDA2020 MGA55
    expect(r.transformed).toBe(true);
    expect(r.datumCaveat).toMatch(/GDA94/);
    // The "transform" is the identity our defs imply — that is exactly why
    // the caveat exists (the true shift is ≈ 1.8 m, not 0).
    expect(r.points.x[0]).toBeCloseTo(500000, 3);
    expect(r.points.y[0]).toBeCloseTo(6000000, 3);
  });

  it('rejects a transform that yields non-finite coordinates rather than ship NaN', () => {
    // Web Mercator forward of latitude 90° is +Infinity. proj4 returns that
    // without throwing; the converter must treat it as a failed transform and
    // leave the source coordinates untouched, not stamp "reprojected ✓".
    const g = {
      count: 2,
      x: Float64Array.from([0, 0]),
      y: Float64Array.from([45, 90]), // second point is the singularity
      z: Float64Array.from([0, 0]),
    };
    const r = reprojectGlobal(g, 4326, 3857); // WGS84 geographic → Web Mercator
    expect(r.transformed).toBe(false);
    expect(r.note).toMatch(/non-finite/i);
    expect(r.note).toMatch(/1 of 2 points/);
    // Source coordinates returned untouched (the known-good values).
    expect(r.points.y[1]).toBe(90);
    for (const v of [...r.points.x, ...r.points.y]) {
      expect(Number.isFinite(v)).toBe(true);
    }
  });

  it('rejects the transform when a carried-through elevation is non-finite', () => {
    // x/y are valid (transform succeeds) but the second point's z is Infinity.
    // Since reproject returns z in its output, it must not ship the non-finite
    // elevation as "reprojected ✓".
    const g = {
      count: 2,
      x: Float64Array.from([0, 0]),
      y: Float64Array.from([45, 46]),
      z: Float64Array.from([0, Number.POSITIVE_INFINITY]),
    };
    const r = reprojectGlobal(g, 4326, 3857); // WGS84 geographic → Web Mercator
    expect(r.transformed).toBe(false);
    expect(r.note).toMatch(/non-finite/i);
    expect(r.note).toMatch(/1 of 2 points/);
    expect(r.points.z[1]).toBe(Number.POSITIVE_INFINITY); // source returned untouched
  });

  it('keeps datumCaveat null on clean transforms and on failures', () => {
    const g = {
      count: 1,
      x: Float64Array.from([500000]),
      y: Float64Array.from([4000000]),
      z: Float64Array.from([0]),
    };
    expect(reprojectGlobal(g, 32611, 4326).datumCaveat).toBeNull(); // same datum
    expect(reprojectGlobal(g, 999999, 4326).datumCaveat).toBeNull(); // unresolved
    expect(reprojectGlobal(g, 32611, 32611).datumCaveat).toBeNull(); // no-op
  });
});

describe('convertCloud reproject honesty', () => {
  it('downgrades a degenerate-datum reproject to a warning + APPROXIMATE status', () => {
    const { report } = convertCloud(
      cloudWith(
        { source: 'wkt', name: 'GDA94 / MGA 55', epsg: 28355, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false },
        [500000, 6000000, 100],
      ),
      { format: 'las', crsMode: 'reproject', targetEpsg: 7855 },
    );
    expect(report.ok).toBe(true);
    expect(report.crsNote).toMatch(/APPROXIMATE/);
    const warn = report.log.find((l) => l.level === 'warn');
    expect(warn?.message).toMatch(/GDA94/);
    // Never the clean "reprojected ✓" info line alone.
    expect(report.log.some((l) => l.level === 'info' && /^reprojected/i.test(l.message))).toBe(false);
  });

  it('a clean same-datum reproject still reports plain success (no caveat noise)', () => {
    const { report } = convertCloud(
      cloudWith(
        { source: 'wkt', name: 'UTM 11N', epsg: 32611, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false },
        [500000, 4000000, 100],
      ),
      { format: 'xyz', crsMode: 'reproject', targetEpsg: 4326 },
    );
    expect(report.ok).toBe(true);
    expect(report.crsNote).toBe('reprojected EPSG:32611 → EPSG:4326');
    expect(report.log.some((l) => l.level === 'warn')).toBe(false);
  });

  const CA_ZONE_1 = { source: 'wkt', name: 'NAD83 / California zone 1 (ftUS)', epsg: 2225, linearUnit: 'us-survey-foot', linearUnitToMetres: 0.30480060960121924, isGeographic: false } as const;

  it('refuses a source or target code it has no definition for, and writes nothing', () => {
    for (const format of ['las', 'las14', 'xyz'] as const) {
      const from = convertCloud(cloudWith(CA_ZONE_1, [6500000, 2200000, 100]), { format, crsMode: 'reproject', targetEpsg: 4326 });
      expect(from.file).toBeNull();
      expect(from.report.ok).toBe(false);
      expect(from.report.log.find((l) => l.level === 'error')?.message).toMatch(/no projection definition for the source EPSG:2225/);
    }
    const to = convertCloud(
      cloudWith({ source: 'wkt', name: 'NAD83 / UTM 10N', epsg: 26910, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false }, [500000, 4000000, 100]),
      { format: 'las', crsMode: 'reproject', targetEpsg: 2225 },
    );
    expect(to.file).toBeNull();
    expect(to.report.log.find((l) => l.level === 'error')?.message).toMatch(/no projection definition for the target EPSG:2225/);
  });

  it('a SKIPPED reproject keeps the source linear-unit GeoKey (not metre 9001)', () => {
    // Source and target are the same code, so nothing moves and the unit
    // GeoKey must say 9003 (US survey foot), whatever the mode.
    const { file, report } = convertCloud(
      cloudWith(CA_ZONE_1, [6500000, 2200000, 100]),
      { format: 'las', crsMode: 'reproject', targetEpsg: 2225 },
    );
    expect(report.ok).toBe(true);
    expect(report.crsNote).toMatch(/reproject skipped/i);
    expect(report.log.some((l) => l.level === 'warn')).toBe(true);
    const keys = geoKeysOf(file!.bytes);
    expect(keys.get(3072)).toBe(2225); // still the SOURCE CRS
    expect(keys.get(3076)).toBe(9003); // …and the SOURCE unit, not 9001
  });

  it('an APPLIED reproject to a metric CRS stamps metre (9001) as before', () => {
    const { file, report } = convertCloud(
      cloudWith(
        { source: 'wkt', name: 'NAD83 / UTM 15N', epsg: 26915, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false },
        [500000, 4000000, 100],
      ),
      { format: 'las', crsMode: 'reproject', targetEpsg: 32615 },
    );
    expect(report.ok).toBe(true);
    const keys = geoKeysOf(file!.bytes);
    expect(keys.get(3072)).toBe(32615);
    expect(keys.get(3076)).toBe(9001);
  });
});
